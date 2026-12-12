use super::{
    publish::publish,
    sources_connection::publish_vm_transition,
    stage_prefs::{CategoryPref, Delivery, decide, dnd_active},
    stage_retention::{RETENTION_MAX_ROWS, purge},
    types::{Category, NotificationInput, Severity},
};
use crate::{
    AppError, AppState, router,
    tests::{fixture, request, sign_in, value},
};
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

fn input(title: &str, category: Category, severity: Severity) -> NotificationInput {
    NotificationInput {
        category,
        event_type: "test.event".into(),
        severity,
        title: title.into(),
        body: String::new(),
        source_type: String::new(),
        source_id: String::new(),
        target_url: String::new(),
        case_id: None,
        environment: String::new(),
        dedupe_key: String::new(),
        group_key: String::new(),
    }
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

fn add_user(state: &AppState, id: &str) -> Result<(), AppError> {
    state.db.execute(
        "INSERT INTO users(id,username,password_hash) VALUES(?,?,'fixture-hash')",
        &[json!(id), json!(id)],
    )?;
    Ok(())
}

fn count(state: &AppState, uid: &str) -> i64 {
    state
        .db
        .one("SELECT COUNT(*) AS n FROM notifications WHERE user_id=?", &[json!(uid)])
        .unwrap()
        .unwrap()["n"]
        .as_i64()
        .unwrap()
}

fn set_pref(state: &AppState, uid: &str, category: &str, toast: i64, inbox: i64, min: &str) {
    state
        .db
        .execute(
            "INSERT INTO notification_prefs(user_id,category,toast,inbox,os,min_severity) VALUES(?,?,?,?,0,?)",
            &[json!(uid), json!(category), json!(toast), json!(inbox), json!(min)],
        )
        .unwrap();
}

fn set_dnd(state: &AppState, uid: &str, until: &str) {
    state
        .db
        .execute(
            "INSERT INTO notification_settings(user_id,dnd_until) VALUES(?,?)",
            &[json!(uid), json!(until)],
        )
        .unwrap();
}

fn pref(toast: bool, inbox: bool, os: bool, min: &str) -> CategoryPref {
    CategoryPref { toast, inbox, os, min_severity: min.into() }
}

#[test]
fn decide_applies_min_severity_dnd_and_toast_needs_inbox() {
    let all = Delivery { toast: true, inbox: true, os: true };
    assert_eq!(decide(Some(&pref(true, true, true, "info")), "info", false), all);
    // Below the threshold: inbox stays, toast and os drop.
    let low = decide(Some(&pref(true, true, true, "warning")), "success", false);
    assert_eq!(low, Delivery { toast: false, inbox: true, os: false });
    assert!(decide(Some(&pref(true, true, true, "warning")), "critical", false).toast);
    // DND: inbox stays.
    let dnd = decide(Some(&pref(true, true, true, "info")), "critical", true);
    assert_eq!(dnd, Delivery { toast: false, inbox: true, os: false });
    // Inbox off: no toast even if the row says toast.
    assert!(!decide(Some(&pref(true, false, false, "info")), "critical", false).toast);
    // No stored row: defaults, still muted by DND.
    assert_eq!(decide(None, "info", false), Delivery { toast: true, inbox: true, os: false });
    assert!(!decide(None, "info", true).toast);
}

#[test]
fn dnd_active_only_for_a_future_rfc3339_time() {
    let future = (chrono::Utc::now() + chrono::Duration::hours(1)).to_rfc3339();
    let past = (chrono::Utc::now() - chrono::Duration::hours(1)).to_rfc3339();
    assert!(dnd_active(Some(&future)));
    assert!(!dnd_active(Some(&past)));
    assert!(!dnd_active(Some("garbage")));
    assert!(!dnd_active(None));
}

#[tokio::test]
async fn publish_honours_inbox_off_dnd_and_min_severity() -> Result<(), AppError> {
    let (state, _dir) = fixture()?;
    add_user(&state, "u1")?;
    let mut rx = state.events.subscribe();
    set_pref(&state, "u1", "ops", 1, 0, "info");
    publish(&state, "u1", input("inbox off", Category::Ops, Severity::Critical));
    assert_eq!(count(&state, "u1"), 0);
    assert!(rx.try_recv().is_err(), "no event when the inbox is off");

    set_pref(&state, "u1", "job", 1, 1, "warning");
    publish(&state, "u1", input("quiet", Category::Job, Severity::Info));
    publish(&state, "u1", input("loud", Category::Job, Severity::Critical));
    assert_eq!(count(&state, "u1"), 2, "min_severity never blocks storage");
    assert_eq!(rx.try_recv().unwrap().payload["delivery"]["toast"], false);
    assert_eq!(rx.try_recv().unwrap().payload["delivery"]["toast"], true);

    let until = (chrono::Utc::now() + chrono::Duration::hours(1)).to_rfc3339();
    set_dnd(&state, "u1", &until);
    publish(&state, "u1", input("dnd", Category::Job, Severity::Critical));
    assert_eq!(count(&state, "u1"), 3, "DND still stores");
    let event = rx.try_recv().unwrap();
    assert_eq!(event.payload["delivery"], json!({"toast": false, "os": false}));
    Ok(())
}

fn backdate(state: &AppState, uid: &str, title: &str, days: i64) {
    state
        .db
        .execute(
            "UPDATE notifications SET updated_at=datetime('now', ?) WHERE user_id=? AND title=?",
            &[json!(format!("-{days} days")), json!(uid), json!(title)],
        )
        .unwrap();
}

#[tokio::test]
async fn purge_drops_old_rows_but_keeps_saved_and_other_users() -> Result<(), AppError> {
    let (state, _dir) = fixture()?;
    add_user(&state, "u1")?;
    add_user(&state, "u2")?;
    for title in ["old", "old-saved", "fresh"] {
        publish(&state, "u1", input(title, Category::System, Severity::Info));
    }
    publish(&state, "u2", input("other-old", Category::System, Severity::Info));
    state.db.execute("UPDATE notifications SET saved=1 WHERE title='old-saved'", &[])?;
    for title in ["old", "old-saved", "other-old"] {
        backdate(&state, if title == "other-old" { "u2" } else { "u1" }, title, 31);
    }
    purge(&state, "u1");
    let rows = state.db.query("SELECT title FROM notifications WHERE user_id='u1' ORDER BY seq", &[])?;
    let titles: Vec<&str> = rows.iter().filter_map(|r| r["title"].as_str()).collect();
    assert_eq!(titles, ["old-saved", "fresh"]);
    assert_eq!(count(&state, "u2"), 1, "another user's rows are untouched");
    Ok(())
}

#[tokio::test]
async fn purge_caps_rows_at_the_limit_and_keeps_saved() -> Result<(), AppError> {
    let (state, _dir) = fixture()?;
    add_user(&state, "u1")?;
    let extra = 5;
    state.db.execute(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?) INSERT INTO notifications(id,user_id,category,event_type,severity,title) SELECT 'id'||i,'u1','system','t','info','t'||i FROM n",
        &[json!(RETENTION_MAX_ROWS + extra)],
    )?;
    // The oldest row is saved: it survives although it is beyond the cap.
    state.db.execute("UPDATE notifications SET saved=1 WHERE id='id1'", &[])?;
    purge(&state, "u1");
    assert_eq!(count(&state, "u1"), RETENTION_MAX_ROWS + 1);
    let oldest = state.db.one("SELECT MIN(seq) AS s FROM notifications WHERE saved=0", &[])?.unwrap();
    assert_eq!(oldest["s"], extra + 1);
    Ok(())
}

