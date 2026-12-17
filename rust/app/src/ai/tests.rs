use super::*;
use axum::{body::Body, http::Request};
use futures_util::StreamExt;
use http_body_util::BodyExt;
use std::{
    path::PathBuf,
    sync::{Arc, RwLock},
};
use tower::ServiceExt;

fn state(directory: &std::path::Path) -> AppState {
    AppState {
        db: Arc::new(crate::store::Store::memory().expect("test database")),
        data_dir: directory.to_owned(),
        client: reqwest::Client::new(),
        origin: Arc::new(RwLock::new(String::new())),
        external_open: None,
        host_notify: None,
        review_previews: Arc::default(),
        events: Arc::default(),
    }
}
fn user() -> User {
    User {
        id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into(),
        username: "fixture".into(),
    }
}
fn body() -> Value {
    json!({"provider":"custom","model":"fixture","message":"hello","effort":"default","permission":"read-only","sources":[],"attachments":[]})
}
fn app(state: AppState) -> Router {
    router().layer(Extension(user())).with_state(state)
}

async fn configure(state: &AppState, endpoint: &str) {
    state
        .db
        .execute(
            "INSERT INTO ai_connections_v2(user_id,provider,model,endpoint) VALUES(?,'custom','fixture',?)",
            &[json!(user().id), json!(endpoint)],
        )
        .expect("fixture provider");
}
async fn fixture_server() -> (String, tokio::task::JoinHandle<()>) {
    let app=Router::new().route("/v1/models", get(|| async {
        Json(json!({"data":[{"id":"fixture","name":"Fixture"},{"id":"alternate","name":"Alternate"}]}))
    })).route("/v1/chat/completions",post(||async {
        let events=async_stream::stream! {
            yield Ok::<Event,Infallible>(Event::default().data(json!({"choices":[{"delta":{"content":"Halo "},"finish_reason":null}]}).to_string()));
            tokio::time::sleep(Duration::from_millis(80)).await;
            yield Ok(Event::default().data(json!({"choices":[{"delta":{"content":"dunia"},"finish_reason":null}]}).to_string()));
            yield Ok(Event::default().data(json!({"choices":[{"delta":{},"finish_reason":"stop"}]}).to_string()));
            yield Ok(Event::default().data("[DONE]"));
        };Sse::new(events)
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("fixture bind");
    let endpoint = format!(
        "http://127.0.0.1:{}/v1",
        listener.local_addr().expect("fixture address").port()
    );
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.expect("fixture serve");
    });
    (endpoint, server)
}

#[tokio::test]
async fn provider_probe_profile_and_disabled_models_follow_settings() {
    let directory = tempfile::tempdir().expect("temporary workspace");
    let state = state(directory.path());
    let (endpoint, fixture) = fixture_server().await;
    let app = app(state.clone());
    let send = |method: &'static str, path: &'static str, body: Value| {
        let app = app.clone();
        async move {
            let request = Request::builder()
                .method(method)
                .uri(path)
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .expect("provider request");
            let response = app.oneshot(request).await.expect("provider response");
            let status = response.status();
            let bytes = response
                .into_body()
                .collect()
                .await
                .expect("body")
                .to_bytes();
            (
                status,
                serde_json::from_slice::<Value>(&bytes).expect("provider JSON"),
            )
        }
    };
    let mut payload = json!({
        "provider":"custom", "endpoint":endpoint, "model":"fixture", "apiKey":"synthetic-key-for-tests",
        "verify":true,"profile":{"label":"Local fixture","description":"Fixture only","color":"#12aBcF","models":[{"id":"fixture","name":"Fixture"},{"id":"alternate","name":"Alternate"}],"disabledModels":["alternate"]}
    });
    let (status, result) = send("POST", "/api/ai/probe", payload.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(result["models"].as_array().expect("models").len(), 2);
    assert!(!settings::connection(&state, &user().id, "custom").expect("draft").saved);
    assert_eq!(
        send("POST", "/api/ai/settings", payload.clone()).await.0,
        StatusCode::OK
    );
    let item = settings::connection(&state, &user().id, "custom").expect("stored");
    assert!(item.profile.verified);
    assert_eq!(item.profile.label, "Local fixture");
    let (_, response) = send("GET", "/api/ai/settings", Value::Null).await;
    assert!(!response.to_string().contains("synthetic-key-for-tests"));
    assert_eq!(response["profile"]["enabled"], true);

    let mut unavailable = body();
    unavailable["model"] = json!("alternate");
    assert_eq!(
        send("POST", "/api/ai/chat", unavailable).await.0,
        StatusCode::BAD_REQUEST
    );
    let (status, list) = send("GET", "/api/ai/models?provider=custom", Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list["models"].as_array().expect("active models").len(), 1);
    assert_eq!(
        send(
            "PATCH",
            "/api/ai/settings",
            json!({"provider":"custom","enabled":false})
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        send("POST", "/api/ai/chat", body()).await.0,
        StatusCode::BAD_REQUEST
    );

    payload["verify"] = json!(false);
    payload["makeDefault"] = json!(false);
    payload["profile"]["label"] = json!("Renamed fixture");
    assert_eq!(
        send("POST", "/api/ai/settings", payload).await.0,
        StatusCode::OK
    );
    let item = settings::connection(&state, &user().id, "custom").expect("updated");
    assert!(!item.profile.enabled);
    assert!(item.profile.verified);
    assert_eq!(item.profile.label, "Renamed fixture");
    let switch_origin = json!({"provider":"custom","endpoint":"https://elsewhere.invalid/v1"});
    assert_eq!(
        send("POST", "/api/ai/probe", switch_origin).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        send(
            "PATCH",
            "/api/ai/settings",
            json!({"provider":"custom","enabled":true})
        )
        .await
        .0,
        StatusCode::OK
    );
    assert!(
        settings::connection(&state, &user().id, "custom")
            .expect("enabled")
            .profile
            .enabled
    );

    for (id, endpoint) in [
        ("openrouter", "https://openrouter.ai/api/v1"),
        ("groq", "https://api.groq.com/openai/v1"),
        ("grok", "https://api.x.ai/v1"),
    ] {
        let added = settings::connection(&state, &user().id, id).expect("provider");
        assert_eq!(added.endpoint, endpoint);
        assert!(settings::needs_key(id));
        assert!(!settings::is_cli(id));
    }
    fixture.abort();
}

#[tokio::test]
async fn chat_streams_real_provider_deltas_then_persists_history() {
    let directory = tempfile::tempdir().expect("temporary workspace");
    let state = state(directory.path());
    let (endpoint, server) = fixture_server().await;
    configure(&state, &endpoint).await;
    let request = Request::post("/api/ai/chat")
        .header("content-type", "application/json")
        .header("accept", "text/event-stream")
        .body(Body::from(body().to_string()))
        .expect("request");
    let response = app(state.clone()).oneshot(request).await.expect("response");
    assert_eq!(response.status(), StatusCode::OK);
    let mut stream = response.into_body().into_data_stream();
    let mut output = String::new();
    let mut first_delta = None;
    let mut done_at = None;
    let start = std::time::Instant::now();
    while let Some(chunk) = stream.next().await {
        let chunk = String::from_utf8(chunk.expect("stream bytes").to_vec()).expect("stream UTF-8");
        if chunk.contains("\"type\":\"delta\"") && first_delta.is_none() {
            first_delta = Some(start.elapsed());
        }
        if chunk.contains("\"type\":\"done\"") {
            done_at = Some(start.elapsed());
        }
        output.push_str(&chunk);
    }
    assert!(output.contains("Halo "));
    assert!(output.contains("dunia"));
    assert!(output.contains("\"message\":\"Halo dunia\""));
    assert!(first_delta.expect("incremental delta") < done_at.expect("final result"));
    let rows = state
        .db
        .query(
            "SELECT role,content FROM ai_chat_messages WHERE user_id=? ORDER BY id",
            &[json!(user().id)],
        )
        .expect("history");
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[1]["content"], "Halo dunia");
    assert!(!busy(&state, &user().id).expect("idle state"));
    server.abort();
}

#[tokio::test]
async fn cancelled_stream_does_not_save_partial_answer() {
    let directory = tempfile::tempdir().expect("temporary workspace");
    let state = state(directory.path());
    let fixture=Router::new().route("/v1/chat/completions",post(||async {let stream=async_stream::stream! {yield Ok::<Event,Infallible>(Event::default().data(json!({"choices":[{"delta":{"content":"partial"}}]}).to_string()));tokio::time::sleep(Duration::from_secs(30)).await;yield Ok(Event::default().data("[DONE]"));};Sse::new(stream)}));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("fixture bind");
    let endpoint = format!(
        "http://127.0.0.1:{}/v1",
        listener.local_addr().expect("fixture address").port()
    );
    let server = tokio::spawn(async move {
        axum::serve(listener, fixture)
            .await
            .expect("fixture server");
    });
    configure(&state, &endpoint).await;
    let response = app(state.clone())
        .oneshot(
            Request::post("/api/ai/chat")
                .header("content-type", "application/json")
                .header("accept", "text/event-stream")
                .body(Body::from(body().to_string()))
                .expect("request"),
        )
        .await
        .expect("response");
    let mut stream = response.into_body().into_data_stream();
    while let Some(chunk) = stream.next().await {
        if String::from_utf8_lossy(&chunk.expect("chunk")).contains("partial") {
            break;
        }
    }
    drop(stream);
    tokio::time::timeout(Duration::from_secs(3), async {
        while busy(&state, &user().id).expect("operation state") {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("cancel propagated");
    assert!(
        state
            .db
            .query("SELECT id FROM ai_chat_messages", &[])
            .expect("history")
            .is_empty()
    );
    server.abort();
}

#[tokio::test]
async fn ask_permission_requires_approval_before_reading_logs() {
    let directory = tempfile::tempdir().expect("temporary workspace");
    let state = state(directory.path());
    let mut request_body = body();
    request_body["permission"] = json!("ask");
    request_body["sources"] =
        json!([{"vmId":"missing","kind":"systemd","target":"app.service","label":"test"}]);
    let response = app(state)
        .oneshot(
            Request::post("/api/ai/chat")
                .header("content-type", "application/json")
                .body(Body::from(request_body.to_string()))
                .expect("request"),
        )
        .await
        .expect("response");
    assert_eq!(response.status(), StatusCode::PRECONDITION_REQUIRED);
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes();
    let value: Value = serde_json::from_slice(&bytes).expect("JSON");
    assert_eq!(value["approvalRequired"], true);
}

async fn post_status(state: &AppState, request_body: Value) -> StatusCode {
    app(state.clone())
        .oneshot(
            Request::post("/api/ai/chat")
                .header("content-type", "application/json")
                .body(Body::from(request_body.to_string()))
                .expect("request"),
        )
        .await
        .expect("response")
        .status()
}

#[tokio::test]
async fn ask_matrix_gates_sources_before_any_read_or_conversation() {
    let directory = tempfile::tempdir().expect("temporary workspace");
    let state = state(directory.path());
    let source = json!([{"vmId":"missing","kind":"systemd","target":"app.service","label":"t"}]);
    let conversations = |state: &AppState| {
        state
            .db
            .query("SELECT id FROM ai_conversations", &[])
            .expect("conversations")
            .len()
    };
    // Reject / cancel: the client never sends approval, so nothing is read (428, not 404) and nothing is created.
    for approved in [json!(null), json!(false), json!("true"), json!(1)] {
        let mut request_body = body();
        request_body["permission"] = json!("ask");
        request_body["sources"] = source.clone();
        request_body["approved"] = approved;
        assert_eq!(
            post_status(&state, request_body).await,
            StatusCode::PRECONDITION_REQUIRED
        );
    }
    // An evidence case or evidence ids are sources too.
    for (name, value) in [("evidenceIds", json!(["e1"])), ("caseId", json!("c1"))] {
        let mut request_body = body();
        request_body["permission"] = json!("ask");
        request_body[name] = value;
        assert_eq!(
            post_status(&state, request_body).await,
            StatusCode::PRECONDITION_REQUIRED
        );
    }
    assert_eq!(conversations(&state), 0, "refusal leaves no conversation behind");
    // Approve: the backend now tries to read the source (unknown host -> 404).
    let mut request_body = body();
    request_body["permission"] = json!("ask");
    request_body["sources"] = source.clone();
    request_body["approved"] = json!(true);
    assert_eq!(post_status(&state, request_body).await, StatusCode::NOT_FOUND);
    // Ask without a source, and read-only with a source, are not gated.
    let mut request_body = body();
    request_body["permission"] = json!("ask");
    assert_ne!(
        post_status(&state, request_body).await,
        StatusCode::PRECONDITION_REQUIRED
    );
    let mut request_body = body();
    request_body["sources"] = source;
    assert_eq!(post_status(&state, request_body).await, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn regenerate_with_ask_gates_restored_sources_before_any_read() {
    let directory = tempfile::tempdir().expect("temporary workspace");
    let state = state(directory.path());
    let conversation = history::create_in_project(&state, &user().id, "Regen", "", "").unwrap();
    let id = conversation["id"].clone();
    let meta = json!({"contextSources":[{"vmId":"missing","kind":"systemd","target":"app.service","label":"t"}]});
    for (role, content, metadata) in [("user", "hello", json!({})), ("assistant", "hi", meta)] {
        state
            .db
            .execute(
                "INSERT INTO ai_chat_messages(user_id,role,content,created_at,conversation_id,metadata) VALUES(?,?,?,?,?,?)",
                &[json!(user().id), json!(role), json!(content), json!("2026-01-01T00:00:00Z"), id.clone(), json!(metadata.to_string())],
            )
            .expect("seed message");
    }
    let reply = state
        .db
        .query("SELECT id FROM ai_chat_messages WHERE role='assistant'", &[])
        .expect("reply")[0]["id"]
        .clone();
    let mut request_body = body();
    request_body["permission"] = json!("ask");
    request_body["conversationId"] = id;
    request_body["regenerateFrom"] = reply;
    // 428 (not 404) proves the restored source was not read before approval.
    assert_eq!(
        post_status(&state, request_body.clone()).await,
        StatusCode::PRECONDITION_REQUIRED
    );
    request_body["approved"] = json!(true);
    assert_eq!(post_status(&state, request_body).await, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn provider_accumulator_preserves_claude_tool_arguments_and_rejects_incomplete_streams() {
    let mut accumulator = provider::Accumulator::new("messages");
    for event in [
        json!({"type":"message_start","message":{"id":"fixture"}}),
        json!({"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tool-1","name":"read_artifact","input":{}}}),
        json!({"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"name\":\"rules.md\"}"}}),
        json!({"type":"content_block_stop","index":0}),
        json!({"type":"message_stop"}),
    ] {
        accumulator
            .event(&event.to_string(), &None)
            .await
            .expect("event");
    }
    assert_eq!(
        accumulator.finish().expect("completed message")["content"][0]["input"]["name"],
        "rules.md"
    );
    assert!(provider::Accumulator::new("chat").finish().is_err());
}

#[tokio::test]
async fn codex_event_decoder_deduplicates_completed_item_text() {
    let (sender, mut receiver) = tokio::sync::mpsc::channel(8);
    let observer = Some(sender);
    let mut texts = HashMap::new();
    for (kind, value) in [
        ("item.updated", "Halo"),
        ("item.updated", "Halo dunia"),
        ("item.completed", "Halo dunia"),
    ] {
        process::decode_cli(
            "codex",
            &json!({"type":kind,"item":{"type":"agent_message","id":"answer","text":value}}),
            &mut texts,
            &observer,
        )
        .await;
    }
    drop(observer);
    let mut output = String::new();
    while let Some(event) = receiver.recv().await {
        output.push_str(text(&event, "text"));
    }
    assert_eq!(output, "Halo dunia");
}

#[tokio::test]
async fn workspace_tools_enforce_allow_all_and_account_scope() {
    let directory = tempfile::tempdir().expect("temporary workspace");
    let state = state(directory.path());
    let args = json!({"name":"artifacts/result.md","content":"fixture"});
    let denied = provider::execute_tool(&state, &user().id, "read-only", "write_artifact", &args);
    assert!(denied.contains("error"));
    let allowed = provider::execute_tool(&state, &user().id, "allow-all", "write_artifact", &args);
    assert!(allowed.contains("saved"));
    assert!(
        provider::execute_tool(
            &state,
            &user().id,
            "allow-all",
            "read_artifact",
            &json!({"name":"../other/rules.md"})
        )
        .contains("error")
    );
    assert!(
        provider::execute_tool(
            &state,
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            "read-only",
            "read_artifact",
            &args
        )
        .contains("error")
    );
}

#[tokio::test]
async fn cli_cancellation_stops_process_promptly() {
    let directory = tempfile::tempdir().expect("temporary fixture");
    let fixture = directory.path().join("wait.js");
    std::fs::write(&fixture, "setInterval(()=>{},1000)").expect("fixture write");
    let cancel = CancellationToken::new();
    let delayed = cancel.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(150)).await;
        delayed.cancel();
    });
    let start = std::time::Instant::now();
    let result = process::run(
        &PathBuf::from(if cfg!(windows) { "node.exe" } else { "node" }),
        &[fixture.to_string_lossy().into_owned()],
        directory.path(),
        "",
        None,
        &cancel,
        None,
        "",
        Duration::from_secs(10),
        false,
    )
    .await;
    assert!(result.is_err());
    // Windows taskkill itself has a 5-second timeout in stop_process; allow up to 10s
    // under parallel test load on slow CI hosts while still proving prompt cancellation.
    assert!(start.elapsed() < Duration::from_secs(10));
}

#[tokio::test]
async fn codex_permissions_and_image_cleanup_follow_the_requested_mode() {
    let directory = tempfile::tempdir().expect("temporary fixture");
    let state = state(directory.path());
    let cwd = crate::core::workspace_root(&state, &user().id).expect("workspace");
    std::fs::write(cwd.join("exec"),r#"let input='';process.stdin.on('data',b=>input+=b);process.stdin.on('end',()=>console.log(JSON.stringify({type:'item.completed',item:{id:'answer',type:'agent_message',text:JSON.stringify({args:process.argv.slice(2),input})}})))"#).expect("mock CLI");
    let executable = PathBuf::from(if cfg!(windows) { "node.exe" } else { "node" });
    let connection = settings::Connection {
        provider: "codex".into(),
        model: String::new(),
        key: String::new(),
        cli_path: String::new(),
        endpoint: String::new(),
        saved: true,
        profile: Default::default(),
    };
    let image = json!({"name":"fixture.png","mediaType":"image/png","content":"iVBORw0KGgo="});
    for permission in ["read-only", "ask", "allow-all"] {
        let result = cli::complete(
            &state,
            &user().id,
            &connection,
            &executable,
            "fixture-model",
            "medium",
            permission,
            "fixture prompt",
            &[&image],
            &CancellationToken::new(),
            None,
        )
        .await
        .expect("mock CLI result");
        let result: Value = serde_json::from_str(&result).expect("mock protocol");
        let args = result["args"].as_array().expect("arguments");
        assert_eq!(result["input"], "fixture prompt");
        assert_eq!(
            args.iter()
                .any(|v| v == "--dangerously-bypass-approvals-and-sandbox"),
            permission == "allow-all"
        );
        if permission != "allow-all" {
            assert!(args.iter().any(|v| v == "read-only"));
            assert!(!args.iter().any(|v| v == "features.shell_tool=false"));
            assert!(args.iter().any(|v| v == "features.apply_patch_tool=false"));
        }
        // The Chat page's `codex exec` path must carry the warmed git cache like app-server does.
        let policy = args
            .iter()
            .filter_map(Value::as_str)
            .find(|v| v.starts_with("shell_environment_policy.set="));
        match (
            permission != "allow-all" && cfg!(target_os = "macos"),
            policy,
        ) {
            (true, Some(policy)) => {
                let start = format!("{{xcrun_db=\"{}/agent-tmp/", directory.path().display());
                assert!(policy.contains(&start), "{policy}");
                assert!(policy.ends_with("/xcrun_db\"}"), "{policy}");
                assert!(directory.path().join("agent-tmp").is_dir());
            }
            (false, None) => {}
            (expected, found) => {
                panic!("permission {permission}: expected={expected} found={found:?}")
            }
        }
        let index = args
            .iter()
            .position(|v| v == "--image")
            .expect("image flag");
        let path = PathBuf::from(args[index + 1].as_str().expect("image path"));
        assert!(
            !path.exists(),
            "temporary image must be removed after completion"
        );
    }
}

#[tokio::test]
async fn custom_redaction_policy_applies_to_analyze_and_chat_before_provider() {
    use std::sync::Mutex as StdMutex;
    let directory = tempfile::tempdir().expect("temporary workspace");
    let state = state(directory.path());
    let captured: Arc<StdMutex<Vec<String>>> = Arc::default();
    let captured_clone = captured.clone();
    let remote = Router::new()
        .route(
            "/v1/models",
            get(|| async { Json(json!({"data":[{"id":"fixture","name":"Fixture"}]})) }),
        )
        .route(
            "/v1/chat/completions",
            post(move |axum::Json(payload): axum::Json<Value>| {
                let cap = captured_clone.clone();
                async move {
                    if let Ok(mut list) = cap.lock() {
                        list.push(payload.to_string());
                    }
                    let events = async_stream::stream! {
                        yield Ok::<Event, Infallible>(Event::default().data(json!({"choices":[{"delta":{"content":"OK"},"finish_reason":null}]}).to_string()));
                        yield Ok(Event::default().data(json!({"choices":[{"delta":{},"finish_reason":"stop"}]}).to_string()));
                        yield Ok(Event::default().data("[DONE]"));
                    };
                    Sse::new(events)
                }
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let endpoint = format!("http://127.0.0.1:{}/v1", listener.local_addr().unwrap().port());
    let server = tokio::spawn(async move {
        axum::serve(listener, remote).await.expect("serve");
    });

    state
        .db
        .execute(
            "INSERT INTO ai_connections_v2(user_id,provider,model,endpoint) VALUES(?,'custom','fixture',?)",
            &[json!(user().id), json!(endpoint)],
        )
        .expect("custom connection");
    state
        .db
        .execute(
            "INSERT INTO ai_settings_v2(user_id,provider,model) VALUES(?,'custom','fixture') ON CONFLICT(user_id) DO UPDATE SET provider='custom',model='fixture'",
            &[json!(user().id)],
        )
        .expect("default settings");
    state
        .db
        .execute(
            "INSERT INTO user_policies(user_id,custom_redaction_patterns) VALUES(?,?)",
            &[json!(user().id), json!(json!(["CORP-[0-9]{4}"]).to_string())],
        )
        .expect("policy");

    let analyze_req = Request::post("/api/ai/analyze")
        .header("content-type", "application/json")
        .body(Body::from(json!({"logText":"Error code CORP-9876 occurred"}).to_string()))
        .expect("analyze req");
    let analyze_resp = app(state.clone()).oneshot(analyze_req).await.expect("analyze resp");
    assert_eq!(analyze_resp.status(), StatusCode::OK);

    let mut chat_body = body();
    chat_body["message"] = json!("Inspect CORP-4321");
    chat_body["attachments"] = json!([{"name":"note.txt","content":"token=CORP-1111"}]);
    let chat_req = Request::post("/api/ai/chat")
        .header("content-type", "application/json")
        .body(Body::from(chat_body.to_string()))
        .expect("chat req");
    let chat_resp = app(state.clone()).oneshot(chat_req).await.expect("chat resp");
    assert_eq!(chat_resp.status(), StatusCode::OK);

    let payloads = captured.lock().unwrap().clone();
    assert_eq!(payloads.len(), 2);
    for p in &payloads {
        assert!(!p.contains("CORP-9876"));
        assert!(!p.contains("CORP-4321"));
        assert!(!p.contains("CORP-1111"));
        assert!(p.contains("[REDACTED]"));
    }
    server.abort();
}

#[tokio::test]
async fn project_folder_discovery_and_update_enforce_boundaries() {
    let tmp = tempfile::tempdir().expect("tmp");
    let st = state(tmp.path());
    // Seed a subdirectory inside workspace root
    let ws = crate::core::workspace_root(&st, &user().id).expect("ws");
    std::fs::create_dir_all(ws.join("alpha-service")).expect("subdir");

    let ws_encoded: String = url::form_urlencoded::byte_serialize(ws.to_string_lossy().as_bytes()).collect();
    let list_req = Request::get(format!(
        "/api/ai/projects/folders?source=local&path={ws_encoded}",
    ))
    .body(Body::empty())
    .expect("list req");
    let list_res = app(st.clone()).oneshot(list_req).await.expect("list res");
    assert_eq!(list_res.status(), StatusCode::OK);
    let body_bytes = list_res.into_body().collect().await.unwrap().to_bytes();
    let list_json: Value = serde_json::from_slice(&body_bytes).unwrap();
    assert!(
        list_json["folders"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["name"] == "alpha-service")
    );

    // Reject traversal attempt
    let bad_req = Request::get("/api/ai/projects/folders?source=local&path=../secret")
        .body(Body::empty())
        .expect("bad req");
    let bad_res = app(st.clone()).oneshot(bad_req).await.expect("bad res");
    assert_eq!(bad_res.status(), StatusCode::BAD_REQUEST);

    // Create + Patch project + User B isolation check
    let create_req = Request::post("/api/ai/projects")
        .header("content-type", "application/json")
        .body(Body::from(json!({"name":"Orig","sourceType":"local","folderPath":"workspaces/orig"}).to_string()))
        .expect("create req");
    let create_res = app(st.clone()).oneshot(create_req).await.expect("create res");
    assert_eq!(create_res.status(), StatusCode::CREATED);
    let created: Value = serde_json::from_slice(&create_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let pid = created["project"]["id"].as_str().unwrap().to_owned();

    let patch_req = Request::patch("/api/ai/projects")
        .header("content-type", "application/json")
        .body(Body::from(json!({"id":pid,"name":"Renamed","folderPath":"workspaces/renamed"}).to_string()))
        .expect("patch req");
    let patch_res = app(st.clone()).oneshot(patch_req).await.expect("patch res");
    assert_eq!(patch_res.status(), StatusCode::OK);
    let patched: Value = serde_json::from_slice(&patch_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(patched["project"]["name"], "Renamed");

    // Different user gets 404
    let other_app = router()
        .layer(Extension(User {
            id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into(),
            username: "other".into(),
        }))
        .with_state(st);
    let bola_req = Request::patch("/api/ai/projects")
        .header("content-type", "application/json")
        .body(Body::from(json!({"id":pid,"name":"Hijack"}).to_string()))
        .expect("bola req");
    let bola_res = other_app.oneshot(bola_req).await.expect("bola res");
    assert_eq!(bola_res.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn ai_settings_and_chat_enforce_user_isolation_bola() {
    let directory = tempfile::tempdir().expect("tmp");
    let st = state(directory.path());
    let alice = User {
        id: "alice-user-id".into(),
        username: "alice".into(),
    };
    let bob = User {
        id: "bob-user-id".into(),
        username: "bob".into(),
    };
    let alice_app = router().layer(Extension(alice.clone())).with_state(st.clone());
    let bob_app = router().layer(Extension(bob.clone())).with_state(st.clone());

    let save_req = Request::post("/api/ai/settings")
        .header("content-type", "application/json")
        .body(Body::from(
            json!({"provider":"openai","model":"gpt-4o-mini","apiKey":"sk-alice-secret-key-12345","verify":false})
                .to_string(),
        ))
        .expect("save req");
    assert_eq!(
        alice_app.clone().oneshot(save_req).await.expect("save").status(),
        StatusCode::OK
    );

    let bob_get = Request::get("/api/ai/settings")
        .body(Body::empty())
        .expect("bob get");
    let bob_resp = bob_app.clone().oneshot(bob_get).await.expect("bob resp");
    assert_eq!(bob_resp.status(), StatusCode::OK);
    let bob_bytes = bob_resp.into_body().collect().await.expect("body").to_bytes();
    let bob_json: Value = serde_json::from_slice(&bob_bytes).expect("json");
    let openai_entry = bob_json["connections"]
        .as_array()
        .expect("connections")
        .iter()
        .find(|c| c["provider"] == "openai")
        .expect("openai entry");
    assert_eq!(openai_entry["configured"], false);
    assert_eq!(openai_entry["saved"], false);
    assert_eq!(openai_entry["apiKeyHint"], "");

    let bob_chat = Request::post("/api/ai/chat")
        .header("content-type", "application/json")
        .body(Body::from(
            json!({"provider":"openai","model":"gpt-4o-mini","message":"hello","effort":"default","permission":"read-only","sources":[],"attachments":[]})
                .to_string(),
        ))
        .expect("bob chat");
    let bob_chat_resp = bob_app.clone().oneshot(bob_chat).await.expect("bob chat resp");
    assert_eq!(bob_chat_resp.status(), StatusCode::BAD_REQUEST);

    let bob_toggle = Request::patch("/api/ai/settings")
        .header("content-type", "application/json")
        .body(Body::from(json!({"provider":"openai","enabled":false}).to_string()))
        .expect("bob toggle");
    assert_eq!(
        bob_app.oneshot(bob_toggle).await.expect("toggle").status(),
        StatusCode::NOT_FOUND
    );
    assert!(
        settings::connection(&st, &alice.id, "openai")
            .expect("alice conn")
            .profile
            .enabled
    );
}

#[test]
fn legacy_ai_connections_migration_backfills_single_user_only() {
    let dir = tempfile::tempdir().expect("tmp");
    let st = state(dir.path());
    let enc = st.db.encrypt("sk-legacy-solo-key").expect("encrypt");
    let raw_conn = rusqlite::Connection::open_in_memory().expect("mem");
    raw_conn.execute_batch(include_str!("../schema.sql")).expect("schema");
    raw_conn
        .execute(
            "INSERT INTO users(id,username,password_hash) VALUES('solo-1','solo','hash')",
            [],
        )
        .expect("user");
    raw_conn
        .execute(
            "INSERT INTO ai_connections(provider,model,api_key_encrypted,api_key_iv,api_key_auth_tag) VALUES('openai','gpt-4o',?,?,?)",
            [&enc.ciphertext, &enc.iv, &enc.auth_tag],
        )
        .expect("legacy conn");
    raw_conn
        .execute(
            "INSERT INTO ai_settings(id,provider,model) VALUES('default','openai','gpt-4o')",
            [],
        )
        .expect("legacy setting");
    let upgraded = crate::store::Store::from_raw_for_test(raw_conn, [42; 32]).expect("upgrade");
    let rows = upgraded
        .query("SELECT user_id,provider,model FROM ai_connections_v2", &[])
        .expect("v2 rows");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["user_id"], "solo-1");
    assert_eq!(rows[0]["provider"], "openai");
    assert_eq!(rows[0]["model"], "gpt-4o");
    let setting_rows = upgraded
        .query("SELECT user_id,provider FROM ai_settings_v2", &[])
        .expect("v2 settings");
    assert_eq!(setting_rows.len(), 1);
    assert_eq!(setting_rows[0]["user_id"], "solo-1");
    assert_eq!(setting_rows[0]["provider"], "openai");
    assert_eq!(
        upgraded
            .decrypt(
                rows[0]["api_key_encrypted"].as_str().unwrap_or(""),
                rows[0]["api_key_iv"].as_str().unwrap_or(""),
                rows[0]["api_key_auth_tag"].as_str().unwrap_or(""),
            )
            .ok(),
        None // query didn't select encrypted fields, so verify via encrypted columns below
    );
    let full = upgraded
        .one(
            "SELECT api_key_encrypted,api_key_iv,api_key_auth_tag FROM ai_connections_v2 WHERE user_id='solo-1'",
            &[],
        )
        .expect("query")
        .expect("row");
    assert_eq!(
        upgraded
            .decrypt(
                full["api_key_encrypted"].as_str().unwrap_or(""),
                full["api_key_iv"].as_str().unwrap_or(""),
                full["api_key_auth_tag"].as_str().unwrap_or(""),
            )
            .expect("decrypt"),
        "sk-legacy-solo-key"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn codex_native_chat_resumes_and_persists_only_projected_activity() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().expect("temporary workspace");
    let mut state = state(directory.path());
    state.external_open = Some(|_| Ok(()));
    let cli = directory.path().join("codex");
    std::fs::write(&cli, r##"#!/bin/sh
printf '%s\n' "$@" >> "$(dirname "$0")/args.log"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) echo '{"id":1,"result":{}}' ;;
    *'"method":"account/read"'*) echo '{"id":2,"result":{"account":{"type":"fixture"}}}' ;;
    *'"method":"thread/start"'*) echo '{"id":3,"result":{"thread":{"id":"codex-private-thread"}}}' ;;
    *'"method":"thread/resume"'*)
      case "$line" in *'"threadId":"codex-private-thread"'*) ;; *) exit 1 ;; esac
      resumed=yes
      echo '{"id":3,"result":{"thread":{"id":"codex-private-thread"}}}' ;;
    *'"method":"turn/start"'*)
      case "$line" in *'"type":"restricted"'*'"includePlatformDefaults":false'*) ;; *) exit 2 ;; esac
      echo '{"id":4,"result":{"turn":{"id":"turn-fixture"}}}'
      echo '{"method":"turn/plan/updated","params":{"threadId":"codex-private-thread","turnId":"turn-fixture","plan":[{"step":"Read the selected evidence","status":"inProgress"}]}}'
      echo '{"id":"approval-fixture","method":"item/commandExecution/requestApproval","params":{"threadId":"codex-private-thread","turnId":"turn-fixture"}}'
      ;;
    *'"id":"approval-fixture"'*'"decision":"decline"'*)
      if [ "$resumed" = yes ]; then text="Resumed answer"; else text="New answer"; fi
      printf '{"method":"item/agentMessage/delta","params":{"threadId":"codex-private-thread","turnId":"turn-fixture","delta":"%s"}}\n' "$text"
      echo '{"method":"turn/completed","params":{"threadId":"codex-private-thread","turn":{"id":"turn-fixture","status":"completed"}}}'
      ;;
  esac
done
"##).expect("fixture runtime");
    std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o700))
        .expect("runtime executable");
    state.db.execute(
        "INSERT INTO ai_connections_v2(user_id,provider,model,cli_path) VALUES(?,'codex','fixture',?)",
        &[json!(user().id), json!(cli)],
    ).expect("save provider");
    let router = app(state.clone());
    let send = |body: Value, stream: bool| {
        let router = router.clone();
        async move {
            let response = router
                .oneshot(
                    Request::post("/api/ai/chat")
                        .header("content-type", "application/json")
                        .header(
                            "accept",
                            if stream {
                                "text/event-stream"
                            } else {
                                "application/json"
                            },
                        )
                        .body(Body::from(body.to_string()))
                        .expect("chat request"),
                )
                .await
                .expect("response");
            let status = response.status();
            let bytes = response
                .into_body()
                .collect()
                .await
                .expect("body")
                .to_bytes();
            (
                status,
                String::from_utf8(bytes.to_vec()).expect("body text"),
            )
        }
    };
    let mut request = body();
    request["provider"] = json!("codex");
    request["runtime"] = json!(runtime::CODEX);
    request["permission"] = json!("allow-all");
    assert_eq!(send(request.clone(), false).await.0, StatusCode::FORBIDDEN);
    request["permission"] = json!("read-only");
    let legacy = history::create_in_project(&state, &user().id, "Generic", "", "").unwrap();
    let (status, stream) = send(request.clone(), true).await;
    assert_eq!(status, StatusCode::OK);
    // The real chat route must hand the warmed cache to the spawned app-server.
    let spawned = std::fs::read_to_string(directory.path().join("args.log")).unwrap_or_default();
    assert_eq!(
        spawned.contains("shell_environment_policy.set={xcrun_db="),
        cfg!(target_os = "macos"),
        "{spawned}"
    );
    assert!(stream.contains("Read the selected evidence"));
    assert!(stream.contains("Action declined by read-only policy"));
    assert!(!stream.contains("codex-private-thread"));
    let done: Value = stream
        .lines()
        .filter_map(|line| line.strip_prefix("data: "))
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|event| event["type"] == "done")
        .expect("completed event");
    assert_eq!(done["message"], "New answer");
    request["conversationId"] = done["conversationId"].clone();
    let mut generic_request = request.clone();
    generic_request.as_object_mut().unwrap().remove("runtime");
    assert_eq!(send(generic_request, false).await.0, StatusCode::BAD_REQUEST);
    let mut wrong_panel = request.clone();
    wrong_panel["conversationId"] = legacy["id"].clone();
    assert_eq!(send(wrong_panel, false).await.0, StatusCode::BAD_REQUEST);
    let (status, response) = send(request, false).await;
    assert_eq!(status, StatusCode::OK, "{response}");
    let response: Value = serde_json::from_str(&response).expect("response JSON");
    assert_eq!(response["message"], "Resumed answer");
    let conversation = text(&response, "conversationId");
    let transcript = history::messages(&state, &user().id, conversation).expect("history");
    assert_eq!(transcript[3]["activity"][0]["kind"], "plan");
    assert!(transcript[3].get("nativeSession").is_none());
    let agent = history::latest(&state, &user().id, Some(runtime::CODEX)).unwrap().unwrap();
    assert_eq!(agent["id"], conversation);
    assert_eq!(agent["resume_model"], "fixture");
    assert!(!agent.to_string().contains("codex-private-thread"));
    let generic = history::latest(&state, &user().id, Some("")).unwrap().unwrap();
    assert_eq!(generic["id"], legacy["id"]);
    let fork = history::fork(&state, &user().id, conversation).expect("fork");
    assert_eq!(fork["runtime"], runtime::CODEX);
    assert!(fork["resume_model"].is_null());
    assert!(
        history::take_native_thread(&state, &user().id, text(&fork, "id"), "fixture", "")
            .expect("read fork")
            .is_none()
    );
}

