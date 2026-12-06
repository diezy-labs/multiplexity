use super::{runtime, settings::text};
use crate::{ApiResult, AppError, AppState, User, pilot::policies};
use axum::{
    Extension, Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    path::{Path as FsPath, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command, sync::Semaphore};

const MAX_SNAPSHOT: usize = 4 * 1024 * 1024;
const MAX_FILES: usize = 200;
const PAGE_BYTES: usize = 48 * 1024;
static READS: Semaphore = Semaphore::const_new(4);

#[derive(Deserialize)]
pub(super) struct ChangesQuery {
    scope: Option<String>,
    file: Option<usize>,
    revision: Option<String>,
    offset: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry<'a> {
    path: &'a str,
    previous_path: Option<&'a str>,
    status: &'a str,
    additions: Option<u64>,
    deletions: Option<u64>,
    patch_available: bool,
}

struct Checkout {
    root: PathBuf,
    filters: Vec<String>,
}

impl Checkout {
    async fn git(&self, args: &[&str], limit: usize) -> Result<(i32, Vec<u8>, bool), AppError> {
        let mut cmd = Command::new("git");
        cmd.arg("--no-pager")
            .arg("-C")
            .arg(&self.root)
            .args([
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.hooksPath=/dev/null",
            ])
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("LC_ALL", "C");
        for key in [
            "GIT_DIR",
            "GIT_WORK_TREE",
            "GIT_INDEX_FILE",
            "GIT_CONFIG_PARAMETERS",
            "GIT_CONFIG_COUNT",
            "GIT_COMMON_DIR",
            "GIT_OBJECT_DIRECTORY",
            "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        ] {
            cmd.env_remove(key);
        }
        for setting in &self.filters {
            cmd.arg("-c").arg(setting);
        }
        let mut child = cmd
            .args(args)
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| AppError::bad_request("Git is unavailable on this host."))?;
        let out = child
            .stdout
            .take()
            .ok_or_else(|| AppError::internal("Cannot read Git output."))?;
        tokio::time::timeout(Duration::from_secs(5), async {
            let mut bytes = Vec::new();
            out.take((limit + 1) as u64)
                .read_to_end(&mut bytes)
                .await
                .map_err(|_| AppError::bad_request("Cannot read Git output."))?;
            if bytes.len() > limit {
                child.kill().await.ok();
                bytes.truncate(limit);
                return Ok((0, bytes, true));
            }
            let status = child
                .wait()
                .await
                .map_err(|_| AppError::bad_request("Cannot read Git status."))?;
            Ok((status.code().unwrap_or(-1), bytes, false))
        })
        .await
        .map_err(|_| AppError::new(StatusCode::SERVICE_UNAVAILABLE, "Git read timed out."))?
    }

    async fn open(state: &AppState, user: &str, path: &str) -> Result<Self, AppError> {
        policies::check_repo_root_allowed(state, user, path)?;
        let root = FsPath::new(path)
            .canonicalize()
            .map_err(|_| AppError::bad_request("Cannot open the project checkout."))?;
        policies::check_repo_root_allowed(state, user, &root.to_string_lossy())?;
        let mut checkout = Self {
            root,
            filters: Vec::new(),
        };
        let (status, prefix, clipped) = checkout
            .git(
                &["rev-parse", "--is-inside-work-tree", "--show-prefix"],
                4096,
            )
            .await?;
        let prefix = String::from_utf8_lossy(&prefix);
        if status != 0 || clipped || !prefix.lines().eq(["true", ""]) {
            return Err(AppError::bad_request("Choose a local Git checkout root."));
        }
        // Diff rendering must not run a checkout's configured clean/process filters.
        let (status, keys, clipped) = checkout
            .git(
                &[
                    "config",
                    "--name-only",
                    "--null",
                    "--get-regexp",
                    r"^filter\..*\.(clean|process|required)$",
                ],
                32 * 1024,
            )
            .await?;
        if !matches!(status, 0 | 1) || clipped {
            return Err(AppError::bad_request(
                "Cannot inspect the checkout's Git configuration.",
            ));
        }
        for key in keys
            .split(|byte| *byte == 0)
            .filter(|field| !field.is_empty())
        {
            let key = std::str::from_utf8(key)
                .map_err(|_| AppError::bad_request("Invalid Git filter configuration."))?;
            checkout.filters.push(format!(
                "{key}={}",
                if key.ends_with(".required") {
                    "false"
                } else {
                    ""
                }
            ));
        }
        Ok(checkout)
    }
}

