use crate::{ApiResult, AppError, AppState, User};
use axum::{
    Extension, Json,
    extract::{Path, State},
};
use serde_json::{Value, json};
use std::{
    path::{Path as StdPath, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use uuid::Uuid;

const MCP_PROTOCOL_VERSION: &str = "2025-11-25";
const MAX_TOOL_PAGES: usize = 10;
const MAX_TOOLS: usize = 200;
const MAX_CALL_OUTPUT_CHARS: usize = 24_000;
const MAX_STDIO_BYTES: usize = 2_000_000;

fn tool_is_read_only(tool: &Value) -> bool {
    let annotations = &tool["annotations"];
    annotations["readOnlyHint"] == true
        && annotations.get("destructiveHint").is_none_or(|hint| hint == false)
}

fn public_tools(tools: &Value) -> Vec<Value> {
    let Some(tools) = tools.as_array() else { return Vec::new() };
    tools.iter().filter_map(|tool| {
        let name = tool["name"].as_str().filter(|name| !name.is_empty())?;
        let unique = tools.iter().filter(|entry| entry["name"].as_str() == Some(name)).count() == 1;
        let mut public = tool.clone();
        public["readOnly"] = json!(unique && tool_is_read_only(tool));
        Some(public)
    }).collect()
}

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
        "tools": public_tools(&tools),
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

fn stdio_allowed() -> bool {
    std::env::var("MULTIPLEXITY_ALLOW_MCP_STDIO").as_deref() == Ok("1")
}

fn validate_stdio_exec(target: &str, args: &Value) -> Result<(PathBuf, Vec<String>), AppError> {
    if !stdio_allowed() {
        return Err(AppError::forbidden(
            "Local stdio MCP transport is disabled; set MULTIPLEXITY_ALLOW_MCP_STDIO=1 to opt in.",
        ));
    }
    if target.len() > 400
        || target.contains(['\0', '\r', '\n'])
        || target.starts_with(r"\\")
    {
        return Err(AppError::bad_request("Invalid stdio MCP executable path."));
    }
    let path = PathBuf::from(target);
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
        || !path.is_file()
    {
        return Err(AppError::bad_request(
            "stdio MCP target must be an existing absolute executable path.",
        ));
    }
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if matches!(
        file_name.as_str(),
        "cmd" | "cmd.exe" | "powershell" | "powershell.exe" | "pwsh" | "pwsh.exe" | "sh" | "bash"
    ) {
        return Err(AppError::forbidden(
            "Shell interpreters are not permitted for stdio MCP.",
        ));
    }
    let allowed = if let Ok(custom) = std::env::var("MULTIPLEXITY_MCP_STDIO_ALLOWLIST") {
        let canonical = path.canonicalize().unwrap_or_else(|_| path.clone());
        custom
            .split([',', ';'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .any(|entry| {
                entry.eq_ignore_ascii_case(&file_name)
                    || StdPath::new(entry)
                        .canonicalize()
                        .is_ok_and(|c| c == canonical)
            })
    } else {
        matches!(
            file_name.as_str(),
            "node" | "node.exe" | "npx" | "npx.cmd" | "uvx" | "uvx.exe" | "python" | "python.exe" | "python3" | "docker" | "docker.exe"
        )
    };
    if !allowed {
        return Err(AppError::forbidden(
            "stdio MCP executable is not on the allowlist.",
        ));
    }
    let arg_list = args
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if arg_list.len() > 20
        || arg_list
            .iter()
            .any(|a| a.len() > 256 || a.contains(['\0', '\r', '\n']))
    {
        return Err(AppError::bad_request("Invalid stdio MCP arguments."));
    }
    Ok((path, arg_list))
}

async fn run_stdio_rpc(
    exe: &StdPath,
    args: &[String],
    request: Value,
    timeout: Duration,
) -> Result<Value, AppError> {
    let expected_id = request["id"].as_u64().unwrap_or(0);
    let mut cmd = tokio::process::Command::new(exe);
    cmd.args(args)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    if let Some(path_env) = std::env::var_os("PATH") {
        cmd.env("PATH", path_env);
    }
    #[cfg(windows)]
    {
        if let Some(sysroot) = std::env::var_os("SystemRoot") {
            cmd.env("SystemRoot", sysroot);
        }
        if let Some(windir) = std::env::var_os("WINDIR") {
            cmd.env("WINDIR", windir);
        }
    }
    let mut child = cmd
        .spawn()
        .map_err(|_| AppError::bad_request("Failed to start stdio MCP server."))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| AppError::internal("stdio stdin unavailable."))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::internal("stdio stdout unavailable."))?;

    let init = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": { "name": "multiplexity", "version": env!("CARGO_PKG_VERSION") }
        }
    });
    let notif = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
    let wire = format!("{init}\n{notif}\n{request}\n");
    let work = async {
        stdin
            .write_all(wire.as_bytes())
            .await
            .map_err(|_| AppError::bad_request("Failed to write to stdio MCP server."))?;
        let _ = stdin.shutdown().await;
        drop(stdin);

        let mut reader = BufReader::new(stdout.take(MAX_STDIO_BYTES as u64));
        let mut line = String::new();
        let mut fallback = None;
        while reader.read_line(&mut line).await.unwrap_or(0) > 0 {
            let trimmed = line.trim();
            if !trimmed.is_empty()
                && let Ok(parsed) = serde_json::from_str::<Value>(trimmed)
            {
                if parsed["id"].as_u64() == Some(expected_id) {
                    return Ok(parsed);
                }
                fallback = Some(parsed);
            }
            line.clear();
        }
        fallback.ok_or_else(|| AppError::bad_request("stdio MCP server returned no response."))
    };
    let result = tokio::time::timeout(timeout, work)
        .await
        .map_err(|_| AppError::bad_request("stdio MCP request timed out."))?;
    let _ = child.kill().await;
    result
}

