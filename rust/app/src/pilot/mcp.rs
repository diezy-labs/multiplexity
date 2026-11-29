use crate::{ApiResult, AppError, AppState, User};
use axum::{
    Extension, Json,
    extract::{Path, State},
};
use serde_json::{Value, json};
use std::time::Duration;
use uuid::Uuid;

const MCP_PROTOCOL_VERSION: &str = "2025-11-25";

fn sanitize_mcp(row: &Value) -> Value {
    let tools: Value = serde_json::from_str(row["tools_json"].as_str().unwrap_or("[]"))
        .unwrap_or_else(|_| json!([]));
    let args: Value = serde_json::from_str(row["args_json"].as_str().unwrap_or("[]"))
        .unwrap_or_else(|_| json!([]));
    json!({
        "id": row["id"],
        "label": row["label"],
        "transport": row["transport"],
        "target": row["target"],
        "args": args,
        "insecureTls": row["insecure_tls"].as_i64().unwrap_or(0) != 0,
        "hasCa": !row["ca_pem"].as_str().unwrap_or("").is_empty(),
        "enabled": row["enabled"].as_i64().unwrap_or(1) != 0,
        "lastStatus": row["last_status"],
        "tools": tools,
        "readOnly": true,
    })
}

fn parse_mcp_json_or_sse(content_type: &str, raw: &str, expected_id: u64) -> Value {
    if content_type.contains("text/event-stream") {
        let mut last = Value::Null;
        let mut frame = String::new();
        for line in raw.lines().chain(std::iter::once("")) {
            let trimmed = line.trim_end_matches('\r');
            if trimmed.is_empty() {
                if !frame.trim().is_empty() {
                    if let Ok(parsed) = serde_json::from_str::<Value>(frame.trim()) {
                        if parsed["id"].as_u64() == Some(expected_id) {
                            return parsed;
                        }
                        last = parsed;
                    }
                    frame.clear();
                }
            } else if let Some(data) = trimmed.strip_prefix("data:") {
                frame.push_str(data.strip_prefix(' ').unwrap_or(data));
                frame.push('\n');
            }
        }
        return last;
    }
    serde_json::from_str(raw).unwrap_or_else(|_| json!({}))
}

async fn send_mcp_rpc(
    client: &reqwest::Client,
    url: &str,
    token: &str,
    session_id: Option<&str>,
    include_version: bool,
    payload: &Value,
    timeout: Duration,
) -> Result<(reqwest::StatusCode, Option<String>, Value), AppError> {
    let mut req = client
        .post(url)
        .timeout(timeout)
        .header("Accept", "application/json, text/event-stream")
        .json(payload);
    if include_version {
        req = req.header("MCP-Protocol-Version", MCP_PROTOCOL_VERSION);
    }
    if let Some(sid) = session_id {
        req = req.header("MCP-Session-Id", sid);
    }
    if !token.is_empty() {
        req = req.bearer_auth(token);
    }
    let resp = req
        .send()
        .await
        .map_err(|_| AppError::bad_request("Failed to connect to MCP server."))?;
    let status = resp.status();
    let next_sid = resp
        .headers()
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let ct = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let text = crate::body_limited(resp, 2_000_000).await?;
    let id = payload["id"].as_u64().unwrap_or(0);
    let body = parse_mcp_json_or_sse(&ct, &text, id);
    Ok((status, next_sid, body))
}

async fn initialize_session(
    client: &reqwest::Client,
    url: &str,
    token: &str,
) -> Option<String> {
    let init_payload = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": { "name": "multiplexity", "version": env!("CARGO_PKG_VERSION") }
        }
    });
    let Ok((status, sid, _)) = send_mcp_rpc(
        client,
        url,
        token,
        None,
        false,
        &init_payload,
        Duration::from_secs(8),
    )
    .await
    else {
        return None;
    };
    if status.is_success() {
        let notif = json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        });
        let _ = send_mcp_rpc(
            client,
            url,
            token,
            sid.as_deref(),
            true,
            &notif,
            Duration::from_secs(5),
        )
        .await;
    }
    sid
}