fn parse_entries(header: &str) -> Vec<Entry<'_>> {
    let mut fields = header.split('\0').peekable();
    let mut entries = Vec::new();
    while fields.peek().is_some_and(|field| field.starts_with(':')) {
        let status = fields
            .next()
            .unwrap_or_default()
            .split_whitespace()
            .last()
            .unwrap_or("?");
        let first = fields.next().unwrap_or_default();
        let renamed = status.starts_with(['R', 'C']);
        let path = if renamed {
            fields.next().unwrap_or_default()
        } else {
            first
        };
        if path.is_empty() {
            break;
        }
        entries.push(Entry {
            path,
            previous_path: renamed.then_some(first),
            status,
            additions: None,
            deletions: None,
            patch_available: false,
        });
    }
    for entry in &mut entries {
        let Some((added, rest)) = fields.next().and_then(|field| field.split_once('\t')) else {
            break;
        };
        let Some((removed, path)) = rest.split_once('\t') else {
            break;
        };
        let path = if path.is_empty() {
            fields.next();
            fields.next().unwrap_or_default()
        } else {
            path
        };
        if path != entry.path {
            break;
        }
        entry.additions = added.parse().ok();
        entry.deletions = removed.parse().ok();
    }
    entries
}

fn patches(text: &str) -> Vec<&str> {
    let mut offsets: Vec<_> = text
        .match_indices("\ndiff --git ")
        .map(|(at, _)| at + 1)
        .collect();
    if text.starts_with("diff --git ") {
        offsets.insert(0, 0);
    }
    offsets.push(text.len());
    offsets
        .windows(2)
        .map(|edges| &text[edges[0]..edges[1]])
        .collect()
}

