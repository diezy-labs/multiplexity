use super::sources_connection::publish_vm_transition;
use crate::{
    AppError, AppState, router,
    tests::{fixture, request, sign_in, value},
};
use axum::http::Method;
use serde_json::{Value, json};
use std::net::TcpListener;

fn open_port() -> (TcpListener, u16) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    (listener, port)
}

fn closed_port() -> u16 {
    open_port().1
}

fn rows(state: &AppState) -> Vec<Value> {
    state
        .db
        .query(
            "SELECT event_type,severity,title,body,target_url,source_type,source_id,occurrences,done_at,dedupe_key FROM notifications WHERE category='connection' ORDER BY seq",
            &[],
        )
        .unwrap()
}

fn set_port(state: &AppState, id: &str, port: u16) {
    state
        .db
        .execute("UPDATE vms SET port=? WHERE id=?", &[json!(port), json!(id)])
        .unwrap();
}

#[tokio::test]
async fn vm_status_transitions_publish_and_recover() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    let cookie = sign_in(&app).await;
    let (_live, live_port) = open_port();
    let created = value(
        request(
            &app,
            Method::POST,
            "/api/vms",
            &cookie,
            json!({"label":"Bastion","host":"127.0.0.1","port":live_port,"username":"ops","authType":"password","password":"test-password-123"}),
        )
        .await,
    )
    .await;
    let id = created["id"].as_str().unwrap().to_owned();
    let check = || async {
        value(request(&app, Method::GET, &format!("/api/vms/{id}/status"), &cookie, Value::Null).await).await
    };

    assert_eq!(check().await["status"], "online");
    assert!(rows(&state).is_empty(), "first check and steady online publish nothing");
    assert_eq!(check().await["status"], "online");
    assert!(rows(&state).is_empty());

    set_port(&state, &id, closed_port());
    assert_eq!(check().await["status"], "offline");
    let after = rows(&state);
    assert_eq!(after.len(), 1);
    assert_eq!(after[0]["event_type"], "vm.offline");
    assert_eq!(after[0]["severity"], "warning");
    assert_eq!(after[0]["target_url"], "/");
    assert_eq!(after[0]["source_id"], json!(id));
    let text = format!("{}{}", after[0]["title"], after[0]["body"]);
    assert!(!text.contains("127.0.0.1"), "no host in text");

    assert_eq!(check().await["status"], "offline");
    assert_eq!(rows(&state).len(), 1, "offline with a changed count does not notify");
    assert_eq!(check().await["status"], "unreachable");
    let after = rows(&state);
    assert_eq!(after.len(), 2);
    assert_eq!(after[1]["event_type"], "vm.unreachable");
    assert_eq!(after[1]["severity"], "critical");
    assert_ne!(after[0]["dedupe_key"], after[1]["dedupe_key"]);
    assert_eq!(check().await["status"], "unreachable");
    assert_eq!(rows(&state).len(), 2, "staying unreachable does not notify");

    let (_live2, live2_port) = open_port();
    set_port(&state, &id, live2_port);
    assert_eq!(check().await["status"], "online");
    let after = rows(&state);
    assert_eq!(after.len(), 3);
    assert!(after[0]["done_at"].is_string() && after[1]["done_at"].is_string());
    assert_eq!(after[2]["event_type"], "vm.online");
    assert_eq!(after[2]["severity"], "success");
    assert!(after[2]["done_at"].is_null());
    assert_eq!(check().await["status"], "online");
    assert_eq!(rows(&state).len(), 3);

    // A later outage opens a fresh row instead of merging into the closed one.
    set_port(&state, &id, closed_port());
    assert_eq!(check().await["status"], "offline");
    let after = rows(&state);
    assert_eq!(after.len(), 4);
    assert_eq!(after[3]["event_type"], "vm.offline");
    assert_eq!(after[3]["occurrences"], 1);
    assert!(after[3]["done_at"].is_null());
    Ok(())
}

#[test]
fn transitions_without_a_known_change_publish_nothing() -> Result<(), AppError> {
    let (state, _dir) = fixture()?;
    for (old, new) in [
        (None, "online"),
        (None, "offline"),
        (Some("online"), "online"),
        (Some("offline"), "offline"),
        (Some("unreachable"), "unreachable"),
    ] {
        publish_vm_transition(&state, "u1", "vm1", "VM", old, new);
    }
    assert!(rows(&state).is_empty());
    Ok(())
}
