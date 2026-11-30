use crate::{ApiResult, AppError, AppState, User};
use axum::{Extension, Json, extract::State};
use serde_json::{Value, json};
use std::{
    path::{Component, Path, PathBuf},
    process::Command,
};

pub(crate) fn run_git(repo: &Path, args: &[&str]) -> Result<String, AppError> {
    let output = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .map_err(|_| AppError::internal("Failed to run git command."))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::bad_request(format!(
            "Git command failed: {}",
            stderr.trim()
        )));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

pub(crate) fn validate_repo_root(raw_path: &str) -> Result<PathBuf, AppError> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err(AppError::bad_request("Git checkout path is required."));
    }
    let path = PathBuf::from(trimmed);
    if !path.is_dir() {
        return Err(AppError::bad_request("Checkout directory not found."));
    }
    let canonical = path
        .canonicalize()
        .map_err(|_| AppError::bad_request("Checkout directory is not accessible."))?;
    let inside = run_git(&canonical, &["rev-parse", "--is-inside-work-tree"])?;
    if inside != "true" {
        return Err(AppError::bad_request("Directory is not a Git repository."));
    }
    Ok(canonical)
}

pub(crate) fn validate_repo_root_for_user(
    state: &AppState,
    user_id: &str,
    raw_path: &str,
) -> Result<PathBuf, AppError> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err(AppError::bad_request("Git checkout path is required."));
    }
    super::policies::check_repo_root_allowed(state, user_id, trimmed)?;
    let canonical = validate_repo_root(trimmed)?;
    super::policies::check_repo_root_allowed(state, user_id, &canonical.to_string_lossy())?;
    Ok(canonical)
}

fn resolve_safe_file(root: &Path, relative: &str) -> Result<PathBuf, AppError> {
    let rel = Path::new(relative.trim());
    if relative.trim().is_empty() || rel.is_absolute() {
        return Err(AppError::bad_request(
            "Patch file path must be relative to the repo root.",
        ));
    }
    for comp in rel.components() {
        if matches!(comp, Component::ParentDir | Component::RootDir | Component::Prefix(_)) {
            return Err(AppError::bad_request(
                "Patch file path outside repo root rejected.",
            ));
        }
    }
    let candidate = root.join(rel);
    if let Ok(meta) = std::fs::symlink_metadata(&candidate)
        && meta.file_type().is_symlink()
    {
        let target = candidate
            .canonicalize()
            .map_err(|_| AppError::bad_request("Unable to resolve symlink."))?;
        if !target.starts_with(root) {
            return Err(AppError::bad_request(
                "Symlink pointing outside repo root rejected.",
            ));
        }
    }
    if let Some(parent) = candidate.parent() {
        let mut cursor = Some(parent);
        while let Some(dir) = cursor {
            if dir == root {
                break;
            }
            if let Ok(meta) = std::fs::symlink_metadata(dir)
                && meta.file_type().is_symlink()
            {
                let resolved = dir
                    .canonicalize()
                    .map_err(|_| AppError::bad_request("Invalid directory symlink."))?;
                if !resolved.starts_with(root) {
                    return Err(AppError::bad_request(
                        "Directory symlink outside repo root rejected.",
                    ));
                }
            }
            cursor = dir.parent();
        }
    }
    Ok(candidate)
}

type ValidatedPatch = (String, PathBuf, String);

fn validate_patches(root: &Path, body: &Value) -> Result<(String, Vec<ValidatedPatch>), AppError> {
    let head = run_git(root, &["rev-parse", "HEAD"])?;
    if let Some(expected) = body.get("expectedHead").and_then(Value::as_str) {
        let exp = expected.trim();
        if !exp.is_empty() && exp != head {
            return Err(AppError::new(
                axum::http::StatusCode::CONFLICT,
                format!("Stale patch: current HEAD is {head}, expected {exp}."),
            ));
        }
    }
    let dirty_output = run_git(root, &["status", "--porcelain"])?;
    let dirty_files: Vec<String> = dirty_output
        .lines()
        .filter_map(|line| line.get(3..).map(|s| s.trim().replace('\\', "/")))
        .collect();
    let files = body
        .get("files")
        .and_then(Value::as_array)
        .ok_or_else(|| AppError::bad_request("File change list is required."))?;
    if files.is_empty() {
        return Err(AppError::bad_request("At least one changed file is required."));
    }
    let mut validated = Vec::with_capacity(files.len());
    for entry in files {
        let rel = entry
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| AppError::bad_request("Invalid patch file path."))?;
        let norm_rel = rel.trim().replace('\\', "/");
        if dirty_files.iter().any(|d| d == &norm_rel) {
            return Err(AppError::new(
                axum::http::StatusCode::CONFLICT,
                format!("Conflicts with local modifications in {norm_rel}."),
            ));
        }
        let content = entry
            .get("content")
            .and_then(Value::as_str)
            .ok_or_else(|| AppError::bad_request("Patch file content must be text."))?;
        let full = resolve_safe_file(root, &norm_rel)?;
        validated.push((norm_rel, full, content.to_owned()));
    }
    Ok((head, validated))
}