pub(super) async fn get_changes(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
    Query(query): Query<ChangesQuery>,
) -> ApiResult {
    let scope = query.scope.as_deref().unwrap_or("unstaged");
    if !matches!(scope, "staged" | "unstaged") {
        return Err(AppError::bad_request("Choose staged or unstaged changes."));
    }
    let project = state
        .db
        .one(
            "SELECT p.name,p.source_type,p.folder_path FROM ai_conversations c
         LEFT JOIN ai_projects p ON p.id=c.project_id AND p.user_id=c.user_id
         WHERE c.id=? AND c.user_id=?",
            &[json!(id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Conversation not found."))?;
    if !runtime::enabled(&state) {
        return Err(AppError::forbidden(
            "Local checkout access is unavailable on this host.",
        ));
    }
    let path = text(&project, "folder_path");
    if text(&project, "source_type") != "local" || path.is_empty() {
        return Err(AppError::bad_request(
            "Assign this chat to a project with a local Git checkout.",
        ));
    }
    let _permit = READS.try_acquire().map_err(|_| {
        AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Git inspection is busy. Try again.",
        )
    })?;
    let checkout = Checkout::open(&state, &user.id, path).await?;
    let (_, branch, _) = checkout
        .git(&["symbolic-ref", "--quiet", "--short", "HEAD"], 4096)
        .await?;
    let (_, head, _) = checkout
        .git(&["rev-parse", "--verify", "HEAD"], 4096)
        .await?;
    let mut args = vec![
        "diff",
        "--raw",
        "--numstat",
        "-z",
        "--patch",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-relative",
        "--ignore-submodules=all",
        "--find-renames",
        "-l200",
        "--full-index",
    ];
    if scope == "staged" {
        args.push("--cached");
    }
    args.push("--");
    let (status, bytes, clipped) = checkout.git(&args, MAX_SNAPSHOT).await?;
    if status != 0 {
        return Err(AppError::bad_request("Unable to inspect this checkout."));
    }
    let mut hash = Sha256::new();
    for data in [
        checkout.root.to_string_lossy().as_bytes(),
        scope.as_bytes(),
        &head,
        &branch,
        &bytes,
    ] {
        hash.update(data.len().to_be_bytes());
        hash.update(data);
    }
    let revision = format!("{:x}", hash.finalize());
    let output = String::from_utf8_lossy(&bytes);
    let (header, patch) = output.split_once("\0\0diff --git ").map_or_else(
        || (output.as_ref(), String::new()),
        |(head, patch)| (head, format!("diff --git {patch}")),
    );
    let mut entries = parse_entries(header);
    let snapshot_truncated = clipped || entries.len() > MAX_FILES;
    entries.truncate(MAX_FILES);
    let patches = patches(&patch);
    // A clipped snapshot cannot provide a fully revision-bound patch.
    if !clipped && patches.len() >= entries.len() {
        for (entry, patch) in entries.iter_mut().zip(&patches) {
            entry.patch_available = !patch.contains("\nBinary files ");
        }
    }

    if let Some(file) = query.file {
        if clipped || query.revision.as_deref() != Some(revision.as_str()) {
            return Err(AppError::new(
                StatusCode::CONFLICT,
                "Changes have moved. Refresh the snapshot.",
            ));
        }
        let entry = entries
            .get(file)
            .filter(|entry| entry.patch_available)
            .ok_or_else(|| AppError::not_found("A diff is unavailable for this file."))?;
        let patch = patches[file];
        let offset = query.offset.unwrap_or(0);
        if offset > patch.len() || !patch.is_char_boundary(offset) {
            return Err(AppError::bad_request("Invalid diff page."));
        }
        let mut end = (offset + PAGE_BYTES).min(patch.len());
        while !patch.is_char_boundary(end) {
            end -= 1;
        }
        return Ok(Json(json!({
            "revision":revision,"path":entry.path,
            "patch":policies::redact_for_user(&state,&user.id,&patch[offset..end]),
            "nextOffset":(end < patch.len()).then_some(end)
        })));
    }

    Ok(Json(json!({
        "revision":revision, "project":project["name"], "branch":String::from_utf8_lossy(&branch).trim(),
        "head":String::from_utf8_lossy(&head).trim(), "files":entries, "truncated":snapshot_truncated
    })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{fixture, request, sign_in, value};
    use axum::http::Method;

    #[tokio::test]
    async fn tracked_changes_are_scoped_read_only_and_revision_bound() -> Result<(), AppError> {
        let (mut state, directory) = fixture()?;
        state.external_open = Some(|_| Ok(()));
        let app = crate::router(state.clone(), directory.path().join("frontend"));
        let cookie = sign_in(&app).await;
        let user = state
            .db
            .one("SELECT id FROM users LIMIT 1", &[])?
            .expect("owner");
        let root = directory.path().join("checkout");
        std::fs::create_dir(&root).unwrap();
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git")
                .arg("-C")
                .arg(&root)
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{args:?}: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            output.stdout
        };
        git(&["init", "-q"]);
        std::fs::write(root.join("one.txt"), "base\n").unwrap();
        std::fs::write(root.join("old.txt"), "renamed\n").unwrap();
        std::fs::write(root.join("zz.bin"), [0, 1, 2]).unwrap();
        git(&["add", "."]);
        git(&[
            "-c",
            "user.name=QA",
            "-c",
            "user.email=qa@example.invalid",
            "commit",
            "-qm",
            "start",
        ]);
        git(&["mv", "old.txt", "new.txt"]);
        std::fs::write(root.join("one.txt"), "stage content\n").unwrap();
        git(&["add", "one.txt"]);
        std::fs::write(root.join("one.txt"), "worktree content\n").unwrap();
        std::fs::write(root.join("zz.bin"), [0, 3, 4]).unwrap();
        let status_before = git(&["status", "--porcelain"]);
        state.db.execute("INSERT INTO ai_projects(id,user_id,name,source_type,folder_path) VALUES('proj',?,'Fixture','local',?)",
            &[user["id"].clone(), json!(root)])?;
        state.db.execute("INSERT INTO ai_conversations(id,user_id,project_id) VALUES('ours',?,'proj'),('foreign','other','proj')",
            &[user["id"].clone()])?;

        let base = "/api/ai/conversations/ours/changes";
        let staged = value(
            request(
                &app,
                Method::GET,
                &format!("{base}?scope=staged"),
                &cookie,
                json!(null),
            )
            .await,
        )
        .await;
        assert_eq!(staged["files"][0]["previousPath"], "old.txt");
        assert_eq!(staged["files"][0]["path"], "new.txt");
        assert_eq!(staged["files"][1]["additions"], 1);
        let plain = value(request(&app, Method::GET, base, &cookie, json!(null)).await).await;
        assert_eq!(plain["files"][0]["path"], "one.txt");
        assert_eq!(plain["files"][1]["path"], "zz.bin");
        assert_eq!(plain["files"][1]["patchAvailable"], false);
        let uri = format!(
            "{base}?file=0&revision={}",
            plain["revision"].as_str().expect("revision")
        );
        let diff = value(request(&app, Method::GET, &uri, &cookie, json!(null)).await).await;
        assert!(
            diff["patch"]
                .as_str()
                .unwrap()
                .contains("+worktree content")
        );
        assert_eq!(status_before, git(&["status", "--porcelain"]));
        let foreign = "/api/ai/conversations/foreign/changes";
        assert_eq!(
            request(&app, Method::GET, foreign, &cookie, json!(null))
                .await
                .status(),
            StatusCode::NOT_FOUND
        );

        std::fs::write(root.join("one.txt"), "new worktree content\n").unwrap();
        assert_eq!(
            request(&app, Method::GET, &uri, &cookie, json!(null))
                .await
                .status(),
            StatusCode::CONFLICT
        );
        std::fs::write(
            root.join("one.txt"),
            (0..4000)
                .map(|index| format!("fixture row {index:04} content line\n"))
                .collect::<String>(),
        )
        .unwrap();
        let large = value(request(&app, Method::GET, base, &cookie, json!(null)).await).await;
        let detail = format!(
            "{base}?file=0&revision={}",
            large["revision"].as_str().unwrap()
        );
        let first = value(request(&app, Method::GET, &detail, &cookie, json!(null)).await).await;
        assert!(first["patch"].as_str().unwrap().len() <= PAGE_BYTES);
        let next = format!("{detail}&offset={}", first["nextOffset"].as_u64().unwrap());
        let second = value(request(&app, Method::GET, &next, &cookie, json!(null)).await).await;
        assert_ne!(first["patch"], second["patch"]);
        let denied = directory.path().join("denied");
        std::fs::create_dir(&denied).unwrap();
        assert_eq!(
            request(
                &app,
                Method::PUT,
                "/api/policies",
                &cookie,
                json!({"allowedRepoRoots":[denied]})
            )
            .await
            .status(),
            StatusCode::OK
        );
        assert_eq!(
            request(&app, Method::GET, base, &cookie, json!(null))
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
        Ok(())
    }
}
