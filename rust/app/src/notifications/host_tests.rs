use super::{
    bus::{GenericText, NotificationEvent},
    host::{HostNotification, NotifyHook, spawn_subscriber},
    publish::publish,
    types::{Category, NotificationInput, Severity},
};
use crate::{
    AppError, AppState, router,
    tests::{fixture, request, sign_in, value},
};
use axum::http::Method;
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

type Calls = Arc<Mutex<Vec<HostNotification>>>;

fn fake_hook() -> (NotifyHook, Calls) {
    let calls: Calls = Arc::default();
    let sink = calls.clone();
    let hook: NotifyHook = Arc::new(move |n: &HostNotification| sink.lock().unwrap().push(n.clone()));
    (hook, calls)
}

fn user_id(state: &AppState) -> String {
    state
        .db
        .one("SELECT id FROM users WHERE username='testuser'", &[])
        .ok()
        .flatten()
        .and_then(|row| row["id"].as_str().map(str::to_owned))
        .unwrap()
}

fn os_on(state: &AppState, user: &str, category: &str) {
    state
        .db
        .execute(
            "INSERT INTO notification_prefs(user_id,category,toast,inbox,os,min_severity) VALUES(?,?,1,1,1,'info') ON CONFLICT(user_id,category) DO UPDATE SET os=1",
            &[json!(user), json!(category)],
        )
        .unwrap();
}

fn input(category: Category, severity: Severity, key: &str) -> NotificationInput {
    NotificationInput {
        category,
        event_type: "test.event".into(),
        severity,
        title: "SECRET-TITLE prod-db-01".into(),
        body: "SECRET-BODY token=abc".into(),
        source_type: "vm".into(),
        source_id: "SECRET-SOURCE".into(),
        target_url: "/secret-target".into(),
        case_id: None,
        environment: "SECRET-ENV".into(),
        dedupe_key: key.into(),
        group_key: String::new(),
    }
}

