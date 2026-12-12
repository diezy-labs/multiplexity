use crate::{AppError, AppState, User};
use axum::http::{Method, Request, StatusCode};
use axum::{Router, body::Body};
use serde_json::{Value, json};
use tower::ServiceExt;

fn test_app() -> Result<(AppState, Router), AppError> {
    let dir = tempfile::tempdir().map_err(|_| AppError::internal("tempdir failed"))?;
    // Use an in-memory store in unit tests so Cargo runs do not leak entries into Windows Credential Manager.
    let state = AppState {
        db: std::sync::Arc::new(crate::store::Store::memory()?),
        data_dir: dir.keep(),
        client: reqwest::Client::new(),
        origin: std::sync::Arc::new(std::sync::RwLock::new(String::new())),
        external_open: None,
        host_notify: None,
        review_previews: std::sync::Arc::default(),
        events: std::sync::Arc::default(),
    };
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

    // Preview without a clusterId is rejected: it would otherwise read some other cluster's env.
    let (st_no_cluster_preview, _) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{case_id}/restart/preview"),
        Some(json!({ "namespace": "orders", "workload": "api", "environment": "staging" })),
    )
    .await?;
    assert_eq!(st_no_cluster_preview, StatusCode::BAD_REQUEST);

    // Unknown cluster has no stored env, so it is denied with the "set Environment" hint.
    let (st_unknown, unknown_body) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{case_id}/restart/preview"),
        Some(json!({ "clusterId": "nope", "namespace": "orders", "workload": "api", "environment": "staging" })),
    )
    .await?;
    assert_eq!(st_unknown, StatusCode::FORBIDDEN);
    assert!(unknown_body["error"].as_str().unwrap_or("").contains("Set Environment"));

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
        "INSERT INTO openshift_clusters(id,user_id,label,console_url,api_url,token_encrypted,token_iv,token_auth_tag,insecure_tls,environment) VALUES(?,?,?,?,?,?,?,?,?,'staging')",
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

    let restart_body = |workload: &str, token: &str| {
        json!({
            "clusterId": "ocp-1",
            "clusterLabel": "client-label-ignored",
            "namespace": "orders-stg",
            "workload": workload,
            "previewToken": token,
        })
    };
    // Execute without a preview token is refused and leaves no receipt.
    let (st_no_token, _) = call(
        &router, &alice, Method::POST,
        &format!("/api/cases/{case_id}/restart/execute"), Some(restart_body("orders-api", "")),
    )
    .await?;
    assert_eq!(st_no_token, StatusCode::FORBIDDEN);

    for (workload, expected_status) in [("orders-api", "success"), ("denied-api", "denied")] {
        let (st_prev, prev) = call(
            &router, &alice, Method::POST,
            &format!("/api/cases/{case_id}/restart/preview"), Some(restart_body(workload, "")),
        )
        .await?;
        assert_eq!(st_prev, StatusCode::OK);
        assert_eq!(prev["preview"]["clusterId"], "ocp-1");
        let token = prev["previewToken"].as_str().unwrap_or("").to_owned();
        // A token for one workload cannot restart another.
        let (st_other, _) = call(
            &router, &alice, Method::POST,
            &format!("/api/cases/{case_id}/restart/execute"), Some(restart_body("other-api", &token)),
        )
        .await?;
        assert_eq!(st_other, StatusCode::FORBIDDEN);
        let (_, prev) = call(
            &router, &alice, Method::POST,
            &format!("/api/cases/{case_id}/restart/preview"), Some(restart_body(workload, "")),
        )
        .await?;
        let token = prev["previewToken"].as_str().unwrap_or("").to_owned();
        let (st, res) = call(
            &router, &alice, Method::POST,
            &format!("/api/cases/{case_id}/restart/execute"), Some(restart_body(workload, &token)),
        )
        .await?;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(res["receipt"]["status"], expected_status);
        assert_eq!(res["success"], json!(expected_status == "success"));
        assert_eq!(res["receipt"]["cluster_label"], "staging-ocp", "label comes from storage");
        assert_eq!(res["receipt"]["environment"], "staging");
        assert_eq!(res["receipt"]["namespace_name"], "orders-stg");
    }
    server.abort();

    let (st_act, act) = call(&router, &alice, Method::GET, "/api/activity", None).await?;
    assert_eq!(st_act, StatusCode::OK);
    assert_eq!(act["receipts"].as_array().map(|a| a.len()), Some(2));

    let (_, bob_act) = call(&router, &bob, Method::GET, "/api/activity", None).await?;
    assert_eq!(bob_act["receipts"].as_array().map(|a| a.len()), Some(0));

    // ?id returns exactly the caller's receipt; another account or unknown id gets nothing.
    let rid = act["receipts"][0]["id"].as_str().unwrap_or_default().to_owned();
    assert!(!rid.is_empty());
    let (_, one) = call(&router, &alice, Method::GET, &format!("/api/activity?id={rid}"), None).await?;
    assert_eq!(one["receipts"].as_array().map(|a| a.len()), Some(1));
    assert_eq!(one["receipts"][0]["id"], json!(rid));
    let (_, other) = call(&router, &bob, Method::GET, &format!("/api/activity?id={rid}"), None).await?;
    assert_eq!(other["receipts"].as_array().map(|a| a.len()), Some(0));
    let (_, none) = call(&router, &alice, Method::GET, "/api/activity?id=missing", None).await?;
    assert_eq!(none["receipts"].as_array().map(|a| a.len()), Some(0));

    // A denied restart stores client-sent fields capped, so Activity cannot be flooded with long values.
    state.db.execute("UPDATE openshift_clusters SET environment='prod' WHERE id='ocp-1'", &[])?;
    let mut long = restart_body("orders-api", "");
    long["namespace"] = json!("n".repeat(5000));
    long["workload"] = json!("w".repeat(5000));
    let (st, _) = call(&router, &alice, Method::POST, &format!("/api/cases/{case_id}/restart/execute"), Some(long)).await?;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (_, act) = call(&router, &alice, Method::GET, "/api/activity?environment=prod", None).await?;
    let denied = act["receipts"].as_array().cloned().unwrap_or_default();
    assert!(!denied.is_empty());
    for field in ["namespace_name", "workload_name"] {
        assert_eq!(denied[0][field].as_str().map(|v| v.chars().count()), Some(128), "{field}");
    }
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
        Some(json!({ "opType": "vm_service", "target": "nginx", "vmId": "no-such-vm", "environment": "production" })),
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
        "INSERT INTO openshift_clusters(id,user_id,label,console_url,api_url,token_encrypted,token_iv,token_auth_tag,insecure_tls,environment) VALUES(?,?,?,?,?,?,?,?,?,'staging')",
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
    let restart = json!({ "clusterId": "ocp-err", "namespace": "orders-stg", "workload": "api" });
    let (_, restart_preview) = call(&router, &alice, Method::POST, &format!("/api/cases/{cid}/restart/preview"), Some(restart.clone())).await?;
    let mut restart_exec = restart;
    restart_exec["previewToken"] = restart_preview["previewToken"].clone();
    let (st_exec, exec_res) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{cid}/restart/execute"),
        Some(restart_exec),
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
    let kong_conn = |environment: Option<&str>| {
        let mut body = json!({ "adminUrl": format!("http://{addr2}"), "token": "kong-tok" });
        if let Some(value) = environment {
            body["environment"] = json!(value);
        }
        body
    };
    // Legacy direct mutation routes are gone; only /api/ops mutates Kong and OpenShift.
    for (method, uri) in [(Method::POST, "/api/konga"), (Method::PATCH, "/api/konga"), (Method::DELETE, "/api/konga"), (Method::POST, "/api/openshift")] {
        let (st, _) = call(&full_router, &alice, method.clone(), uri, Some(json!({}))).await?;
        assert_eq!(st, StatusCode::METHOD_NOT_ALLOWED, "{method} {uri} must not mutate");
    }
    let kong_req = |claimed: &str| {
        json!({
            "opType": "kong_mutate", "target": "orders", "kind": "KongService", "method": "POST",
            "environment": claimed, "payload": { "entity": "services", "data": { "name": "orders", "url": "https://orders.local" } }
        })
    };
    let kong_execute = async |claimed: &str| -> Result<(StatusCode, Value), AppError> {
        let (st, prev) = call(&full_router, &alice, Method::POST, "/api/ops/preview", Some(kong_req(claimed))).await?;
        if st != StatusCode::OK {
            return call(&full_router, &alice, Method::POST, "/api/ops/execute", Some(kong_req(claimed))).await;
        }
        let mut body = kong_req(claimed);
        body["previewToken"] = prev["previewToken"].clone();
        call(&full_router, &alice, Method::POST, "/api/ops/execute", Some(body)).await
    };
    // Stored env empty (unscoped) is denied, whatever the body claims.
    let (st_kong_conn, _) = call(&full_router, &alice, Method::PUT, "/api/konga", Some(kong_conn(None))).await?;
    assert_eq!(st_kong_conn, StatusCode::OK);
    let (st_empty, empty_res) = kong_execute("staging").await?;
    assert_eq!(st_empty, StatusCode::FORBIDDEN);
    assert!(empty_res["error"].as_str().unwrap_or("").contains("Set Environment"), "empty env gets its own hint");

    // Stored prod env is denied even when the body claims staging.
    for stored in ["production", "PROD-1", "prod"] {
        call(&full_router, &alice, Method::PUT, "/api/konga", Some(kong_conn(Some(stored)))).await?;
        let (st, _) = kong_execute("staging").await?;
        assert_eq!(st, StatusCode::FORBIDDEN, "stored env {stored} must be denied");
    }

    // Stored staging env succeeds even when the body claims production.
    call(&full_router, &alice, Method::PUT, "/api/konga", Some(kong_conn(Some("staging")))).await?;
    let (st_kong_stg, kong_res) = kong_execute("production").await?;
    assert_eq!(st_kong_stg, StatusCode::OK);
    assert_eq!(kong_res["receipt"]["cluster_label"], "Kong");
    assert_eq!(kong_res["receipt"]["namespace_name"], "");
    assert_eq!(kong_res["receipt"]["environment"], "staging");

    let (_, act) = call(&full_router, &alice, Method::GET, "/api/activity?target=orders", None).await?;
    let receipts = act["receipts"].as_array().cloned().unwrap_or_default();
    assert!(receipts.iter().any(|r| r["action_type"] == "kong_mutate" && r["status"] == "denied"));
    assert!(receipts.iter().any(|r| r["action_type"] == "kong_mutate" && r["status"] == "success"));
    // Every relabel of the advisory env label is logged with old and new value.
    let (_, relabels) = call(&full_router, &alice, Method::GET, "/api/activity?target=env_relabel", None).await?;
    let relabels = relabels["receipts"].as_array().cloned().unwrap_or_default();
    assert!(relabels.iter().any(|r| r["summary"].as_str().is_some_and(|s| s.contains("from \"prod\" to \"staging\""))));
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
                            json!({"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"list_issues","description":"List issues","annotations":{"readOnlyHint":true}},{"name":"unknown_scope","readOnly":true},{"name":"conflicting_scope","annotations":{"readOnlyHint":true,"destructiveHint":true}}]}}).to_string(),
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
    assert_eq!(probe_res["tools"][0]["readOnly"], true);
    assert_eq!(probe_res["tools"][1]["readOnly"], false);
    assert_eq!(probe_res["tools"][2]["readOnly"], false);

    for tool in ["unknown_scope", "conflicting_scope"] {
        let (status, _) = call(
            &router,
            &alice,
            Method::POST,
            &format!("/api/mcp/{mid}/call"),
            Some(json!({ "tool": tool, "confirmed": true })),
        ).await?;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }
    assert!(!seen_headers.lock().expect("MCP log").iter().any(|(m, _, _)| m == "tools/call"));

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
    let (_, act) = call(&router, &alice, Method::GET, "/api/activity?target=mcp_call", None).await?;
    let receipts = act["receipts"].as_array().cloned().unwrap_or_default();
    assert!(receipts.iter().any(|r| r["action_type"] == "mcp_call" && r["workload_name"] == "list_issues" && r["workload_kind"] == "MCP read-only"));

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

#[tokio::test]
async fn be_tech_02_custom_redaction_and_dns_ssrf_guard() -> Result<(), AppError> {
    let (state, router) = test_app()?;
    let alice = User { id: "alice".into(), username: "alice".into() };

    let (st_pol, _) = call(
        &router,
        &alice,
        Method::PUT,
        "/api/policies",
        Some(json!({ "customRedactionPatterns": ["CORP-[0-9]{4}"] })),
    )
    .await?;
    assert_eq!(st_pol, StatusCode::OK);

    let (_, created) = call(&router, &alice, Method::POST, "/api/cases", Some(json!({ "title": "Redaction" }))).await?;
    let cid = created["case"]["id"].as_str().unwrap_or("");

    let (st_ev, ev_res) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{cid}/evidence"),
        Some(json!({
            "content": "pod crash",
            "source": "https://example.invalid/CORP-4242",
            "metadata": { "details": [{ "CORP-1234": "CORP-5678", "count": 2 }], "accessToken": "fixture-value" }
        })),
    )
    .await?;
    assert_eq!(st_ev, StatusCode::OK);
    assert_eq!(ev_res["item"]["redaction_status"], "redacted");
    assert_eq!(ev_res["item"]["source_url"], "https://example.invalid/[REDACTED]");
    let metadata: Value = serde_json::from_str(ev_res["item"]["metadata_json"].as_str().unwrap_or(""))
        .expect("stored evidence metadata");
    assert_eq!(metadata, json!({ "details": [{ "[REDACTED]": "[REDACTED]", "count": 2 }], "accessToken": "[REDACTED]" }));

    let (st_draft, draft_res) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{cid}/jira-drafts"),
        Some(json!({
            "projectKey": "PAY",
            "summary": "Fix crash",
            "body": "Trace CORP-1337 in payment worker",
            "acceptanceCriteria": "No CORP-9999 in logs"
        })),
    )
    .await?;
    assert_eq!(st_draft, StatusCode::OK);
    assert!(!draft_res["draft"]["body"].as_str().unwrap_or("").contains("CORP-1337"));
    assert!(!draft_res["draft"]["acceptance_criteria"].as_str().unwrap_or("").contains("CORP-9999"));

    // Mock Bamboo server for fetch_ci_run custom redaction check
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| AppError::internal("mock bind failed"))?;
    let addr = listener.local_addr().map_err(|_| AppError::internal("mock addr failed"))?;
    let server = tokio::spawn(async move {
        use axum::{Router as AxRouter, routing::get};
        let mock = AxRouter::new().route(
            "/rest/api/latest/result/PAY-1",
            get(|| async {
                axum::Json(json!({
                    "buildState": "Failed",
                    "buildReason": "Token CORP-7777 leaked",
                    "plan": { "shortName": "release-CORP-3456" },
                    "vcsRevisionKey": "abc"
                }))
            }),
        );
        let _ = axum::serve(listener, mock).await;
    });
    let (_, conn_saved) = call(
        &router,
        &alice,
        Method::POST,
        "/api/connectors",
        Some(json!({ "kind": "bamboo", "label": "Bamboo", "baseUrl": format!("http://{addr}"), "token": "t" })),
    )
    .await?;
    let conn_id = conn_saved["connector"]["id"].as_str().unwrap_or("");
    let (st_ci, ci_result) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{cid}/ci-run"),
        Some(json!({ "connectorId": conn_id, "runKey": "PAY-1" })),
    )
    .await?;
    assert_eq!(st_ci, StatusCode::OK);
    assert_eq!(ci_result["metadata"]["branch"], "release-[REDACTED]");
    let stored = state.db.one(
        "SELECT metadata_json, redaction_status FROM evidence_items WHERE id=?",
        &[ci_result["itemId"].clone()],
    )?.expect("persisted CI evidence");
    assert_eq!(stored["redaction_status"], "redacted");
    assert!(!stored["metadata_json"].as_str().unwrap_or("").contains("CORP-3456"));

    // Older rows are filtered on retrieval under the current user policy.
    state.db.execute(
        "UPDATE evidence_items SET metadata_json=? WHERE id=?",
        &[json!(r#"{"branch":"old-CORP-5678"}"#), ci_result["itemId"].clone()],
    )?;
    let (_, case_detail) = call(&router, &alice, Method::GET, &format!("/api/cases/{cid}"), None).await?;
    let items = case_detail["items"].as_array().cloned().unwrap_or_default();
    let ci_item = items.iter().find(|i| i["source_type"] == "ci_run").expect("ci_run item");
    assert!(!ci_item["content"].as_str().unwrap_or("").contains("CORP-7777"));
    assert!(ci_item["content"].as_str().unwrap_or("").contains("[REDACTED]"));
    assert!(ci_item["metadata_json"].as_str().unwrap_or("").contains("old-[REDACTED]"));
    server.abort();

    // Direct IP and DNS SSRF guard checks
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
    for ip in [
        IpAddr::V4(Ipv4Addr::new(169, 254, 169, 254)),
        IpAddr::V4(Ipv4Addr::new(100, 64, 1, 2)),
        IpAddr::V4(Ipv4Addr::new(0, 0, 0, 0)),
        IpAddr::V6(Ipv6Addr::UNSPECIFIED),
        IpAddr::V6("fe80::1".parse().expect("v6")),
    ] {
        assert!(crate::integrations::validate_resolved_ips(&[ip]).is_err());
    }
    assert!(crate::integrations::valid_url("http://100.64.1.1:8080").is_err());
    assert!(crate::integrations::valid_url("http://[::]:8080").is_err());

    crate::integrations::set_test_dns_override(
        "metadata-alias.internal",
        vec![IpAddr::V4(Ipv4Addr::new(169, 254, 169, 254))],
    );
    let (_, ssrf_conn) = call(
        &router,
        &alice,
        Method::POST,
        "/api/connectors",
        Some(json!({ "kind": "jira", "label": "SSRF", "baseUrl": "https://metadata-alias.internal", "token": "t" })),
    )
    .await?;
    let ssrf_cid = ssrf_conn["connector"]["id"].as_str().unwrap_or("");
    let (st_test, _) = call(&router, &alice, Method::POST, &format!("/api/connectors/{ssrf_cid}/test"), Some(json!({}))).await?;
    assert_eq!(st_test, StatusCode::BAD_REQUEST);

    let (_, ssrf_mcp) = call(
        &router,
        &alice,
        Method::POST,
        "/api/mcp",
        Some(json!({ "label": "SSRF MCP", "transport": "http", "target": "https://metadata-alias.internal/mcp" })),
    )
    .await?;
    let ssrf_mid = ssrf_mcp["server"]["id"].as_str().unwrap_or("");
    let (st_probe, _) = call(&router, &alice, Method::POST, &format!("/api/mcp/{ssrf_mid}/probe"), Some(json!({}))).await?;
    assert_eq!(st_probe, StatusCode::BAD_REQUEST);
    crate::integrations::set_test_dns_override("metadata-alias.internal", vec![]);
    Ok(())
}

#[tokio::test]
async fn be_tech_03_checkmarx_editions_lockfile_and_sarif_dedup() -> Result<(), AppError> {
    use std::sync::{Arc, Mutex};
    let (_state, router) = test_app()?;
    let alice = User { id: "alice".into(), username: "alice".into() };

    let repo_dir = tempfile::tempdir().map_err(|_| AppError::internal("tempdir failed"))?;
    let root = repo_dir.path();
    std::process::Command::new("git").args(["init"]).current_dir(root).output().ok();
    std::process::Command::new("git").args(["config", "user.email", "t@example.com"]).current_dir(root).output().ok();
    std::process::Command::new("git").args(["config", "user.name", "Tester"]).current_dir(root).output().ok();
    std::fs::write(
        root.join("package-lock.json"),
        json!({
            "lockfileVersion": 3,
            "packages": {
                "node_modules/lodash": { "version": "4.17.20" },
                "node_modules/express": { "version": "4.18.2" }
            }
        })
        .to_string(),
    )
    .ok();
    std::process::Command::new("git").args(["add", "."]).current_dir(root).output().ok();
    std::process::Command::new("git").args(["commit", "-m", "init"]).current_dir(root).output().ok();

    let (_, created) = call(
        &router,
        &alice,
        Method::POST,
        "/api/cases",
        Some(json!({ "title": "Checkmarx Case", "repoPath": root.to_string_lossy() })),
    )
    .await?;
    let cid = created["case"]["id"].as_str().unwrap_or("").to_owned();

    // Pre-import SARIF finding for lodash CVE-2021-23337
    let sarif = json!({
        "version": "2.1.0",
        "runs": [{
            "tool": { "driver": { "name": "Checkmarx" } },
            "results": [{
                "ruleId": "CVE-2021-23337",
                "level": "error",
                "message": { "text": "Command injection in lodash" },
                "properties": { "packageName": "lodash", "installedVersion": "4.17.20" },
                "locations": [{ "physicalLocation": { "artifactLocation": { "uri": "package-lock.json" }, "region": { "startLine": 1 } } }]
            }]
        }]
    })
    .to_string();
    let (st_sarif, _) = call(&router, &alice, Method::POST, &format!("/api/cases/{cid}/import-sarif"), Some(json!({ "sarif": sarif }))).await?;
    assert_eq!(st_sarif, StatusCode::OK);

    let post_scans_called = Arc::new(Mutex::new(false));
    let post_scans_flag = post_scans_called.clone();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| AppError::internal("mock bind failed"))?;
    let addr = listener.local_addr().map_err(|_| AppError::internal("mock addr failed"))?;
    let server = tokio::spawn(async move {
        use axum::{Router as AxRouter, routing::{get, post}};
        let mock = AxRouter::new()
            .route("/auth/realms/acme/protocol/openid-connect/token", post(|| async {
                axum::Json(json!({ "access_token": "cx-oauth-jwt" }))
            }))
            .route("/api/scans", get(|| async {
                axum::Json(json!({ "scans": [{ "id": "scan-123" }] }))
            }).post(move || {
                let flag = post_scans_flag.clone();
                async move {
                    if let Ok(mut g) = flag.lock() { *g = true; }
                    (StatusCode::FORBIDDEN, axum::Json(json!({})))
                }
            }))
            .route("/api/results/", get(|axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>| async move {
                if q.get("scan-id").map(String::as_str) == Some("scan-sca-only") {
                    return axum::Json(json!({ "results": [] }));
                }
                axum::Json(json!({
                    "commitSha": "9f86d08",
                    "results": [
                        {
                            "findingId": "cx-sca-1",
                            "scanner": "sca",
                            "severity": "high",
                            "ruleId": "CVE-2021-23337",
                            "ecosystem": "npm",
                            "packageName": "lodash",
                            "installedVersion": "4.17.20",
                            "fixedVersion": "4.17.21"
                        },
                        {
                            "findingId": "cx-sca-2",
                            "scanner": "sca",
                            "severity": "medium",
                            "ruleId": "CVE-2024-0001",
                            "ecosystem": "npm",
                            "packageName": "express",
                            "installedVersion": "4.17.0",
                            "fixedVersion": "4.19.2"
                        },
                        {
                            "findingId": "cx-sca-3",
                            "scanner": "sca",
                            "severity": "low",
                            "ruleId": "CVE-2024-0002",
                            "ecosystem": "npm",
                            "packageName": "ghost-pkg",
                            "installedVersion": "1.0.0",
                            "fixedVersion": "1.0.1"
                        }
                    ]
                }))
            }))
            .route("/api/sast-results", get(|| async {
                axum::Json(json!({
                    "results": [{
                        "id": "sast-1",
                        "type": "sast",
                        "severity": "high",
                        "ruleId": "SQLI-99",
                        "filePath": "src/main.rs",
                        "line": 42
                    }]
                }))
            }))
            .route("/api/sca/export/requests", post(|| async {
                (StatusCode::ACCEPTED, axum::Json(json!({ "exportId": "exp-1" })))
            }).get(|| async {
                axum::Json(json!({ "exportStatus": "Completed" }))
            }))
            .route("/api/sca/export/requests/exp-1/download", get(|| async {
                axum::Json(json!({
                    "packages": [{
                        "findingId": "sca-exp-1",
                        "severity": "critical",
                        "cve": "CVE-2024-9999",
                        "ecosystem": "npm",
                        "packageName": "axios",
                        "installedVersion": "0.21.0",
                        "fixedVersion": "1.6.0"
                    }]
                }))
            }));
        let _ = axum::serve(listener, mock).await;
    });

    // Reject unsupported edition
    let (st_bad_ed, _) = call(
        &router,
        &alice,
        Method::POST,
        "/api/connectors",
        Some(json!({
            "kind": "checkmarx",
            "label": "Bad Cx",
            "baseUrl": format!("http://{addr}"),
            "token": "pat",
            "configJson": { "edition": "invalid_ed" }
        })),
    )
    .await?;
    assert_eq!(st_bad_ed, StatusCode::BAD_REQUEST);

    // Save Checkmarx One with OAuth client flow
    let (st_save, cx_conn) = call(
        &router,
        &alice,
        Method::POST,
        "/api/connectors",
        Some(json!({
            "kind": "checkmarx",
            "label": "CxOne",
            "baseUrl": format!("http://{addr}"),
            "token": "client-id:client-secret",
            "configJson": {
                "edition": "cxone",
                "authFlow": "oauth_client",
                "iamTokenUrl": format!("http://{addr}/auth/realms/acme/protocol/openid-connect/token")
            }
        })),
    )
    .await?;
    assert_eq!(st_save, StatusCode::OK);
    let cx_id = cx_conn["connector"]["id"].as_str().unwrap_or("").to_owned();

    let (st_probe, probe_res) = call(&router, &alice, Method::POST, &format!("/api/connectors/{cx_id}/test"), Some(json!({}))).await?;
    assert_eq!(st_probe, StatusCode::OK);
    assert_eq!(probe_res["status"], "ok");
    assert!(!*post_scans_called.lock().expect("lock"));

    let (st_run, run_res) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{cid}/ci-run"),
        Some(json!({ "connectorId": cx_id, "runKey": "scan-123" })),
    )
    .await?;
    assert_eq!(st_run, StatusCode::OK);
    assert_eq!(run_res["duplicatesSkipped"], 1);
    let findings = run_res["metadata"]["findings"].as_array().expect("findings");
    assert_eq!(findings[0]["lockfileMatch"], "matched");
    assert_eq!(findings[0]["lockfilePath"], "package-lock.json");
    assert!(findings[0]["sarifMatchItemId"].as_str().is_some());
    assert_eq!(findings[1]["lockfileMatch"], "version_mismatch");
    assert_eq!(findings[2]["lockfileMatch"], "not_found");

    // Re-running same scan skips all 3 findings without inserting duplicate evidence row
    let (st_run2, run_res2) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{cid}/ci-run"),
        Some(json!({ "connectorId": cx_id, "runKey": "scan-123" })),
    )
    .await?;
    assert_eq!(st_run2, StatusCode::OK);
    assert_eq!(run_res2["duplicatesSkipped"], 3);
    assert!(run_res2["itemId"].is_null());

    // Verify CxSAST edition + SCA export edition
    let (_, cxsast_conn) = call(
        &router,
        &alice,
        Method::POST,
        "/api/connectors",
        Some(json!({
            "kind": "checkmarx",
            "label": "CxSAST",
            "baseUrl": format!("http://{addr}"),
            "token": "pat",
            "configJson": { "edition": "cxsast" }
        })),
    )
    .await?;
    let cxsast_id = cxsast_conn["connector"]["id"].as_str().unwrap_or("");
    let (st_sast, sast_res) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{cid}/ci-run"),
        Some(json!({ "connectorId": cxsast_id, "runKey": "scan-sast" })),
    )
    .await?;
    assert_eq!(st_sast, StatusCode::OK);
    assert_eq!(sast_res["metadata"]["findings"][0]["ruleId"], "SQLI-99");

    let (_, sca_conn) = call(
        &router,
        &alice,
        Method::POST,
        "/api/connectors",
        Some(json!({
            "kind": "checkmarx",
            "label": "CxSCA",
            "baseUrl": format!("http://{addr}"),
            "token": "pat",
            "configJson": { "edition": "sca" }
        })),
    )
    .await?;
    let sca_id = sca_conn["connector"]["id"].as_str().unwrap_or("");
    let (st_sca, sca_res) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{cid}/ci-run"),
        Some(json!({ "connectorId": sca_id, "runKey": "scan-sca-only" })),
    )
    .await?;
    assert_eq!(st_sca, StatusCode::OK);
    assert_eq!(sca_res["metadata"]["findings"][0]["packageName"], "axios");

    server.abort();
    Ok(())
}

