use super::{
    publish::publish,
    sources::publish_receipt,
    stage_redact::valid_target_url,
    stage_retention::purge,
    types::{Category, NotificationInput, Severity},
};
use crate::{
    AppError, AppState, User, router,
    tests::{fixture, request, sign_in, value},
};
use axum::{
    Router,
    body::Body,
    http::{Method, Request, StatusCode},
    response::Response,
};
use futures_util::StreamExt;
use serde_json::{Value, json};
use std::time::Duration;
use tower::ServiceExt;

fn add_user(state: &AppState, id: &str, username: &str) -> Result<String, AppError> {
    state.db.execute(
        "INSERT INTO users(id,username,password_hash) VALUES(?,?,'fixture-hash')",
        &[json!(id), json!(username)],
    )?;
    let token = crate::auth::random_token();
    state.db.execute(
        "INSERT INTO rust_sessions(token_hash,user_id,expires) VALUES(?,?,?)",
        &[
            json!(crate::auth::hash(&token)),
            json!(id),
            json!(chrono::Utc::now().timestamp() + 3600),
        ],
    )?;
    Ok(format!("next-auth.session-token={token}"))
}

fn user_a_id(state: &AppState) -> String {
    state
        .db
        .one("SELECT id FROM users WHERE username='testuser'", &[])
        .ok()
        .flatten()
        .and_then(|row| row["id"].as_str().map(str::to_owned))
        .unwrap()
}

fn receipt(id: &str, status: &str, summary: &str) -> Value {
    json!({"id": id, "case_id": null, "action_type": "restart_workload", "environment": "staging", "status": status, "summary": summary})
}

fn count(state: &AppState, user_id: &str) -> i64 {
    state
        .db
        .one("SELECT COUNT(*) AS n FROM notifications WHERE user_id=?", &[json!(user_id)])
        .unwrap()
        .unwrap()["n"]
        .as_i64()
        .unwrap()
}

fn input(title: &str, target_url: &str) -> NotificationInput {
    NotificationInput {
        category: Category::System,
        event_type: "test.event".into(),
        severity: Severity::Info,
        title: title.into(),
        body: String::new(),
        source_type: String::new(),
        source_id: String::new(),
        target_url: target_url.into(),
        case_id: None,
        environment: String::new(),
        dedupe_key: String::new(),
        group_key: String::new(),
    }
}

async fn open_stream(app: &Router, cookie: &str, last_event_id: Option<&str>) -> Response {
    let mut builder = Request::builder()
        .method(Method::GET)
        .uri("/api/notifications/stream")
        .header("host", "localhost:3399")
        .header("origin", "http://localhost:3399")
        .header("cookie", cookie);
    if let Some(id) = last_event_id {
        builder = builder.header("last-event-id", id);
    }
    app.clone()
        .oneshot(builder.body(Body::empty()).unwrap())
        .await
        .unwrap()
}

/// Reads body chunks until `needle` shows up; returns everything read, or None on timeout.
async fn read_until(
    stream: &mut (impl StreamExt<Item = Result<axum::body::Bytes, axum::Error>> + Unpin),
    needle: &str,
    wait: Duration,
) -> Option<String> {
    let mut seen = String::new();
    let deadline = tokio::time::Instant::now() + wait;
    while !seen.contains(needle) {
        match tokio::time::timeout_at(deadline, stream.next()).await {
            Ok(Some(Ok(chunk))) => seen.push_str(&String::from_utf8_lossy(&chunk)),
            _ => return None,
        }
    }
    Some(seen)
}

#[tokio::test]
async fn migration_is_idempotent() -> Result<(), AppError> {
    let (state, _dir) = fixture()?;
    for _ in 0..2 {
        state
            .db
            .with_connection(|c| {
                c.execute_batch(include_str!("schema.sql"))
                    .map_err(|e| AppError::internal(e.to_string()))
            })?;
    }
    for table in ["notifications", "notification_prefs", "notification_settings"] {
        let found = state.db.one(
            "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
            &[json!(table)],
        )?;
        assert!(found.is_some(), "{table} missing");
    }
    Ok(())
}

