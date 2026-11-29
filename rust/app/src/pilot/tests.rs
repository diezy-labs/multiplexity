use crate::{AppError, AppState, User};
use axum::http::{Method, Request, StatusCode};
use axum::{Router, body::Body};
use serde_json::{Value, json};
use tower::ServiceExt;

fn test_app() -> Result<(AppState, Router), AppError> {
    let dir = tempfile::tempdir().map_err(|_| AppError::internal("tempdir failed"))?;
    let state = AppState::new(dir.keep())?;
    let router = super::router().with_state(state.clone());
    Ok((state, router))
}

async fn call(
    router: &Router,
    user: &User,
    method: Method,
    uri: &str,
    body: Option<Value>,
) -> Result<(StatusCode, Value), AppError> {
    let payload = body.map(|v| v.to_string()).unwrap_or_default();
    let mut builder = Request::builder().method(method).uri(uri);
    if !payload.is_empty() {
        builder = builder.header("content-type", "application/json");
    }
    let mut req = builder
        .body(Body::from(payload))
        .map_err(|_| AppError::internal("request build failed"))?;
    req.extensions_mut().insert(user.clone());
    let resp = router
        .clone()
        .oneshot(req)
        .await
        .map_err(|_| AppError::internal("router failed"))?;
    let status = resp.status();
    let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
        .await
        .map_err(|_| AppError::internal("body read failed"))?;
    let json: Value = serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({}));
    Ok((status, json))
}

#[tokio::test]
async fn ticket1_evidence_case_persistence_redaction_and_account_isolation() -> Result<(), AppError> {
    let (_state, router) = test_app()?;
    let alice = User { id: "alice".into(), username: "alice".into() };
    let bob = User { id: "bob".into(), username: "bob".into() };

    let (st, created) = call(
        &router,
        &alice,
        Method::POST,
        "/api/cases",
        Some(json!({ "title": "Pod OOM", "serviceName": "orders", "environment": "staging" })),
    )
    .await?;
    assert_eq!(st, StatusCode::OK);
    let case_id = created["case"]["id"].as_str().unwrap_or("").to_owned();
    assert!(!case_id.is_empty());

    // Empty log rejected
    let (st_empty, _) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{case_id}/evidence"),
        Some(json!({ "content": "   " })),
    )
    .await?;
    assert_eq!(st_empty, StatusCode::BAD_REQUEST);

    // Empty timestamp defaults gracefully and Bearer token is redacted
    let (st_add, added) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{case_id}/evidence"),
        Some(json!({
            "clusterLabel": "ocp-stg",
            "namespace": "orders",
            "pod": "orders-1",
            "sourceTime": "",
            "content": "Authorization: Bearer secret-token-123"
        })),
    )
    .await?;
    assert_eq!(st_add, StatusCode::OK);
    assert_eq!(added["item"]["source_time"], "unavailable");
    assert_eq!(added["item"]["redaction_status"], "redacted");
    assert!(added["item"]["content"].as_str().unwrap_or("").contains("[REDACTED]"));

    // Bob cannot access Alice's case
    let (st_bob, _) = call(&router, &bob, Method::GET, &format!("/api/cases/{case_id}"), None).await?;
    assert_eq!(st_bob, StatusCode::NOT_FOUND);
    Ok(())
}

#[tokio::test]
async fn ticket4_sarif_import_dedup_and_rejects_malformed() -> Result<(), AppError> {
    let (_state, router) = test_app()?;
    let alice = User { id: "alice".into(), username: "alice".into() };
    let (_, created) = call(
        &router,
        &alice,
        Method::POST,
        "/api/cases",
        Some(json!({ "title": "SAST Triage" })),
    )
    .await?;
    let case_id = created["case"]["id"].as_str().unwrap_or("");

    let (st_bad, _) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{case_id}/import-sarif"),
        Some(json!({ "sarif": "{bad json" })),
    )
    .await?;
    assert_eq!(st_bad, StatusCode::BAD_REQUEST);

    let sarif = json!({
        "version": "2.1.0",
        "runs": [{
            "tool": { "driver": { "name": "Checkmarx" } },
            "results": [{
                "ruleId": "SQLI-01",
                "level": "error",
                "message": { "text": "Unsanitized query" },
                "locations": [{ "physicalLocation": { "artifactLocation": { "uri": "src/db.ts" }, "region": { "startLine": 42 } } }]
            }]
        }]
    }).to_string();

    let (st1, r1) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{case_id}/import-sarif"),
        Some(json!({ "sarif": sarif })),
    )
    .await?;
    assert_eq!(st1, StatusCode::OK);
    assert_eq!(r1["imported"], 1);

    let (st2, r2) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{case_id}/import-sarif"),
        Some(json!({ "sarif": sarif })),
    )
    .await?;
    assert_eq!(st2, StatusCode::OK);
    assert_eq!(r2["imported"], 0);
    assert_eq!(r2["duplicates"], 1);
    Ok(())
}