#[tokio::test]
async fn be_tech_04_confluent_lag_schemas_and_partial_errors() -> Result<(), AppError> {
    use std::sync::{Arc, Mutex};
    let (_state, router) = test_app()?;
    let alice = User { id: "alice".into(), username: "alice".into() };

    let consumed_records = Arc::new(Mutex::new(false));
    let consumed_flag = consumed_records.clone();
    let sr_forbidden = Arc::new(Mutex::new(false));
    let sr_forbidden_flag = sr_forbidden.clone();
    let lag_forbidden = Arc::new(Mutex::new(false));
    let lag_forbidden_flag = lag_forbidden.clone();

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| AppError::internal("mock bind failed"))?;
    let addr = listener.local_addr().map_err(|_| AppError::internal("mock addr failed"))?;
    let server = tokio::spawn(async move {
        use axum::{Router as AxRouter, routing::get};
        let mock = AxRouter::new()
            .route("/kafka/v3/clusters/lkc-123/topics", get(|| async {
                axum::Json(json!({ "data": [{ "topic_name": "orders.created", "partitions_count": 12 }] }))
            }))
            .route("/kafka/v3/clusters/lkc-123/consumer-groups", get(|| async {
                axum::Json(json!({ "data": [{ "consumer_group_id": "billing-consumer", "state": "STABLE" }] }))
            }))
            .route("/kafka/v3/clusters/lkc-123/consumer-groups/billing-consumer/lag-summary", get(move || {
                let forbidden = *lag_forbidden_flag.lock().expect("lag permissions");
                async move {
                    if forbidden {
                        (StatusCode::FORBIDDEN, axum::Json(json!({})))
                    } else {
                        (StatusCode::OK, axum::Json(json!({ "total_lag": 1420, "max_lag": 950 })))
                    }
                }
            }))
            .route("/subjects", get(move || {
                let flag = sr_forbidden_flag.clone();
                async move {
                    if *flag.lock().expect("lock") {
                        (StatusCode::FORBIDDEN, axum::Json(json!({ "message": "denied" })))
                    } else {
                        (StatusCode::OK, axum::Json(json!(["orders.created-value"])))
                    }
                }
            }))
            .route("/subjects/orders%2Ecreated%2Dvalue/versions/latest", get(|| async {
                axum::Json(json!({ "version": 4, "schemaType": "AVRO" }))
            }))
            .route("/subjects/{sub}/versions/latest", get(|| async {
                axum::Json(json!({ "version": 4, "schemaType": "AVRO" }))
            }))
            .route("/config", get(|| async {
                axum::Json(json!({ "compatibilityLevel": "BACKWARD" }))
            }))
            .route("/config/{sub}", get(|| async {
                axum::Json(json!({ "compatibilityLevel": "BACKWARD" }))
            }))
            .route("/consumers/{grp}/instances/{inst}/records", get(move || {
                let flag = consumed_flag.clone();
                async move {
                    if let Ok(mut g) = flag.lock() { *g = true; }
                    axum::Json(json!([]))
                }
            }));
        let _ = axum::serve(listener, mock).await;
    });

    let (st_save, saved) = call(
        &router,
        &alice,
        Method::POST,
        "/api/connectors",
        Some(json!({
            "kind": "confluent",
            "label": "Payments Kafka",
            "baseUrl": format!("http://{addr}"),
            "authType": "basic",
            "token": "api_key:api_secret",
            "configJson": {
                "mode": "cloud",
                "clusterId": "lkc-123",
                "schemaRegistryUrl": format!("http://{addr}")
            }
        })),
    )
    .await?;
    assert_eq!(st_save, StatusCode::OK);
    let cid = saved["connector"]["id"].as_str().unwrap_or("");

    let (st_meta, meta) = call(&router, &alice, Method::GET, &format!("/api/connectors/{cid}/confluent-metadata"), None).await?;
    assert_eq!(st_meta, StatusCode::OK);
    assert_eq!(meta["readOnly"], true);
    assert_eq!(meta["topics"][0]["name"], "orders.created");
    assert_eq!(meta["topics"][0]["partitionsCount"], 12);
    assert_eq!(meta["consumerGroups"][0]["groupId"], "billing-consumer");
    assert_eq!(meta["consumerGroups"][0]["totalLag"], 1420);
    assert_eq!(meta["schemas"][0]["subject"], "orders.created-value");
    assert_eq!(meta["schemas"][0]["latestVersion"], 4);
    assert_eq!(meta["schemas"][0]["compatibility"], "BACKWARD");
    assert!(meta["partialErrors"]["schemas"].is_null());

    // Partial failure: Schema Registry returns 403 -> topics & lag still return 200
    *sr_forbidden.lock().expect("lock") = true;
    let (st_part, part) = call(&router, &alice, Method::GET, &format!("/api/connectors/{cid}/confluent-metadata"), None).await?;
    assert_eq!(st_part, StatusCode::OK);
    assert_eq!(part["topics"][0]["name"], "orders.created");
    assert_eq!(part["consumerGroups"][0]["totalLag"], 1420);
    assert!(part["partialErrors"]["schemas"].as_str().unwrap_or("").contains("403"));
    *lag_forbidden.lock().expect("lag permissions") = true;
    let (st_lag, lag) = call(&router, &alice, Method::GET, &format!("/api/connectors/{cid}/confluent-metadata"), None).await?;
    assert_eq!(st_lag, StatusCode::OK);
    assert_eq!(lag["topics"][0]["name"], "orders.created");
    assert!(lag["consumerGroups"][0]["totalLag"].is_null());
    assert!(lag["consumerGroups"][0]["maxLag"].is_null());
    assert!(lag["partialErrors"]["consumerGroups"].as_str().is_some());
    assert!(!*consumed_records.lock().expect("lock"));

    server.abort();
    Ok(())
}