#[tokio::test]
async fn only_non_success_receipts_are_published() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    let cookie = sign_in(&app).await;
    let uid = user_a_id(&state);
    publish_receipt(&state, &uid, &receipt("r-ok", "success", "done"));
    assert_eq!(count(&state, &uid), 0);
    publish_receipt(&state, &uid, &receipt("r-denied", "denied", "blocked"));
    publish_receipt(&state, &uid, &receipt("r-timeout", "timeout", "slow"));
    publish_receipt(&state, &uid, &receipt("r-unknown", "unknown", "odd"));
    let list = value(request(&app, Method::GET, "/api/notifications", &cookie, Value::Null).await).await;
    assert_eq!(list["unreadCount"], 3);
    let rows = list["notifications"].as_array().unwrap();
    let denied = rows.iter().find(|n| n["sourceId"] == "r-denied").unwrap();
    assert_eq!(denied["category"], "guard");
    assert_eq!(denied["severity"], "critical");
    assert_eq!(denied["eventType"], "receipt.denied");
    assert_eq!(denied["targetUrl"], "/activity?id=r-denied");
    assert_eq!(denied["title"], "restart_workload denied");
    let timeout = rows.iter().find(|n| n["sourceId"] == "r-timeout").unwrap();
    assert_eq!((timeout["category"].as_str(), timeout["severity"].as_str()), (Some("ops"), Some("warning")));
    // The real write path publishes too: a denied receipt notifies, a success does not.
    let user = User { id: uid.clone(), username: "testuser".into() };
    for status in ["success", "denied"] {
        crate::pilot::ops::record_receipt(&state, &user, None, "exec", "c", "C", "ns", "w", "Deployment", "staging", status, "s", "p")?;
    }
    assert_eq!(count(&state, &uid), 4);
    Ok(())
}

#[tokio::test]
async fn rest_is_scoped_to_the_session_user() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    let cookie_a = sign_in(&app).await;
    let cookie_b = add_user(&state, "user-b-fixture", "userb")?;
    let a = user_a_id(&state);
    publish_receipt(&state, &a, &receipt("r-a", "denied", "A only"));
    publish_receipt(&state, "user-b-fixture", &receipt("r-b", "timeout", "B only"));

    let list_a = value(request(&app, Method::GET, "/api/notifications", &cookie_a, Value::Null).await).await;
    assert_eq!(list_a["notifications"].as_array().unwrap().len(), 1);
    assert_eq!(list_a["notifications"][0]["sourceId"], "r-a");
    let id_a = list_a["notifications"][0]["id"].as_str().unwrap().to_owned();
    let seq_a = list_a["notifications"][0]["seq"].as_i64().unwrap();

    let patch = request(&app, Method::PATCH, &format!("/api/notifications/{id_a}"), &cookie_b, json!({"read": true})).await;
    assert_eq!(patch.status(), StatusCode::NOT_FOUND);
    let read_all = value(request(&app, Method::POST, "/api/notifications/read-all", &cookie_b, Value::Null).await).await;
    assert_eq!(read_all["updated"], 1);
    let after = value(request(&app, Method::GET, "/api/notifications/unread-count", &cookie_a, Value::Null).await).await;
    assert_eq!(after["unreadCount"], 1);
    let cursor = request(&app, Method::GET, &format!("/api/notifications?cursor={}", seq_a + 1), &cookie_b, Value::Null).await;
    assert!(!value(cursor).await.to_string().contains("A only"));

    let ok = value(request(&app, Method::PATCH, &format!("/api/notifications/{id_a}"), &cookie_a, json!({"read": true, "saved": true})).await).await;
    assert_eq!(ok["notification"]["saved"], true);
    assert!(ok["notification"]["readAt"].is_string());
    let bad = request(&app, Method::PATCH, &format!("/api/notifications/{id_a}"), &cookie_a, json!({})).await;
    assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
    let bad_limit = request(&app, Method::GET, "/api/notifications?limit=0", &cookie_a, Value::Null).await;
    assert_eq!(bad_limit.status(), StatusCode::BAD_REQUEST);
    let anon = request(&app, Method::GET, "/api/notifications", "", Value::Null).await;
    assert_eq!(anon.status(), StatusCode::UNAUTHORIZED);
    let prefs = value(request(&app, Method::GET, "/api/notifications/prefs", &cookie_a, Value::Null).await).await;
    assert_eq!(prefs["prefs"][0]["os"], false);
    assert_eq!(prefs["settings"]["osContentLevel"], "generic");
    Ok(())
}