#[test]
fn antigravity_acp_projects_to_the_same_activity_contract() {
    let plan = runtime::project_event("session/update", &json!({
        "update":{"sessionUpdate":"plan","entries":[{"content":"Review evidence","status":"pending"}]}
    }), "antigravity").expect("ACP plan");
    assert_eq!(plan["kind"], "plan");
    assert_eq!(plan["detail"], "pending · Review evidence");
    let tool = runtime::project_event(
        "session/update",
        &json!({
            "update":{"sessionUpdate":"tool_call_update","toolCallId":"tool-1","status":"completed"}
        }),
        "antigravity",
    )
    .expect("ACP tool");
    assert_eq!(tool["id"], "tool-1");
    assert_eq!(tool["status"], "completed");
}

#[tokio::test]
async fn ai_detect_and_connect_validate_cli_providers_and_paths() -> Result<(), AppError> {
    let dir = tempfile::tempdir().expect("temp dir");
    let state = state(dir.path());
    let router = app(state);

    let invalid = router
        .clone()
        .oneshot(
            Request::post("/api/ai/detect")
                .header("content-type", "application/json")
                .body(Body::from(json!({"provider":"openai","path":""}).to_string()))
                .expect("invalid detect request"),
        )
        .await
        .expect("detect response");
    assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);

    let bad_path = router
        .clone()
        .oneshot(
            Request::post("/api/ai/detect")
                .header("content-type", "application/json")
                .body(Body::from(json!({"provider":"codex","path":"bad\npath"}).to_string()))
                .expect("bad path request"),
        )
        .await
        .expect("detect response");
    assert_eq!(bad_path.status(), StatusCode::BAD_REQUEST);

    let connect_invalid = router
        .oneshot(
            Request::post("/api/ai/connect")
                .header("content-type", "application/json")
                .body(Body::from(json!({"provider":"openai"}).to_string()))
                .expect("invalid connect request"),
        )
        .await
        .expect("connect response");
    assert_eq!(connect_invalid.status(), StatusCode::BAD_REQUEST);
    Ok(())
}

