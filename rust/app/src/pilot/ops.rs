use crate::{ApiResult, AppError, AppState, User, ai::context::redact};
use axum::{
    Extension, Json,
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

fn validate_restart_target(
    state: &AppState,
    user_id: &str,
    body: &Value,
) -> Result<(String, String, String, String, String), AppError> {
    let cluster_label = body.get("clusterLabel").and_then(Value::as_str).unwrap_or("").trim().to_owned();
    let namespace = body.get("namespace").and_then(Value::as_str).unwrap_or("").trim().to_owned();
    let workload = body.get("workload").and_then(Value::as_str).unwrap_or("").trim().to_owned();
    let kind = body.get("kind").and_then(Value::as_str).unwrap_or("Deployment").trim().to_owned();
    let cluster_id = body.get("clusterId").and_then(Value::as_str).unwrap_or("").trim();
    let env = super::policies::stored_env(state, user_id, "openshift_clusters", cluster_id);
    if namespace.is_empty() || workload.is_empty() {
        return Err(AppError::bad_request("Namespace and workload are required."));
    }
    if !matches!(kind.as_str(), "Deployment" | "DeploymentConfig") {
        return Err(AppError::bad_request("Kind must be Deployment or DeploymentConfig."));
    }
    if !super::policies::is_env_allowed(state, user_id, &env) {
        return Err(AppError::forbidden(
            "Production targets or environments outside Settings → Policies are blocked.",
        ));
    }
    Ok((cluster_label, namespace, workload, kind, env))
}

// Policy denial: 403 with the reason and the receipt id, so the UI can show both.
fn denied_response(receipt_id: &str, reason: &str) -> Response {
    (
        StatusCode::FORBIDDEN,
        [("cache-control", "no-store")],
        Json(json!({ "error": reason, "reason": reason, "status": "denied", "receiptId": receipt_id })),
    )
        .into_response()
}

pub async fn restart_preview(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(case_id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let _ = state
        .db
        .one(
            "SELECT id FROM evidence_cases WHERE id=? AND user_id=?",
            &[json!(case_id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Evidence Case not found."))?;
    let (cluster_label, namespace, workload, kind, env) =
        validate_restart_target(&state, &user.id, &body)?;
    Ok(Json(json!({
        "preview": {
            "caseId": case_id,
            "cluster": if cluster_label.is_empty() { "default" } else { &cluster_label },
            "namespace": namespace,
            "workload": workload,
            "kind": kind,
            "environment": env,
            "isProd": super::policies::is_prod_env(&env),
            "policyAllowed": true,
            "impact": format!("Will trigger rollout-restart on {kind} {workload} in namespace {namespace} ({env}). Pods will be recreated incrementally."),
        }
    })))
}

pub async fn restart_execute(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(case_id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Response, AppError> {
    let _ = state
        .db
        .one(
            "SELECT id FROM evidence_cases WHERE id=? AND user_id=?",
            &[json!(case_id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Evidence Case not found."))?;
    let cluster_id = body.get("clusterId").and_then(Value::as_str).unwrap_or("").trim().to_owned();
    if cluster_id.is_empty() {
        return Err(AppError::bad_request(
            "OpenShift clusterId is required for rollout restart.",
        ));
    }
    let (cluster_label, namespace, workload, kind, env) =
        match validate_restart_target(&state, &user.id, &body) {
            Ok(target) => target,
            Err(err) => {
                let receipt_id = record_receipt(
                    &state,
                    &user,
                    Some(&case_id),
                    "rollout-restart",
                    &cluster_id,
                    body.get("clusterLabel").and_then(Value::as_str).unwrap_or(""),
                    body.get("namespace").and_then(Value::as_str).unwrap_or(""),
                    body.get("workload").and_then(Value::as_str).unwrap_or(""),
                    body.get("kind").and_then(Value::as_str).unwrap_or(""),
                    &super::policies::stored_env(&state, &user.id, "openshift_clusters", &cluster_id),
                    "denied",
                    &err.message,
                    "Rejected before remote execution.",
                )?;
                return Ok(denied_response(&receipt_id, &err.message));
            }
        };

    let (status, summary, post_check): (&str, String, String) = match crate::integrations::ocp_rollout_restart(
        &state,
        &user,
        &cluster_id,
        &namespace,
        &workload,
        &kind,
    )
    .await
    {
        Ok(_) => (
            "success",
            format!("Live rollout restart sent to {kind}/{workload} ({namespace})."),
            "Restart request accepted by OpenShift cluster API.".to_owned(),
        ),
        Err(err) => classify_op_error(err, "Unable to confirm rollout status."),
    };

    let receipt_id = record_receipt(
        &state,
        &user,
        Some(&case_id),
        "rollout-restart",
        &cluster_id,
        &cluster_label,
        &namespace,
        &workload,
        &kind,
        &env,
        status,
        &summary,
        &post_check,
    )?;
    let receipt = state
        .db
        .one(
            "SELECT * FROM operation_receipts WHERE id=? AND user_id=?",
            &[json!(receipt_id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::internal("Failed to save operation receipt."))?;
    Ok(Json(json!({ "receipt": receipt })).into_response())
}

pub(crate) fn classify_op_error(err: AppError, unknown_check: &str) -> (&'static str, String, String) {
    let lower = err.message.to_ascii_lowercase();
    if err.status == StatusCode::FORBIDDEN
        || err.status == StatusCode::UNAUTHORIZED
        || lower.contains("denied")
        || lower.contains("permission")
    {
        ("denied", err.message, "Target rejected the operation; no changes made.".into())
    } else if lower.contains("timeout") || lower.contains("timed out") {
        ("timeout", err.message, "Operation timed out; verify target state manually.".into())
    } else {
        ("unknown", err.message, unknown_check.to_owned())
    }
}

const PREVIEW_TTL: std::time::Duration = std::time::Duration::from_secs(300);

type PreviewKey = (String, String, String, String);
static PREVIEW_TOKENS: std::sync::LazyLock<
    std::sync::Mutex<HashMap<String, (PreviewKey, std::time::Instant)>>,
> = std::sync::LazyLock::new(Default::default);

fn preview_key(user_id: &str, op_type: &str, target: &str, env: &str) -> PreviewKey {
    (user_id.to_owned(), op_type.to_owned(), target.to_owned(), env.to_owned())
}

fn issue_preview_token(user_id: &str, op_type: &str, target: &str, env: &str) -> String {
    let token = Uuid::new_v4().simple().to_string();
    let mut tokens = PREVIEW_TOKENS.lock().unwrap_or_else(|p| p.into_inner());
    tokens.retain(|_, (_, issued)| issued.elapsed() < PREVIEW_TTL);
    tokens.insert(token.clone(), (preview_key(user_id, op_type, target, env), std::time::Instant::now()));
    token
}

// Single-use: the token is removed on any lookup, valid or not for this request.
fn consume_preview_token(token: &str, user_id: &str, op_type: &str, target: &str, env: &str) -> bool {
    let mut tokens = PREVIEW_TOKENS.lock().unwrap_or_else(|p| p.into_inner());
    match tokens.remove(token) {
        Some((key, issued)) => {
            issued.elapsed() < PREVIEW_TTL && key == preview_key(user_id, op_type, target, env)
        }
        None => false,
    }
}

pub async fn ops_preview(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let op_type = body.get("opType").and_then(Value::as_str).unwrap_or("");
    let env = super::policies::op_env(&state, &user.id, op_type, &body);
    let env = env.as_str();
    if !super::policies::is_env_allowed(&state, &user.id, env) {
        return Err(AppError::forbidden(
            "Production environment or environment not allowed in Settings → Policies.",
        ));
    }
    let target = body.get("target").and_then(Value::as_str).unwrap_or("").trim();
    if target.is_empty()
        || !matches!(
            op_type,
            "vm_service" | "vm_config" | "kong_mutate" | "ocp_rollout" | "ocp_configmap"
        )
    {
        return Err(AppError::bad_request("Invalid operation type or target."));
    }
    let token = issue_preview_token(&user.id, op_type, target, env);
    let field = |key: &str| body.get(key).and_then(Value::as_str).unwrap_or("").trim().to_owned();
    let (cluster_id, cluster_label) = match op_type {
        "vm_service" | "vm_config" => {
            let id = field("vmId");
            let label = super::policies::stored_label(&state, &user.id, "vms", &id);
            (id, label)
        }
        "ocp_rollout" | "ocp_configmap" => {
            let id = field("clusterId");
            let label = super::policies::stored_label(&state, &user.id, "openshift_clusters", &id);
            (id, label)
        }
        _ => (String::new(), "Kong".to_owned()),
    };
    Ok(Json(json!({
        "previewToken": token,
        "preview": {
            "opType": op_type,
            "clusterId": cluster_id,
            "clusterLabel": cluster_label,
            "namespace": field("namespace"),
            "kind": field("kind"),
            "target": target,
            "environment": env,
            "action": body.get("action").and_then(Value::as_str).unwrap_or("update"),
            "isProd": super::policies::is_prod_env(env),
            "policyAllowed": true,
            "impact": format!("Controlled operation {op_type} on {target} ({env}) will be recorded in Activity."),
        }
    })))
}

pub async fn ops_execute(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> Result<Response, AppError> {
    let op_type = body.get("opType").and_then(Value::as_str).unwrap_or("");
    let env = super::policies::op_env(&state, &user.id, op_type, &body);
    let env = env.as_str();
    let target = body.get("target").and_then(Value::as_str).unwrap_or("").trim();
    let case_id = body.get("caseId").and_then(Value::as_str);
    let namespace = body.get("namespace").and_then(Value::as_str).unwrap_or("").trim();
    let cluster_id = body.get("clusterId").and_then(Value::as_str).unwrap_or("").trim();
    let cluster_label = body.get("clusterLabel").and_then(Value::as_str).unwrap_or(op_type).trim();
    let workload_kind = body.get("kind").and_then(Value::as_str).unwrap_or(op_type).trim();
    if !super::policies::is_env_allowed(&state, &user.id, env) {
        let rid = record_receipt(
            &state,
            &user,
            case_id,
            op_type,
            cluster_id,
            cluster_label,
            if namespace.is_empty() { env } else { namespace },
            target,
            workload_kind,
            env,
            "denied",
            "Target rejected by non-production policy.",
            "No changes made.",
        )?;
        return Ok(denied_response(&rid, "Target rejected by non-production policy."));
    }
    let supplied = body.get("previewToken").and_then(Value::as_str).unwrap_or("");
    if !consume_preview_token(supplied, &user.id, op_type, target, env) {
        return Err(AppError::forbidden("A valid preview is required before execute."));
    }
    let mut payload_result = Value::Null;
    let (status, summary, post_check) = match op_type {
        "vm_service" => {
            let vm_id = body.get("vmId").and_then(Value::as_str).unwrap_or("").to_owned();
            match crate::machines::service_action_inner(&state, &user, &vm_id, body.get("payload").cloned().unwrap_or_else(|| json!({}))).await {
                Ok(val) => {
                    payload_result = val;
                    (
                        "success",
                        format!("Systemd action on {target} succeeded."),
                        "Verify service status on the SSH host.".to_owned(),
                    )
                }
                Err(err) => classify_op_error(err, "SSH host service action failed."),
            }
        }
        "vm_config" => {
            let vm_id = body.get("vmId").and_then(Value::as_str).unwrap_or("").to_owned();
            match crate::machines::save_file_inner(&state, &user, &vm_id, body.get("payload").cloned().unwrap_or_else(|| json!({}))).await {
                Ok(val) => {
                    payload_result = val;
                    (
                        "success",
                        format!("Config changes for {target} saved (backup created)."),
                        "Validate configuration before reloading the service.".to_owned(),
                    )
                }
                Err(err) => classify_op_error(err, "Failed to save SSH host config file."),
            }
        }
        "kong_mutate" => {
            let method_str = body.get("method").and_then(Value::as_str).unwrap_or("PATCH");
            let method = match method_str {
                "POST" => axum::http::Method::POST,
                "DELETE" => axum::http::Method::DELETE,
                _ => axum::http::Method::PATCH,
            };
            match crate::integrations::kong_mutate_inner(
                state.clone(),
                user.clone(),
                body.get("payload").cloned().unwrap_or_else(|| json!({})),
                method,
            )
            .await
            {
                Ok(val) => {
                    payload_result = val;
                    (
                        "success",
                        format!("Kong {method_str} mutation on {target} succeeded."),
                        "Inspect the Kong service/route list.".to_owned(),
                    )
                }
                Err(err) => classify_op_error(err, "Kong Admin API mutation failed."),
            }
        }
        "ocp_rollout" => {
            let kind = body.get("kind").and_then(Value::as_str).unwrap_or("Deployment");
            match crate::integrations::ocp_rollout_restart(
                &state,
                &user,
                cluster_id,
                namespace,
                target,
                kind,
            )
            .await
            {
                Ok(val) => {
                    payload_result = val;
                    (
                        "success",
                        format!("Rollout restart sent to {kind}/{target} ({namespace})."),
                        "Restart request accepted by OpenShift cluster API.".to_owned(),
                    )
                }
                Err(err) => classify_op_error(err, "Unable to confirm OpenShift rollout restart."),
            }
        }
        "ocp_configmap" => {
            let data = body
                .get("payload")
                .and_then(|p| p.get("data"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            match crate::integrations::ocp_save_configmap(
                &state,
                &user,
                cluster_id,
                namespace,
                target,
                &data,
            )
            .await
            {
                Ok(val) => {
                    payload_result = val;
                    (
                        "success",
                        format!("ConfigMap {target} in {namespace} updated."),
                        "Reload ConfigMap or restart dependent pods if required.".to_owned(),
                    )
                }
                Err(err) => classify_op_error(err, "Unable to confirm ConfigMap update."),
            }
        }
        _ => return Err(AppError::bad_request("Unsupported opType.")),
    };
    let receipt_id = record_receipt(
        &state,
        &user,
        case_id,
        op_type,
        cluster_id,
        cluster_label,
        if namespace.is_empty() { env } else { namespace },
        target,
        workload_kind,
        env,
        status,
        &summary,
        &post_check,
    )?;
    let receipt = state
        .db
        .one(
            "SELECT * FROM operation_receipts WHERE id=? AND user_id=?",
            &[json!(receipt_id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::internal("Failed to save operation receipt."))?;
    Ok(Json(json!({ "receipt": receipt, "result": payload_result, "success": status == "success" })).into_response())
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn record_receipt(
    state: &AppState,
    user: &User,
    case_id: Option<&str>,
    action_type: &str,
    cluster_id: &str,
    cluster_label: &str,
    namespace: &str,
    workload: &str,
    kind: &str,
    env: &str,
    status: &str,
    summary: &str,
    post_check: &str,
) -> Result<String, AppError> {
    let id = Uuid::new_v4().to_string();
    state.db.execute(
        "INSERT INTO operation_receipts(id,case_id,user_id,actor,action_type,cluster_id,cluster_label,namespace_name,workload_name,workload_kind,environment,status,summary,post_check) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        &[
            json!(id),
            case_id.map(|s| json!(s)).unwrap_or(Value::Null),
            json!(user.id),
            json!(user.username),
            json!(action_type),
            json!(cluster_id),
            json!(cluster_label),
            json!(namespace),
            json!(workload),
            json!(kind),
            json!(env),
            json!(status),
            json!(redact(summary)),
            json!(redact(post_check)),
        ],
    )?;
    Ok(id)
}

pub async fn list_activity(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Query(query): Query<HashMap<String, String>>,
) -> ApiResult {
    let env = query.get("environment").map(|s| s.trim()).unwrap_or("");
    let target = query.get("target").map(|s| s.trim()).unwrap_or("");
    let status = query.get("status").map(|s| s.trim()).unwrap_or("");

    let mut sql = String::from("SELECT * FROM operation_receipts WHERE user_id=?");
    let mut params = vec![json!(user.id)];
    if !env.is_empty() {
        sql.push_str(" AND environment=?");
        params.push(json!(env));
    }
    if !status.is_empty() {
        sql.push_str(" AND status=?");
        params.push(json!(status));
    }
    if !target.is_empty() {
        sql.push_str(" AND (workload_name LIKE ? OR namespace_name LIKE ? OR action_type LIKE ?)");
        let pat = format!("%{target}%");
        params.push(json!(pat.clone()));
        params.push(json!(pat.clone()));
        params.push(json!(pat));
    }
    sql.push_str(" ORDER BY created_at DESC LIMIT 200");
    let receipts = state.db.query(&sql, &params)?;
    Ok(Json(json!({ "receipts": receipts })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_token_is_single_use_and_bound_to_its_request() {
        let token = issue_preview_token("u1", "vm_service", "app", "staging");
        assert!(!consume_preview_token(&token, "u2", "vm_service", "app", "staging"));
        assert!(!consume_preview_token(&token, "u1", "vm_service", "app", "staging"), "burned by the failed try");
        let token = issue_preview_token("u1", "vm_service", "app", "staging");
        assert!(consume_preview_token(&token, "u1", "vm_service", "app", "staging"));
        assert!(!consume_preview_token(&token, "u1", "vm_service", "app", "staging"));
    }

    #[test]
    fn expired_preview_token_is_rejected() {
        let token = issue_preview_token("u1", "ocp_rollout", "api", "dev");
        let old = std::time::Instant::now().checked_sub(PREVIEW_TTL + std::time::Duration::from_secs(1));
        if let (Some(old), Ok(mut tokens)) = (old, PREVIEW_TOKENS.lock())
            && let Some(entry) = tokens.get_mut(&token)
        {
            entry.1 = old;
        }
        assert!(!consume_preview_token(&token, "u1", "ocp_rollout", "api", "dev"));
    }
}