#[tokio::test]
async fn be_tech_05_jira_read_and_scm_structured_intake() -> Result<(), AppError> {
    let (_state, router) = test_app()?;
    let alice = User { id: "alice".into(), username: "alice".into() };

    let (_, _) = call(
        &router,
        &alice,
        Method::PUT,
        "/api/policies",
        Some(json!({ "customRedactionPatterns": ["CORP-[0-9]{4}"] })),
    )
    .await?;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| AppError::internal("mock bind failed"))?;
    let addr = listener.local_addr().map_err(|_| AppError::internal("mock addr failed"))?;
    let server = tokio::spawn(async move {
        use axum::{Router as AxRouter, routing::get};
        let mock = AxRouter::new()
            .route("/rest/api/2/issue/PAY-412", get(|| async {
                axum::Json(json!({
                    "key": "PAY-412",
                    "fields": {
                        "summary": "Timeout in settlement CORP-1122",
                        "status": { "name": "In Progress" },
                        "assignee": { "displayName": "Alice" },
                        "priority": { "name": "High" },
                        "updated": "2026-11-29T10:00:00Z"
                    }
                }))
            }))
            .route("/rest/api/2/search", get(|| async {
                axum::Json(json!({
                    "issues": [{
                        "key": "PAY-412",
                        "fields": {
                            "summary": "Timeout in settlement CORP-1122",
                            "status": { "name": "In Progress" },
                            "assignee": { "displayName": "Alice" },
                            "priority": { "name": "High" },
                            "updated": "2026-11-29T10:00:00Z"
                        }
                    }]
                }))
            }))
            .route("/rest/api/latest/projects/PAY/repos/ledger/pull-requests", get(|| async {
                axum::Json(json!({
                    "values": [{
                        "id": 42,
                        "title": "Fix retry backoff CORP-3344",
                        "state": "OPEN",
                        "fromRef": { "displayId": "fix/retry", "latestCommit": "deadbeef1234567" },
                        "toRef": { "displayId": "main" },
                        "author": { "user": { "displayName": "Bob" } },
                        "links": { "self": [{ "href": "https://bb.internal/projects/PAY/repos/ledger/pull-requests/42" }] }
                    }]
                }))
            }))
            .route("/api/v3/repos/acme/payments/pulls", get(|| async {
                axum::Json(json!([{
                    "number": 99,
                    "title": "Harden TLS CORP-5566",
                    "state": "open",
                    "head": { "ref": "feat/tls", "sha": "cafe1234567890" },
                    "base": { "ref": "main" },
                    "user": { "login": "carol" },
                    "html_url": "https://ghes.internal/acme/payments/pull/99"
                }]))
            }));
        let _ = axum::serve(listener, mock).await;
    });

    let (_, case_res) = call(&router, &alice, Method::POST, "/api/cases", Some(json!({ "title": "Intake" }))).await?;
    let cid = case_res["case"]["id"].as_str().unwrap_or("");

    let (_, jira_conn) = call(
        &router,
        &alice,
        Method::POST,
        "/api/connectors",
        Some(json!({ "kind": "jira", "label": "Jira", "baseUrl": format!("http://{addr}"), "authType": "basic", "token": "u:secret-pass" })),
    )
    .await?;
    let jid = jira_conn["connector"]["id"].as_str().unwrap_or("");

    let (st_jsearch, jsearch) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/connectors/{jid}/jira/search"),
        Some(json!({ "issueKey": "PAY-412" })),
    )
    .await?;
    assert_eq!(st_jsearch, StatusCode::OK);
    assert_eq!(jsearch["issues"][0]["key"], "PAY-412");
    assert!(!jsearch["issues"][0]["summary"].as_str().unwrap_or("").contains("CORP-1122"));
    assert!(!jsearch.to_string().contains("secret-pass"));

    let (st_jci, jci) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{cid}/ci-run"),
        Some(json!({ "connectorId": jid, "runKey": "PAY-412" })),
    )
    .await?;
    assert_eq!(st_jci, StatusCode::OK);
    assert_eq!(jci["metadata"]["issueKey"], "PAY-412");

    // Bitbucket & GHES direct connector rows (bypassing HTTPS-only SCM check in save_connector for localhost mock test)
    let enc_tok = _state.db.encrypt("bb-pat-secret")?;
    _state.db.execute(
        "INSERT INTO pilot_connectors(id,user_id,kind,label,base_url,auth_type,token_encrypted,token_iv,token_auth_tag) VALUES(?,?,?,?,?,?,?,?,?)",
        &[json!("bb-1"), json!(alice.id), json!("bitbucket"), json!("BB"), json!(format!("http://{addr}")), json!("bearer"), json!(enc_tok.ciphertext), json!(enc_tok.iv), json!(enc_tok.auth_tag)],
    )?;
    _state.db.execute(
        "INSERT INTO pilot_connectors(id,user_id,kind,label,base_url,auth_type,token_encrypted,token_iv,token_auth_tag) VALUES(?,?,?,?,?,?,?,?,?)",
        &[json!("gh-1"), json!(alice.id), json!("ghes"), json!("GHES"), json!(format!("http://{addr}")), json!("bearer"), json!(enc_tok.ciphertext), json!(enc_tok.iv), json!(enc_tok.auth_tag)],
    )?;

    let (st_bb, bb_res) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{cid}/ci-run"),
        Some(json!({ "connectorId": "bb-1", "runKey": "PAY/ledger" })),
    )
    .await?;
    assert_eq!(st_bb, StatusCode::OK);
    assert_eq!(bb_res["metadata"]["prNumber"], 42);
    assert_eq!(bb_res["metadata"]["sourceBranch"], "fix/retry");
    assert_eq!(bb_res["metadata"]["commitSha"], "deadbeef1234567");

    let (st_gh, gh_res) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/cases/{cid}/ci-run"),
        Some(json!({ "connectorId": "gh-1", "runKey": "acme/payments" })),
    )
    .await?;
    assert_eq!(st_gh, StatusCode::OK);
    assert_eq!(gh_res["metadata"]["prNumber"], 99);
    assert_eq!(gh_res["metadata"]["author"], "carol");

    server.abort();
    Ok(())
}

