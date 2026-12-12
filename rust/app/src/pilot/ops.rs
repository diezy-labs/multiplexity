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

struct RestartTarget {
    cluster_id: String,
    cluster_label: String,
    namespace: String,
    workload: String,
    kind: String,
    env: String,
}

fn body_str(body: &Value, key: &str) -> String {
    body.get(key).and_then(Value::as_str).unwrap_or("").trim().to_owned()
}

// Denied receipts echo client-sent values, so cap them.
const DENIED_FIELD_MAX: usize = 128;

fn body_str_capped(body: &Value, key: &str) -> String {
    body_str(body, key).chars().take(DENIED_FIELD_MAX).collect()
}

// Cluster and label come from storage, never from the client; empty clusterId is rejected.
fn validate_restart_target(state: &AppState, user_id: &str, body: &Value) -> Result<RestartTarget, AppError> {
    let cluster_id = body_str(body, "clusterId");
    let namespace = body_str(body, "namespace");
    let workload = body_str(body, "workload");
    let kind = match body_str(body, "kind") {
        k if k.is_empty() => "Deployment".to_owned(),
        k => k,
    };
    if cluster_id.is_empty() {
        return Err(AppError::bad_request("OpenShift clusterId is required."));
    }
    if namespace.is_empty() || workload.is_empty() {
        return Err(AppError::bad_request("Namespace and workload are required."));
    }
    if !matches!(kind.as_str(), "Deployment" | "DeploymentConfig") {
        return Err(AppError::bad_request("Kind must be Deployment or DeploymentConfig."));
    }
    let env = super::policies::stored_env(state, user_id, "openshift_clusters", &cluster_id);
    let cluster_label = super::policies::stored_label(state, user_id, "openshift_clusters", &cluster_id);
    if let Some(reason) = super::policies::env_denial(state, user_id, &env) {
        return Err(AppError::forbidden(reason));
    }
    Ok(RestartTarget { cluster_id, cluster_label, namespace, workload, kind, env })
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

fn own_case(state: &AppState, user_id: &str, case_id: &str) -> Result<(), AppError> {
    state
        .db
        .one(
            "SELECT id FROM evidence_cases WHERE id=? AND user_id=?",
            &[json!(case_id), json!(user_id)],
        )?
        .ok_or_else(|| AppError::not_found("Evidence Case not found."))?;
    Ok(())
}

fn restart_hash(case_id: &str, t: &RestartTarget) -> String {
    request_hash(&json!({
        "caseId": case_id, "clusterId": t.cluster_id, "namespace": t.namespace,
        "workload": t.workload, "kind": t.kind,
    }))
}

pub async fn restart_preview(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(case_id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    own_case(&state, &user.id, &case_id)?;
    let t = validate_restart_target(&state, &user.id, &body)?;
    let token = issue_preview_token(&user.id, RESTART_OP, &t.workload, &t.env, &restart_hash(&case_id, &t));
    Ok(Json(json!({
        "previewToken": token,
        "preview": {
            "caseId": case_id,
            "clusterId": t.cluster_id,
            "cluster": if t.cluster_label.is_empty() { "default" } else { &t.cluster_label },
            "namespace": t.namespace,
            "workload": t.workload,
            "kind": t.kind,
            "environment": t.env,
            "isProd": super::policies::is_prod_env(&t.env),
            "policyAllowed": true,
            "impact": format!("Will trigger rollout-restart on {} {} in namespace {} ({}). Pods will be recreated incrementally.", t.kind, t.workload, t.namespace, t.env),
        }
    })))
}

const RESTART_OP: &str = "rollout-restart";

pub async fn restart_execute(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(case_id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Response, AppError> {
    own_case(&state, &user.id, &case_id)?;
    let t = match validate_restart_target(&state, &user.id, &body) {
        Ok(target) => target,
        Err(err) if err.status == StatusCode::FORBIDDEN => {
            let cluster_id = body_str_capped(&body, "clusterId");
            let receipt_id = record_receipt(
                &state,
                &user,
                Some(&case_id),
                RESTART_OP,
                &cluster_id,
                &super::policies::stored_label(&state, &user.id, "openshift_clusters", &cluster_id),
                &body_str_capped(&body, "namespace"),
                &body_str_capped(&body, "workload"),
                &body_str_capped(&body, "kind"),
                &super::policies::stored_env(&state, &user.id, "openshift_clusters", &cluster_id),
                "denied",
                &err.message,
                "Rejected before remote execution.",
            )?;
            return Ok(denied_response(&receipt_id, &err.message));
        }
        Err(err) => return Err(err),
    };
    let supplied = body_str(&body, "previewToken");
    if !consume_preview_token(&supplied, &user.id, RESTART_OP, &t.workload, &t.env, &restart_hash(&case_id, &t)) {
        return Err(AppError::forbidden("A valid preview is required before execute."));
    }
    let (status, summary, post_check): (&str, String, String) = match crate::integrations::ocp_rollout_restart(
        &state,
        &user,
        &t.cluster_id,
        &t.namespace,
        &t.workload,
        &t.kind,
    )
    .await
    {
        Ok(_) => (
            "success",
            format!("Live rollout restart sent to {}/{} ({}).", t.kind, t.workload, t.namespace),
            "Restart request accepted by OpenShift cluster API.".to_owned(),
        ),
        Err(err) => classify_op_error(err, "Unable to confirm rollout status."),
    };

    let receipt_id = record_receipt(
        &state,
        &user,
        Some(&case_id),
        RESTART_OP,
        &t.cluster_id,
        &t.cluster_label,
        &t.namespace,
        &t.workload,
        &t.kind,
        &t.env,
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
    Ok(Json(json!({ "receipt": receipt, "success": status == "success" })).into_response())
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

// user, opType, target, env, hash of the normalized request.
type PreviewKey = (String, String, String, String, String);
static PREVIEW_TOKENS: std::sync::LazyLock<
    std::sync::Mutex<HashMap<String, (PreviewKey, std::time::Instant)>>,
> = std::sync::LazyLock::new(Default::default);

fn preview_key(user_id: &str, op_type: &str, target: &str, env: &str, hash: &str) -> PreviewKey {
    (user_id.to_owned(), op_type.to_owned(), target.to_owned(), env.to_owned(), hash.to_owned())
}

fn issue_preview_token(user_id: &str, op_type: &str, target: &str, env: &str, hash: &str) -> String {
    let token = Uuid::new_v4().simple().to_string();
    let mut tokens = PREVIEW_TOKENS.lock().unwrap_or_else(|p| p.into_inner());
    tokens.retain(|_, (_, issued)| issued.elapsed() < PREVIEW_TTL);
    tokens.insert(token.clone(), (preview_key(user_id, op_type, target, env, hash), std::time::Instant::now()));
    token
}

// Single-use: the token is removed on any lookup, valid or not for this request.
fn consume_preview_token(token: &str, user_id: &str, op_type: &str, target: &str, env: &str, hash: &str) -> bool {
    let mut tokens = PREVIEW_TOKENS.lock().unwrap_or_else(|p| p.into_inner());
    match tokens.remove(token) {
        Some((key, issued)) => {
            issued.elapsed() < PREVIEW_TTL && key == preview_key(user_id, op_type, target, env, hash)
        }
        None => false,
    }
}

// Key-sorted copy so equal requests hash equally whatever the client's field order.
fn canonical(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            Value::Object(keys.into_iter().map(|k| (k.clone(), canonical(&map[k]))).collect())
        }
        Value::Array(items) => Value::Array(items.iter().map(canonical).collect()),
        other => other.clone(),
    }
}

fn request_hash(normalized: &Value) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(canonical(normalized).to_string().as_bytes()))
}

// Binds everything execute acts on; display-only fields (labels, summary, diff) are left out.
fn ops_request_hash(op_type: &str, body: &Value) -> String {
    let method = match body_str(body, "method").to_ascii_uppercase() {
        m if m.is_empty() && op_type == "kong_mutate" => "PATCH".to_owned(),
        m => m,
    };
    request_hash(&json!({
        "opType": op_type,
        "target": body_str(body, "target"),
        "vmId": body_str(body, "vmId"),
        "clusterId": body_str(body, "clusterId"),
        "namespace": body_str(body, "namespace"),
        "kind": body_str(body, "kind"),
        "method": method,
        "payload": body.get("payload").cloned().unwrap_or_else(|| json!({})),
    }))
}

const OPS_TYPES: &[&str] = &["vm_service", "vm_config", "vm_git_pull", "kong_mutate", "ocp_rollout", "ocp_configmap"];

// Server-resolved (clusterId, label) of the target; the client's label is display-only.
fn target_identity(state: &AppState, user_id: &str, op_type: &str, body: &Value) -> (String, String) {
    match op_type {
        "vm_service" | "vm_config" | "vm_git_pull" => {
            let id = body_str(body, "vmId");
            let label = super::policies::stored_label(state, user_id, "vms", &id);
            (id, label)
        }
        "ocp_rollout" | "ocp_configmap" => {
            let id = body_str(body, "clusterId");
            let label = super::policies::stored_label(state, user_id, "openshift_clusters", &id);
            (id, label)
        }
        _ => (String::new(), super::policies::stored_label(state, user_id, "kong_connections", "")),
    }
}

fn check_op_request(op_type: &str, body: &Value) -> Result<(), AppError> {
    if body_str(body, "target").is_empty() || !OPS_TYPES.contains(&op_type) {
        return Err(AppError::bad_request("Invalid operation type or target."));
    }
    let missing = match op_type {
        "vm_service" | "vm_config" | "vm_git_pull" => body_str(body, "vmId").is_empty().then_some("vmId"),
        "ocp_rollout" | "ocp_configmap" => body_str(body, "clusterId").is_empty().then_some("clusterId"),
        _ => None,
    };
    match missing {
        Some(field) => Err(AppError::bad_request(format!("{field} is required for {op_type}."))),
        None => Ok(()),
    }
}

pub async fn ops_preview(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let op_type = body.get("opType").and_then(Value::as_str).unwrap_or("");
    check_op_request(op_type, &body)?;
    let env = super::policies::op_env(&state, &user.id, op_type, &body);
    let env = env.as_str();
    if let Some(reason) = super::policies::env_denial(&state, &user.id, env) {
        return Err(AppError::forbidden(reason));
    }
    let target = body_str(&body, "target");
    let token = issue_preview_token(&user.id, op_type, &target, env, &ops_request_hash(op_type, &body));
    let (cluster_id, cluster_label) = target_identity(&state, &user.id, op_type, &body);
    Ok(Json(json!({
        "previewToken": token,
        "preview": {
            "opType": op_type,
            "clusterId": cluster_id,
            "clusterLabel": cluster_label,
            "namespace": body_str(&body, "namespace"),
            "kind": body_str(&body, "kind"),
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
    check_op_request(op_type, &body)?;
    let env = super::policies::op_env(&state, &user.id, op_type, &body);
    let env = env.as_str();
    let target = body_str(&body, "target");
    let target = target.as_str();
    let case_id = body.get("caseId").and_then(Value::as_str);
    let namespace = body_str(&body, "namespace");
    let namespace = namespace.as_str();
    let (resolved_id, cluster_label) = target_identity(&state, &user.id, op_type, &body);
    let cluster_id = resolved_id.as_str();
    let cluster_label = cluster_label.as_str();
    let workload_kind = match body_str(&body, "kind") {
        k if k.is_empty() => op_type.to_owned(),
        k => k,
    };
    let workload_kind = workload_kind.as_str();
    if let Some(reason) = super::policies::env_denial(&state, &user.id, env) {
        let rid = record_receipt(
            &state, &user, case_id, op_type, cluster_id, cluster_label, namespace, target, workload_kind, env,
            "denied", &reason, "No changes made.",
        )?;
        return Ok(denied_response(&rid, &reason));
    }
    let supplied = body.get("previewToken").and_then(Value::as_str).unwrap_or("");
    if !consume_preview_token(supplied, &user.id, op_type, target, env, &ops_request_hash(op_type, &body)) {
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
        "vm_git_pull" => {
            let vm_id = body_str(&body, "vmId");
            match crate::machines::git_pull_inner(&state, &user, &vm_id, body.get("payload").cloned().unwrap_or_else(|| json!({}))).await {
                Ok(val) => {
                    payload_result = val;
                    (
                        "success",
                        format!("Git pull --ff-only in {target} succeeded."),
                        "Check the repository state and restart dependent services if needed.".to_owned(),
                    )
                }
                Err(err) => classify_op_error(err, "Git pull on the SSH host failed."),
            }
        }
        "kong_mutate" => {
            let method_str = match body_str(&body, "method").to_ascii_uppercase() {
                m if m.is_empty() => "PATCH".to_owned(),
                m => m,
            };
            let method = match method_str.as_str() {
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
        namespace,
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
    crate::notifications::sources::publish_receipt(
        state,
        &user.id,
        &json!({"id": id, "case_id": case_id, "action_type": action_type, "environment": env, "status": status, "summary": redact(summary)}),
    );
    Ok(id)
}

// The environment label is advisory (same user can edit it), so every change is audited.
pub(crate) fn log_env_change(
    state: &AppState,
    user: &User,
    kind: &str,
    id: &str,
    label: &str,
    old: &str,
    new: &str,
) -> Result<(), AppError> {
    let (old, new) = (old.trim(), new.trim());
    if old == new {
        return Ok(());
    }
    record_receipt(
        state,
        user,
        None,
        "env_relabel",
        id,
        label,
        "",
        kind,
        "Environment",
        new,
        "success",
        &format!("Environment label on {kind} changed from \"{old}\" to \"{new}\". The label is advisory."),
        "Policy checks read this label; confirm the change was intended.",
    )?;
    Ok(())
}

pub async fn list_activity(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Query(query): Query<HashMap<String, String>>,
) -> ApiResult {
    let env = query.get("environment").map(|s| s.trim()).unwrap_or("");
    let target = query.get("target").map(|s| s.trim()).unwrap_or("");
    let status = query.get("status").map(|s| s.trim()).unwrap_or("");

    // Deep-link lookup by id stays scoped to the caller's own receipts.
    if let Some(id) = query.get("id").map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let receipts = state.db.query(
            "SELECT * FROM operation_receipts WHERE user_id=? AND id=?",
            &[json!(user.id), json!(id)],
        )?;
        return Ok(Json(json!({ "receipts": receipts })));
    }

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
        sql.push_str(" AND (workload_name LIKE ? OR namespace_name LIKE ? OR action_type LIKE ? OR cluster_label LIKE ?)");
        let pat = format!("%{target}%");
        params.extend(std::iter::repeat_n(json!(pat), 4));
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
        let token = issue_preview_token("u1", "vm_service", "app", "staging", "h1");
        assert!(!consume_preview_token(&token, "u2", "vm_service", "app", "staging", "h1"));
        assert!(!consume_preview_token(&token, "u1", "vm_service", "app", "staging", "h1"), "burned by the failed try");
        let token = issue_preview_token("u1", "vm_service", "app", "staging", "h1");
        assert!(consume_preview_token(&token, "u1", "vm_service", "app", "staging", "h1"));
        assert!(!consume_preview_token(&token, "u1", "vm_service", "app", "staging", "h1"));
    }

    #[test]
    fn preview_token_rejects_a_different_request_hash() {
        let token = issue_preview_token("u1", "vm_service", "app", "staging", "h1");
        assert!(!consume_preview_token(&token, "u1", "vm_service", "app", "staging", "h2"));
    }

    #[test]
    fn request_hash_binds_payload_cluster_namespace_and_method_but_not_labels() {
        let base = json!({"target":"app","vmId":"v1","payload":{"serviceName":"app","action":"restart"}});
        let h = ops_request_hash("vm_service", &base);
        let other_action = json!({"target":"app","vmId":"v1","payload":{"serviceName":"app","action":"stop"}});
        let other_unit = json!({"target":"app","vmId":"v1","payload":{"serviceName":"db","action":"restart"}});
        let other_vm = json!({"target":"app","vmId":"v2","payload":{"serviceName":"app","action":"restart"}});
        for changed in [other_action, other_unit, other_vm] {
            assert_ne!(h, ops_request_hash("vm_service", &changed));
        }
        let reordered = json!({"payload":{"action":"restart","serviceName":"app"},"vmId":"v1","target":"app","clusterLabel":"x","summary":"y"});
        assert_eq!(h, ops_request_hash("vm_service", &reordered), "key order and display fields do not matter");
        let ns_a = json!({"target":"api","clusterId":"c1","namespace":"a"});
        let ns_b = json!({"target":"api","clusterId":"c1","namespace":"b"});
        assert_ne!(ops_request_hash("ocp_rollout", &ns_a), ops_request_hash("ocp_rollout", &ns_b));
        let kong_default = json!({"target":"s","payload":{}});
        let kong_patch = json!({"target":"s","method":"patch","payload":{}});
        assert_eq!(ops_request_hash("kong_mutate", &kong_default), ops_request_hash("kong_mutate", &kong_patch));
        assert_ne!(
            ops_request_hash("kong_mutate", &kong_default),
            ops_request_hash("kong_mutate", &json!({"target":"s","method":"DELETE","payload":{}}))
        );
    }

    #[test]
    fn expired_preview_token_is_rejected() {
        let token = issue_preview_token("u1", "ocp_rollout", "api", "dev", "h");
        let old = std::time::Instant::now().checked_sub(PREVIEW_TTL + std::time::Duration::from_secs(1));
        if let (Some(old), Ok(mut tokens)) = (old, PREVIEW_TOKENS.lock())
            && let Some(entry) = tokens.get_mut(&token)
        {
            entry.1 = old;
        }
        assert!(!consume_preview_token(&token, "u1", "ocp_rollout", "api", "dev", "h"));
    }
}
