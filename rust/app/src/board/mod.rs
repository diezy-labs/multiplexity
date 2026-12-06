pub mod runner;
#[cfg(test)]
mod tests;
pub mod worktree;

use crate::{
    ApiResult, AppError, AppState, User,
    ai::{self, settings},
    pilot::git_apply::validate_repo_root_for_user,
};
use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    routing::{delete, get, patch, post, put},
};
use serde_json::{Value, json};
use uuid::Uuid;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/ai/profiles", get(list_profiles).post(save_profile))
        .route("/api/ai/profiles/{id}", delete(delete_profile))
        .route("/api/board-roles", get(list_roles).post(create_role))
        .route(
            "/api/board-roles/{id}",
            patch(update_role).delete(delete_role),
        )
        .route("/api/boards", get(list_boards).post(create_board))
        .route(
            "/api/boards/{id}",
            get(get_board).patch(update_board).delete(delete_board),
        )
        .route("/api/boards/{id}/stages", put(replace_stages))
        .route("/api/boards/{id}/cards", get(list_cards).post(create_card))
        .route(
            "/api/board-cards/{id}",
            patch(update_card).delete(delete_card),
        )
        .route("/api/board-cards/{id}/transition", post(transition_card))
        .route("/api/board-cards/{id}/run", post(run_card))
        .route("/api/board-runs/{run_id}/approve", post(approve_run))
        .route("/api/board-runs/{run_id}/cancel", post(cancel_run))
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn sanitize_profile(row: &Value) -> Value {
    let key_enc = text(row, "api_key_encrypted");
    json!({
        "id": row["id"],
        "label": row["label"],
        "provider": row["provider"],
        "model": row["model"],
        "cliPath": row["cli_path"],
        "endpoint": row["endpoint"],
        "hasKey": !key_enc.is_empty(),
        "updatedAt": row["updated_at"],
    })
}

async fn list_profiles(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
) -> ApiResult {
    let rows = state.db.query(
        "SELECT * FROM ai_provider_profiles WHERE user_id=? ORDER BY updated_at DESC, label",
        &[json!(user.id)],
    )?;
    let profiles: Vec<Value> = rows.iter().map(sanitize_profile).collect();
    Ok(Json(json!({ "profiles": profiles })))
}