async fn read_json(response: Response) -> Value {
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("response bytes")
        .to_bytes();
    serde_json::from_slice(&bytes).expect("valid json body")
}

#[cfg(unix)]
#[tokio::test]
async fn codex_runtime_threads_list_and_import_are_scoped_and_idempotent() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().expect("temporary workspace");
    let mut state = state(directory.path());
    state.external_open = Some(|_| Ok(()));
    let cli = directory.path().join("codex");
    std::fs::write(
        &cli,
        r##"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) echo '{"id":1,"result":{}}' ;;
    *'"method":"account/read"'*) echo '{"id":2,"result":{"account":{"type":"fixture"}}}' ;;
    *'"method":"thread/list"'*)
      echo '{"id":3,"result":{"data":[{"id":"thr-1","name":"Inspect brimo pods","preview":"Inspect brimo pods","cwd":"/tmp/repo","updatedAt":"2026-12-06T10:00:00Z"}]}}'
      ;;
    *'"method":"thread/read"'*)
      printf '%s\n' '{"id":3,"result":{"thread":{"id":"thr-1","name":"Inspect brimo pods","preview":"Inspect brimo pods","turns":[{"id":"t1","items":[{"id":"u1","type":"userMessage","content":[{"type":"text","text":"Inspect brimo pods\n\n<supplied_context>\nhidden ctx\n</supplied_context>"}]},{"id":"a1","type":"agentMessage","text":"All pods in brimo namespace are Ready."}]}]}}}'
      ;;
  esac