pub async fn inspect_repo(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let raw = body
        .get("repoPath")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    tokio::task::spawn_blocking(move || {
        let root = validate_repo_root_for_user(&state, &user.id, &raw)?;
        let branch = run_git(&root, &["rev-parse", "--abbrev-ref", "HEAD"])?;
        let head = run_git(&root, &["rev-parse", "HEAD"])?;
        let status = run_git(&root, &["status", "--porcelain"])?;
        let dirty: Vec<&str> = status.lines().filter(|l| !l.trim().is_empty()).collect();
        Ok(Json(json!({
            "repoPath": root.to_string_lossy(),
            "branch": branch,
            "head": head,
            "dirtyFiles": dirty,
        })))
    })
    .await
    .map_err(|_| AppError::internal("Failed to inspect repository."))?
}

pub(crate) async fn verify_review_checkout(raw: String, expected_remote: String, expected_head: String) -> Result<String, AppError> {
    tokio::task::spawn_blocking(move || {
        let root = validate_repo_root(&raw)?;
        let git_root = run_git(&root, &["rev-parse", "--show-toplevel"])?;
        if !std::fs::canonicalize(git_root).is_ok_and(|path| path == root) {
            return Err(AppError::bad_request("Use the Git checkout root directory."));
        }
        let remote = run_git(&root, &["remote", "get-url", "origin"])
            .map_err(|_| AppError::bad_request("Checkout origin remote is unavailable."))?;
        let actual = url::Url::parse(&remote).ok().filter(|url| url.scheme() == "https"
            && url.username().is_empty() && url.password().is_none() && url.query().is_none() && url.fragment().is_none());
        let expected = url::Url::parse(&expected_remote).map_err(|_| AppError::internal("Invalid PR origin."))?;
        if !actual.is_some_and(|url| {
            let path = url.path().trim_end_matches('/');
            url.origin() == expected.origin()
                && path.strip_suffix(".git").unwrap_or(path).eq_ignore_ascii_case(expected.path())
        }) {
            return Err(AppError::bad_request("Checkout HTTPS origin remote does not match the PR repository."));
        }
        let head = run_git(&root, &["rev-parse", "HEAD"])?;
        if head != expected_head {
            return Err(AppError::new(axum::http::StatusCode::CONFLICT, "Checkout HEAD does not match the PR head SHA."));
        }
        Ok(root.to_string_lossy().into_owned())
    })
    .await
    .map_err(|_| AppError::internal("Failed to inspect Code Review checkout."))?
}

pub async fn preview_patch(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let raw = body
        .get("repoPath")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    tokio::task::spawn_blocking(move || {
        let root = validate_repo_root_for_user(&state, &user.id, &raw)?;
        let (head, files) = validate_patches(&root, &body)?;
        let items: Vec<Value> = files
            .iter()
            .map(|(rel, full, after)| {
                let before = std::fs::read_to_string(full).unwrap_or_default();
                json!({ "path": rel, "before": before, "after": after })
            })
            .collect();
        Ok(Json(json!({
            "repoPath": root.to_string_lossy(),
            "head": head,
            "files": items,
        })))
    })
    .await
    .map_err(|_| AppError::internal("Failed to validate patch."))?
}

