use super::worktree;
use crate::{
    AppError, AppState,
    ai::{self, provider, settings},
    notifications::types::BoardRunOutcome,
};
use serde_json::{Value, json};
use std::{path::PathBuf, time::Duration};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const MAX_CONCURRENT_BOARD_RUNS: usize = 4;
const RUN_TIMEOUT_SECS: u64 = 180;

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn resolve_role_connection(
    state: &AppState,
    user_id: &str,
    role: &Value,
) -> Result<settings::Connection, AppError> {
    let profile_id = text(role, "provider_profile_id");
    if !profile_id.is_empty()
        && let Some(conn) = settings::connection_from_profile(state, user_id, profile_id)?
    {
        return Ok(conn);
    }
    let provider_id = text(role, "provider");
    settings::connection(state, user_id, provider_id)
}

fn build_handoff_prompt(
    state: &AppState,
    user_id: &str,
    card: &Value,
    stage: &Value,
    role: &Value,
    instruction_override: &str,
) -> Result<String, AppError> {
    let prev_run = state.db.one(
        "SELECT provider, model, output_markdown FROM board_card_runs
         WHERE card_id=? AND status IN ('completed','waiting_approval')
         ORDER BY started_at DESC LIMIT 1",
        &[json!(text(card, "id"))],
    )?;
    let prev_block = prev_run
        .map(|row| {
            let out: String = text(&row, "output_markdown").chars().take(6000).collect();
            format!(
                "Previous Role Output ({}/{}):\n{}\n",
                text(&row, "provider"),
                text(&row, "model"),
                out
            )
        })
        .unwrap_or_default();

    let case_id = text(card, "linked_case_id");
    let case_block = if case_id.is_empty() {
        String::new()
    } else {
        let items = state.db.query(
            "SELECT source_type, content FROM evidence_items WHERE case_id=? AND user_id=? ORDER BY created_at DESC LIMIT 5",
            &[json!(case_id), json!(user_id)],
        )?;
        if items.is_empty() {
            String::new()
        } else {
            let joined = items
                .iter()
                .map(|i| {
                    let body: String = text(i, "content").chars().take(1200).collect();
                    format!("[{}] {}", text(i, "source_type"), body)
                })
                .collect::<Vec<_>>()
                .join("\n");
            format!("Linked Evidence Case ({case_id}):\n{joined}\n")
        }
    };

    let template = text(stage, "handoff_prompt_template").trim();
    let extra = if !instruction_override.trim().is_empty() {
        instruction_override.trim()
    } else {
        template
    };

    Ok(format!(
        "Task [{}] — {}\nStage: {} | Role: {}\n\nDescription:\n{}\n\n{}{}{}",
        text(card, "issue_key"),
        text(card, "title"),
        text(stage, "name"),
        text(role, "name"),
        text(card, "description"),
        prev_block,
        case_block,
        if extra.is_empty() {
            String::new()
        } else {
            format!("\nStage Instructions:\n{extra}\n")
        }
    ))
}

fn load_role_skills(state: &AppState, user_id: &str, role: &Value) -> String {
    let ids: Vec<String> =
        serde_json::from_str(text(role, "skill_ids_json")).unwrap_or_default();
    let mut parts = Vec::new();
    let sys = text(role, "system_prompt").trim();
    if !sys.is_empty() {
        parts.push(sys.to_owned());
    }
    for skill_id in ids.iter().take(4) {
        if let Ok(detail) = crate::library::skills::read_skill_text(state, user_id, skill_id) {
            let trimmed: String = detail.chars().take(3000).collect();
            if !trimmed.trim().is_empty() {
                parts.push(format!("[Skill: {skill_id}]\n{trimmed}"));
            }
        }
    }
    parts.join("\n\n")
}