#[tokio::test]
async fn stream_never_carries_another_users_rows() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    let cookie_a = sign_in(&app).await;
    let cookie_b = add_user(&state, "user-b-fixture", "userb")?;
    let a = user_a_id(&state);
    publish_receipt(&state, &a, &receipt("r-old", "denied", "old A row"));

    // B asks to replay from the beginning: A's stored row must not appear.
    let mut b = open_stream(&app, &cookie_b, Some("0")).await.into_body().into_data_stream();
    let first = read_until(&mut b, "event: ready", Duration::from_secs(3)).await.unwrap();
    assert!(first.contains(r#""unreadCount":0"#));
    // A live event for A must not reach B but must reach A.
    let mut a_stream = open_stream(&app, &cookie_a, None).await.into_body().into_data_stream();
    read_until(&mut a_stream, "event: ready", Duration::from_secs(3)).await.unwrap();
    publish_receipt(&state, &a, &receipt("r-live", "timeout", "live A row"));
    let seen_a = read_until(&mut a_stream, "r-live", Duration::from_secs(3)).await.unwrap();
    assert!(seen_a.contains("event: notification") && seen_a.contains("id: "));
    assert!(read_until(&mut b, "r-live", Duration::from_millis(400)).await.is_none());
    assert!(read_until(&mut b, "r-old", Duration::from_millis(100)).await.is_none());
    Ok(())
}

#[tokio::test]
async fn last_event_id_replays_only_newer_rows() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    let cookie = sign_in(&app).await;
    let a = user_a_id(&state);
    for id in ["r1", "r2", "r3"] {
        publish_receipt(&state, &a, &receipt(id, "denied", "x"));
    }
    let list = value(request(&app, Method::GET, "/api/notifications", &cookie, Value::Null).await).await;
    let seq_of = |source: &str| {
        list["notifications"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["sourceId"] == source)
            .unwrap()["seq"]
            .as_i64()
            .unwrap()
    };
    let mut stream = open_stream(&app, &cookie, Some(&seq_of("r1").to_string())).await.into_body().into_data_stream();
    let seen = read_until(&mut stream, "r3", Duration::from_secs(3)).await.unwrap();
    assert!(seen.contains("r2") && seen.contains("r3") && !seen.contains("r1"));
    let bad = open_stream(&app, &cookie, Some("abc")).await;
    assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
    Ok(())
}

#[tokio::test]
async fn secrets_in_summary_never_reach_the_body() -> Result<(), AppError> {
    let (state, _dir) = fixture()?;
    state.db.execute("INSERT INTO users(id,username,password_hash) VALUES('u1','u1','h')", &[])?;
    publish_receipt(&state, "u1", &receipt("r-secret", "denied", "call failed Bearer abc123SECRET and password=hunter2"));
    let row = state.db.one("SELECT title,body FROM notifications WHERE user_id='u1'", &[])?.unwrap();
    let body = row["body"].as_str().unwrap();
    assert!(!body.contains("abc123SECRET") && !body.contains("hunter2"));
    assert!(body.contains("[REDACTED]"));
    Ok(())
}