async fn put(app: &axum::Router, cookie: &str, body: Value) -> axum::response::Response {
    request(app, Method::PUT, "/api/notifications/prefs", cookie, body).await
}

#[tokio::test]
async fn put_prefs_round_trips_and_is_scoped_to_the_user() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    let cookie = sign_in(&app).await;
    let until = (chrono::Utc::now() + chrono::Duration::hours(2)).to_rfc3339();
    let res = put(&app, &cookie, json!({
        "prefs": [{"category": "agent", "toast": false, "inbox": true, "os": false, "minSeverity": "warning"}],
        "settings": {"dndUntil": until, "toastDurationMs": 8000},
    })).await;
    assert_eq!(res.status(), StatusCode::OK);
    let body = value(res).await;
    let agent = body["prefs"].as_array().unwrap().iter().find(|p| p["category"] == "agent").unwrap().clone();
    assert_eq!(agent, json!({"category": "agent", "toast": false, "inbox": true, "os": false, "minSeverity": "warning"}));
    assert_eq!(body["prefs"].as_array().unwrap().len(), 7);
    assert_eq!(body["settings"]["toastDurationMs"], 8000);
    assert_eq!(body["settings"]["dndUntil"], until);
    // A later partial settings write keeps the other fields.
    let res = put(&app, &cookie, json!({"settings": {"dndUntil": null}})).await;
    let body = value(res).await;
    assert_eq!(body["settings"]["dndUntil"], Value::Null);
    assert_eq!(body["settings"]["toastDurationMs"], 8000);
    // Another user still sees defaults.
    add_user(&state, "u2")?;
    let other = state.db.query("SELECT COUNT(*) AS n FROM notification_prefs WHERE user_id='u2'", &[])?;
    assert_eq!(other[0]["n"], 0);
    assert_eq!(state.db.query("SELECT COUNT(*) AS n FROM notification_prefs WHERE user_id=?", &[json!(user_id(&state))])?[0]["n"], 1);
    Ok(())
}

