use super::*;
use axum::{
    body::{Body, to_bytes},
    http::{Method, Request},
    response::Response,
};
use tower::ServiceExt;

pub(crate) fn fixture() -> Result<(AppState, tempfile::TempDir), AppError> {
    let directory =
        tempfile::tempdir().map_err(|_| AppError::internal("Cannot create test directory"))?;
    let state = AppState {
        db: Arc::new(store::Store::memory()?),
        data_dir: directory.path().to_owned(),
        client: reqwest::Client::new(),
        origin: Arc::new(RwLock::new("http://localhost:3399".into())),
        external_open: None,
        host_notify: None,
        review_previews: Arc::default(),
        events: Arc::default(),
    };
    Ok((state, directory))
}
pub(crate) async fn request(
    app: &Router,
    method: Method,
    path: &str,
    cookies: &str,
    value: Value,
) -> Response {
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header("host", "localhost:3399")
        .header("origin", "http://localhost:3399")
        .header("content-type", "application/json");
    if !cookies.is_empty() {
        builder = builder.header("cookie", cookies);
    }
    app.clone()
        .oneshot(
            builder
                .body(if value.is_null() {
                    Body::empty()
                } else {
                    Body::from(value.to_string())
                })
                .expect("valid fixture request"),
        )
        .await
        .expect("router is infallible")
}
pub(crate) async fn value(response: Response) -> Value {
    serde_json::from_slice(
        &to_bytes(response.into_body(), 1024 * 1024)
            .await
            .expect("bounded fixture response"),
    )
    .expect("JSON fixture response")
}
fn response_cookie(response: &Response) -> String {
    response
        .headers()
        .get("set-cookie")
        .expect("session cookie")
        .to_str()
        .expect("ASCII cookie")
        .split(';')
        .next()
        .expect("cookie value")
        .into()
}
pub(crate) async fn sign_in(app: &Router) -> String {
    let setup = request(
        app,
        Method::POST,
        "/api/auth/desktop-setup",
        "",
        json!({"username":"testuser","password":"test-password-12345"}),
    )
    .await;
    assert_eq!(setup.status(), StatusCode::CREATED);
    let csrf = request(app, Method::GET, "/api/auth/csrf", "", Value::Null).await;
    let cookie = response_cookie(&csrf);
    let token = value(csrf).await["csrfToken"].clone();
    let response = request(
        app,
        Method::POST,
        "/api/auth/callback/credentials",
        &cookie,
        json!({"username":"testuser","password":"test-password-12345","csrfToken":token}),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    response_cookie(&response)
}
#[tokio::test]
async fn account_snippet_artifact_and_session_flow() -> Result<(), AppError> {
    let (state, _directory) = fixture()?;
    let app = router(state.clone(), state.data_dir.join("frontend"));
    assert_eq!(
        request(&app, Method::GET, "/api/vms", "", Value::Null)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let cookies = sign_in(&app).await;
    assert_eq!(
        value(
            request(
                &app,
                Method::GET,
                "/api/auth/session",
                &cookies,
                Value::Null
            )
            .await
        )
        .await["user"]["name"],
        "testuser"
    );
    let snippet = value(
        request(
            &app,
            Method::POST,
            "/api/snippets",
            &cookies,
            json!({"title":"Sample","kind":"credential","content":"fixture-value"}),
        )
        .await,
    )
    .await;
    let path = format!(
        "/api/snippets?id={}",
        snippet["id"].as_str().expect("snippet ID")
    );
    assert_eq!(
        value(request(&app, Method::GET, &path, &cookies, Value::Null).await).await["content"],
        "fixture-value"
    );
    let rows = state.db.query("SELECT ciphertext FROM snippets", &[])?;
    assert_ne!(rows[0]["ciphertext"], "fixture-value");
    let saved = request(
        &app,
        Method::POST,
        "/api/artifacts",
        &cookies,
        json!({"name":"artifacts/a.md","content":"# Fixture"}),
    )
    .await;
    assert_eq!(saved.status(), StatusCode::OK);
    let file = value(
        request(
            &app,
            Method::GET,
            "/api/artifacts?name=artifacts/a.md",
            &cookies,
            Value::Null,
        )
        .await,
    )
    .await;
    assert_eq!(file["content"], "# Fixture");
    assert_eq!(
        request(
            &app,
            Method::POST,
            "/api/artifacts",
            &cookies,
            json!({"name":"artifacts/a.md","content":"overwrite","expectedHash":"0".repeat(64)})
        )
        .await
        .status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        request(
            &app,
            Method::POST,
            "/api/account",
            &cookies,
            json!({"currentPassword":"test-password-12345","newPassword":"changed-password-12345"})
        )
        .await
        .status(),
        StatusCode::OK
    );
    assert_eq!(
        request(&app, Method::GET, "/api/snippets", &cookies, Value::Null)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    Ok(())
}

#[tokio::test]
async fn chat_output_requires_a_link_to_the_owned_conversation() -> Result<(), AppError> {
    let (state, _directory) = fixture()?;
    let app = router(state.clone(), state.data_dir.join("frontend"));
    let cookies = sign_in(&app).await;
    let user = state.db.one("SELECT id FROM users WHERE username='testuser'", &[])?
        .expect("fixture user");
    let user = user["id"].as_str().expect("fixture user ID");
    core::write_workspace(&state, user, "artifacts/linked.md", "# Linked", None)?;
    core::write_workspace(&state, user, "artifacts/unlinked.md", "# Unlinked", None)?;
    for (owner, id) in [(user, "ours"), ("foreign-user", "foreign")] {
        state.db.execute(
            "INSERT INTO ai_conversations(id,user_id,title) VALUES(?,?,'Fixture')",
            &[json!(id), json!(owner)],
        )?;
        state.db.execute(
            "INSERT INTO ai_chat_messages(user_id,conversation_id,role,content,metadata)
             VALUES(?,?,'assistant','fixture',?)",
            &[json!(owner),json!(id),json!(r#"{"artifact":"artifacts/linked.md"}"#)],
        )?;
    }
    let linked = request(&app, Method::GET,
        "/api/artifacts?conversation=ours&name=artifacts/linked.md",
        &cookies, Value::Null).await;
    assert_eq!(linked.status(), StatusCode::OK);
    assert_eq!(value(linked).await["content"], "# Linked");

    for path in [
        "/api/artifacts?conversation=foreign&name=artifacts/linked.md",
        "/api/artifacts?conversation=ours&name=artifacts/unlinked.md",
        "/api/artifacts?conversation=ours&name=artifacts/unlinked.md&download=1",
    ] {
        assert_eq!(request(&app, Method::GET, path, &cookies, Value::Null).await.status(), StatusCode::NOT_FOUND);
    }
    Ok(())
}
#[tokio::test]
async fn rejects_cross_origin_and_disables_hello() -> Result<(), AppError> {
    let (state, _directory) = fixture()?;
    let app = router(state.clone(), state.data_dir.clone());
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/auth/csrf")
                .header("host", "localhost:3399")
                .header("origin", "https://untrusted.example")
                .body(Body::empty())
                .expect("valid fixture"),
        )
        .await
        .expect("infallible");
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        request(&app, Method::POST, "/api/auth/hello", "", json!({}))
            .await
            .status(),
        StatusCode::GONE
    );
    assert_eq!(
        request(
            &app,
            Method::POST,
            "/api/auth/reset-password",
            "",
            json!({})
        )
        .await
        .status(),
        StatusCode::GONE
    );
    assert_eq!(
        request(&app, Method::GET, "/api/not-a-route", "", Value::Null)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    Ok(())
}
#[test]
fn workspace_rejects_traversal_and_accounts_are_isolated() -> Result<(), AppError> {
    let (state, _directory) = fixture()?;
    for name in [
        "../outside.md",
        "a/../../secret.txt",
        "/absolute.md",
        "C:/secret.txt",
        ".env",
        "config.json",
        "nested/.env.json",
        "a\\b.md",
    ] {
        assert!(
            core::workspace_file(&state, "a", name).is_err(),
            "accepted {name}"
        );
    }
    core::write_workspace(&state, "a", "artifacts/a.md", "account a", None)?;
    assert!(core::read_workspace(&state, "b", "artifacts/a.md").is_err());
    assert!(
        core::write_workspace(
            &state,
            "a",
            "artifacts/a.md",
            "wrong",
            Some(&"0".repeat(64))
        )
        .is_err()
    );
    Ok(())
}

#[tokio::test]
async fn library_connection_visibility_and_skill_lifecycle() -> Result<(), AppError> {
    let (state, _directory) = fixture()?;
    let app = router(state.clone(), _directory.path().to_owned());
    let cookie = sign_in(&app).await;
    let user = state
        .db
        .one("SELECT id FROM users WHERE username='testuser'", &[])?
        .unwrap();
    let owner = user["id"].as_str().unwrap();
    let response = request(&app, Method::GET, "/api/library/apps", "", Value::Null).await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let start =
        value(request(&app, Method::GET, "/api/library/apps", &cookie, Value::Null).await).await;
    assert_eq!(start["apps"]["konga"]["ready"], false);
    let denied = request(
        &app,
        Method::PATCH,
        "/api/library/apps/konga",
        &cookie,
        json!({"enabled":true}),
    )
    .await;
    assert_eq!(denied.status(), StatusCode::BAD_REQUEST);
    state.db.execute(
        "INSERT INTO kong_connections(user_id,admin_url,token_encrypted) VALUES(?,?,?)",
        &[
            json!(owner),
            json!("https://kong.example.test/admin?key=synthetic"),
            json!("ciphertext-fixture"),
        ],
    )?;
    let saved =
        value(request(&app, Method::GET, "/api/library/apps", &cookie, Value::Null).await).await;
    assert_eq!(saved["apps"]["konga"]["ready"], true);
    assert_eq!(saved["apps"]["konga"]["enabled"], false);
    assert_eq!(
        saved["apps"]["konga"]["connections"][0]["endpoint"],
        "https://kong.example.test/admin"
    );
    assert!(!saved.to_string().contains("ciphertext-fixture"));
    let enabled = value(
        request(
            &app,
            Method::PATCH,
            "/api/library/apps/konga",
            &cookie,
            json!({"enabled":true}),
        )
        .await,
    )
    .await;
    assert_eq!(enabled["apps"]["konga"]["enabled"], true);
    assert_eq!(enabled["apps"]["databases"]["enabled"], false);
    state.db.execute(
        "DELETE FROM kong_connections WHERE user_id=?",
        &[json!(owner)],
    )?;
    let disconnected =
        value(request(&app, Method::GET, "/api/library/apps", &cookie, Value::Null).await).await;
    assert_eq!(disconnected["apps"]["konga"]["enabled"], false);

    core::write_workspace(
        &state,
        owner,
        "skills/example/SKILL.md",
        "# Fixture workflow",
        None,
    )?;
    core::write_workspace(
        &state,
        owner,
        "skills/example/references/example.md",
        "# Reference",
        None,
    )?;
    let list = value(
        request(
            &app,
            Method::GET,
            "/api/library/skills",
            &cookie,
            Value::Null,
        )
        .await,
    )
    .await;
    let skills = list["skills"].as_array().unwrap();
    assert!(skills.iter().any(|item| item["id"] == "diagnose"));
    assert!(
        skills
            .iter()
            .any(|item| item["id"] == "skills/example/SKILL.md")
    );
    assert!(
        !skills
            .iter()
            .any(|item| item["id"] == "skills/example/references/example.md")
    );
    let id = "skills/example/SKILL.md";
    assert_eq!(
        library::skills::selected_prompt(&state, owner, id)?.as_deref(),
        Some("# Fixture workflow")
    );
    let off = value(
        request(
            &app,
            Method::PATCH,
            "/api/library/skill",
            &cookie,
            json!({"id":id,"enabled":false}),
        )
        .await,
    )
    .await;
    assert_eq!(off["enabled"], false);
    assert!(library::skills::selected_prompt(&state, owner, id).is_err());
    assert!(!core::workspace_file(&state, owner, id)?.exists());
    assert!(core::workspace_file(&state, owner, "skills/example/references/example.md")?.exists());
    let conflict = request(
        &app,
        Method::PATCH,
        "/api/library/skill",
        &cookie,
        json!({"id":id,"content":"new","hash":"stale"}),
    )
    .await;
    assert_eq!(conflict.status(), StatusCode::CONFLICT);
    let edited = value(
        request(
            &app,
            Method::PATCH,
            "/api/library/skill",
            &cookie,
            json!({"id":id,"content":"# Edited","hash":off["hash"]}),
        )
        .await,
    )
    .await;
    assert_eq!(edited["content"], "# Edited");
    assert_eq!(edited["enabled"], false);
    let on = value(
        request(
            &app,
            Method::PATCH,
            "/api/library/skill",
            &cookie,
            json!({"id":id,"enabled":true}),
        )
        .await,
    )
    .await;
    assert_eq!(on["enabled"], true);
    assert_eq!(
        library::skills::selected_prompt(&state, owner, id)?.as_deref(),
        Some("# Edited")
    );
    assert!(library::skills::selected_prompt(&state, "another-account", id).is_err());
    let uri = format!(
        "/api/library/skill?id={id}&hash={}",
        on["hash"].as_str().unwrap()
    );
    assert_eq!(
        request(&app, Method::DELETE, &uri, &cookie, Value::Null)
            .await
            .status(),
        StatusCode::OK
    );
    assert!(library::skills::selected_prompt(&state, owner, id).is_err());
    let default = value(
        request(
            &app,
            Method::GET,
            "/api/library/skill?id=skills/diagnose.md",
            &cookie,
            Value::Null,
        )
        .await,
    )
    .await;
    let url = format!(
        "/api/library/skill?id=skills/diagnose.md&hash={}",
        default["hash"].as_str().unwrap()
    );
    assert_eq!(
        request(&app, Method::DELETE, &url, &cookie, Value::Null)
            .await
            .status(),
        StatusCode::OK
    );
    assert!(!core::workspace_file(&state, owner, "skills/diagnose.md")?.exists());
    Ok(())
}
#[tokio::test]
async fn ai_projects_conversations_pin_and_fork_flow() -> Result<(), AppError> {
    let (state, _directory) = fixture()?;
    let app = router(state.clone(), state.data_dir.join("frontend"));
    let cookies = sign_in(&app).await;
    let bad_path = request(
        &app,
        Method::POST,
        "/api/ai/projects",
        &cookies,
        json!({"name":"Bad","sourceType":"local","folderPath":"../secret"}),
    )
    .await;
    assert_eq!(bad_path.status(), StatusCode::BAD_REQUEST);
    let missing_vm = request(
        &app,
        Method::POST,
        "/api/ai/projects",
        &cookies,
        json!({"name":"Remote","sourceType":"ssh","folderPath":"/srv/app","vmId":"nonexistent"}),
    )
    .await;
    assert_eq!(missing_vm.status(), StatusCode::NOT_FOUND);
    let local_proj = value(
        request(
            &app,
            Method::POST,
            "/api/ai/projects",
            &cookies,
            json!({"name":"Multiplexity","sourceType":"local","folderPath":"workspaces/multiplexity"}),
        )
        .await,
    )
    .await;
    let project_id = local_proj["project"]["id"].as_str().expect("project id").to_owned();
    assert_eq!(local_proj["project"]["source_type"], "local");
    let vm = value(
        request(
            &app,
            Method::POST,
            "/api/vms",
            &cookies,
            json!({"label":"Bastion","host":"10.1.1.10","port":22,"username":"ops","authType":"password","password":"test-password-123"}),
        )
        .await,
    )
    .await;
    let vm_id = vm["id"].as_str().expect("vm id").to_owned();
    let ssh_proj = value(
        request(
            &app,
            Method::POST,
            "/api/ai/projects",
            &cookies,
            json!({"name":"Prod Cluster","sourceType":"ssh","folderPath":"/opt/svc","vmId":vm_id}),
        )
        .await,
    )
    .await;
    assert_eq!(ssh_proj["project"]["source_type"], "ssh");
    assert_eq!(ssh_proj["project"]["vm_id"], vm["id"]);
    let conv = value(
        request(
            &app,
            Method::POST,
            "/api/ai/conversations",
            &cookies,
            json!({"title":"Debug rollout","projectId":project_id}),
        )
        .await,
    )
    .await;
    let conv_id = conv["conversation"]["id"]
        .as_str()
        .expect("conversation id")
        .to_owned();
    assert_eq!(conv["conversation"]["project_id"], local_proj["project"]["id"]);
    let user_id = state.db.query("SELECT id FROM users LIMIT 1", &[])?[0]["id"]
        .as_str()
        .expect("user id")
        .to_owned();
    state.db.execute(
        "INSERT INTO ai_chat_messages (user_id, role, content, created_at, conversation_id, metadata) VALUES (?, 'user', 'Check rollout status', '2026-11-29T10:00:00Z', ?, '{}')",
        &[user_id.into(), conv_id.clone().into()],
    )?;
    let pinned = value(
        request(
            &app,
            Method::PATCH,
            "/api/ai/conversations",
            &cookies,
            json!({"id":conv_id,"pinned":true}),
        )
        .await,
    )
    .await;
    assert_eq!(pinned["conversation"]["pinned"], 1);
    let forked = value(
        request(
            &app,
            Method::POST,
            "/api/ai/conversations/fork",
            &cookies,
            json!({"id":conv_id}),
        )
        .await,
    )
    .await;
    let fork_id = forked["conversation"]["id"]
        .as_str()
        .expect("fork id")
        .to_owned();
    assert_ne!(fork_id, conv_id);
    let fork_history = value(
        request(
            &app,
            Method::GET,
            &format!("/api/ai/chat?conversation={fork_id}"),
            &cookies,
            Value::Null,
        )
        .await,
    )
    .await;
    assert_eq!(fork_history["messages"].as_array().map(|v| v.len()), Some(1));
    assert!(ai::history::fork(&state, "another-account", &conv_id).is_err());
    assert_eq!(
        request(
            &app,
            Method::POST,
            "/api/ai/conversations/fork",
            "",
            json!({"id":conv_id}),
        )
        .await
        .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        request(
            &app,
            Method::DELETE,
            &format!("/api/ai/projects?id={project_id}"),
            &cookies,
            Value::Null,
        )
        .await
        .status(),
        StatusCode::OK
    );
    let list = value(
        request(&app, Method::GET, "/api/ai/conversations", &cookies, Value::Null).await,
    )
    .await;
    let cleared = list["conversations"]
        .as_array()
        .and_then(|rows| rows.iter().find(|r| r["id"] == conv_id))
        .expect("original conversation still exists");
    assert_eq!(cleared["project_id"], "");
    assert_eq!(
        request(
            &app,
            Method::DELETE,
            &format!("/api/ai/conversations?id={fork_id}"),
            &cookies,
            Value::Null,
        )
        .await
        .status(),
        StatusCode::OK
    );
    Ok(())
}

#[tokio::test]
async fn spa_routes_return_200_index_while_missing_api_returns_404() -> Result<(), AppError> {
    let (state, directory) = fixture()?;
    let frontend_dir = directory.path().join("frontend");
    std::fs::create_dir_all(&frontend_dir).map_err(|_| AppError::internal("mkdir failed"))?;
    std::fs::write(frontend_dir.join("index.html"), "<!doctype html><div id='root'></div>")
        .map_err(|_| AppError::internal("write index failed"))?;
    let app = router(state, frontend_dir);

    for route in ["/login", "/library?app=mcp", "/code-review", "/settings"] {
        let resp = request(&app, Method::GET, route, "", Value::Null).await;
        assert_eq!(resp.status(), StatusCode::OK, "SPA route {route} should return 200");
    }
    let api_miss = request(&app, Method::GET, "/api/does-not-exist", "", Value::Null).await;
    assert_eq!(api_miss.status(), StatusCode::NOT_FOUND);
    Ok(())
}