/// Publishes a system-category sentinel and waits for it, so every earlier event has been handled.
async fn settle(state: &AppState, user: &str, calls: &Calls) -> Vec<HostNotification> {
    os_on(state, user, "system");
    publish(state, user, input(Category::System, Severity::Info, ""));
    for _ in 0..200 {
        let seen = calls.lock().unwrap().clone();
        if seen.iter().any(|n| n.category == "system") {
            return seen.into_iter().filter(|n| n.category != "system").collect();
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("subscriber never delivered the sentinel");
}

async fn setup() -> Result<(AppState, tempfile::TempDir, String), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    sign_in(&app).await;
    let user = user_id(&state);
    Ok((state, dir, user))
}

#[tokio::test]
async fn os_event_calls_the_hook_once_with_generic_content_only() -> Result<(), AppError> {
    let (state, _dir, user) = setup().await?;
    let (hook, calls) = fake_hook();
    let _task = spawn_subscriber(&state, hook);
    os_on(&state, &user, "ops");
    publish(&state, &user, input(Category::Ops, Severity::Critical, ""));
    let seen = settle(&state, &user, &calls).await;
    assert_eq!(
        seen,
        vec![HostNotification {
            category: "ops".into(),
            severity: "critical".into(),
            title: "Operation needs attention".into(),
            only_when_unfocused: true,
        }]
    );
    let text = format!("{seen:?}");
    for leaked in ["SECRET", "prod-db-01", "token=abc", "secret-target"] {
        assert!(!text.contains(leaked), "hook input leaked {leaked}");
    }
    Ok(())
}

#[tokio::test]
async fn os_off_gives_no_call() -> Result<(), AppError> {
    let (state, _dir, user) = setup().await?;
    let (hook, calls) = fake_hook();
    let _task = spawn_subscriber(&state, hook);
    publish(&state, &user, input(Category::Ops, Severity::Critical, ""));
    assert!(settle(&state, &user, &calls).await.is_empty());
    Ok(())
}

#[tokio::test]
async fn dnd_gives_no_call() -> Result<(), AppError> {
    let (state, _dir, user) = setup().await?;
    let (hook, calls) = fake_hook();
    let _task = spawn_subscriber(&state, hook);
    os_on(&state, &user, "ops");
    let until = (chrono::Utc::now() + chrono::Duration::hours(1)).to_rfc3339();
    state.db.execute(
        "INSERT INTO notification_settings(user_id,dnd_until) VALUES(?,?)",
        &[json!(user), json!(until)],
    )?;
    publish(&state, &user, input(Category::Ops, Severity::Critical, ""));
    // The sentinel is also under DND, so clear it first and publish it alone.
    state.db.execute("UPDATE notification_settings SET dnd_until=NULL WHERE user_id=?", &[json!(user)])?;
    assert!(settle(&state, &user, &calls).await.is_empty());
    Ok(())
}

#[tokio::test]
async fn unfocused_flag_is_read_per_event_and_passed_through() -> Result<(), AppError> {
    let (state, _dir, user) = setup().await?;
    let (hook, calls) = fake_hook();
    let _task = spawn_subscriber(&state, hook);
    os_on(&state, &user, "ops");
    publish(&state, &user, input(Category::Ops, Severity::Info, "a"));
    state.db.execute(
        "INSERT INTO notification_settings(user_id,os_only_when_unfocused) VALUES(?,0) ON CONFLICT(user_id) DO UPDATE SET os_only_when_unfocused=0",
        &[json!(user)],
    )?;
    // The first call may already have run; wait for it before changing the setting again.
    for _ in 0..200 {
        if !calls.lock().unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    publish(&state, &user, input(Category::Ops, Severity::Info, "b"));
    let seen = settle(&state, &user, &calls).await;
    assert_eq!(seen.len(), 2);
    assert!(seen[0].only_when_unfocused, "default is true");
    assert!(!seen[1].only_when_unfocused, "stored 0 is passed as false");
    Ok(())
}

#[tokio::test]
async fn a_merge_does_not_call_again() -> Result<(), AppError> {
    let (state, _dir, user) = setup().await?;
    let (hook, calls) = fake_hook();
    let _task = spawn_subscriber(&state, hook);
    os_on(&state, &user, "connection");
    for _ in 0..3 {
        publish(&state, &user, input(Category::Connection, Severity::Warning, "vm-1-down"));
    }
    let occurrences = state
        .db
        .one("SELECT occurrences FROM notifications WHERE dedupe_key='vm-1-down'", &[])?
        .map(|row| row["occurrences"].clone());
    assert_eq!(occurrences, Some(json!(3)));
    assert_eq!(settle(&state, &user, &calls).await.len(), 1);
    Ok(())
}

fn raw_event(user: &str, seq: i64) -> NotificationEvent {
    NotificationEvent {
        user_id: user.to_owned(),
        seq,
        payload: json!({"severity":"info","occurrences":1,"delivery":{"toast":false,"os":true}}),
        generic: GenericText {
            title: "System notice",
            category: "system",
        },
    }
}

#[tokio::test]
async fn lagged_receiver_continues_and_shutdown_ends_the_task() -> Result<(), AppError> {
    let (state, _dir, user) = setup().await?;
    let (hook, calls) = fake_hook();
    let task = spawn_subscriber(&state, hook);
    // The task cannot run before the first await, so 300 events overflow the 256 buffer.
    for seq in 0..300 {
        state.events.publish_event(raw_event(&user, seq));
    }
    for _ in 0..200 {
        if calls.lock().unwrap().len() >= 256 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(calls.lock().unwrap().len(), 256, "oldest 44 dropped, the rest delivered");
    assert!(!task.is_finished(), "Lagged must not end the task");
    state.events.publish_event(raw_event(&user, 301));
    for _ in 0..200 {
        if calls.lock().unwrap().len() == 257 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(calls.lock().unwrap().len(), 257);
    state.events.shutdown();
    tokio::time::timeout(Duration::from_secs(2), task)
        .await
        .map_err(|_| AppError::internal("subscriber did not stop on shutdown"))?
        .map_err(|_| AppError::internal("subscriber panicked"))?;
    Ok(())
}

#[tokio::test]
async fn prefs_report_os_available_only_with_a_host_hook() -> Result<(), AppError> {
    let (mut state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    let cookie = sign_in(&app).await;
    let web = value(request(&app, Method::GET, "/api/notifications/prefs", &cookie, Value::Null).await).await;
    assert_eq!(web["osAvailable"], json!(false));
    state.host_notify = Some(fake_hook().0);
    let app = router(state, dir.path().to_owned());
    let desktop = value(request(&app, Method::GET, "/api/notifications/prefs", &cookie, Value::Null).await).await;
    assert_eq!(desktop["osAvailable"], json!(true));
    Ok(())
}