#[tokio::test]
async fn be_tech_07_mcp_pagination_is_error_stdio_gate_and_allowed_repo_roots() -> Result<(), AppError> {
    use axum::{Router as AxRouter, response::IntoResponse, routing::post};
    let (_state, router) = test_app()?;
    let alice = User { id: "alice".into(), username: "alice".into() };

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| AppError::internal("mock bind failed"))?;
    let addr = listener.local_addr().map_err(|_| AppError::internal("mock addr failed"))?;
    let server = tokio::spawn(async move {
        let mock = AxRouter::new().route(
            "/mcp",
            post(|axum::Json(payload): axum::Json<Value>| async move {
                let method = payload["method"].as_str().unwrap_or("");
                let id = payload["id"].clone();
                match method {
                    "initialize" => (
                        StatusCode::OK,
                        [("mcp-session-id", "s-1"), ("content-type", "application/json")],
                        json!({"jsonrpc":"2.0","id":id,"result":{"protocolVersion":"2025-11-25"}}).to_string(),
                    ).into_response(),
                    "notifications/initialized" => (StatusCode::ACCEPTED, "").into_response(),
                    "tools/list" => {
                        let cursor = payload["params"]["cursor"].as_str();
                        let res = if cursor.is_none() {
                            json!({"tools":[{"name":"tool_a","description":"A","annotations":{"readOnlyHint":true}}],"nextCursor":"page-2"})
                        } else {
                            json!({"tools":[{"name":"tool_b","description":"B","annotations":{"readOnlyHint":true}}]})
                        };
                        (StatusCode::OK, [("content-type", "application/json")], json!({"jsonrpc":"2.0","id":id,"result":res}).to_string()).into_response()
                    }
                    "tools/call" if payload["params"]["name"] == "tool_a" => (
                        StatusCode::OK,
                        [("content-type", "application/json")],
                        json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": { "structuredContent": { "token": "fixture-value", "count": 3 } }
                        }).to_string(),
                    ).into_response(),
                    "tools/call" => (
                        StatusCode::OK,
                        [("content-type", "application/json")],
                        json!({
                            "jsonrpc":"2.0",
                            "id":id,
                            "result":{
                                "isError": true,
                                "content":[{"type":"text","text":"Failed with Bearer secret-abc"}],
                                "structuredContent":{"code":"E_FAIL","secret":"Bearer tok-xyz"}
                            }
                        }).to_string(),
                    ).into_response(),
                    _ => (StatusCode::BAD_REQUEST, "{}").into_response(),
                }
            }),
        );
        let _ = axum::serve(listener, mock).await;
    });

    // stdio transport blocked by default
    let (st_stdio, _) = call(
        &router,
        &alice,
        Method::POST,
        "/api/mcp",
        Some(json!({ "label": "Stdio", "transport": "stdio", "target": "C:/Windows/System32/cmd.exe" })),
    )
    .await?;
    assert_eq!(st_stdio, StatusCode::FORBIDDEN);

    let (_, saved) = call(
        &router,
        &alice,
        Method::POST,
        "/api/mcp",
        Some(json!({ "label": "Paginated MCP", "transport": "http", "target": format!("http://{addr}/mcp") })),
    )
    .await?;
    let mid = saved["server"]["id"].as_str().unwrap_or("");
    let (st_probe, probe_res) = call(&router, &alice, Method::POST, &format!("/api/mcp/{mid}/probe"), Some(json!({}))).await?;
    assert_eq!(st_probe, StatusCode::OK);
    assert_eq!(probe_res["pages"], 2);
    assert_eq!(probe_res["tools"].as_array().map(|a| a.len()), Some(2));

    let (st_call, call_res) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/mcp/{mid}/call"),
        Some(json!({ "tool": "tool_b", "confirmed": true })),
    )
    .await?;
    assert_eq!(st_call, StatusCode::OK);
    assert_eq!(call_res["isError"], true);
    assert!(call_res["output"].as_str().unwrap_or("").contains("Bearer [REDACTED]"));
    assert_eq!(call_res["structuredContent"]["secret"], "[REDACTED]");

    let (status, structured_only) = call(
        &router,
        &alice,
        Method::POST,
        &format!("/api/mcp/{mid}/call"),
        Some(json!({ "tool": "tool_a", "confirmed": true })),
    ).await?;
    assert_eq!(status, StatusCode::OK);
    let expected = json!({ "token": "[REDACTED]", "count": 3 });
    assert_eq!(structured_only["structuredContent"], expected);
    assert_eq!(structured_only["output"], expected.to_string());

    // allowedRepoRoots policy enforcement
    let allowed_parent = tempfile::tempdir().map_err(|_| AppError::internal("tempdir failed"))?;
    let allowed_repo = allowed_parent.path().join("repo-ok");
    std::fs::create_dir_all(&allowed_repo).ok();
    std::process::Command::new("git").args(["init"]).current_dir(&allowed_repo).output().ok();
    std::process::Command::new("git").args(["config", "user.email", "t@example.com"]).current_dir(&allowed_repo).output().ok();
    std::process::Command::new("git").args(["config", "user.name", "Tester"]).current_dir(&allowed_repo).output().ok();
    std::fs::write(allowed_repo.join("a.txt"), "hi\n").ok();
    std::process::Command::new("git").args(["add", "."]).current_dir(&allowed_repo).output().ok();
    std::process::Command::new("git").args(["commit", "-m", "init"]).current_dir(&allowed_repo).output().ok();

    let outside_dir = tempfile::tempdir().map_err(|_| AppError::internal("tempdir failed"))?;
    let (st_pol, _) = call(
        &router,
        &alice,
        Method::PUT,
        "/api/policies",
        Some(json!({ "allowedRepoRoots": [allowed_parent.path().to_string_lossy()] })),
    )
    .await?;
    assert_eq!(st_pol, StatusCode::OK);

    let (st_outside, _) = call(
        &router,
        &alice,
        Method::POST,
        "/api/workspace/git/inspect",
        Some(json!({ "repoPath": outside_dir.path().to_string_lossy() })),
    )
    .await?;
    assert_eq!(st_outside, StatusCode::FORBIDDEN);

    let (st_inside, _) = call(
        &router,
        &alice,
        Method::POST,
        "/api/workspace/git/inspect",
        Some(json!({ "repoPath": allowed_repo.to_string_lossy() })),
    )
    .await?;
    assert_eq!(st_inside, StatusCode::OK);

    server.abort();
    Ok(())
}