#[tokio::test]
async fn ticket3_git_apply_rejects_traversal_and_applies_safely() -> Result<(), AppError> {
    let (_state, router) = test_app()?;
    let alice = User { id: "alice".into(), username: "alice".into() };
    let repo_dir = tempfile::tempdir().map_err(|_| AppError::internal("tempdir failed"))?;
    let root = repo_dir.path();
    std::process::Command::new("git").args(["init"]).current_dir(root).output().ok();
    std::process::Command::new("git").args(["config", "user.email", "t@example.com"]).current_dir(root).output().ok();
    std::process::Command::new("git").args(["config", "user.name", "Tester"]).current_dir(root).output().ok();
    std::fs::write(root.join("app.txt"), "before\n").ok();
    std::process::Command::new("git").args(["add", "."]).current_dir(root).output().ok();
    std::process::Command::new("git").args(["commit", "-m", "init"]).current_dir(root).output().ok();

    let (st_trav, _) = call(
        &router,
        &alice,
        Method::POST,
        "/api/workspace/git/preview",
        Some(json!({
            "repoPath": root.to_string_lossy(),
            "files": [{ "path": "../escape.txt", "content": "x" }]
        })),
    )
    .await?;
    assert_eq!(st_trav, StatusCode::BAD_REQUEST);

    let (st_apply, applied) = call(
        &router,
        &alice,
        Method::POST,
        "/api/workspace/git/apply",
        Some(json!({
            "repoPath": root.to_string_lossy(),
            "files": [{ "path": "app.txt", "content": "after\n" }]
        })),
    )
    .await?;
    assert_eq!(st_apply, StatusCode::OK);
    assert!(applied["undoCommand"].as_str().unwrap_or("").contains("git checkout -- app.txt"));
    assert_eq!(std::fs::read_to_string(root.join("app.txt")).unwrap_or_default(), "after\n");
    Ok(())
}