pub async fn list_mcp(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
) -> ApiResult {
    let rows = state.db.query(
        "SELECT * FROM mcp_servers WHERE user_id=? ORDER BY updated_at DESC",
        &[json!(user.id)],
    )?;
    let servers: Vec<Value> = rows.iter().map(sanitize_mcp).collect();
    Ok(Json(json!({ "servers": servers })))
}

pub async fn save_mcp(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let label = body.get("label").and_then(Value::as_str).unwrap_or("").trim();
    let transport = body.get("transport").and_then(Value::as_str).unwrap_or("http");
    let target = body.get("target").and_then(Value::as_str).unwrap_or("").trim();
    if label.is_empty() || target.is_empty() || transport != "http" {
        return Err(AppError::bad_request(
            "Label, Streamable HTTP transport, and valid http/https target URL are required.",
        ));
    }
    let parsed =
        url::Url::parse(target).map_err(|_| AppError::bad_request("Invalid MCP URL."))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::bad_request("MCP URL must use http or https."));
    }
    let insecure = body.get("insecureTls").and_then(Value::as_bool).unwrap_or(false);
    let ca_pem = body.get("caPem").and_then(Value::as_str).unwrap_or("").trim();
    let _ = crate::tls_client(insecure, ca_pem)?;
    let args = body.get("args").cloned().unwrap_or_else(|| json!([]));
    let token = body.get("token").and_then(Value::as_str).unwrap_or("").trim();
    let enc = if token.is_empty() {
        None
    } else {
        Some(state.db.encrypt(token)?)
    };
    let id = Uuid::new_v4().to_string();
    state.db.execute(
        "INSERT INTO mcp_servers(id,user_id,label,transport,target,args_json,token_encrypted,token_iv,token_auth_tag,insecure_tls,ca_pem) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        &[
            json!(id),
            json!(user.id),
            json!(label),
            json!(transport),
            json!(target),
            json!(args.to_string()),
            json!(enc.as_ref().map(|e| e.ciphertext.as_str()).unwrap_or("")),
            json!(enc.as_ref().map(|e| e.iv.as_str()).unwrap_or("")),
            json!(enc.as_ref().map(|e| e.auth_tag.as_str()).unwrap_or("")),
            json!(i64::from(insecure)),
            json!(ca_pem),
        ],
    )?;
    let row = state
        .db
        .one(
            "SELECT * FROM mcp_servers WHERE id=? AND user_id=?",
            &[json!(id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::internal("Failed to save MCP server."))?;
    Ok(Json(json!({ "server": sanitize_mcp(&row) })))
}

pub async fn delete_mcp(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
) -> ApiResult {
    let deleted = state.db.execute(
        "DELETE FROM mcp_servers WHERE id=? AND user_id=?",
        &[json!(id), json!(user.id)],
    )?;
    if deleted == 0 {
        return Err(AppError::not_found("MCP server not found."));
    }
    Ok(Json(json!({ "deleted": true })))
}

pub async fn probe_mcp(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
) -> ApiResult {
    let row = state
        .db
        .one(
            "SELECT * FROM mcp_servers WHERE id=? AND user_id=?",
            &[json!(id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("MCP server not found."))?;
    if row["transport"].as_str() != Some("http") {
        return Err(AppError::bad_request(
            "Only Streamable HTTP MCP transport is supported.",
        ));
    }
    let insecure = row["insecure_tls"].as_i64().unwrap_or(0) != 0;
    let ca_pem = row["ca_pem"].as_str().unwrap_or("");
    let client = if ca_pem.trim().is_empty() {
        crate::shared_http_client(insecure)?
    } else {
        crate::tls_client(insecure, ca_pem)?
    };
    let ct = row["token_encrypted"].as_str().unwrap_or("");
    let token = if ct.is_empty() {
        String::new()
    } else {
        state.db.decrypt(
            ct,
            row["token_iv"].as_str().unwrap_or(""),
            row["token_auth_tag"].as_str().unwrap_or(""),
        )?
    };
    let url = row["target"].as_str().unwrap_or("");
    let session_id = initialize_session(&client, url, &token).await;
    let payload = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/list",
        "params": {}
    });
    match send_mcp_rpc(
        &client,
        url,
        &token,
        session_id.as_deref(),
        true,
        &payload,
        Duration::from_secs(10),
    )
    .await
    {
        Ok((status, _, body)) if status.is_success() => {
            let tools = body["result"]["tools"].clone();
            let list = if tools.is_array() { tools } else { json!([]) };
            state.db.execute(
                "UPDATE mcp_servers SET last_status='ok',tools_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?",
                &[json!(list.to_string()), json!(id), json!(user.id)],
            )?;
            Ok(Json(json!({ "status": "ok", "tools": list })))
        }
        Ok((status, _, _)) => {
            state.db.execute(
                "UPDATE mcp_servers SET last_status='error',updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?",
                &[json!(id), json!(user.id)],
            )?;
            Err(AppError::bad_request(format!("MCP tools/list HTTP {status}")))
        }
        Err(err) => Err(err),
    }
}

pub async fn call_mcp_tool(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    if body.get("confirmed").and_then(Value::as_bool) != Some(true) {
        return Err(AppError::new(
            axum::http::StatusCode::PRECONDITION_REQUIRED,
            "Calling an MCP tool requires explicit user confirmation.",
        ));
    }
    let tool_name = body
        .get("tool")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if tool_name.is_empty() {
        return Err(AppError::bad_request("MCP tool name is required."));
    }
    let row = state
        .db
        .one(
            "SELECT * FROM mcp_servers WHERE id=? AND user_id=?",
            &[json!(id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("MCP server not found."))?;
    if row["enabled"].as_i64().unwrap_or(1) == 0 {
        return Err(AppError::bad_request("MCP server is disabled."));
    }
    if row["transport"].as_str() != Some("http") {
        return Err(AppError::bad_request(
            "Direct execution currently supports Streamable HTTP transport only.",
        ));
    }
    let probed_tools: Value = serde_json::from_str(row["tools_json"].as_str().unwrap_or("[]"))
        .unwrap_or_else(|_| json!([]));
    if let Some(arr) = probed_tools.as_array()
        && !arr.is_empty()
        && !arr.iter().any(|t| t["name"].as_str() == Some(tool_name))
    {
        return Err(AppError::bad_request(
            "Requested MCP tool was not discovered during server probe.",
        ));
    }
    let insecure = row["insecure_tls"].as_i64().unwrap_or(0) != 0;
    let ca_pem = row["ca_pem"].as_str().unwrap_or("");
    let client = if ca_pem.trim().is_empty() {
        crate::shared_http_client(insecure)?
    } else {
        crate::tls_client(insecure, ca_pem)?
    };
    let ct = row["token_encrypted"].as_str().unwrap_or("");
    let token = if ct.is_empty() {
        String::new()
    } else {
        state.db.decrypt(
            ct,
            row["token_iv"].as_str().unwrap_or(""),
            row["token_auth_tag"].as_str().unwrap_or(""),
        )?
    };
    let url = row["target"].as_str().unwrap_or("");
    let session_id = initialize_session(&client, url, &token).await;
    let payload = json!({
        "jsonrpc": "2.0",
        "id": 3,
        "method": "tools/call",
        "params": {
            "name": tool_name,
            "arguments": body.get("arguments").cloned().unwrap_or_else(|| json!({})),
        }
    });
    let (status, _, resp_json) = send_mcp_rpc(
        &client,
        url,
        &token,
        session_id.as_deref(),
        true,
        &payload,
        Duration::from_secs(15),
    )
    .await?;
    if !status.is_success() {
        return Err(AppError::bad_request(format!("MCP tools/call HTTP {status}")));
    }
    let text = resp_json.to_string();
    let bounded: String = text.chars().take(24_000).collect();
    let redacted = super::policies::redact_for_user(&state, &user.id, &bounded);
    Ok(Json(json!({ "tool": tool_name, "output": redacted, "readOnly": true })))
}