fn insert_vm(state: &AppState, id: &str, user: &str, environment: &str) -> Result<(), AppError> {
    state.db.execute(
        "INSERT INTO vms(id,user_id,label,host,port,username,encrypted_password,encryption_iv,encryption_auth_tag,environment) VALUES(?,?,?,?,?,?,?,?,?,?)",
        &[json!(id), json!(user), json!(id), json!("127.0.0.1"), json!(1), json!("u"), json!(""), json!(""), json!(""), json!(environment)],
    )?;
    Ok(())
}

#[tokio::test]
async fn stored_env_decides_vm_mutations_and_body_env_is_ignored() -> Result<(), AppError> {
    let (state, _) = test_app()?;
    let router = crate::machines::router().merge(super::router()).with_state(state.clone());
    let alice = User { id: "alice".into(), username: "alice".into() };
    for (id, env) in [("vm-empty", ""), ("vm-prod", "prod"), ("vm-prod1", "PROD-1"), ("vm-live", "production")] {
        insert_vm(&state, id, "alice", env)?;
        let preview = json!({ "opType": "vm_service", "vmId": id, "target": "app", "environment": "staging" });
        let (st, _) = call(&router, &alice, Method::POST, "/api/ops/preview", Some(preview)).await?;
        assert_eq!(st, StatusCode::FORBIDDEN, "preview on stored env {env:?}");
    }
    Ok(())
}