#[tokio::test]
async fn ticket7_and_12_restart_policy_and_activity_isolation() -> Result<(), AppError> {
    let (state, router) = test_app()?;
    let alice = User { id: "alice".into(), username: "alice".into() };
    let bob = User { id: "bob".into(), username: "bob".into() };
    let (_, created) = call(
        &router,
        &alice,
        Method::POST,
        "/api/cases",
        Some(json!({ "title": "Ops Restart" })),
    )
    .await?;
    let case_id = created["case"]["id"].as_str().unwrap_or("");

    // Production target rejected
    let (st_prod, _) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{case_id}/restart/preview"),
        Some(json!({ "namespace": "orders", "workload": "api", "environment": "production" })),
    )
    .await?;
    assert_eq!(st_prod, StatusCode::FORBIDDEN);

    // Executing without a real clusterId is rejected (simulatedOutcome backdoor removed).
    let (st_no_cluster, _) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{case_id}/restart/execute"),
        Some(json!({
            "namespace": "orders-stg",
            "workload": "orders-api",
            "environment": "staging",
            "simulatedOutcome": "success"
        })),
    )
    .await?;
    assert_eq!(st_no_cluster, StatusCode::BAD_REQUEST);

    // Start a tiny local mock OpenShift API server responding 200 on orders-api and 403 on denied-api.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| AppError::internal("mock bind failed"))?;
    let addr = listener.local_addr().map_err(|_| AppError::internal("mock addr failed"))?;
    let server = tokio::spawn(async move {
        use axum::{Router as AxRouter, routing::patch};
        let mock = AxRouter::new().route(
            "/apis/apps/v1/namespaces/{ns}/deployments/{name}",
            patch(|axum::extract::Path((_ns, name)): axum::extract::Path<(String, String)>| async move {
                if name == "denied-api" {
                    (StatusCode::FORBIDDEN, axum::Json(json!({"message":"forbidden"})))
                } else {
                    (StatusCode::OK, axum::Json(json!({"metadata":{"name":name}})))
                }
            }),
        );
        let _ = axum::serve(listener, mock).await;
    });

    let tok = state.db.encrypt("mock-ocp-token")?;
    state.db.execute(
        "INSERT INTO openshift_clusters(id,user_id,label,console_url,api_url,token_encrypted,token_iv,token_auth_tag,insecure_tls) VALUES(?,?,?,?,?,?,?,?,?)",
        &[
            json!("ocp-1"),
            json!(alice.id),
            json!("staging-ocp"),
            json!(format!("http://{addr}")),
            json!(format!("http://{addr}")),
            json!(tok.ciphertext),
            json!(tok.iv),
            json!(tok.auth_tag),
            json!(0),
        ],
    )?;

    for (workload, expected_status) in [("orders-api", "success"), ("denied-api", "denied")] {
        let (st, res) = call(
            &router,
            &alice,
            Method::POST,
            &format!("/api/cases/{case_id}/restart/execute"),
            Some(json!({
                "clusterId": "ocp-1",
                "clusterLabel": "staging-ocp",
                "namespace": "orders-stg",
                "workload": workload,
                "environment": "staging"
            })),
        )
        .await?;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(res["receipt"]["status"], expected_status);
    }
    server.abort();

    let (st_act, act) = call(&router, &alice, Method::GET, "/api/activity", None).await?;
    assert_eq!(st_act, StatusCode::OK);
    assert_eq!(act["receipts"].as_array().map(|a| a.len()), Some(2));

    let (_, bob_act) = call(&router, &bob, Method::GET, "/api/activity", None).await?;
    assert_eq!(bob_act["receipts"].as_array().map(|a| a.len()), Some(0));
    Ok(())
}

#[tokio::test]
async fn ticket14_worktree_check_and_apply_diff() -> Result<(), AppError> {
    let (_state, router) = test_app()?;
    let alice = User { id: "alice".into(), username: "alice".into() };
    let repo_dir = tempfile::tempdir().map_err(|_| AppError::internal("tempdir failed"))?;
    let root = repo_dir.path();
    std::process::Command::new("git").args(["init"]).current_dir(root).output().ok();
    std::process::Command::new("git").args(["config", "user.email", "t@example.com"]).current_dir(root).output().ok();
    std::process::Command::new("git").args(["config", "user.name", "Tester"]).current_dir(root).output().ok();
    std::fs::write(root.join("hello.txt"), "line1\nline2\n").ok();
    std::process::Command::new("git").args(["add", "."]).current_dir(root).output().ok();
    std::process::Command::new("git").args(["commit", "-m", "init"]).current_dir(root).output().ok();

    let diff = "--- a/hello.txt\n+++ b/hello.txt\n@@ -1,2 +1,2 @@\n line1\n-line2\n+line2-fixed\n";
    let (st_bad_cmd, _) = call(
        &router,
        &alice,
        Method::POST,
        "/api/workspace/git/worktree-check",
        Some(json!({ "repoPath": root.to_string_lossy(), "diffText": diff, "testCommand": "rm -rf /" })),
    )
    .await?;
    assert_eq!(st_bad_cmd, StatusCode::FORBIDDEN);

    let (st_ok, res_ok) = call(
        &router,
        &alice,
        Method::POST,
        "/api/workspace/git/worktree-check",
        Some(json!({ "repoPath": root.to_string_lossy(), "diffText": diff })),
    )
    .await?;
    assert_eq!(st_ok, StatusCode::OK);
    assert_eq!(res_ok["applicable"], true);

    let (st_apply, applied) = call(
        &router,
        &alice,
        Method::POST,
        "/api/workspace/git/apply-diff",
        Some(json!({ "repoPath": root.to_string_lossy(), "diffText": diff })),
    )
    .await?;
    assert_eq!(st_apply, StatusCode::OK);
    assert!(applied["actualDiff"].as_str().unwrap_or("").contains("line2-fixed"));
    Ok(())
}