#[tokio::test]
async fn put_prefs_rejects_bad_input_and_writes_nothing() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    let cookie = sign_in(&app).await;
    let good = json!({"category": "ops", "toast": true, "inbox": true, "os": false, "minSeverity": "info"});
    let with = |key: &str, value: Value| {
        let mut row = good.clone();
        row[key] = value;
        json!({"prefs": [good.clone(), {"category": "job", "toast": true, "inbox": true, "os": false, "minSeverity": "info"}, row]})
    };
    let bad = [
        json!({"prefs": [{"category": "nope", "toast": true, "inbox": true, "os": false, "minSeverity": "info"}]}),
        with("category", json!("job")),
        with("minSeverity", json!("fatal")),
        with("toast", json!("yes")),
        json!({"prefs": [{"category": "ops", "toast": true, "inbox": false, "os": false, "minSeverity": "info"}]}),
        json!({"prefs": "x"}),
        json!({"settings": {"toastDurationMs": 5}}),
        json!({"settings": {"toastDurationMs": 600000}}),
        json!({"settings": {"toastDurationMs": "slow"}}),
        json!({"settings": {"dndUntil": "tomorrow"}}),
        json!({"settings": {"dndUntil": 5}}),
        json!({"settings": {"dndUntil": (chrono::Utc::now() + chrono::Duration::days(8)).to_rfc3339()}}),
        json!({"settings": {"osContentLevel": "detailed"}}),
        json!({"settings": {"osOnlyWhenUnfocused": "no"}}),
    ];
    for body in bad {
        let res = put(&app, &cookie, body.clone()).await;
        assert_eq!(res.status(), StatusCode::BAD_REQUEST, "{body}");
    }
    let huge = json!({"settings": {"dndUntil": "x".repeat(20_000)}});
    assert_eq!(put(&app, &cookie, huge).await.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let none = state.db.query("SELECT COUNT(*) AS n FROM notification_prefs", &[])?;
    assert_eq!(none[0]["n"], 0, "a rejected request stores nothing");
    let anon = request(&app, Method::PUT, "/api/notifications/prefs", "", json!({})).await;
    assert_eq!(anon.status(), StatusCode::UNAUTHORIZED);
    Ok(())
}

fn vm_deliveries(state: &AppState, rx: &mut tokio::sync::broadcast::Receiver<super::bus::NotificationEvent>) -> Vec<Value> {
    let steps = [(Some("online"), "offline"), (Some("offline"), "unreachable"), (Some("unreachable"), "online")];
    steps
        .iter()
        .map(|(old, new)| {
            publish_vm_transition(state, "u1", "vm-1", "Build box", *old, new);
            // Closing rows sends done events first; the transition's own event is the last one.
            std::iter::from_fn(|| rx.try_recv().ok()).last().map_or(Value::Null, |e| e.payload["delivery"].clone())
        })
        .collect()
}

#[tokio::test]
async fn vm_transitions_follow_min_severity_and_dnd() -> Result<(), AppError> {
    let (state, _dir) = fixture()?;
    add_user(&state, "u1")?;
    let mut rx = state.events.subscribe();
    // Default prefs: warning, critical and success all toast.
    let all = vm_deliveries(&state, &mut rx);
    assert!(all.iter().all(|d| d["toast"] == true), "{all:?}");

    // min_severity warning: offline (warning) and unreachable (critical) toast, vm.online (success) does not.
    set_pref(&state, "u1", "connection", 1, 1, "warning");
    let min = vm_deliveries(&state, &mut rx);
    assert_eq!(min.iter().map(|d| d["toast"].as_bool()).collect::<Vec<_>>(), [Some(true), Some(true), Some(false)]);

    // DND mutes all three toasts, rows are still stored.
    let before = count(&state, "u1");
    let until = (chrono::Utc::now() + chrono::Duration::hours(1)).to_rfc3339();
    set_dnd(&state, "u1", &until);
    let dnd = vm_deliveries(&state, &mut rx);
    assert!(dnd.iter().all(|d| d["toast"] == false && d["os"] == false), "{dnd:?}");
    assert_eq!(count(&state, "u1"), before + 3);

    // Inbox off for connection: nothing stored, no event.
    state.db.execute("UPDATE notification_prefs SET inbox=0,toast=0 WHERE user_id='u1'", &[])?;
    let before = count(&state, "u1");
    publish_vm_transition(&state, "u1", "vm-2", "Other", Some("online"), "offline");
    assert_eq!(count(&state, "u1"), before);
    assert!(rx.try_recv().is_err());
    Ok(())
}