#[tokio::test]
async fn direct_vm_mutation_routes_are_gone() -> Result<(), AppError> {
    let (state, _) = test_app()?;
    let router = crate::machines::router().merge(super::router()).with_state(state.clone());
    let alice = User { id: "alice".into(), username: "alice".into() };
    insert_vm(&state, "vm-stg", "alice", "staging")?;
    // Mutations must go through /api/ops/preview + /api/ops/execute (single-use preview token).
    for path in ["services/action", "files/save", "services/git-pull"] {
        let (st, _) = call(&router, &alice, Method::POST, &format!("/api/vms/vm-stg/{path}"), Some(json!({}))).await?;
        assert_eq!(st, StatusCode::NOT_FOUND, "{path} must not be routed");
    }
    Ok(())
}

#[tokio::test]
async fn ops_execute_requires_a_valid_single_use_preview_token() -> Result<(), AppError> {
    let (state, router) = test_app()?;
    let alice = User { id: "alice".into(), username: "alice".into() };
    let bob = User { id: "bob".into(), username: "bob".into() };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| AppError::internal("mock bind failed"))?;
    let addr = listener.local_addr().map_err(|_| AppError::internal("mock addr failed"))?;
    let server = tokio::spawn(async move {
        use axum::{Router as AxRouter, routing::patch};
        let mock = AxRouter::new().route(
            "/apis/apps/v1/namespaces/{ns}/deployments/{name}",
            patch(|| async { (StatusCode::OK, axum::Json(json!({"metadata":{}}))) }),
        );
        let _ = axum::serve(listener, mock).await;
    });
    let tok = state.db.encrypt("mock-ocp-token")?;
    state.db.execute(
        "INSERT INTO openshift_clusters(id,user_id,label,console_url,api_url,token_encrypted,token_iv,token_auth_tag,insecure_tls,environment) VALUES(?,?,?,?,?,?,?,?,?,'staging')",
        &[json!("ocp-t"), json!("alice"), json!("stg"), json!(format!("http://{addr}")), json!(format!("http://{addr}")), json!(tok.ciphertext), json!(tok.iv), json!(tok.auth_tag), json!(0)],
    )?;
    let request = |target: &str| json!({
        "opType": "ocp_rollout", "clusterId": "ocp-t", "namespace": "orders", "target": target, "kind": "Deployment", "environment": "production"
    });
    let with_token = |target: &str, token: &str| {
        let mut body = request(target);
        body["previewToken"] = json!(token);
        body
    };
    let preview = async |target: &str| -> Result<String, AppError> {
        let (st, res) = call(&router, &alice, Method::POST, "/api/ops/preview", Some(request(target))).await?;
        assert_eq!(st, StatusCode::OK);
        Ok(res["previewToken"].as_str().unwrap_or("").to_owned())
    };

    // No token and a made-up token are rejected.
    for body in [request("api"), with_token("api", "nope")] {
        let (st, _) = call(&router, &alice, Method::POST, "/api/ops/execute", Some(body)).await?;
        assert_eq!(st, StatusCode::FORBIDDEN);
    }
    // A token for another target is rejected and burned; another user is denied.
    let token = preview("api").await?;
    let (st, _) = call(&router, &alice, Method::POST, "/api/ops/execute", Some(with_token("other", &token))).await?;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = call(&router, &alice, Method::POST, "/api/ops/execute", Some(with_token("api", &token))).await?;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let token = preview("api").await?;
    let (_, res) = call(&router, &bob, Method::POST, "/api/ops/execute", Some(with_token("api", &token))).await?;
    assert_eq!(res["status"], "denied", "another user has no stored env for this cluster");
    // A valid token works once; reuse fails.
    let token = preview("api").await?;
    let (st, res) = call(&router, &alice, Method::POST, "/api/ops/execute", Some(with_token("api", &token))).await?;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["receipt"]["status"], "success");
    let (st, _) = call(&router, &alice, Method::POST, "/api/ops/execute", Some(with_token("api", &token))).await?;
    assert_eq!(st, StatusCode::FORBIDDEN);
    server.abort();
    Ok(())
}

