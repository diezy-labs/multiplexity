use super::{
    process::{self, Observer, emit},
    settings::{Connection, text},
};
use crate::{AppError, AppState};
use base64::Engine;
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

struct TemporaryFiles(Vec<PathBuf>);
impl Drop for TemporaryFiles {
    fn drop(&mut self) {
        for path in &self.0 {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "Keep provider execution parameters explicit during contract migration"
)]
pub async fn complete(
    state: &AppState,
    user: &str,
    connection: &Connection,
    executable: &Path,
    model: &str,
    effort: &str,
    permission: &str,
    prompt: &str,
    images: &[&Value],
    cancel: &CancellationToken,
    observer: Option<Observer>,
) -> Result<String, AppError> {
    let cwd = crate::core::workspace_root(state, user)?;
    complete_in_dir(
        &cwd,
        connection,
        executable,
        model,
        effort,
        permission,
        prompt,
        images,
        cancel,
        observer,
    )
    .await
}

const KIRO_READ_TOOLS: [&str; 3] = ["fs_read", "grep", "glob"];

// Read-only and ask modes keep read tools; only allow-all may write.
fn kiro_tools(allow: bool) -> Vec<&'static str> {
    if allow {
        vec!["@builtin"]
    } else {
        KIRO_READ_TOOLS.to_vec()
    }
}

fn kiro_trust_flag(allow: bool) -> String {
    if allow {
        "--trust-all-tools".to_owned()
    } else {
        format!("--trust-tools={}", KIRO_READ_TOOLS.join(","))
    }
}