pub async fn save_mcp(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Json(body): Json<Value>,
) -> ApiResult {
    let label = body.get("label").and_then(Value::as_str).unwrap_or("").trim();
    let transport = body.get("transport").and_then(Value::as_str).unwrap_or("http");
    let raw_target = body.get("target").and_then(Value::as_str).unwrap_or("").trim();
    let args = body.get("args").cloned().unwrap_or_else(|| json!([]));
    if label.is_empty() || raw_target.is_empty() || !matches!(transport, "http" | "stdio") {
        return Err(AppError::bad_request(
            "Label, valid transport, and target are required.",
        ));
    }
    let (target, insecure, ca_pem) = if transport == "stdio" {
        let (exe, clean_args) = validate_stdio_exec(raw_target, &args)?;
        let _ = clean_args;
        (exe.to_string_lossy().into_owned(), false, "")
    } else {
        let validated = crate::integrations::valid_url(raw_target)?;
        let insecure = body.get("insecureTls").and_then(Value::as_bool).unwrap_or(false);
        let ca_pem = body.get("caPem").and_then(Value::as_str).unwrap_or("").trim();
        let _ = crate::tls_client(insecure, ca_pem)?;
        (validated, insecure, ca_pem)
    };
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
    let transport = row["transport"].as_str().unwrap_or("http");
    if transport == "stdio" {
        let raw_args: Value = serde_json::from_str(row["args_json"].as_str().unwrap_or("[]"))
            .unwrap_or_else(|_| json!([]));
        let (exe, clean_args) = validate_stdio_exec(row["target"].as_str().unwrap_or(""), &raw_args)?;
        let resp_body = run_stdio_rpc(
            &exe,
            &clean_args,
            json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }),
            Duration::from_secs(10),
        )
        .await?;
        let list: Vec<Value> = resp_body["result"]["tools"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .take(MAX_TOOLS)
            .collect();
        let tools_val = json!(list);
        state.db.execute(
            "UPDATE mcp_servers SET last_status='ok',tools_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?",
            &[json!(tools_val.to_string()), json!(id), json!(user.id)],
        )?;
        return Ok(Json(json!({ "status": "ok", "tools": public_tools(&tools_val), "pages": 1, "truncated": false })));
    }
    if transport != "http" {
        return Err(AppError::bad_request(
            "Only Streamable HTTP MCP transport is supported.",
        ));
    }
    let url = crate::integrations::check_outbound_dns(row["target"].as_str().unwrap_or("")).await?;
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
    let session_id = initialize_session(&client, &url, &token).await;
    let mut all_tools: Vec<Value> = Vec::new();
    let mut cursor: Option<String> = None;
    let mut pages = 0usize;
    let mut truncated = false;
    loop {
        if pages >= MAX_TOOL_PAGES || all_tools.len() >= MAX_TOOLS {
            truncated = true;
            break;
        }
        let params = match &cursor {
            Some(c) => json!({ "cursor": c }),
            None => json!({}),
        };
        let payload = json!({
            "jsonrpc": "2.0",
            "id": 2 + pages as u64,
            "method": "tools/list",
            "params": params,
        });
        match send_mcp_rpc(
            &client,
            &url,
            &token,
            session_id.as_deref(),
            true,
            &payload,
            Duration::from_secs(10),
        )
        .await
        {
            Ok((status, _, body)) if status.is_success() => {
                pages += 1;
                if let Some(arr) = body["result"]["tools"].as_array() {
                    for tool in arr {
                        if all_tools.len() >= MAX_TOOLS {
                            truncated = true;
                            break;
                        }
                        all_tools.push(tool.clone());
                    }
                }
                let next = body["result"]["nextCursor"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if let Some(next_cursor) = next
                    && !truncated
                    && cursor.as_deref() != Some(next_cursor)
                {
                    cursor = Some(next_cursor.to_owned());
                } else {
                    break;
                }
            }
            Ok((status, _, _)) => {
                state.db.execute(
                    "UPDATE mcp_servers SET last_status='error',updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?",
                    &[json!(id), json!(user.id)],
                )?;
                return Err(AppError::bad_request(format!("MCP tools/list HTTP {status}")));
            }
            Err(err) => return Err(err),
        }
    }
    let list = json!(all_tools);
    state.db.execute(
        "UPDATE mcp_servers SET last_status='ok',tools_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?",
        &[json!(list.to_string()), json!(id), json!(user.id)],
    )?;
    Ok(Json(json!({ "status": "ok", "tools": public_tools(&list), "pages": pages, "truncated": truncated })))
}