#[test]
fn target_url_allowlist() {
    for ok in ["/activity?id=3f2a-9b", "/board?run=abc_1", "/chat", "/", "/activity?id=a&c=b"] {
        assert!(valid_target_url(ok), "{ok} should pass");
    }
    for bad in [
        "http://x", "https://x", "//x", "/\\x", "javascript:alert(1)", "/activity?x=<script>",
        "/activity?id=<script>", "/admin", "/activity?", "/activity?id=", "activity", "", "/activity\n",
        "/activity?evil=1", "/activity#frag",
    ] {
        assert!(!valid_target_url(bad), "{bad:?} should fail");
    }
    assert!(!valid_target_url(&format!("/activity?id={}", "a".repeat(200))));
}

#[tokio::test]
async fn bad_target_url_is_blanked_but_row_is_kept() -> Result<(), AppError> {
    let (state, _dir) = fixture()?;
    state.db.execute("INSERT INTO users(id,username,password_hash) VALUES('u1','u1','h')", &[])?;
    publish(&state, "u1", input("kept", "https://evil.example"));
    publish(&state, "u1", input("fine", "/activity?id=abc"));
    let rows = state.db.query("SELECT title,target_url FROM notifications ORDER BY seq", &[])?;
    assert_eq!(rows[0]["title"], "kept");
    assert_eq!(rows[0]["target_url"], "");
    assert_eq!(rows[1]["target_url"], "/activity?id=abc");
    Ok(())
}

#[tokio::test]
async fn purge_stub_is_a_noop() -> Result<(), AppError> {
    let (state, _dir) = fixture()?;
    state.db.execute("INSERT INTO users(id,username,password_hash) VALUES('u1','u1','h')", &[])?;
    publish(&state, "u1", input("a", ""));
    purge(&state, "u1");
    assert_eq!(count(&state, "u1"), 1);
    Ok(())
}

fn put(state: &AppState, user_id: &str, title: &str, category: Category, severity: Severity) {
    let mut n = input(title, "");
    n.category = category;
    n.severity = severity;
    publish(state, user_id, n);
}

fn titles(list: &Value) -> Vec<String> {
    list["notifications"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["title"].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test]
async fn publish_failure_does_not_fail_the_receipt() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    sign_in(&app).await;
    let uid = user_a_id(&state);
    // Renaming the table makes every notifications INSERT fail.
    state.db.execute("ALTER TABLE notifications RENAME TO notifications_broken", &[])?;
    let user = User { id: uid.clone(), username: "testuser".into() };
    let id = crate::pilot::ops::record_receipt(&state, &user, None, "exec", "c", "C", "ns", "w", "Deployment", "staging", "denied", "s", "p")?;
    let saved = state.db.one("SELECT status FROM operation_receipts WHERE id=?", &[json!(id)])?;
    assert_eq!(saved.unwrap()["status"], "denied");
    Ok(())
}

#[tokio::test]
async fn stream_resyncs_when_far_behind_or_lagged() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    let cookie = sign_in(&app).await;
    let uid = user_a_id(&state);
    for i in 0..101 {
        put(&state, &uid, &format!("n{i}"), Category::System, Severity::Info);
    }
    // More than 100 rows behind: resync, no replay.
    let mut behind = open_stream(&app, &cookie, Some("0")).await.into_body().into_data_stream();
    let seen = read_until(&mut behind, "event: resync", Duration::from_secs(3)).await.unwrap();
    assert!(!seen.contains("event: notification"));
    // Lagged: overflow the 256-event buffer while the stream task is not polled.
    let mut live = open_stream(&app, &cookie, None).await.into_body().into_data_stream();
    read_until(&mut live, "event: ready", Duration::from_secs(3)).await.unwrap();
    for i in 0..300 {
        put(&state, &uid, &format!("l{i}"), Category::System, Severity::Info);
    }
    read_until(&mut live, "event: resync", Duration::from_secs(3)).await.unwrap();
    Ok(())
}