pub async fn apply_patch(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let raw = body
        .get("repoPath")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    tokio::task::spawn_blocking(move || {
        let root = validate_repo_root_for_user(&state, &user.id, &raw)?;
        let (head, files) = validate_patches(&root, &body)?;
        let mut backups: Vec<(PathBuf, Option<Vec<u8>>)> = Vec::with_capacity(files.len());
        let mut modified_paths = Vec::new();
        let mut created_paths = Vec::new();
        for (rel, full, _) in &files {
            let prev = std::fs::read(full).ok();
            if prev.is_some() {
                modified_paths.push(rel.clone());
            } else {
                created_paths.push(rel.clone());
            }
            backups.push((full.clone(), prev));
        }
        for (_, full, content) in &files {
            if let Some(parent) = full.parent()
                && let Err(err) = std::fs::create_dir_all(parent)
            {
                rollback_backups(&backups);
                return Err(AppError::internal(format!("Failed to create directory: {err}")));
            }
            if let Err(err) = std::fs::write(full, content.as_bytes()) {
                rollback_backups(&backups);
                return Err(AppError::internal(format!("Apply failed and rolled back: {err}")));
            }
        }
        let paths: Vec<&str> = files.iter().map(|(rel, _, _)| rel.as_str()).collect();
        let diff = run_git(&root, &["diff", "--"])?;
        let undo = format_undo_command(&modified_paths, &created_paths);
        Ok(Json(json!({
            "repoPath": root.to_string_lossy(),
            "head": head,
            "appliedFiles": paths,
            "actualDiff": diff,
            "undoCommand": undo,
        })))
    })
    .await
    .map_err(|_| AppError::internal("Failed to apply patch."))?
}

pub async fn undo_patch(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let raw = body
        .get("repoPath")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    tokio::task::spawn_blocking(move || {
        let root = validate_repo_root_for_user(&state, &user.id, &raw)?;
        let paths_val = body
            .get("paths")
            .and_then(Value::as_array)
            .ok_or_else(|| AppError::bad_request("Paths list for undo is required."))?;
        let mut restored = Vec::new();
        for entry in paths_val {
            let rel = entry
                .as_str()
                .ok_or_else(|| AppError::bad_request("Invalid path."))?;
            let full = resolve_safe_file(&root, rel)?;
            if run_git(&root, &["ls-files", "--error-unmatch", rel]).is_ok() {
                let _ = run_git(&root, &["checkout", "--", rel])?;
            } else if full.is_file() {
                std::fs::remove_file(&full)
                    .map_err(|_| AppError::internal("Failed to remove newly created file."))?;
            }
            restored.push(rel.to_owned());
        }
        Ok(Json(json!({ "restored": restored })))
    })
    .await
    .map_err(|_| AppError::internal("Failed to undo patch."))?
}