fn extract_mcp_call_output(
    resp_json: &Value,
    redactor: &super::policies::UserRedactor,
) -> (bool, String, Value) {
    let result = &resp_json["result"];
    let is_error = result["isError"].as_bool().unwrap_or(false);
    let mut structured = result["structuredContent"].clone();
    redactor.redact_json(&mut structured, true);
    let output_text = match result.get("content") {
        Some(Value::Array(blocks)) => blocks
            .iter()
            .map(|block| {
                if let Some(text) = block["text"].as_str() {
                    redactor.redact(text)
                } else {
                    let mut safe_block = block.clone();
                    redactor.redact_json(&mut safe_block, true);
                    safe_block.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Some(Value::String(text)) => redactor.redact(text),
        _ if !structured.is_null() => structured.to_string(),
        _ => String::new(),
    };
    (is_error, output_text, structured)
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
    let probed_tools: Value = serde_json::from_str(row["tools_json"].as_str().unwrap_or("[]"))
        .unwrap_or_else(|_| json!([]));
    let mut matching = probed_tools
        .as_array()
        .into_iter()
        .flatten()
        .filter(|tool| tool["name"].as_str() == Some(tool_name));
    let Some(tool) = matching.next() else {
        return Err(AppError::bad_request(
            "Requested MCP tool was not discovered during server probe.",
        ));
    };
    if matching.next().is_some() || !tool_is_read_only(tool) {
        return Err(AppError::forbidden(
            "MCP execution requires an unambiguous read-only tool. Review the server tools and probe again.",
        ));
    }
    let rpc_payload = json!({
        "jsonrpc": "2.0",
        "id": 3,
        "method": "tools/call",
        "params": {
            "name": tool_name,
            "arguments": body.get("arguments").cloned().unwrap_or_else(|| json!({})),
        }
    });
    let transport = row["transport"].as_str().unwrap_or("http");
    let resp_json = if transport == "stdio" {
        let raw_args: Value = serde_json::from_str(row["args_json"].as_str().unwrap_or("[]"))
            .unwrap_or_else(|_| json!([]));
        let (exe, clean_args) = validate_stdio_exec(row["target"].as_str().unwrap_or(""), &raw_args)?;
        run_stdio_rpc(&exe, &clean_args, rpc_payload, Duration::from_secs(15)).await?
    } else if transport == "http" {
        let url =
            crate::integrations::check_outbound_dns(row["target"].as_str().unwrap_or("")).await?;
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
        let session_id = initialize_session(&client, &url, &token).await;
        let (status, _, resp_json) = send_mcp_rpc(
            &client,
            &url,
            &token,
            session_id.as_deref(),
            true,
            &rpc_payload,
            Duration::from_secs(15),
        )
        .await?;
        if !status.is_success() {
            return Err(AppError::bad_request(format!("MCP tools/call HTTP {status}")));
        }
        resp_json
    } else {
        return Err(AppError::bad_request("Unsupported MCP transport."));
    };
    if let Some(rpc_err) = resp_json.get("error").filter(|v| !v.is_null()) {
        let msg = rpc_err["message"]
            .as_str()
            .unwrap_or("MCP server returned a JSON-RPC error.");
        return Err(AppError::bad_request(super::policies::redact_for_user(
            &state, &user.id, msg,
        )));
    }
    let redactor = super::policies::redactor(&state, &user.id);
    let (is_error, redacted, structured) = extract_mcp_call_output(&resp_json, &redactor);
    // Read-only by construction; the receipt keeps the call traceable in Activity.
    // Best effort: a failed audit write must not discard the output of a call that already succeeded.
    if let Err(err) = super::ops::record_receipt(
        &state,
        &user,
        None,
        "mcp_call",
        &id,
        row["label"].as_str().unwrap_or(""),
        "",
        tool_name,
        "MCP read-only",
        "",
        if is_error { "unknown" } else { "success" },
        if is_error { "Read-only MCP tool returned an error." } else { "Read-only MCP tool call completed." },
        "Output redacted and capped; arguments are not stored.",
    ) {
        eprintln!("mcp_call receipt not recorded: {}", err.message);
    }
    let truncated = redacted.chars().count() > MAX_CALL_OUTPUT_CHARS;
    let bounded: String = redacted.chars().take(MAX_CALL_OUTPUT_CHARS).collect();
    Ok(Json(json!({
        "tool": tool_name,
        "isError": is_error,
        "output": bounded,
        "structuredContent": structured,
        "truncated": truncated,
        "readOnly": true,
    })))
}