#[tokio::test]
async fn ticket16_18_20_24_parsers_policies_ops_and_mcp() -> Result<(), AppError> {
    let (_state, router) = test_app()?;
    let alice = User { id: "alice".into(), username: "alice".into() };

    let (b_sum, b_meta) = super::connectors::format_bamboo_summary(
        &json!({
            "buildState": "Failed",
            "plan": { "shortName": "main" },
            "vcsRevisionKey": "abc123",
            "stages": { "stage": [{ "results": { "result": [{ "buildState": "Failed", "planName": "Unit", "buildResultKey": "P-1" }] } }] }
        }),
        "P-1",
    );
    assert!(b_sum.contains("Failed"));
    assert_eq!(b_meta["commit"], "abc123");

    let (s_sum, s_meta) = super::connectors::format_sonarqube_summary(
        &json!({ "projectStatus": { "status": "ERROR", "conditions": [{ "status": "ERROR", "metricKey": "bugs", "actualValue": "2", "errorThreshold": "0" }] } }),
        "orders",
    );
    assert!(s_sum.contains("ERROR"));
    assert_eq!(s_meta["qualityGate"], "ERROR");

    // Policies: invalid regex rejected, valid custom redaction applied
    let (st_bad_re, _) = call(
        &router,
        &alice,
        Method::PUT,
        "/api/policies",
        Some(json!({ "customRedactionPatterns": ["([unclosed"] })),
    )
    .await?;
    assert_eq!(st_bad_re, StatusCode::BAD_REQUEST);

    let (st_pol, _) = call(
        &router,
        &alice,
        Method::PUT,
        "/api/policies",
        Some(json!({
            "allowedNonprodEnvs": ["staging", "sit"],
            "customRedactionPatterns": ["CORP-[0-9]{4}"],
            "maxAiPayloadChars": 8000,
            "allowedTestCommands": ["cargo test"]
        })),
    )
    .await?;
    assert_eq!(st_pol, StatusCode::OK);

    let (_, created) = call(&router, &alice, Method::POST, "/api/cases", Some(json!({ "title": "Policy Test" }))).await?;
    let cid = created["case"]["id"].as_str().unwrap_or("");
    let (_, added) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{cid}/evidence"),
        Some(json!({ "content": "token CORP-1234 failed" })),
    )
    .await?;
    let eid = added["item"]["id"].as_str().unwrap_or("");
    let (_, prev) = call(
        &router,
        &alice,
        Method::POST,
        "/api/ai/preview",
        Some(json!({ "caseId": cid, "evidenceIds": [eid], "message": "cek" })),
    )
    .await?;
    assert!(prev["redactedPayload"].as_str().unwrap_or("").contains("[REDACTED]"));

    // Ops preview rejects production
    let (st_ops, _) = call(
        &router,
        &alice,
        Method::POST,
        "/api/ops/preview",
        Some(json!({ "opType": "vm_service", "target": "nginx", "environment": "production" })),
    )
    .await?;
    assert_eq!(st_ops, StatusCode::FORBIDDEN);

    // MCP call requires explicit confirmation
    let (st_mcp_save, mcp_res) = call(
        &router,
        &alice,
        Method::POST,
        "/api/mcp",
        Some(json!({ "label": "SAC MCP", "transport": "http", "target": "https://mcp.internal/rpc" })),
    )
    .await?;
    assert_eq!(st_mcp_save, StatusCode::OK);
    let mid = mcp_res["server"]["id"].as_str().unwrap_or("");
    let (st_mcp_call, _) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/mcp/{mid}/call"),
        Some(json!({ "tool": "get_scan", "confirmed": false })),
    )
    .await?;
    assert_eq!(st_mcp_call, StatusCode::PRECONDITION_REQUIRED);
    Ok(())
}