fn rollback_backups(backups: &[(PathBuf, Option<Vec<u8>>)]) {
    for (path, prev) in backups {
        match prev {
            Some(bytes) => {
                let _ = std::fs::write(path, bytes);
            }
            None => {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

fn clean_diff_path(raw: &str, strip_prefix: bool) -> String {
    let without_ts = raw.split('\t').next().unwrap_or(raw).trim();
    let unquoted = if without_ts.starts_with('"') && without_ts.ends_with('"') && without_ts.len() >= 2 {
        without_ts[1..without_ts.len() - 1]
            .replace("\\\\", "\\")
            .replace("\\\"", "\"")
    } else {
        without_ts.to_owned()
    };
    if strip_prefix {
        unquoted
            .strip_prefix("a/")
            .or_else(|| unquoted.strip_prefix("b/"))
            .unwrap_or(&unquoted)
            .to_owned()
    } else {
        unquoted
    }
}

fn validate_diff_paths(root: &Path, diff_text: &str) -> Result<(Vec<String>, Vec<String>), AppError> {
    if diff_text.trim().is_empty() || diff_text.len() > 2 * 1024 * 1024 {
        return Err(AppError::bad_request("Unified diff is empty or too large."));
    }
    let mut paths = Vec::new();
    let mut created = Vec::new();
    let mut prev_dev_null = false;
    for line in diff_text.lines() {
        if line.starts_with("new file mode 120000")
            || line.starts_with("new mode 120000")
            || line.starts_with("old mode 120000")
            || (line.starts_with("index ") && line.split_whitespace().last() == Some("120000"))
        {
            return Err(AppError::bad_request("Symlink creation in unified diff is rejected."));
        }
        if let Some(rest) = line
            .strip_prefix("rename from ")
            .or_else(|| line.strip_prefix("rename to "))
            .or_else(|| line.strip_prefix("copy from "))
            .or_else(|| line.strip_prefix("copy to "))
        {
            prev_dev_null = false;
            let rel = clean_diff_path(rest, false);
            let _ = resolve_safe_file(root, &rel)?;
            if !paths.iter().any(|p| p == &rel) {
                paths.push(rel);
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("--- ") {
            let trimmed = rest.split('\t').next().unwrap_or(rest).trim();
            prev_dev_null = trimmed == "/dev/null";
            if prev_dev_null {
                continue;
            }
            let rel = clean_diff_path(rest, true);
            let _ = resolve_safe_file(root, &rel)?;
            if !paths.iter().any(|p| p == &rel) {
                paths.push(rel);
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("+++ ") {
            let trimmed = rest.split('\t').next().unwrap_or(rest).trim();
            if trimmed == "/dev/null" {
                prev_dev_null = false;
                continue;
            }
            let rel = clean_diff_path(rest, true);
            let _ = resolve_safe_file(root, &rel)?;
            if prev_dev_null && !created.iter().any(|p| p == &rel) {
                created.push(rel.clone());
            }
            if !paths.iter().any(|p| p == &rel) {
                paths.push(rel);
            }
            prev_dev_null = false;
        }
    }
    if paths.is_empty() {
        return Err(AppError::bad_request(
            "Unified diff does not contain any valid target files.",
        ));
    }
    Ok((paths, created))
}

struct WorktreeGuard {
    root: PathBuf,
    wt_path: PathBuf,
}
impl Drop for WorktreeGuard {
    fn drop(&mut self) {
        let wt_str = self.wt_path.to_string_lossy().to_string();
        let _ = run_git(&self.root, &["worktree", "remove", "--force", &wt_str]);
        let _ = std::fs::remove_dir_all(&self.wt_path);
    }
}

fn shell_quote(value: &str) -> String {
    if !value.is_empty()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_.-".contains(&b))
    {
        value.to_owned()
    } else {
        format!("'{}'", value.replace('\'', "'\\''"))
    }
}

pub(crate) fn format_undo_command(modified: &[String], created: &[String]) -> String {
    let mut parts = Vec::new();
    if !modified.is_empty() {
        let quoted: Vec<String> = modified.iter().map(|p| shell_quote(p)).collect();
        parts.push(format!("git checkout -- {}", quoted.join(" ")));
    }
    if !created.is_empty() {
        let quoted: Vec<String> = created.iter().map(|p| shell_quote(p)).collect();
        parts.push(format!("rm -f -- {}", quoted.join(" ")));
    }
    parts.join(" && ")
}

fn run_git_with_stdin(repo: &Path, args: &[&str], stdin_bytes: &[u8]) -> Result<String, AppError> {
    use std::io::Write;
    use std::process::Stdio;
    let mut child = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| AppError::internal("Failed to run git command."))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(stdin_bytes);
    }
    let output = child
        .wait_with_output()
        .map_err(|_| AppError::internal("Failed to read git output."))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::bad_request(format!(
            "git apply failed: {}",
            stderr.trim()
        )));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

pub async fn worktree_check(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let raw = body
        .get("repoPath")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let diff_text = body
        .get("diffText")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let expected_head = body
        .get("expectedHead")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let test_cmd = body
        .get("testCommand")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    if !test_cmd.is_empty() {
        let policy = super::policies::load_policy(&state, &user.id)?;
        let allowed = policy["allowedTestCommands"]
            .as_array()
            .is_some_and(|arr| arr.iter().filter_map(Value::as_str).any(|c| c == test_cmd));
        if !allowed {
            return Err(AppError::forbidden(
                "Test command is not registered under Settings → Policies.",
            ));
        }
    }

    let diff_for_validate = diff_text.clone();
    let policy_state = state.clone();
    let policy_uid = user.id.clone();
    let (root, head, touched, wt_path) = tokio::task::spawn_blocking(move || {
        let root = validate_repo_root_for_user(&policy_state, &policy_uid, &raw)?;
        let head = run_git(&root, &["rev-parse", "HEAD"])?;
        if !expected_head.is_empty() && expected_head != head {
            return Err(AppError::new(
                axum::http::StatusCode::CONFLICT,
                format!("Stale patch: current HEAD is {head}, expected {expected_head}."),
            ));
        }
        let (touched, _) = validate_diff_paths(&root, &diff_for_validate)?;
        let wt_path = std::env::temp_dir().join(format!("multiplexity-wt-{}", uuid::Uuid::new_v4()));
        let wt_str = wt_path.to_string_lossy().to_string();
        run_git(&root, &["worktree", "add", "--detach", &wt_str, "HEAD"])?;
        Ok((root, head, touched, wt_path))
    })
    .await
    .map_err(|_| AppError::internal("Failed to prepare worktree."))??;

    let _guard = WorktreeGuard {
        root: root.clone(),
        wt_path: wt_path.clone(),
    };

    let wt_check_path = wt_path.clone();
    let diff_for_check = diff_text.clone();
    let check_res = tokio::task::spawn_blocking(move || {
        run_git_with_stdin(&wt_check_path, &["apply", "--check", "-"], diff_for_check.as_bytes())
    })
    .await
    .map_err(|_| AppError::internal("Worktree check worker failed."))?;

    let mut test_output = String::new();
    let mut test_ok = None;
    if check_res.is_ok() && !test_cmd.is_empty() {
        let wt_apply_path = wt_path.clone();
        let diff_for_apply = diff_text.clone();
        let apply_ok = tokio::task::spawn_blocking(move || {
            run_git_with_stdin(&wt_apply_path, &["apply", "-"], diff_for_apply.as_bytes())
        })
        .await
        .map_err(|_| AppError::internal("Worktree apply worker failed."))?;
        if apply_ok.is_ok() {
            let parts: Vec<&str> = test_cmd.split_whitespace().collect();
            if let Some((bin, args)) = parts.split_first() {
                let mut cmd = tokio::process::Command::new(bin);
                cmd.args(args).current_dir(&wt_path).kill_on_drop(true);
                match tokio::time::timeout(std::time::Duration::from_secs(60), cmd.output()).await {
                    Ok(Ok(out)) => {
                        test_ok = Some(out.status.success());
                        let combined = format!(
                            "{}\n{}",
                            String::from_utf8_lossy(&out.stdout),
                            String::from_utf8_lossy(&out.stderr)
                        );
                        test_output = combined.chars().take(8000).collect();
                    }
                    Ok(Err(err)) => {
                        test_ok = Some(false);
                        test_output = format!("Failed to execute test command: {err}");
                    }
                    Err(_) => {
                        test_ok = Some(false);
                        test_output = "Test command timed out after 60s and was terminated.".into();
                    }
                }
            }
        }
    }

    match check_res {
        Ok(_) => Ok(Json(json!({
            "applicable": true,
            "head": head,
            "touchedFiles": touched,
            "testPassed": test_ok,
            "testOutput": test_output,
        }))),
        Err(err) => Ok(Json(json!({
            "applicable": false,
            "head": head,
            "touchedFiles": touched,
            "error": err.message,
        }))),
    }
}

pub async fn apply_diff(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let raw = body
        .get("repoPath")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let diff_text = body
        .get("diffText")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let expected_head = body
        .get("expectedHead")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    tokio::task::spawn_blocking(move || {
        let root = validate_repo_root_for_user(&state, &user.id, &raw)?;
        let head = run_git(&root, &["rev-parse", "HEAD"])?;
        if !expected_head.is_empty() && expected_head != head {
            return Err(AppError::new(
                axum::http::StatusCode::CONFLICT,
                format!("Stale patch: current HEAD is {head}, expected {expected_head}."),
            ));
        }
        let (touched, created) = validate_diff_paths(&root, &diff_text)?;
        run_git_with_stdin(&root, &["apply", "--check", "-"], diff_text.as_bytes())?;
        run_git_with_stdin(&root, &["apply", "-"], diff_text.as_bytes())?;
        let actual_diff = run_git(&root, &["diff", "--"])?;
        let modified: Vec<String> = touched
            .iter()
            .filter(|p| !created.contains(p))
            .cloned()
            .collect();
        let undo_cmd = format_undo_command(&modified, &created);
        Ok(Json(json!({
            "repoPath": root.to_string_lossy(),
            "head": head,
            "appliedFiles": touched,
            "actualDiff": actual_diff,
            "undoCommand": undo_cmd,
        })))
    })
    .await
    .map_err(|_| AppError::internal("Failed to apply unified diff."))?
}