done
"##,
    )
    .expect("fixture runtime");
    std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o700)).expect("executable");
    state.db.execute(
        "INSERT INTO ai_connections_v2(user_id,provider,model,cli_path) VALUES(?,'codex','gpt-5-codex',?)",
        &[json!(user().id), json!(cli)],
    )
    .expect("save provider");
    let router = app(state.clone());

    let list_res = router
        .clone()
        .oneshot(
            Request::get("/api/ai/runtime/threads?provider=codex")
                .body(Body::empty())
                .expect("threads request"),
        )
        .await
        .expect("threads response");
    assert_eq!(list_res.status(), StatusCode::OK);
    let listed = read_json(list_res).await;
    assert_eq!(listed["signedIn"], true);
    assert_eq!(listed["threads"][0]["id"], "thr-1");
    assert_eq!(listed["threads"][0]["title"], "Inspect brimo pods");
    assert!(listed["threads"][0]["conversationId"].is_null());

    let import_req = || {
        Request::post("/api/ai/runtime/threads/import")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({"provider":"codex","threadId":"thr-1"}).to_string(),
            ))
            .expect("import request")
    };
    let imported_res = router.clone().oneshot(import_req()).await.expect("import response");
    assert_eq!(imported_res.status(), StatusCode::OK);
    let imported = read_json(imported_res).await;
    assert_eq!(imported["imported"], true);
    let conv_id = imported["conversation"]["id"].as_str().expect("conversation id");
    assert_eq!(imported["conversation"]["runtime"], runtime::CODEX);
    assert_eq!(imported["conversation"]["resume_model"], "gpt-5-codex");

    let second_res = router.clone().oneshot(import_req()).await.expect("repeat import");
    assert_eq!(second_res.status(), StatusCode::OK);
    let second = read_json(second_res).await;
    assert_eq!(second["imported"], false);
    assert_eq!(second["conversation"]["id"], conv_id);

    let history_res = router
        .oneshot(
            Request::get(format!("/api/ai/chat?conversation={conv_id}"))
                .body(Body::empty())
                .expect("history request"),
        )
        .await
        .expect("history response");
    assert_eq!(history_res.status(), StatusCode::OK);
    let history = read_json(history_res).await;
    let msgs = history["messages"].as_array().expect("messages array");
    assert_eq!(msgs.len(), 2);
    assert_eq!(msgs[0]["content"], "Inspect brimo pods");
    assert_eq!(msgs[1]["content"], "All pods in brimo namespace are Ready.");
    assert!(msgs[1].get("nativeSession").is_none());
}