#[tokio::test]
async fn ssrf_and_direct_receipt_controls_block_metadata_and_audit_mutations() -> Result<(), AppError> {
    let (state, router) = test_app()?;
    let alice = User { id: "alice".into(), username: "alice".into() };

    for bad_url in [
        "http://169.254.169.254/latest/meta-data",
        "http://0.0.0.0:8080",
        "http://user:pass@internal.local",
        "https://host.local?token=leak",
    ] {
        let (st_conn, _) = call(
            &router,
            &alice,
            Method::POST,
            "/api/connectors",
            Some(json!({ "kind": "jira", "label": "bad", "baseUrl": bad_url, "token": "t" })),
        )
        .await?;
        assert_eq!(st_conn, StatusCode::BAD_REQUEST, "connector accepted {bad_url}");

        let (st_mcp, _) = call(
            &router,
            &alice,
            Method::POST,
            "/api/mcp",
            Some(json!({ "label": "bad-mcp", "transport": "http", "target": bad_url })),
        )
        .await?;
        assert_eq!(st_mcp, StatusCode::BAD_REQUEST, "mcp accepted {bad_url}");
    }

    // Mock 500 server -> restart_execute records "unknown" receipt
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| AppError::internal("mock bind failed"))?;
    let addr = listener.local_addr().map_err(|_| AppError::internal("mock addr failed"))?;
    let server = tokio::spawn(async move {
        use axum::{Router as AxRouter, routing::patch};
        let mock = AxRouter::new().route(
            "/apis/apps/v1/namespaces/{ns}/deployments/{name}",
            patch(|| async { (StatusCode::INTERNAL_SERVER_ERROR, axum::Json(json!({"message":"boom"}))) }),
        );
        let _ = axum::serve(listener, mock).await;
    });
    let tok = state.db.encrypt("mock-ocp-token")?;
    state.db.execute(
        "INSERT INTO openshift_clusters(id,user_id,label,console_url,api_url,token_encrypted,token_iv,token_auth_tag,insecure_tls) VALUES(?,?,?,?,?,?,?,?,?)",
        &[
            json!("ocp-err"),
            json!(alice.id),
            json!("stg"),
            json!(format!("http://{addr}")),
            json!(format!("http://{addr}")),
            json!(tok.ciphertext),
            json!(tok.iv),
            json!(tok.auth_tag),
            json!(0),
        ],
    )?;
    let (_, created) = call(&router, &alice, Method::POST, "/api/cases", Some(json!({ "title": "Err Case" }))).await?;
    let cid = created["case"]["id"].as_str().unwrap_or("");
    let (st_exec, exec_res) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{cid}/restart/execute"),
        Some(json!({ "clusterId": "ocp-err", "namespace": "orders-stg", "workload": "api", "environment": "staging" })),
    )
    .await?;
    assert_eq!(st_exec, StatusCode::OK);
    assert_eq!(exec_res["receipt"]["status"], "unknown");
    let full_router = crate::integrations::router()
        .merge(super::router())
        .with_state(state.clone());
    let listener2 = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| AppError::internal("mock bind failed"))?;
    let addr2 = listener2.local_addr().map_err(|_| AppError::internal("mock addr failed"))?;
    let kong_server = tokio::spawn(async move {
        use axum::{Router as AxRouter, routing::{get, post}};
        let mock = AxRouter::new()
            .route("/", get(|| async { axum::Json(json!({"version":"3.4.0"})) }))
            .route("/services", post(|| async { axum::Json(json!({"id":"svc-1","name":"orders"})) }));
        let _ = axum::serve(listener2, mock).await;
    });
    let (st_kong_conn, _) = call(
        &full_router,
        &alice,
        Method::PUT,
        "/api/konga",
        Some(json!({ "adminUrl": format!("http://{addr2}"), "token": "kong-tok" })),
    )
    .await?;
    assert_eq!(st_kong_conn, StatusCode::OK);

    // Direct mutation with blocked production environment rejected (403) and recorded as denied
    let (st_kong_prod, _) = call(
        &full_router,
        &alice,
        Method::POST,
        "/api/konga",
        Some(json!({ "entity": "services", "environment": "production", "data": { "name": "orders", "url": "https://orders.local" } })),
    )
    .await?;
    assert_eq!(st_kong_prod, StatusCode::FORBIDDEN);

    // Direct mutation on staging succeeds and records OperationReceipt
    let (st_kong_stg, _) = call(
        &full_router,
        &alice,
        Method::POST,
        "/api/konga",
        Some(json!({ "entity": "services", "environment": "staging", "data": { "name": "orders", "url": "https://orders.local" } })),
    )
    .await?;
    assert_eq!(st_kong_stg, StatusCode::OK);

    let (_, act) = call(&full_router, &alice, Method::GET, "/api/activity?target=orders", None).await?;
    let receipts = act["receipts"].as_array().cloned().unwrap_or_default();
    assert!(receipts.iter().any(|r| r["action_type"] == "kong_mutate" && r["status"] == "denied"));
    assert!(receipts.iter().any(|r| r["action_type"] == "kong_mutate" && r["status"] == "success"));
    kong_server.abort();
    server.abort();
    Ok(())
}