#[tokio::test]
async fn ops_preview_sends_resolved_target_fields_and_prod_classification() -> Result<(), AppError> {
    let (state, _) = test_app()?;
    let router = crate::machines::router().merge(super::router()).with_state(state.clone());
    let alice = User { id: "alice".into(), username: "alice".into() };
    state.db.execute(
        "INSERT INTO vms(id,user_id,label,host,port,username,encrypted_password,encryption_iv,encryption_auth_tag,environment) VALUES(?,?,?,?,?,?,?,?,?,?)",
        &[json!("vm-1"), json!("alice"), json!("Stored Label"), json!("127.0.0.1"), json!(1), json!("u"), json!(""), json!(""), json!(""), json!("staging")],
    )?;
    // Contract: these keys are what src/lib/ops-preview.ts OpsPreviewResponse['preview'] declares.
    let body = json!({ "opType": "vm_service", "vmId": "vm-1", "target": "app", "clusterLabel": "client-lie", "namespace": "ns", "kind": "Deployment" });
    let (st, res) = call(&router, &alice, Method::POST, "/api/ops/preview", Some(body)).await?;
    assert_eq!(st, StatusCode::OK);
    let preview = &res["preview"];
    for key in ["opType", "clusterId", "clusterLabel", "namespace", "kind", "target", "environment", "impact"] {
        assert!(preview[key].is_string(), "preview.{key} must be a string");
    }
    assert!(preview["isProd"].is_boolean() && preview["policyAllowed"].is_boolean());
    assert_eq!(preview["clusterLabel"], "Stored Label", "label comes from the stored row");
    assert_eq!(preview["environment"], "staging");
    assert_eq!(preview["isProd"], false);
    assert_eq!(preview["policyAllowed"], true);
    Ok(())
}

#[tokio::test]
async fn ops_execute_policy_denial_is_403_with_reason_and_receipt() -> Result<(), AppError> {
    let (state, _) = test_app()?;
    let router = crate::machines::router().merge(super::router()).with_state(state.clone());
    let alice = User { id: "alice".into(), username: "alice".into() };
    insert_vm(&state, "vm-prod", "alice", "prod")?;
    let body = json!({ "opType": "vm_service", "vmId": "vm-prod", "target": "app" });
    let (st, res) = call(&router, &alice, Method::POST, "/api/ops/execute", Some(body)).await?;
    assert_eq!(st, StatusCode::FORBIDDEN);
    assert_eq!(res["status"], "denied");
    assert!(res["error"].as_str().is_some_and(|s| !s.is_empty()));
    assert_eq!(res["error"], res["reason"]);
    let rid = res["receiptId"].as_str().unwrap_or("");
    let (_, act) = call(&router, &alice, Method::GET, "/api/activity", None).await?;
    let receipts = act["receipts"].as_array().cloned().unwrap_or_default();
    assert!(receipts.iter().any(|r| r["id"] == rid && r["status"] == "denied"));
    Ok(())
}