#[cfg(unix)]
async fn run_fake_agy(
    body: &str,
    timeout_probe: bool,
) -> (Result<String, AppError>, std::path::PathBuf) {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().expect("temporary fixture").keep();
    let script = directory.join("agy");
    let program = format!(
        "#!/bin/sh\ncase \"$1\" in --help) echo 'Usage: --settings'; exit 0;; esac\ncat >/dev/null\n{body}\n"
    );
    std::fs::write(&script, program).expect("fake agy");
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).expect("chmod");
    let connection = settings::Connection {
        provider: "antigravity".into(),
        model: String::new(),
        key: String::new(),
        cli_path: String::new(),
        endpoint: String::new(),
        saved: true,
        profile: Default::default(),
    };
    let executable = if timeout_probe {
        directory.join("missing-agy")
    } else {
        script
    };
    let result = cli::complete_in_dir(
        &state(&directory),
        &directory,
        &connection,
        &executable,
        "",
        "default",
        "read-only",
        "hi",
        &[],
        &CancellationToken::new(),
        None,
    )
    .await;
    (result, directory)
}

#[cfg(unix)]
#[tokio::test]
async fn antigravity_errors_name_the_real_cause() {
    let ok =
        r#"printf '%s\n' '{"event":"result","result":{"status":"SUCCESS","response":"pong"}}'"#;
    let (result, dir) = run_fake_agy(ok, false).await;
    assert_eq!(result.expect("answer"), "pong");
    let _ = std::fs::remove_dir_all(dir);

    let (result, dir) = run_fake_agy("exit 0", true).await;
    let message = result.expect_err("not started").message;
    assert!(message.contains("could not be started") && message.contains("missing-agy"));
    let _ = std::fs::remove_dir_all(dir);

    let (result, dir) = run_fake_agy("echo 'warning: x' >&2\nexit 0", false).await;
    let message = result.expect_err("empty").message;
    assert!(message.contains("code 0") && message.contains("warning: x"));
    let _ = std::fs::remove_dir_all(dir);

    let (result, dir) = run_fake_agy(
        "echo 'auth failed token=abc123secret, please log in' >&2\nexit 1",
        false,
    )
    .await;
    let message = result.expect_err("login").message;
    assert!(message.contains("needs login") && !message.contains("abc123secret"));
    let _ = std::fs::remove_dir_all(dir);

    let (result, dir) = run_fake_agy("echo 'segfault' >&2\nexit 3", false).await;
    let message = result.expect_err("exit").message;
    assert!(message.contains("code 3") && message.contains("segfault"));
    let _ = std::fs::remove_dir_all(dir);

    let denied = r#"echo '{"event":"result","result":{"status":"SUCCESS","response":"","denied_actions":[{"action":"write_file"}]}}'"#;
    let (result, dir) = run_fake_agy(denied, false).await;
    assert!(result.expect_err("policy").message.contains("write_file"));
    let _ = std::fs::remove_dir_all(dir);

    let failed = r#"echo '{"event":"result","result":{"status":"ERROR","error":"invalid model selection"}}'
exit 1"#;
    let (result, dir) = run_fake_agy(failed, false).await;
    assert!(
        result
            .expect_err("model")
            .message
            .contains("invalid model selection")
    );
    let _ = std::fs::remove_dir_all(dir);
}