type RecordedMcpCall = (String, Option<String>, Option<String>);

#[tokio::test]
async fn mcp_streamable_http_handshake_and_probe_guard() -> Result<(), AppError> {
    use axum::{Router as AxRouter, http::HeaderMap, response::IntoResponse, routing::post};
    use std::sync::{Arc, Mutex};
    let seen_headers: Arc<Mutex<Vec<RecordedMcpCall>>> = Arc::default();
    let seen_clone = seen_headers.clone();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| AppError::internal("mock bind failed"))?;
    let addr = listener.local_addr().map_err(|_| AppError::internal("mock addr failed"))?;
    let server = tokio::spawn(async move {
        let mock = AxRouter::new().route(
            "/mcp",
            post(move |headers: HeaderMap, axum::Json(payload): axum::Json<Value>| {
                let seen = seen_clone.clone();
                async move {
                    let method = payload["method"].as_str().unwrap_or("").to_owned();
                    let sid = headers.get("mcp-session-id").and_then(|v| v.to_str().ok()).map(String::from);
                    let ver = headers.get("mcp-protocol-version").and_then(|v| v.to_str().ok()).map(String::from);
                    if let Ok(mut list) = seen.lock() {
                        list.push((method.clone(), sid, ver));
                    }
                    match method.as_str() {
                        "initialize" => (
                            StatusCode::OK,
                            [("mcp-session-id", "sess-42"), ("content-type", "application/json")],
                            json!({"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-11-25"}}).to_string(),
                        )
                            .into_response(),
                        "notifications/initialized" => (StatusCode::ACCEPTED, "").into_response(),
                        "tools/list" => (
                            StatusCode::OK,
                            [("content-type", "application/json")],
                            json!({"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"list_issues","description":"List issues"}]}}).to_string(),
                        )
                            .into_response(),
                        "tools/call" => (
                            StatusCode::OK,
                            [("content-type", "text/event-stream")],
                            "data: {\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"content\":\"Bearer top-secret\"}}\n\n".to_owned(),
                        )
                            .into_response(),
                        _ => (StatusCode::BAD_REQUEST, "{}").into_response(),
                    }
                }
            }),
        );
        let _ = axum::serve(listener, mock).await;
    });

    let (_state, router) = test_app()?;
    let alice = User { id: "alice".into(), username: "alice".into() };
    let (_, saved) = call(
        &router,
        &alice,
        Method::POST,
        "/api/mcp",
        Some(json!({ "label": "Local MCP", "transport": "http", "target": format!("http://{addr}/mcp") })),
    )
    .await?;
    let mid = saved["server"]["id"].as_str().unwrap_or("");

    // Calling before probe must be rejected
    let (st_unprobed, _) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/mcp/{mid}/call"),
        Some(json!({ "tool": "list_issues", "confirmed": true })),
    )
    .await?;
    assert_eq!(st_unprobed, StatusCode::BAD_REQUEST);

    let (st_probe, probe_res) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/mcp/{mid}/probe"),
        Some(json!({})),
    )
    .await?;
    assert_eq!(st_probe, StatusCode::OK);
    assert_eq!(probe_res["tools"][0]["name"], "list_issues");

    // Calling unknown tool rejected
    let (st_unknown_tool, _) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/mcp/{mid}/call"),
        Some(json!({ "tool": "drop_db", "confirmed": true })),
    )
    .await?;
    assert_eq!(st_unknown_tool, StatusCode::BAD_REQUEST);

    let (st_call, call_res) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/mcp/{mid}/call"),
        Some(json!({ "tool": "list_issues", "confirmed": true })),
    )
    .await?;
    assert_eq!(st_call, StatusCode::OK);
    assert!(call_res["output"].as_str().unwrap_or("").contains("Bearer [REDACTED]"));

    let recorded = seen_headers.lock().map(|g| g.clone()).unwrap_or_default();
    assert!(recorded.iter().any(|(m, sid, ver)| m == "tools/call" && sid.as_deref() == Some("sess-42") && ver.as_deref() == Some("2025-11-25")));
    server.abort();
    Ok(())
}