fn kiro_prompt(allow: bool) -> String {
    let base = "Read AGENTS.md, rules.md, steering.md and applicable skills. Never claim an action without execution evidence.";
    if allow {
        format!("{base} Save deliverables under artifacts/.")
    } else {
        format!(
            "{base} This session is read-only: you cannot write or run commands. Available tools: {}.",
            KIRO_READ_TOOLS.join(", ")
        )
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "Allow isolated git worktree execution without rewriting existing CLI contract"
)]
pub(crate) async fn complete_in_dir(
    cwd: &Path,
    connection: &Connection,
    executable: &Path,
    model: &str,
    effort: &str,
    permission: &str,
    prompt: &str,
    images: &[&Value],
    cancel: &CancellationToken,
    observer: Option<Observer>,
) -> Result<String, AppError> {
    let cwd = cwd.to_path_buf();
    let provider = connection.provider.as_str();
    let allow = permission == "allow-all";
    let mut temporary = TemporaryFiles(Vec::new());
    let mut args: Vec<String>;
    match provider {
        "codex" => {
            args = [
                "exec",
                "--skip-git-repo-check",
                "--ephemeral",
                "--ignore-user-config",
                "--ignore-rules",
                "--json",
            ]
            .map(str::to_owned)
            .to_vec();
            if allow {
                args.push("--dangerously-bypass-approvals-and-sandbox".into());
            } else {
                args.extend(
                    [
                        "-s",
                        "read-only",
                        "-c",
                        "approval_policy=\"never\"",
                        "-c",
                        "features.apply_patch_tool=false",
                        "-c",
                        "web_search=\"disabled\"",
                    ]
                    .map(str::to_owned),
                );
            }
            for image in images {
                let extension = match text(image, "mediaType") {
                    "image/png" => "png",
                    "image/jpeg" => "jpg",
                    _ => "webp",
                };
                let file = std::env::temp_dir().join(format!(
                    "multiplexity-image-{}.{extension}",
                    uuid::Uuid::new_v4()
                ));
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(text(image, "content"))
                    .map_err(|_| AppError::bad_request("Invalid image attachment."))?;
                tokio::fs::write(&file, bytes)
                    .await
                    .map_err(|_| AppError::internal("Failed to write image attachment."))?;
                temporary.0.push(file.clone());
                args.extend(["--image".to_owned(), file.to_string_lossy().into_owned()]);
            }
            if effort != "default" {
                args.extend([
                    "-c".to_owned(),
                    format!("model_reasoning_effort=\"{effort}\""),
                ]);
            }
        }
        "kiro" => {
            let directory = cwd.join(".kiro/agents");
            tokio::fs::create_dir_all(&directory)
                .await
                .map_err(|_| AppError::internal("CLI workspace is unavailable."))?;
            let name = format!("multiplexity-{}", uuid::Uuid::new_v4());
            let file = directory.join(format!("{name}.json"));
            let policy = json!({"name":name,"description":"Multiplexity shared workspace","tools":kiro_tools(allow),"resources":[],"mcpServers":{},"includeMcpJson":false,"includePowers":false,"hooks":{},"permissions":{"rules":[]},"prompt":kiro_prompt(allow)});
            tokio::fs::write(&file, policy.to_string())
                .await
                .map_err(|_| AppError::internal("Failed to write CLI policy."))?;
            temporary.0.push(file);
            args = [
                "chat",
                "--v3",
                "--no-interactive",
                "--agent",
                &name,
                "--output-format",
                "text",
            ]
            .map(str::to_owned)
            .to_vec();
            args.push(kiro_trust_flag(allow));
            if effort != "default" {
                args.extend(["--effort".to_owned(), effort.to_owned()]);
            }
        }
        "antigravity" => {
            let help = process::run(
                executable,
                &["--help".into()],
                &cwd,
                "",
                None,
                cancel,
                None,
                "",
                Duration::from_secs(15),
                true,
            )
            .await?;
            if !help.contains("--settings") {
                return Err(AppError::bad_request(
                    "Antigravity version does not support --settings. Update the CLI.",
                ));
            }
            let directory = cwd.join(".runtime");
            tokio::fs::create_dir_all(&directory)
                .await
                .map_err(|_| AppError::internal("CLI workspace is unavailable."))?;
            let file = directory.join(format!("agy-policy-{}.json", uuid::Uuid::new_v4()));
            let mut policy = json!({"toolPermission":if allow {"always-proceed"} else {"strict"}});
            if !connection.key.is_empty() {
                policy["modelProvider"] = json!("gemini");
            }
            tokio::fs::write(&file, policy.to_string())
                .await
                .map_err(|_| AppError::internal("Failed to write CLI policy."))?;
            temporary.0.push(file.clone());
            args = [
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--disable-slash-commands",
            ]
            .map(str::to_owned)
            .to_vec();
            if allow {
                args.push("--dangerously-skip-permissions".into());
            } else {
                args.extend(["--mode", "plan", "--sandbox"].map(str::to_owned));
            }
            args.extend(["--settings".to_owned(), file.to_string_lossy().into_owned()]);
            if effort != "default" {
                args.extend(["--effort".to_owned(), effort.to_owned()]);
            }
        }
        _ => return Err(AppError::bad_request("Invalid CLI provider.")),
    }
    if !model.is_empty() {
        args.extend(["--model".to_owned(), model.to_owned()]);
    }
    let input = if provider == "antigravity" {
        format!("{}\n", json!({"event":"user","message":{"content":prompt}}))
    } else {
        prompt.to_owned()
    };
    let credential = if connection.key.is_empty() || provider == "codex" {
        None
    } else {
        Some((
            if provider == "kiro" {
                "KIRO_API_KEY"
            } else {
                "GEMINI_API_KEY"
            },
            connection.key.as_str(),
        ))
    };
    emit(
        &observer,
        json!({"type":"status","stage":if provider=="kiro" {"buffered"} else {"thinking"}}),
    )
    .await;
    let output = process::run(
        executable,
        &args,
        &cwd,
        &input,
        credential,
        cancel,
        observer,
        provider,
        Duration::from_secs(120),
        false,
    )
    .await?;
    match provider {
        "codex" => {
            let messages: Vec<String> = output
                .lines()
                .filter_map(|line| serde_json::from_str::<Value>(line).ok())
                .filter(|v| {
                    text(v, "type") == "item.completed"
                        && text(&v["item"], "type") == "agent_message"
                })
                .map(|v| text(&v["item"], "text").to_owned())
                .collect();
            if messages.is_empty() {
                return Err(AppError::bad_request(
                    "Codex did not return a text response. Check CLI login and version.",
                ));
            }
            Ok(messages.join("\n\n"))
        }
        "antigravity" => {
            let answer = output
                .lines()
                .filter_map(|line| serde_json::from_str::<Value>(line).ok())
                .filter(|v| {
                    text(v, "event") == "result" && text(&v["result"], "status") == "SUCCESS"
                })
                .map(|v| text(&v["result"], "response").to_owned())
                .next_back()
                .unwrap_or_default();
            if answer.is_empty() {
                return Err(AppError::bad_request(
                    "Antigravity returned no output. Check CLI login and policy.",
                ));
            }
            Ok(answer)
        }
        _ => {
            let expression = regex::Regex::new("\u{1b}\\[[0-9;]*m")
                .map_err(|_| AppError::internal("Output sanitizer failed."))?;
            let answer = expression.replace_all(&output, "").trim().to_owned();
            if answer.is_empty() {
                return Err(AppError::bad_request("CLI did not return a text response."));
            }
            Ok(answer)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allow_all_enables_builtin_tools_and_artifacts_prompt() {
        assert_eq!(kiro_tools(true), vec!["@builtin"]);
        assert_eq!(kiro_trust_flag(true), "--trust-all-tools");
        assert!(kiro_prompt(true).contains("artifacts/"));
    }

    #[test]
    fn read_only_and_ask_get_read_tools_without_write_guidance() {
        for permission in ["read-only", "ask"] {
            let allow = permission == "allow-all";
            assert_eq!(kiro_tools(allow), vec!["fs_read", "grep", "glob"]);
            assert_eq!(kiro_trust_flag(allow), "--trust-tools=fs_read,grep,glob");
            let prompt = kiro_prompt(allow);
            assert!(!prompt.contains("artifacts/"));
            assert!(prompt.contains("read-only") && prompt.contains("fs_read"));
        }
    }
}