async fn save_profile(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let label = text(&body, "label").trim();
    let provider = text(&body, "provider").trim();
    let model = text(&body, "model").trim();
    if label.is_empty() || label.chars().count() > 64 {
        return Err(AppError::bad_request("Profile label is required (max 64 chars)."));
    }
    if !settings::PROVIDERS.contains(&provider) || !settings::valid_model(model) {
        return Err(AppError::bad_request("Invalid AI provider or model."));
    }
    let endpoint = text(&body, "endpoint").trim();
    if !endpoint.is_empty() {
        settings::validate_endpoint(endpoint)?;
    }
    let resolved_endpoint =
        if !matches!(provider, "gemini" | "ollama" | "custom") || endpoint.is_empty() {
            settings::default_endpoint(provider).to_owned()
        } else {
            endpoint.trim_end_matches('/').to_owned()
        };
    let cli_path = text(&body, "cliPath").trim().to_owned();
    let api_key = text(&body, "apiKey").trim();
    if provider == "codex" && !api_key.is_empty() {
        return Err(AppError::bad_request("Use official Codex CLI login."));
    }
    if !api_key.is_empty() && api_key.len() < 10 {
        return Err(AppError::bad_request("API key is too short."));
    }
    if provider == "custom" && resolved_endpoint.is_empty() {
        return Err(AppError::bad_request("API endpoint is required."));
    }
    let id = text(&body, "id").trim();
    let profile_id = if id.is_empty() {
        Uuid::new_v4().to_string()
    } else {
        id.to_owned()
    };

    let existing = state.db.one(
        "SELECT * FROM ai_provider_profiles WHERE id=? AND user_id=?",
        &[json!(profile_id), json!(user.id)],
    )?;
    let (cipher, iv, tag) = if !api_key.is_empty() {
        let enc = state.db.encrypt(api_key)?;
        (enc.ciphertext, enc.iv, enc.auth_tag)
    } else if body["clearKey"] == true {
        (String::new(), String::new(), String::new())
    } else if let Some(prev) = existing.as_ref() {
        (
            text(prev, "api_key_encrypted").to_owned(),
            text(prev, "api_key_iv").to_owned(),
            text(prev, "api_key_auth_tag").to_owned(),
        )
    } else {
        (String::new(), String::new(), String::new())
    };

    state.db.execute(
        "INSERT INTO ai_provider_profiles(id,user_id,label,provider,model,api_key_encrypted,api_key_iv,api_key_auth_tag,cli_path,endpoint,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)
         ON CONFLICT(id) DO UPDATE SET
           label=excluded.label,
           provider=excluded.provider,
           model=excluded.model,
           api_key_encrypted=excluded.api_key_encrypted,
           api_key_iv=excluded.api_key_iv,
           api_key_auth_tag=excluded.api_key_auth_tag,
           cli_path=excluded.cli_path,
           endpoint=excluded.endpoint,
           updated_at=CURRENT_TIMESTAMP
         WHERE ai_provider_profiles.user_id=excluded.user_id",
        &[
            json!(profile_id),
            json!(user.id),
            json!(label),
            json!(provider),
            json!(model),
            json!(cipher),
            json!(iv),
            json!(tag),
            json!(cli_path),
            json!(resolved_endpoint),
        ],
    )?;

    let saved = state
        .db
        .one(
            "SELECT * FROM ai_provider_profiles WHERE id=? AND user_id=?",
            &[json!(profile_id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Profile not found."))?;
    Ok(Json(json!({ "profile": sanitize_profile(&saved) })))
}

async fn delete_profile(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
) -> ApiResult {
    let deleted = state.db.execute(
        "DELETE FROM ai_provider_profiles WHERE id=? AND user_id=?",
        &[json!(id), json!(user.id)],
    )?;
    if deleted == 0 {
        return Err(AppError::not_found("Profile not found."));
    }
    Ok(Json(json!({ "deleted": true })))
}

pub(crate) fn ensure_default_roles(state: &AppState, user_id: &str) -> Result<(), AppError> {
    let existing = state.db.query(
        "SELECT id FROM board_roles WHERE user_id=? LIMIT 1",
        &[json!(user_id)],
    )?;
    if !existing.is_empty() {
        return Ok(());
    }
    let defaults = [
        (
            "Architect",
            "Break down requirements into clear vertical slices, acceptance criteria, and edge cases.",
            "Act as a Senior Software Architect. Produce concise technical specs, constraints, and acceptance criteria.",
            json!(["debugger"]),
            "claude",
            "read-only",
            "api_analyze",
        ),
        (
            "Implementer",
            "Execute code changes in an isolated git worktree with tests.",
            "Act as a Senior Full-Stack Engineer. Implement minimal, clean, well-tested changes inside the assigned git worktree.",
            json!([]),
            "codex",
            "ask",
            "cli_worktree",
        ),
        (
            "Code Reviewer",
            "Audit diffs for security boundaries, correctness, and maintainability.",
            "Act as a Principal Code Reviewer. Audit the diff for security, edge cases, and missing tests.",
            json!(["debugger", "explain"]),
            "openai",
            "read-only",
            "api_analyze",
        ),
        (
            "SRE Verifier",
            "Verify deployment readiness, rollback plan, and operational health.",
            "Act as a Senior Linux & SRE Engineer. Verify operational readiness, rollback steps, and telemetry.",
            json!(["linux-admin", "diagnose"]),
            "gemini",
            "read-only",
            "api_analyze",
        ),
    ];
    for (name, desc, prompt, skills, provider, perm, mode) in defaults {
        state.db.execute(
            "INSERT INTO board_roles(id,user_id,name,description,system_prompt,skill_ids_json,provider,permission,execution_mode)
             VALUES(?,?,?,?,?,?,?,?,?)",
            &[
                json!(Uuid::new_v4().to_string()),
                json!(user_id),
                json!(name),
                json!(desc),
                json!(prompt),
                json!(skills.to_string()),
                json!(provider),
                json!(perm),
                json!(mode),
            ],
        )?;
    }
    Ok(())
}

fn format_role(row: &Value) -> Value {
    let skills: Value =
        serde_json::from_str(text(row, "skill_ids_json")).unwrap_or_else(|_| json!([]));
    let mcp: Value =
        serde_json::from_str(text(row, "allowed_mcp_json")).unwrap_or_else(|_| json!([]));
    json!({
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "systemPrompt": row["system_prompt"],
        "skillIds": skills,
        "providerProfileId": row["provider_profile_id"],
        "provider": row["provider"],
        "modelOverride": row["model_override"],
        "effort": row["effort"],
        "permission": row["permission"],
        "executionMode": row["execution_mode"],
        "allowedMcp": mcp,
        "updatedAt": row["updated_at"],
    })
}

fn validate_role_fields(body: &Value) -> Result<(String, String, String, String, String), AppError> {
    let provider = text(body, "provider").trim();
    let provider = if provider.is_empty() { "openai" } else { provider };
    if !settings::PROVIDERS.contains(&provider) {
        return Err(AppError::bad_request("Invalid AI provider."));
    }
    let model_override = text(body, "modelOverride").trim();
    if !settings::valid_model(model_override) {
        return Err(AppError::bad_request("Invalid model override."));
    }
    let effort = text(body, "effort").trim();
    let effort = if effort.is_empty() { "default" } else { effort };
    if !matches!(effort, "default" | "low" | "medium" | "high") {
        return Err(AppError::bad_request("Invalid reasoning effort."));
    }
    let permission = text(body, "permission").trim();
    let permission = if permission.is_empty() { "ask" } else { permission };
    if !matches!(permission, "read-only" | "ask" | "allow-all") {
        return Err(AppError::bad_request("Invalid permission mode."));
    }
    settings::reject_cli_allow_all(provider, permission)?;
    let mode = text(body, "executionMode").trim();
    let mode = if mode.is_empty() { "api_analyze" } else { mode };
    if !matches!(mode, "api_analyze" | "cli_worktree") {
        return Err(AppError::bad_request("Invalid execution mode."));
    }
    Ok((
        provider.to_owned(),
        model_override.to_owned(),
        effort.to_owned(),
        permission.to_owned(),
        mode.to_owned(),
    ))
}

async fn list_roles(State(state): State<AppState>, Extension(user): Extension<User>) -> ApiResult {
    ensure_default_roles(&state, &user.id)?;
    let rows = state.db.query(
        "SELECT * FROM board_roles WHERE user_id=? ORDER BY created_at ASC, name ASC",
        &[json!(user.id)],
    )?;
    let roles: Vec<Value> = rows.iter().map(format_role).collect();
    Ok(Json(json!({ "roles": roles })))
}

async fn create_role(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let name = text(&body, "name").trim();
    if name.is_empty() || name.chars().count() > 64 {
        return Err(AppError::bad_request("Role name is required (max 64 chars)."));
    }
    let (provider, model_override, effort, permission, mode) = validate_role_fields(&body)?;
    let profile_id = body
        .get("providerProfileId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(pid) = profile_id
        && state
            .db
            .one(
                "SELECT id FROM ai_provider_profiles WHERE id=? AND user_id=?",
                &[json!(pid), json!(user.id)],
            )?
            .is_none()
    {
        return Err(AppError::bad_request("Provider profile not found."));
    }
    let skills = body.get("skillIds").cloned().unwrap_or_else(|| json!([]));
    let allowed_mcp = body.get("allowedMcp").cloned().unwrap_or_else(|| json!([]));
    let id = Uuid::new_v4().to_string();
    state.db.execute(
        "INSERT INTO board_roles(id,user_id,name,description,system_prompt,skill_ids_json,provider_profile_id,provider,model_override,effort,permission,execution_mode,allowed_mcp_json)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
        &[
            json!(id),
            json!(user.id),
            json!(name),
            json!(text(&body, "description").trim()),
            json!(text(&body, "systemPrompt").trim()),
            json!(skills.to_string()),
            profile_id.map_or(Value::Null, |p| json!(p)),
            json!(provider),
            json!(model_override),
            json!(effort),
            json!(permission),
            json!(mode),
            json!(allowed_mcp.to_string()),
        ],
    )?;
    let saved = state
        .db
        .one("SELECT * FROM board_roles WHERE id=?", &[json!(id)])?
        .ok_or_else(|| AppError::internal("Role creation failed."))?;
    Ok(Json(json!({ "role": format_role(&saved) })))
}

async fn update_role(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let prev = state
        .db
        .one(
            "SELECT * FROM board_roles WHERE id=? AND user_id=?",
            &[json!(id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Role not found."))?;
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_else(|| text(&prev, "name"))
        .trim();
    if name.is_empty() || name.chars().count() > 64 {
        return Err(AppError::bad_request("Role name is required (max 64 chars)."));
    }
    let merged = json!({
        "provider": body.get("provider").and_then(Value::as_str).unwrap_or_else(|| text(&prev, "provider")),
        "modelOverride": body.get("modelOverride").and_then(Value::as_str).unwrap_or_else(|| text(&prev, "model_override")),
        "effort": body.get("effort").and_then(Value::as_str).unwrap_or_else(|| text(&prev, "effort")),
        "permission": body.get("permission").and_then(Value::as_str).unwrap_or_else(|| text(&prev, "permission")),
        "executionMode": body.get("executionMode").and_then(Value::as_str).unwrap_or_else(|| text(&prev, "execution_mode")),
    });
    let (provider, model_override, effort, permission, mode) = validate_role_fields(&merged)?;
    let profile_id = if body.get("providerProfileId").is_some() {
        body.get("providerProfileId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    } else {
        prev.get("provider_profile_id")
            .and_then(Value::as_str)
            .map(str::to_owned)
    };
    if let Some(pid) = profile_id.as_deref()
        && state
            .db
            .one(
                "SELECT id FROM ai_provider_profiles WHERE id=? AND user_id=?",
                &[json!(pid), json!(user.id)],
            )?
            .is_none()
    {
        return Err(AppError::bad_request("Provider profile not found."));
    }
    let desc = body
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or_else(|| text(&prev, "description"))
        .trim();
    let sys = body
        .get("systemPrompt")
        .and_then(Value::as_str)
        .unwrap_or_else(|| text(&prev, "system_prompt"))
        .trim();
    let skills = body
        .get("skillIds")
        .map(Value::to_string)
        .unwrap_or_else(|| text(&prev, "skill_ids_json").to_owned());
    let mcp = body
        .get("allowedMcp")
        .map(Value::to_string)
        .unwrap_or_else(|| text(&prev, "allowed_mcp_json").to_owned());

    state.db.execute(
        "UPDATE board_roles
         SET name=?, description=?, system_prompt=?, skill_ids_json=?, provider_profile_id=?,
             provider=?, model_override=?, effort=?, permission=?, execution_mode=?, allowed_mcp_json=?,
             updated_at=CURRENT_TIMESTAMP
         WHERE id=? AND user_id=?",
        &[
            json!(name),
            json!(desc),
            json!(sys),
            json!(skills),
            profile_id.map_or(Value::Null, |p| json!(p)),
            json!(provider),
            json!(model_override),
            json!(effort),
            json!(permission),
            json!(mode),
            json!(mcp),
            json!(id),
            json!(user.id),
        ],
    )?;
    let saved = state
        .db
        .one("SELECT * FROM board_roles WHERE id=?", &[json!(id)])?
        .ok_or_else(|| AppError::not_found("Role not found."))?;
    Ok(Json(json!({ "role": format_role(&saved) })))
}

async fn delete_role(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
) -> ApiResult {
    let deleted = state.db.execute(
        "DELETE FROM board_roles WHERE id=? AND user_id=?",
        &[json!(id), json!(user.id)],
    )?;
    if deleted == 0 {
        return Err(AppError::not_found("Role not found."));
    }
    Ok(Json(json!({ "deleted": true })))
}

fn validate_optional_repo(state: &AppState, user_id: &str, raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let canonical = validate_repo_root_for_user(state, user_id, trimmed)?;
    Ok(canonical.to_string_lossy().into_owned())
}

async fn list_boards(State(state): State<AppState>, Extension(user): Extension<User>) -> ApiResult {
    let boards = state.db.query(
        "SELECT * FROM boards WHERE user_id=? ORDER BY updated_at DESC",
        &[json!(user.id)],
    )?;
    Ok(Json(json!({ "boards": boards })))
}

async fn create_board(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let name = text(&body, "name").trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(AppError::bad_request("Board name is required (max 80 chars)."));
    }
    let repo_raw = text(&body, "repoPath").to_owned();
    let repo_path = if repo_raw.trim().is_empty() {
        String::new()
    } else {
        let state_repo = state.clone();
        let uid_repo = user.id.clone();
        tokio::task::spawn_blocking(move || validate_optional_repo(&state_repo, &uid_repo, &repo_raw))
            .await
            .map_err(|_| AppError::internal("Failed to validate repository path."))??
    };
    let base_branch = text(&body, "baseBranch").trim();
    let base_branch = if base_branch.is_empty() { "main" } else { base_branch };

    ensure_default_roles(&state, &user.id)?;
    let roles = state.db.query(
        "SELECT id, name FROM board_roles WHERE user_id=? ORDER BY created_at ASC",
        &[json!(user.id)],
    )?;
    let find_role = |target: &str| -> Value {
        roles
            .iter()
            .find(|r| text(r, "name") == target)
            .map(|r| json!(text(r, "id")))
            .unwrap_or(Value::Null)
    };

    let board_id = Uuid::new_v4().to_string();
    state.db.execute(
        "INSERT INTO boards(id,user_id,name,project_id,repo_path,base_branch) VALUES(?,?,?,?,?,?)",
        &[
            json!(board_id),
            json!(user.id),
            json!(name),
            json!(text(&body, "projectId").trim()),
            json!(repo_path),
            json!(base_branch),
        ],
    )?;

    let default_stages = [
        ("Spec & Design", 0, find_role("Architect"), 0, 1),
        ("Implementation", 1, find_role("Implementer"), 0, 1),
        ("Code Review", 2, find_role("Code Reviewer"), 0, 1),
        ("Verify & Release", 3, find_role("SRE Verifier"), 0, 1),
    ];
    for (stage_name, pos, role_id, auto_trigger, requires_approval) in default_stages {
        state.db.execute(
            "INSERT INTO board_stages(id,board_id,name,position,role_id,auto_trigger,requires_approval)
             VALUES(?,?,?,?,?,?,?)",
            &[
                json!(Uuid::new_v4().to_string()),
                json!(board_id),
                json!(stage_name),
                json!(pos),
                role_id,
                json!(auto_trigger),
                json!(requires_approval),
            ],
        )?;
    }

    get_board(State(state), Extension(user), Path(board_id)).await
}

async fn get_board(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
) -> ApiResult {
    let board = state
        .db
        .one(
            "SELECT * FROM boards WHERE id=? AND user_id=?",
            &[json!(id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Board not found."))?;
    let stages = state.db.query(
        "SELECT * FROM board_stages WHERE board_id=? ORDER BY position ASC",
        &[json!(id)],
    )?;
    let cards = state.db.query(
        "SELECT * FROM board_cards WHERE board_id=? ORDER BY position ASC, created_at ASC",
        &[json!(id)],
    )?;
    let runs = state.db.query(
        "SELECT r.* FROM board_card_runs r
         JOIN board_cards c ON c.id = r.card_id
         WHERE c.board_id=?
         ORDER BY r.started_at DESC LIMIT 100",
        &[json!(id)],
    )?;
    Ok(Json(json!({
        "board": board,
        "stages": stages,
        "cards": cards,
        "runs": runs,
    })))
}

async fn update_board(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let prev = state
        .db
        .one(
            "SELECT * FROM boards WHERE id=? AND user_id=?",
            &[json!(id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Board not found."))?;
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_else(|| text(&prev, "name"))
        .trim()
        .to_owned();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(AppError::bad_request("Board name is required."));
    }
    let repo_path = if let Some(raw) = body.get("repoPath").and_then(Value::as_str) {
        let raw_owned = raw.to_owned();
        let state_repo = state.clone();
        let uid_repo = user.id.clone();
        tokio::task::spawn_blocking(move || validate_optional_repo(&state_repo, &uid_repo, &raw_owned))
            .await
            .map_err(|_| AppError::internal("Failed to validate repository path."))??
    } else {
        text(&prev, "repo_path").to_owned()
    };
    let base_branch = body
        .get("baseBranch")
        .and_then(Value::as_str)
        .unwrap_or_else(|| text(&prev, "base_branch"))
        .trim();
    state.db.execute(
        "UPDATE boards SET name=?, repo_path=?, base_branch=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?",
        &[json!(name), json!(repo_path), json!(base_branch), json!(id), json!(user.id)],
    )?;
    get_board(State(state), Extension(user), Path(id)).await
}

async fn delete_board(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
) -> ApiResult {
    let board = state
        .db
        .one(
            "SELECT repo_path FROM boards WHERE id=? AND user_id=?",
            &[json!(id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Board not found."))?;
    let repo_path = text(&board, "repo_path").to_owned();
    let cards = state.db.query(
        "SELECT worktree_path FROM board_cards WHERE board_id=? AND worktree_path!=''",
        &[json!(id)],
    )?;
    state.db.execute(
        "DELETE FROM boards WHERE id=? AND user_id=?",
        &[json!(id), json!(user.id)],
    )?;
    for card in cards {
        let wt = text(&card, "worktree_path").to_owned();
        let repo = repo_path.clone();
        let _ = tokio::task::spawn_blocking(move || worktree::remove_card_worktree(&repo, &wt)).await;
    }
    Ok(Json(json!({ "deleted": true })))
}

async fn replace_stages(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(board_id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    if state
        .db
        .one(
            "SELECT id FROM boards WHERE id=? AND user_id=?",
            &[json!(board_id), json!(user.id)],
        )?
        .is_none()
    {
        return Err(AppError::not_found("Board not found."));
    }
    let stages = body
        .get("stages")
        .and_then(Value::as_array)
        .ok_or_else(|| AppError::bad_request("Stages array is required."))?;
    if stages.is_empty() || stages.len() > 12 {
        return Err(AppError::bad_request("Between 1 and 12 stages are required."));
    }
    let mut kept_ids: Vec<String> = Vec::with_capacity(stages.len());
    for (idx, stage) in stages.iter().enumerate() {
        let sid = text(stage, "id");
        let name = text(stage, "name").trim();
        if name.is_empty() || name.chars().count() > 64 {
            return Err(AppError::bad_request("Each stage requires a valid name."));
        }
        let role_id = stage
            .get("roleId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(rid) = role_id
            && state
                .db
                .one(
                    "SELECT id FROM board_roles WHERE id=? AND user_id=?",
                    &[json!(rid), json!(user.id)],
                )?
                .is_none()
        {
            return Err(AppError::bad_request("Referenced role not found."));
        }
        let auto_trigger = i64::from(stage["autoTrigger"].as_bool().unwrap_or(false));
        let requires_approval = i64::from(stage["requiresApproval"].as_bool().unwrap_or(true));
        let prompt_tpl = text(stage, "handoffPromptTemplate").trim();
        let stage_id = if sid.is_empty() {
            Uuid::new_v4().to_string()
        } else {
            sid.to_owned()
        };
        kept_ids.push(stage_id.clone());
        state.db.execute(
            "INSERT INTO board_stages(id,board_id,name,position,role_id,auto_trigger,requires_approval,handoff_prompt_template)
             VALUES(?,?,?,?,?,?,?,?)
             ON CONFLICT(id) DO UPDATE SET
               name=excluded.name,
               position=excluded.position,
               role_id=excluded.role_id,
               auto_trigger=excluded.auto_trigger,
               requires_approval=excluded.requires_approval,
               handoff_prompt_template=excluded.handoff_prompt_template
             WHERE board_stages.board_id=excluded.board_id",
            &[
                json!(stage_id),
                json!(board_id),
                json!(name),
                json!(idx as i64),
                role_id.map_or(Value::Null, |r| json!(r)),
                json!(auto_trigger),
                json!(requires_approval),
                json!(prompt_tpl),
            ],
        )?;
    }
    let existing_stages = state.db.query(
        "SELECT id FROM board_stages WHERE board_id=?",
        &[json!(board_id)],
    )?;
    for row in existing_stages {
        let existing_id = text(&row, "id");
        if kept_ids.iter().any(|k| k == existing_id) {
            continue;
        }
        let has_card = state.db.one(
            "SELECT id FROM board_cards WHERE stage_id=? LIMIT 1",
            &[json!(existing_id)],
        )?;
        if has_card.is_some() {
            return Err(AppError::new(
                axum::http::StatusCode::CONFLICT,
                "Move cards out of a stage before deleting it.",
            ));
        }
        state.db.execute(
            "DELETE FROM board_stages WHERE id=? AND board_id=?",
            &[json!(existing_id), json!(board_id)],
        )?;
    }
    let updated = state.db.query(
        "SELECT * FROM board_stages WHERE board_id=? ORDER BY position ASC",
        &[json!(board_id)],
    )?;
    Ok(Json(json!({ "stages": updated })))
}

async fn list_cards(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(board_id): Path<String>,
) -> ApiResult {
    if state
        .db
        .one(
            "SELECT id FROM boards WHERE id=? AND user_id=?",
            &[json!(board_id), json!(user.id)],
        )?
        .is_none()
    {
        return Err(AppError::not_found("Board not found."));
    }
    let cards = state.db.query(
        "SELECT * FROM board_cards WHERE board_id=? ORDER BY position ASC, created_at ASC",
        &[json!(board_id)],
    )?;
    Ok(Json(json!({ "cards": cards })))
}

fn validate_linked_case(
    state: &AppState,
    user_id: &str,
    case_id: &str,
) -> Result<String, AppError> {
    let trimmed = case_id.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if state
        .db
        .one(
            "SELECT id FROM evidence_cases WHERE id=? AND user_id=?",
            &[json!(trimmed), json!(user_id)],
        )?
        .is_none()
    {
        return Err(AppError::bad_request("Linked Evidence Case not found."));
    }
    Ok(trimmed.to_owned())
}

async fn create_card(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(board_id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    if state
        .db
        .one(
            "SELECT id FROM boards WHERE id=? AND user_id=?",
            &[json!(board_id), json!(user.id)],
        )?
        .is_none()
    {
        return Err(AppError::not_found("Board not found."));
    }
    let title = text(&body, "title").trim();
    if title.is_empty() || title.chars().count() > 160 {
        return Err(AppError::bad_request("Card title is required (max 160 chars)."));
    }
    let stage_id = match body
        .get("stageId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(sid) => {
            if state
                .db
                .one(
                    "SELECT id FROM board_stages WHERE id=? AND board_id=?",
                    &[json!(sid), json!(board_id)],
                )?
                .is_none()
            {
                return Err(AppError::bad_request("Stage does not belong to board."));
            }
            sid.to_owned()
        }
        None => {
            let first = state
                .db
                .one(
                    "SELECT id FROM board_stages WHERE board_id=? ORDER BY position ASC LIMIT 1",
                    &[json!(board_id)],
                )?
                .ok_or_else(|| AppError::bad_request("Board has no stages."))?;
            text(&first, "id").to_owned()
        }
    };
    let priority = text(&body, "priority").trim();
    let priority = if priority.is_empty() { "medium" } else { priority };
    if !matches!(priority, "low" | "medium" | "high" | "urgent") {
        return Err(AppError::bad_request("Invalid card priority."));
    }
    let linked_case = validate_linked_case(&state, &user.id, text(&body, "linkedCaseId"))?;
    let max_row = state.db.one(
        "SELECT COALESCE(MAX(CAST(SUBSTR(issue_key, 5) AS INTEGER)), 0) AS max_num
         FROM board_cards WHERE board_id=? AND issue_key LIKE 'WRK-%'",
        &[json!(board_id)],
    )?;
    let next_num = max_row
        .as_ref()
        .and_then(|r| r["max_num"].as_i64())
        .unwrap_or(0)
        + 1;
    let issue_key = format!("WRK-{next_num}");
    let id = Uuid::new_v4().to_string();
    state.db.execute(
        "INSERT INTO board_cards(id,board_id,stage_id,issue_key,title,description,priority,position,linked_case_id)
         VALUES(?,?,?,?,?,?,?,?,?)",
        &[
            json!(id),
            json!(board_id),
            json!(stage_id),
            json!(issue_key),
            json!(title),
            json!(text(&body, "description").trim()),
            json!(priority),
            json!(next_num as f64),
            json!(linked_case),
        ],
    )?;
    let card = state
        .db
        .one("SELECT * FROM board_cards WHERE id=?", &[json!(id)])?
        .ok_or_else(|| AppError::internal("Card creation failed."))?;
    Ok(Json(json!({ "card": card })))
}

async fn update_card(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let prev = state
        .db
        .one(
            "SELECT c.* FROM board_cards c
             JOIN boards b ON b.id = c.board_id
             WHERE c.id=? AND b.user_id=?",
            &[json!(id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Card not found."))?;
    let title = body
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or_else(|| text(&prev, "title"))
        .trim();
    if title.is_empty() || title.chars().count() > 160 {
        return Err(AppError::bad_request("Card title is required."));
    }
    let desc = body
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or_else(|| text(&prev, "description"))
        .trim();
    let priority = body
        .get("priority")
        .and_then(Value::as_str)
        .unwrap_or_else(|| text(&prev, "priority"))
        .trim();
    if !matches!(priority, "low" | "medium" | "high" | "urgent") {
        return Err(AppError::bad_request("Invalid card priority."));
    }
    let linked_case_raw = body
        .get("linkedCaseId")
        .and_then(Value::as_str)
        .unwrap_or_else(|| text(&prev, "linked_case_id"));
    let linked_case = validate_linked_case(&state, &user.id, linked_case_raw)?;
    state.db.execute(
        "UPDATE board_cards SET title=?, description=?, priority=?, linked_case_id=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
        &[json!(title), json!(desc), json!(priority), json!(linked_case), json!(id)],
    )?;
    let card = state
        .db
        .one("SELECT * FROM board_cards WHERE id=?", &[json!(id)])?
        .ok_or_else(|| AppError::not_found("Card not found."))?;
    Ok(Json(json!({ "card": card })))
}

async fn delete_card(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
) -> ApiResult {
    let row = state
        .db
        .one(
            "SELECT c.worktree_path, b.repo_path
             FROM board_cards c
             JOIN boards b ON b.id = c.board_id
             WHERE c.id=? AND b.user_id=?",
            &[json!(id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Card not found."))?;
    let wt = text(&row, "worktree_path").to_owned();
    let repo = text(&row, "repo_path").to_owned();
    state.db.execute("DELETE FROM board_cards WHERE id=?", &[json!(id)])?;
    let _ = tokio::task::spawn_blocking(move || worktree::remove_card_worktree(&repo, &wt)).await;
    Ok(Json(json!({ "deleted": true })))
}

async fn transition_card(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let card = state
        .db
        .one(
            "SELECT c.* FROM board_cards c
             JOIN boards b ON b.id = c.board_id
             WHERE c.id=? AND b.user_id=?",
            &[json!(id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Card not found."))?;
    let target_stage_id = text(&body, "targetStageId").trim();
    let target_stage = state
        .db
        .one(
            "SELECT * FROM board_stages WHERE id=? AND board_id=?",
            &[json!(target_stage_id), json!(text(&card, "board_id"))],
        )?
        .ok_or_else(|| AppError::bad_request("Target stage not found in this board."))?;

    let force = body["force"].as_bool().unwrap_or(false);
    if !force {
        let blocking = state.db.one(
            "SELECT id FROM board_card_runs WHERE card_id=? AND stage_id=? AND status IN ('running','waiting_approval') LIMIT 1",
            &[json!(id), json!(text(&card, "stage_id"))],
        )?;
        if blocking.is_some() {
            return Err(AppError::new(
                axum::http::StatusCode::CONFLICT,
                "Current stage has a running or unapproved role execution. Approve or cancel it first.",
            ));
        }
    }

    state.db.execute(
        "UPDATE board_cards SET stage_id=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
        &[json!(target_stage_id), json!(id)],
    )?;
    let updated = state
        .db
        .one("SELECT * FROM board_cards WHERE id=?", &[json!(id)])?
        .ok_or_else(|| AppError::not_found("Card not found."))?;

    let mut triggered_run = Value::Null;
    if target_stage["auto_trigger"].as_i64().unwrap_or(0) == 1
        && !text(&target_stage, "role_id").is_empty()
    {
        triggered_run = runner::start_card_run(&state, &user.id, &id, "")
            .await
            .unwrap_or_else(|err| json!({ "error": err.message }));
    }

    Ok(Json(json!({
        "card": updated,
        "triggeredRun": triggered_run,
    })))
}

async fn run_card(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let instruction = text(&body, "instruction");
    let started = runner::start_card_run(&state, &user.id, &id, instruction).await?;
    Ok(Json(started))
}

async fn approve_run(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(run_id): Path<String>,
) -> ApiResult {
    let updated = state.db.execute(
        "UPDATE board_card_runs
         SET status='completed', completed_at=COALESCE(completed_at, CURRENT_TIMESTAMP)
         WHERE id=? AND status='waiting_approval'
           AND card_id IN (SELECT c.id FROM board_cards c JOIN boards b ON b.id=c.board_id WHERE b.user_id=?)",
        &[json!(run_id), json!(user.id)],
    )?;
    if updated == 0 {
        return Err(AppError::not_found("Pending approval run not found."));
    }
    let run = state
        .db
        .one("SELECT * FROM board_card_runs WHERE id=?", &[json!(run_id)])?
        .ok_or_else(|| AppError::not_found("Run not found."))?;
    Ok(Json(json!({ "run": run })))
}

async fn cancel_run(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(run_id): Path<String>,
) -> ApiResult {
    let exists = state
        .db
        .one(
            "SELECT r.id FROM board_card_runs r
             JOIN board_cards c ON c.id=r.card_id
             JOIN boards b ON b.id=c.board_id
             WHERE r.id=? AND b.user_id=?",
            &[json!(run_id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Run not found."))?;
    let _ = exists;
    let scope = format!("board:{}:{run_id}", user.id);
    let cancelled = ai::cancel_scope(&state, &scope);
    let _ = state.db.execute(
        "UPDATE board_card_runs SET status='cancelled', completed_at=CURRENT_TIMESTAMP WHERE id=? AND status='running'",
        &[json!(run_id)],
    );
    Ok(Json(json!({ "cancelled": cancelled })))
}