#[tokio::test]
async fn list_paginates_and_filters() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    let cookie = sign_in(&app).await;
    let uid = user_a_id(&state);
    put(&state, &uid, "t1", Category::Ops, Severity::Warning);
    put(&state, &uid, "t2", Category::Guard, Severity::Critical);
    put(&state, &uid, "t3", Category::Ops, Severity::Info);
    put(&state, &uid, "t4", Category::Guard, Severity::Critical);
    put(&state, &uid, "t5", Category::System, Severity::Info);
    let get = |path: String| {
        let (app, cookie) = (app.clone(), cookie.clone());
        async move { value(request(&app, Method::GET, &path, &cookie, Value::Null).await).await }
    };

    let page1 = get("/api/notifications?limit=2".into()).await;
    assert_eq!(titles(&page1), ["t5", "t4"]);
    let cursor1 = page1["nextCursor"].as_i64().unwrap();
    assert_eq!(page1["unreadCount"], 5);
    let page2 = get(format!("/api/notifications?limit=2&cursor={cursor1}")).await;
    assert_eq!(titles(&page2), ["t3", "t2"]);
    let page3 = get(format!("/api/notifications?limit=2&cursor={}", page2["nextCursor"])).await;
    assert_eq!(titles(&page3), ["t1"]);
    assert!(page3["nextCursor"].is_null());

    assert_eq!(titles(&get("/api/notifications?category=guard".into()).await), ["t4", "t2"]);
    assert_eq!(titles(&get("/api/notifications?severity=warning".into()).await), ["t1"]);
    assert_eq!(titles(&get("/api/notifications?category=ops&severity=info".into()).await), ["t3"]);
    for bad in ["category=nope", "severity=nope", "cursor=x", "limit=101"] {
        let res = request(&app, Method::GET, &format!("/api/notifications?{bad}"), &cookie, Value::Null).await;
        assert_eq!(res.status(), StatusCode::BAD_REQUEST, "{bad}");
    }

    let all = get("/api/notifications".into()).await;
    let id_t5 = all["notifications"][0]["id"].as_str().unwrap().to_owned();
    request(&app, Method::PATCH, &format!("/api/notifications/{id_t5}"), &cookie, json!({"read": true})).await;
    assert_eq!(titles(&get("/api/notifications?unread=1".into()).await), ["t4", "t3", "t2", "t1"]);
    Ok(())
}

#[tokio::test]
async fn read_all_by_category_and_done_and_saved_flags() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    let cookie = sign_in(&app).await;
    let uid = user_a_id(&state);
    put(&state, &uid, "g1", Category::Guard, Severity::Critical);
    put(&state, &uid, "o1", Category::Ops, Severity::Warning);
    put(&state, &uid, "o2", Category::Ops, Severity::Warning);
    let list = value(request(&app, Method::GET, "/api/notifications", &cookie, Value::Null).await).await;
    let id_of = |title: &str| {
        list["notifications"].as_array().unwrap().iter().find(|n| n["title"] == title).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };

    // A done row is not unread, so read-all skips it and `updated` matches unreadCount.
    let done = value(request(&app, Method::PATCH, &format!("/api/notifications/{}", id_of("o2")), &cookie, json!({"done": true})).await).await;
    assert!(done["notification"]["doneAt"].is_string());
    let count = value(request(&app, Method::GET, "/api/notifications/unread-count", &cookie, Value::Null).await).await;
    assert_eq!(count["unreadCount"], 2);
    let bad = request(&app, Method::POST, "/api/notifications/read-all", &cookie, json!({"category": "nope"})).await;
    assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
    let res = value(request(&app, Method::POST, "/api/notifications/read-all", &cookie, json!({"category": "ops"})).await).await;
    assert_eq!(res["updated"], 1);
    let count = value(request(&app, Method::GET, "/api/notifications/unread-count", &cookie, Value::Null).await).await;
    assert_eq!(count["unreadCount"], 1);

    let undone = value(request(&app, Method::PATCH, &format!("/api/notifications/{}", id_of("o2")), &cookie, json!({"done": false})).await).await;
    assert!(undone["notification"]["doneAt"].is_null());
    let g = format!("/api/notifications/{}", id_of("g1"));
    let on = value(request(&app, Method::PATCH, &g, &cookie, json!({"saved": true})).await).await;
    assert_eq!(on["notification"]["saved"], true);
    let off = value(request(&app, Method::PATCH, &g, &cookie, json!({"saved": false})).await).await;
    assert_eq!(off["notification"]["saved"], false);
    let wrong = request(&app, Method::PATCH, &g, &cookie, json!({"saved": "yes"})).await;
    assert_eq!(wrong.status(), StatusCode::BAD_REQUEST);
    Ok(())
}