/// Start an asynchronous role run for a board card.
pub(crate) async fn start_card_run(
    state: &AppState,
    user_id: &str,
    card_id: &str,
    instruction_override: &str,
) -> Result<Value, AppError> {
    let card = state
        .db
        .one(
            "SELECT c.*, b.user_id AS board_user_id, b.repo_path, b.base_branch
             FROM board_cards c
             JOIN boards b ON b.id = c.board_id
             WHERE c.id=? AND b.user_id=?",
            &[json!(card_id), json!(user_id)],
        )?
        .ok_or_else(|| AppError::not_found("Board card not found."))?;
    let stage = state
        .db
        .one(
            "SELECT * FROM board_stages WHERE id=?",
            &[json!(text(&card, "stage_id"))],
        )?
        .ok_or_else(|| AppError::not_found("Board stage not found."))?;
    let role_id = text(&stage, "role_id");
    if role_id.is_empty() {
        return Err(AppError::bad_request(
            "Assign a Role to this column before running.",
        ));
    }
    let role = state
        .db
        .one(
            "SELECT * FROM board_roles WHERE id=? AND user_id=?",
            &[json!(role_id), json!(user_id)],
        )?
        .ok_or_else(|| AppError::not_found("Assigned role not found."))?;

    if ai::count_scope_prefix(state, &format!("board:{user_id}:")) >= MAX_CONCURRENT_BOARD_RUNS {
        return Err(AppError::new(
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            "Too many concurrent board runs active.",
        ));
    }

    let connection = resolve_role_connection(state, user_id, &role)?;
    let model = if !text(&role, "model_override").is_empty() {
        text(&role, "model_override").to_owned()
    } else {
        connection.model.clone()
    };
    connection.check_enabled(&model)?;
    settings::reject_cli_allow_all(&connection.provider, text(&role, "permission")).map_err(|err| {
        AppError::forbidden(format!("Role \"{}\": {}", text(&role, "name"), err.message))
    })?;

    let mut worktree_override: Option<PathBuf> = None;
    let repo_path = text(&card, "repo_path").to_owned();
    if text(&role, "execution_mode") == "cli_worktree" && !repo_path.is_empty() {
        let board_id = text(&card, "board_id").to_owned();
        let card_id_owned = card_id.to_owned();
        let base_branch = text(&card, "base_branch").to_owned();
        let issue_key = text(&card, "issue_key").to_owned();
        let state_wt = state.clone();
        let (branch, wt_path) = tokio::task::spawn_blocking(move || {
            worktree::ensure_card_worktree(
                &state_wt,
                &board_id,
                &card_id_owned,
                &repo_path,
                &base_branch,
                &issue_key,
            )
        })
        .await
        .map_err(|_| AppError::internal("Worktree preparation failed."))??;
        let wt_str = wt_path.to_string_lossy().to_string();
        state.db.execute(
            "UPDATE board_cards SET branch_name=?, worktree_path=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
            &[json!(branch), json!(wt_str), json!(card_id)],
        )?;
        worktree_override = Some(wt_path);
    }

    let prompt = build_handoff_prompt(state, user_id, &card, &stage, &role, instruction_override)?;
    let role_system_prompt = load_role_skills(state, user_id, &role);
    let run_id = Uuid::new_v4().to_string();
    let scope = format!("board:{user_id}:{run_id}");
    let operation = ai::Operation::begin(state, &scope)?;
    let cancel = operation.cancel.clone();

    state.db.execute(
        "INSERT INTO board_card_runs(id,card_id,stage_id,role_id,provider,model,status,prompt_snapshot)
         VALUES(?,?,?,?,?,?,'running',?)",
        &[
            json!(run_id),
            json!(card_id),
            json!(text(&stage, "id")),
            json!(role_id),
            json!(connection.provider),
            json!(model),
            json!(prompt),
        ],
    )?;

    let response_provider = connection.provider.clone();
    let response_model = model.clone();
    let body = json!({
        "provider": response_provider,
        "model": response_model,
        "effort": text(&role, "effort"),
        "permission": text(&role, "permission"),
    });
    let requires_approval = stage["requires_approval"].as_i64().unwrap_or(1) != 0;
    let state_bg = state.clone();
    let user_owned = user_id.to_owned();
    let run_id_bg = run_id.clone();
    let card_id_bg = card_id.to_owned();

    tokio::spawn(async move {
        let _operation = operation;
        let messages = vec![json!({"role": "user", "content": prompt})];
        let exec_fut = provider::complete_with_connection(
            &state_bg,
            &user_owned,
            connection,
            &body,
            messages,
            "",
            Some(&role_system_prompt),
            worktree_override.as_deref(),
            &cancel,
            None,
        );
        let outcome = tokio::time::timeout(Duration::from_secs(RUN_TIMEOUT_SECS), exec_fut).await;
        let diff_patch = if let Some(wt) = worktree_override {
            tokio::task::spawn_blocking(move || worktree::capture_worktree_diff(&wt))
                .await
                .unwrap_or_default()
        } else {
            String::new()
        };

        record_outcome(
            &state_bg,
            RunRef { user_id: &user_owned, card_id: &card_id_bg, run_id: &run_id_bg },
            outcome,
            requires_approval,
            &cancel,
            &diff_patch,
        );
    });

    Ok(json!({
        "runId": run_id,
        "status": "running",
        "provider": response_provider,
        "model": response_model,
    }))
}

pub(super) struct RunRef<'a> {
    pub user_id: &'a str,
    pub card_id: &'a str,
    pub run_id: &'a str,
}

/// Saves the final run status, then notifies it. A cancelled run is not notified.
pub(super) fn record_outcome(
    state: &AppState,
    run: RunRef<'_>,
    outcome: Result<Result<String, AppError>, tokio::time::error::Elapsed>,
    requires_approval: bool,
    cancel: &CancellationToken,
    diff_patch: &str,
) {
    let RunRef { user_id, card_id, run_id } = run;
    let notify = match outcome {
        Ok(Ok(output)) => {
            let (status, notice) = if requires_approval {
                ("waiting_approval", BoardRunOutcome::WaitingApproval)
            } else {
                ("completed", BoardRunOutcome::Completed)
            };
            let _ = state.db.execute(
                "UPDATE board_card_runs
                 SET status=?, output_markdown=?, diff_patch=?, completed_at=CURRENT_TIMESTAMP
                 WHERE id=?",
                &[json!(status), json!(output), json!(diff_patch), json!(run_id)],
            );
            Some(notice)
        }
        Ok(Err(err)) => {
            let cancelled = cancel.is_cancelled();
            let status = if cancelled { "cancelled" } else { "failed" };
            let _ = state.db.execute(
                "UPDATE board_card_runs
                 SET status=?, diff_patch=?, error_message=?, completed_at=CURRENT_TIMESTAMP
                 WHERE id=?",
                &[json!(status), json!(diff_patch), json!(err.message), json!(run_id)],
            );
            (!cancelled).then_some(BoardRunOutcome::Failed)
        }
        Err(_) => {
            cancel.cancel();
            let _ = state.db.execute(
                "UPDATE board_card_runs
                 SET status='failed', diff_patch=?, error_message='Role run timed out.', completed_at=CURRENT_TIMESTAMP
                 WHERE id=?",
                &[json!(diff_patch), json!(run_id)],
            );
            Some(BoardRunOutcome::Failed)
        }
    };
    if let Some(notice) = notify {
        crate::notifications::sources::publish_board_run(state, user_id, card_id, run_id, notice);
    }
}