#[cfg(unix)]
#[tokio::test]
async fn cli_stream_timeout_is_reported_as_such() {
    let directory = tempfile::tempdir().expect("temporary fixture");
    let result = process::run(
        &PathBuf::from("sleep"),
        &["5".to_owned()],
        directory.path(),
        "",
        None,
        &CancellationToken::new(),
        None,
        "antigravity",
        Duration::from_millis(200),
        false,
    )
    .await;
    assert!(
        result
            .expect_err("timeout")
            .message
            .contains("stream timeout")
    );
}

fn add_user(state: &AppState, id: &str) {
    state
        .db
        .execute(
            "INSERT INTO users(id,username,password_hash) VALUES(?,?,'fixture-hash')",
            &[json!(id), json!(format!("user-{id}"))],
        )
        .expect("user row");
}

fn agent_rows(state: &AppState, user_id: &str) -> Vec<Value> {
    state
        .db
        .query(
            "SELECT event_type,severity,title,body,source_id,target_url FROM notifications WHERE user_id=? AND category='agent' ORDER BY seq",
            &[json!(user_id)],
        )
        .expect("notifications")
}

async fn wait_idle(state: &AppState) {
    tokio::time::timeout(Duration::from_secs(5), async {
        while busy(state, &user().id).expect("operation state") {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("turn finished");
}

#[tokio::test]
async fn wait_for_chat_reports_the_cause_as_a_typed_value() {
    let finished = wait_for_chat_within(async { Ok(json!({"ok":true})) }, &CancellationToken::new(), Duration::from_secs(5)).await;
    assert!(matches!(finished, ChatWait::Finished(Ok(_))));

    let cancel = CancellationToken::new();
    cancel.cancel();
    let cancelled = wait_for_chat_within(std::future::pending(), &cancel, Duration::from_secs(5)).await;
    assert!(matches!(cancelled, ChatWait::Cancelled));
    assert_eq!(cancelled.into_result().expect_err("cancelled").message, "Request cancelled.");

    // A timeout also cancels the token, yet it must stay distinguishable from a user cancel.
    let cancel = CancellationToken::new();
    let timed_out = wait_for_chat_within(std::future::pending(), &cancel, Duration::from_millis(20)).await;
    assert!(cancel.is_cancelled());
    assert!(matches!(timed_out, ChatWait::TimedOut));
    assert_eq!(timed_out.into_result().expect_err("timeout").message, "Chat timeout.");
}

#[tokio::test]
async fn agent_turn_notifies_completed_and_failed_but_never_a_cancel() {
    let directory = tempfile::tempdir().expect("temporary workspace");
    let state = state(directory.path());
    add_user(&state, &user().id);
    add_user(&state, "other-user-id");
    let live = CancellationToken::new();
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    let me = user().id;

    notify_turn(&state, &me, "conv-1", &ChatWait::Finished(Ok(json!({"message":"SECRET ANSWER"}))), &live);
    notify_turn(&state, &me, "conv-2", &ChatWait::Finished(Err(AppError::bad_request("provider exploded"))), &live);
    notify_turn(&state, &me, "conv-3", &ChatWait::TimedOut, &cancelled);
    notify_turn(&state, &me, "conv-4", &ChatWait::Cancelled, &cancelled);
    // A provider that returns its own error after the user cancelled is still a cancel.
    notify_turn(&state, &me, "conv-5", &ChatWait::Finished(Err(AppError::bad_request("Request cancelled."))), &cancelled);

    let rows = agent_rows(&state, &me);
    let got: Vec<(&str, &str, &str)> = rows
        .iter()
        .map(|r| (r["event_type"].as_str().unwrap_or(""), r["severity"].as_str().unwrap_or(""), r["source_id"].as_str().unwrap_or("")))
        .collect();
    assert_eq!(
        got,
        vec![
            ("agent.turn.completed", "success", "conv-1"),
            ("agent.turn.failed", "critical", "conv-2"),
            ("agent.turn.failed", "critical", "conv-3"),
        ]
    );
    assert_eq!(rows[0]["target_url"], "/chat?conversation=conv-1");
    let all = serde_json::to_string(&rows).expect("json");
    assert!(!all.contains("SECRET ANSWER") && !all.contains("provider exploded"));
    assert!(agent_rows(&state, "other-user-id").is_empty());
}

#[tokio::test]
async fn agent_turn_target_url_survives_the_redact_allowlist_for_real_ids() {
    let directory = tempfile::tempdir().expect("temporary workspace");
    let state = state(directory.path());
    add_user(&state, &user().id);
    let id = uuid::Uuid::new_v4().to_string();
    crate::notifications::sources::publish_agent_turn(&state, &user().id, &id, AgentTurnOutcome::Completed);
    // An id outside the allowlist charset is stored without a link, never with a bad one.
    crate::notifications::sources::publish_agent_turn(&state, &user().id, "x?y=<script>", AgentTurnOutcome::Failed);
    let rows = agent_rows(&state, &user().id);
    assert_eq!(rows[0]["target_url"], format!("/chat?conversation={id}"));
    assert_eq!(rows[1]["target_url"], "");
}

#[tokio::test]
async fn real_chat_turn_publishes_completed_to_its_owner_only() {
    let directory = tempfile::tempdir().expect("temporary workspace");
    let state = state(directory.path());
    add_user(&state, &user().id);
    add_user(&state, "other-user-id");
    let (endpoint, server) = fixture_server().await;
    configure(&state, &endpoint).await;
    let response = app(state.clone())
        .oneshot(
            Request::post("/api/ai/chat")
                .header("content-type", "application/json")
                .body(Body::from(body().to_string()))
                .expect("request"),
        )
        .await
        .expect("response");
    assert_eq!(response.status(), StatusCode::OK);
    let done = read_json(response).await;
    let rows = agent_rows(&state, &user().id);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["event_type"], "agent.turn.completed");
    assert_eq!(rows[0]["source_id"], done["conversationId"]);
    assert!(!rows[0]["body"].as_str().unwrap_or("").contains("Halo"));
    assert!(agent_rows(&state, "other-user-id").is_empty());
    server.abort();
}

#[tokio::test]
async fn real_streaming_chat_failure_publishes_failed_and_client_drop_publishes_nothing() {
    let directory = tempfile::tempdir().expect("temporary workspace");
    let state = state(directory.path());
    add_user(&state, &user().id);
    let broken = Router::new().route("/v1/chat/completions", post(|| async { (StatusCode::INTERNAL_SERVER_ERROR, "boom") }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let endpoint = format!("http://127.0.0.1:{}/v1", listener.local_addr().expect("addr").port());
    let server = tokio::spawn(async move { axum::serve(listener, broken).await.expect("serve") });
    configure(&state, &endpoint).await;
    let response = app(state.clone())
        .oneshot(
            Request::post("/api/ai/chat")
                .header("content-type", "application/json")
                .header("accept", "text/event-stream")
                .body(Body::from(body().to_string()))
                .expect("request"),
        )
        .await
        .expect("response");
    let mut stream = response.into_body().into_data_stream();
    while stream.next().await.is_some() {}
    wait_idle(&state).await;
    let rows = agent_rows(&state, &user().id);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["event_type"], "agent.turn.failed");
    assert_eq!(rows[0]["severity"], "critical");
    server.abort();

    // Same stream shape as cancelled_stream_does_not_save_partial_answer: the client drops mid-turn.
    let directory = tempfile::tempdir().expect("temporary workspace");
    let state = self::state(directory.path());
    add_user(&state, &user().id);
    let slow = Router::new().route("/v1/chat/completions", post(|| async {
        let stream = async_stream::stream! {
            yield Ok::<Event, Infallible>(Event::default().data(json!({"choices":[{"delta":{"content":"partial"}}]}).to_string()));
            tokio::time::sleep(Duration::from_secs(30)).await;
            yield Ok(Event::default().data("[DONE]"));
        };
        Sse::new(stream)
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let endpoint = format!("http://127.0.0.1:{}/v1", listener.local_addr().expect("addr").port());
    let server = tokio::spawn(async move { axum::serve(listener, slow).await.expect("serve") });
    configure(&state, &endpoint).await;
    let response = app(state.clone())
        .oneshot(
            Request::post("/api/ai/chat")
                .header("content-type", "application/json")
                .header("accept", "text/event-stream")
                .body(Body::from(body().to_string()))
                .expect("request"),
        )
        .await
        .expect("response");
    let mut stream = response.into_body().into_data_stream();
    while let Some(chunk) = stream.next().await {
        if String::from_utf8_lossy(&chunk.expect("chunk")).contains("partial") {
            break;
        }
    }
    drop(stream);
    wait_idle(&state).await;
    assert!(agent_rows(&state, &user().id).is_empty());
    server.abort();
}

#[tokio::test]
async fn scratch_exists_only_on_macos_and_only_readable() {
    let dir = std::env::temp_dir().join(format!("mx-scratch-{}", uuid::Uuid::new_v4()));
    let scratch = scratch::Scratch::create(&state(&dir)).await;
    assert_eq!(scratch.is_some(), cfg!(target_os = "macos"));
    if let Some(scratch) = scratch {
        assert!(scratch.cache_file().starts_with(scratch.path()));
    }
    let _ = std::fs::remove_dir_all(&dir);
}