#[tokio::test]
async fn free_text_columns_are_length_capped() -> Result<(), AppError> {
    let (state, _dir) = fixture()?;
    state.db.execute("INSERT INTO users(id,username,password_hash) VALUES('u1','u1','h')", &[])?;
    let mut n = input("t", "");
    n.environment = "e".repeat(500);
    n.source_id = "s".repeat(500);
    n.group_key = "g".repeat(500);
    n.event_type = "v".repeat(500);
    n.case_id = Some("c".repeat(500));
    publish(&state, "u1", n);
    let row = state.db.one("SELECT environment,source_id,group_key,event_type,case_id FROM notifications", &[])?.unwrap();
    for (column, max) in [("environment", 64), ("source_id", 128), ("group_key", 128), ("event_type", 64), ("case_id", 128)] {
        assert_eq!(row[column].as_str().unwrap().len(), max, "{column}");
    }
    Ok(())
}

fn seed_user(state: &AppState, id: &str) -> Result<String, AppError> {
    state.db.execute(
        "INSERT INTO users(id,username,password_hash) VALUES(?,?,'h')",
        &[json!(id), json!(id)],
    )?;
    Ok(id.to_owned())
}

fn keyed(title: &str, key: &str) -> NotificationInput {
    let mut n = input(title, "");
    n.source_id = "vm-1".into();
    n.dedupe_key = key.into();
    n
}

fn row_by_key(state: &AppState, user_id: &str, key: &str) -> Vec<Value> {
    state
        .db
        .query(
            "SELECT seq,occurrences,read_at,done_at FROM notifications WHERE user_id=? AND dedupe_key=? ORDER BY seq",
            &[json!(user_id), json!(key)],
        )
        .unwrap()
}

#[tokio::test]
async fn merge_raises_occurrences_clears_read_and_takes_a_new_seq() -> Result<(), AppError> {
    let (state, _dir) = fixture()?;
    let a = seed_user(&state, "user-a-fixture")?;
    publish(&state, &a, keyed("down", "connection:vm.offline:vm-1"));
    let first = row_by_key(&state, &a, "connection:vm.offline:vm-1");
    state.db.execute(
        "UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE user_id=?",
        &[json!(a)],
    )?;
    publish(&state, &a, keyed("down", "connection:vm.offline:vm-1"));
    let rows = row_by_key(&state, &a, "connection:vm.offline:vm-1");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["occurrences"], 2);
    assert!(rows[0]["read_at"].is_null());
    assert!(rows[0]["seq"].as_i64() > first[0]["seq"].as_i64());
    // A later plain insert still gets a seq above the merged row.
    publish(&state, &a, input("next", ""));
    let max = state
        .db
        .one("SELECT MAX(seq) AS m FROM notifications", &[])?
        .unwrap()["m"]
        .as_i64();
    assert!(max > rows[0]["seq"].as_i64());
    Ok(())
}