#[tokio::test]
async fn preview_token_is_bound_to_namespace_and_payload() -> Result<(), AppError> {
    let (state, _) = test_app()?;
    let router = crate::machines::router().merge(super::router()).with_state(state.clone());
    let alice = User { id: "alice".into(), username: "alice".into() };
    insert_vm(&state, "vm-stg", "alice", "staging")?;
    let req = |unit: &str, action: &str| json!({
        "opType": "vm_service", "vmId": "vm-stg", "target": "app", "payload": { "serviceName": unit, "action": action }
    });
    // Same target, different payload: the token must not carry over.
    for changed in [req("app", "stop"), req("db", "restart")] {
        let (st, prev) = call(&router, &alice, Method::POST, "/api/ops/preview", Some(req("app", "restart"))).await?;
        assert_eq!(st, StatusCode::OK);
        let mut body = changed;
        body["previewToken"] = prev["previewToken"].clone();
        let (st, _) = call(&router, &alice, Method::POST, "/api/ops/execute", Some(body)).await?;
        assert_eq!(st, StatusCode::FORBIDDEN);
    }
    Ok(())
}

#[tokio::test]
async fn git_pull_is_an_ops_type_with_env_guard_and_token() -> Result<(), AppError> {
    let (state, _) = test_app()?;
    let router = crate::machines::router().merge(super::router()).with_state(state.clone());
    let alice = User { id: "alice".into(), username: "alice".into() };
    insert_vm(&state, "vm-prod", "alice", "production")?;
    insert_vm(&state, "vm-stg", "alice", "staging")?;
    let req = |vm: &str, path: &str| json!({ "opType": "vm_git_pull", "vmId": vm, "target": path, "payload": { "path": path } });
    let (st, _) = call(&router, &alice, Method::POST, "/api/ops/preview", Some(req("vm-prod", "/srv/app"))).await?;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (st, _) = call(&router, &alice, Method::POST, "/api/ops/preview", Some(req("", "/srv/app"))).await?;
    assert_eq!(st, StatusCode::BAD_REQUEST, "vmId is required");
    // Staging: execute without a token is refused before any SSH happens.
    let (st, _) = call(&router, &alice, Method::POST, "/api/ops/execute", Some(req("vm-stg", "/srv/app"))).await?;
    assert_eq!(st, StatusCode::FORBIDDEN);
    // A token issued for one path cannot pull another.
    let (st, prev) = call(&router, &alice, Method::POST, "/api/ops/preview", Some(req("vm-stg", "/srv/app"))).await?;
    assert_eq!(st, StatusCode::OK, "{prev}");
    let mut other = req("vm-stg", "/srv/other");
    other["previewToken"] = prev["previewToken"].clone();
    let (st, _) = call(&router, &alice, Method::POST, "/api/ops/execute", Some(other)).await?;
    assert_eq!(st, StatusCode::FORBIDDEN);
    // Prod execute leaves a denied receipt.
    let (st, res) = call(&router, &alice, Method::POST, "/api/ops/execute", Some(req("vm-prod", "/srv/app"))).await?;
    assert_eq!(st, StatusCode::FORBIDDEN);
    assert_eq!(res["status"], "denied");
    Ok(())
}

#[tokio::test]
async fn env_denial_reasons_are_distinct_and_prod_rule_uses_tokens() -> Result<(), AppError> {
    let (state, _) = test_app()?;
    let reason = |env: &str| super::policies::env_denial(&state, "alice", env);
    assert!(reason("").is_some_and(|r| r.contains("Set Environment")));
    assert!(reason("  ").is_some_and(|r| r.contains("Set Environment")));
    assert!(reason("prod").is_some_and(|r| r.contains("Production")));
    assert!(reason("nonprod-prod").is_some_and(|r| r.contains("Production")));
    for glued in ["prodeu", "prodcluster", "euprod"] {
        assert!(reason(glued).is_some_and(|r| r.contains("Production")), "{glued}");
    }
    assert!(reason("qa-lab").is_some_and(|r| r.contains("allowed list")));
    assert!(reason("staging").is_none());
    Ok(())
}

#[tokio::test]
async fn database_connections_default_read_only_and_writes_need_non_prod_env() -> Result<(), AppError> {
    let (state, _) = test_app()?;
    let router = crate::databases::router().merge(super::router()).with_state(state.clone());
    let alice = User { id: "alice".into(), username: "alice".into() };
    let create = |extra: Value| {
        let mut body = json!({ "dbType": "postgresql", "host": "127.0.0.1", "port": 1, "username": "u", "password": "p" });
        if let (Some(target), Some(source)) = (body.as_object_mut(), extra.as_object()) {
            target.extend(source.clone());
        }
        body
    };
    let (st, res) = call(&router, &alice, Method::POST, "/api/databases", Some(create(json!({})))).await?;
    assert_eq!(st, StatusCode::CREATED);
    assert_eq!(res["readOnly"], true, "default is read-only");
    let ro_id = res["id"].as_str().unwrap_or("").to_owned();

    // A write on a read-only connection is refused before any pool is opened.
    let (st, res) = call(&router, &alice, Method::POST, &format!("/api/databases/{ro_id}/query"), Some(json!({ "sql": "DELETE FROM t", "readOnly": false }))).await?;
    assert_eq!(st, StatusCode::FORBIDDEN);
    assert!(res["error"].as_str().unwrap_or("").contains("read-only"));

    // Writable needs a non-prod environment, at create and at update.
    for env in ["", "production"] {
        let (st, _) = call(&router, &alice, Method::POST, "/api/databases", Some(create(json!({ "readOnly": false, "environment": env })))).await?;
        assert_eq!(st, StatusCode::FORBIDDEN, "writable with env {env:?}");
    }
    let (st, res) = call(&router, &alice, Method::POST, "/api/databases", Some(create(json!({ "readOnly": false, "environment": "staging" })))).await?;
    assert_eq!(st, StatusCode::CREATED);
    assert_eq!(res["readOnly"], false);
    let rw_id = res["id"].as_str().unwrap_or("").to_owned();
    let (st, _) = call(&router, &alice, Method::PUT, &format!("/api/databases/{rw_id}"), Some(json!({ "environment": "prod" }))).await?;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // Relabelling a DB connection is audited like VM, Kong and OpenShift labels.
    let (st, _) = call(&router, &alice, Method::PUT, &format!("/api/databases/{rw_id}"), Some(json!({ "environment": "uat" }))).await?;
    assert_eq!(st, StatusCode::OK);
    let (_, act) = call(&router, &alice, Method::GET, "/api/activity", None).await?;
    let relabels = act["receipts"].as_array().cloned().unwrap_or_default();
    assert!(relabels.iter().any(|r| r["action_type"] == "env_relabel" && r["cluster_id"] == rw_id.as_str() && r["summary"].as_str().is_some_and(|t| t.contains("\"staging\" to \"uat\""))));

    // If the label turns prod behind the API's back, the query path still blocks and leaves a receipt.
    state.db.execute("UPDATE database_connections SET environment='prod' WHERE id=?", &[json!(rw_id)])?;
    let (st, _) = call(&router, &alice, Method::POST, &format!("/api/databases/{rw_id}/query"), Some(json!({ "sql": "DELETE FROM t" }))).await?;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let (_, act) = call(&router, &alice, Method::GET, "/api/activity?target=db_query", None).await?;
    let receipts = act["receipts"].as_array().cloned().unwrap_or_default();
    assert!(receipts.iter().any(|r| r["action_type"] == "db_query" && r["status"] == "denied"));
    Ok(())
}

#[tokio::test]
async fn existing_database_rows_migrate_to_read_only() -> Result<(), AppError> {
    let (state, _) = test_app()?;
    state.db.execute(
        "INSERT INTO database_connections(id,user_id,db_type,port,db_username,encrypted_password,encryption_iv,encryption_auth_tag) VALUES('old','alice','mysql',3306,'u','','','')",
        &[],
    )?;
    let row = state.db.one("SELECT read_only, environment FROM database_connections WHERE id='old'", &[])?;
    assert_eq!(row.as_ref().map(|r| r["read_only"].clone()), Some(json!(1)));
    assert_eq!(row.map(|r| r["environment"].clone()), Some(json!("")));
    Ok(())
}
