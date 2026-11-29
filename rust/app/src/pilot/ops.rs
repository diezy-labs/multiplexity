use crate::{ApiResult, AppError, AppState, User, ai::context::redact};
use axum::{
    Extension, Json,
    extract::{Path, Query, State},
    http::StatusCode,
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
    let env = body.get("environment").and_then(Value::as_str).unwrap_or("").trim().to_owned();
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
            "impact": format!("Will trigger rollout-restart on {kind} {workload} in namespace {namespace} ({env}). Pods will be recreated incrementally."),
        }
    })))
}

pub async fn restart_execute(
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
                    body.get("environment").and_then(Value::as_str).unwrap_or(""),
                    "denied",
                    &err.message,
                    "Rejected before remote execution.",
                )?;
                return Ok(Json(json!({ "receiptId": receipt_id, "status": "denied", "error": err.message })));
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
    Ok(Json(json!({ "receipt": receipt })))
}

fn classify_op_error(err: AppError, unknown_check: &str) -> (&'static str, String, String) {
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

pub async fn ops_preview(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let op_type = body.get("opType").and_then(Value::as_str).unwrap_or("");
    let env = body.get("environment").and_then(Value::as_str).unwrap_or("");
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
    Ok(Json(json!({
        "preview": {
            "opType": op_type,
            "target": target,
            "environment": env,
            "action": body.get("action").and_then(Value::as_str).unwrap_or("update"),
            "policyAllowed": true,
            "impact": format!("Controlled operation {op_type} on {target} ({env}) will be recorded in Activity."),
        }
    })))
}

pub async fn ops_execute(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let op_type = body.get("opType").and_then(Value::as_str).unwrap_or("");
    let env = body.get("environment").and_then(Value::as_str).unwrap_or("");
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
        return Ok(Json(json!({ "receiptId": rid, "status": "denied" })));
    }
    let mut payload_result = Value::Null;
    let (status, summary, post_check) = match op_type {
        "vm_service" => {
            let vm_id = body.get("vmId").and_then(Value::as_str).unwrap_or("").to_owned();
            match crate::machines::service_action(
                State(state.clone()),
                Extension(user.clone()),
                Path(vm_id),
                Json(body.get("payload").cloned().unwrap_or_else(|| json!({}))),
            )
            .await
            {
                Ok(Json(val)) => {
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
            match crate::machines::save_file(
                State(state.clone()),
                Extension(user.clone()),
                Path(vm_id),
                Json(body.get("payload").cloned().unwrap_or_else(|| json!({}))),
            )
            .await
            {
                Ok(Json(val)) => {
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
            match crate::integrations::kong_mutate(
                state.clone(),
                user.clone(),
                body.get("payload").cloned().unwrap_or_else(|| json!({})),
                method,
            )
            .await
            {
                Ok(Json(val)) => {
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
    Ok(Json(json!({ "receipt": receipt, "result": payload_result, "success": status == "success" })))
}

#[allow(clippy::too_many_arguments)]
fn record_receipt(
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