#[tokio::test]
async fn merged_row_reaches_live_sse_and_replay_and_list_cursor() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    let cookie = sign_in(&app).await;
    let a = user_a_id(&state);
    publish(&state, &a, keyed("down", "k1"));
    publish(&state, &a, input("other", ""));
    let before = row_by_key(&state, &a, "k1")[0]["seq"].as_i64().unwrap();
    let mut live = open_stream(&app, &cookie, None)
        .await
        .into_body()
        .into_data_stream();
    read_until(&mut live, "event: ready", Duration::from_secs(3))
        .await
        .unwrap();
    publish(&state, &a, keyed("down", "k1"));
    let seen = read_until(&mut live, r#""occurrences":2"#, Duration::from_secs(3))
        .await
        .unwrap();
    assert!(seen.contains("event: notification"));
    // Replay from the old seq includes the merged row.
    let mut replay = open_stream(&app, &cookie, Some(&before.to_string()))
        .await
        .into_body()
        .into_data_stream();
    assert!(
        read_until(&mut replay, r#""occurrences":2"#, Duration::from_secs(3))
            .await
            .is_some()
    );
    // The list cursor (before=seq) sees the merged row first.
    let list = value(
        request(
            &app,
            Method::GET,
            "/api/notifications",
            &cookie,
            Value::Null,
        )
        .await,
    )
    .await;
    assert_eq!(titles(&list)[0], "down");
    Ok(())
}

#[tokio::test]
async fn done_row_is_not_reopened() -> Result<(), AppError> {
    let (state, _dir) = fixture()?;
    let a = seed_user(&state, "user-a-fixture")?;
    publish(&state, &a, keyed("down", "k2"));
    state.db.execute(
        "UPDATE notifications SET done_at=CURRENT_TIMESTAMP WHERE user_id=?",
        &[json!(a)],
    )?;
    publish(&state, &a, keyed("down", "k2"));
    let rows = row_by_key(&state, &a, "k2");
    assert_eq!(rows.len(), 2);
    assert!(rows[0]["done_at"].is_string() && rows[0]["occurrences"] == 1);
    assert!(rows[1]["done_at"].is_null() && rows[1]["occurrences"] == 1);
    Ok(())
}

#[tokio::test]
async fn same_key_for_two_users_stays_apart() -> Result<(), AppError> {
    let (state, _dir) = fixture()?;
    let a = seed_user(&state, "user-a-fixture")?;
    seed_user(&state, "user-b-fixture")?;
    publish(&state, &a, keyed("down", "k3"));
    publish(&state, "user-b-fixture", keyed("down", "k3"));
    publish(&state, "user-b-fixture", keyed("down", "k3"));
    assert_eq!(row_by_key(&state, &a, "k3")[0]["occurrences"], 1);
    assert_eq!(
        row_by_key(&state, "user-b-fixture", "k3")[0]["occurrences"],
        2
    );
    Ok(())
}

#[tokio::test]
async fn empty_key_never_merges() -> Result<(), AppError> {
    let (state, _dir) = fixture()?;
    let a = seed_user(&state, "user-a-fixture")?;
    publish(&state, &a, input("same", ""));
    publish(&state, &a, input("same", ""));
    assert_eq!(count(&state, &a), 2);
    Ok(())
}

#[tokio::test]
async fn concurrent_same_key_publish_ends_as_one_row() -> Result<(), AppError> {
    let (state, _dir) = fixture()?;
    let a = seed_user(&state, "user-a-fixture")?;
    let handles: Vec<_> = (0..8)
        .map(|_| {
            let (s, u) = (state.clone(), a.clone());
            std::thread::spawn(move || publish(&s, &u, keyed("down", "k4")))
        })
        .collect();
    for handle in handles {
        handle.join().unwrap();
    }
    let rows = row_by_key(&state, &a, "k4");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["occurrences"], 8);
    Ok(())
}