#[tokio::test]
async fn git_apply_rejects_symlink_and_handles_new_file_undo() -> Result<(), AppError> {
    let (_state, router) = test_app()?;
    let alice = User { id: "alice".into(), username: "alice".into() };
    let repo_dir = tempfile::tempdir().map_err(|_| AppError::internal("tempdir failed"))?;
    let root = repo_dir.path();
    std::process::Command::new("git").args(["init"]).current_dir(root).output().ok();
    std::process::Command::new("git").args(["config", "user.email", "t@example.com"]).current_dir(root).output().ok();
    std::process::Command::new("git").args(["config", "user.name", "Tester"]).current_dir(root).output().ok();
    std::fs::write(root.join("base.txt"), "base\n").ok();
    std::process::Command::new("git").args(["add", "."]).current_dir(root).output().ok();
    std::process::Command::new("git").args(["commit", "-m", "init"]).current_dir(root).output().ok();

    let symlink_diff = "diff --git a/evil b/evil\nnew file mode 120000\n--- /dev/null\n+++ b/evil\n@@ -0,0 +1 @@\n+/etc/passwd\n";
    let (st_sym, _) = call(
        &router,
        &alice,
        Method::POST,
        "/api/workspace/git/worktree-check",
        Some(json!({ "repoPath": root.to_string_lossy(), "diffText": symlink_diff })),
    )
    .await?;
    assert_eq!(st_sym, StatusCode::BAD_REQUEST);

    let rename_diff = "diff --git a/base.txt b/../escape.txt\nrename from base.txt\nrename to ../escape.txt\n";
    let (st_ren, _) = call(
        &router,
        &alice,
        Method::POST,
        "/api/workspace/git/worktree-check",
        Some(json!({ "repoPath": root.to_string_lossy(), "diffText": rename_diff })),
    )
    .await?;
    assert_eq!(st_ren, StatusCode::BAD_REQUEST);

    // apply_patch with both modified and new file produces split undoCommand and undo_patch cleans up new file
    let (st_apply, applied) = call(
        &router,
        &alice,
        Method::POST,
        "/api/workspace/git/apply",
        Some(json!({
            "repoPath": root.to_string_lossy(),
            "files": [
                { "path": "base.txt", "content": "updated\n" },
                { "path": "created.txt", "content": "hello\n" }
            ]
        })),
    )
    .await?;
    assert_eq!(st_apply, StatusCode::OK);
    let undo_cmd = applied["undoCommand"].as_str().unwrap_or("");
    assert!(undo_cmd.contains("git checkout -- base.txt"));
    assert!(undo_cmd.contains("rm -f -- created.txt"));
    assert!(root.join("created.txt").exists());

    let (st_undo, _) = call(
        &router,
        &alice,
        Method::POST,
        "/api/workspace/git/undo",
        Some(json!({ "repoPath": root.to_string_lossy(), "paths": ["base.txt", "created.txt"] })),
    )
    .await?;
    assert_eq!(st_undo, StatusCode::OK);
    assert_eq!(
        std::fs::read_to_string(root.join("base.txt"))
            .unwrap_or_default()
            .replace("\r\n", "\n"),
        "base\n"
    );
    assert!(!root.join("created.txt").exists());
    Ok(())
}
