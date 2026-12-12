use super::bus::NotificationEvent;
use crate::AppState;
use serde_json::json;
use std::sync::Arc;
use tokio::{sync::broadcast::error::RecvError, task::JoinHandle};

/// What the desktop host may show outside the app window. Built only from `event.generic` and the
/// severity, never from the stored title, body, target URL, environment or source id.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HostNotification {
    pub category: String,
    pub severity: String,
    pub title: String,
    /// The user's `os_only_when_unfocused`; the host decides with its own window focus.
    pub only_when_unfocused: bool,
}

pub type NotifyHook = Arc<dyn Fn(&HostNotification) + Send + Sync>;

/// Callbacks the desktop shell hands to the backend. All optional, so the web server runs without them.
#[derive(Clone, Default)]
pub struct HostHooks {
    pub external_open: Option<fn(&str) -> std::io::Result<()>>,
    pub notify: Option<NotifyHook>,
}

fn only_when_unfocused(state: &AppState, user_id: &str) -> bool {
    match state.db.one(
        "SELECT os_only_when_unfocused FROM notification_settings WHERE user_id=?",
        &[json!(user_id)],
    ) {
        Ok(Some(row)) => row["os_only_when_unfocused"].as_i64().unwrap_or(1) != 0,
        Ok(None) => true,
        Err(error) => {
            tracing::warn!(error = %error, "notification settings read failed; using defaults");
            true
        }
    }
}

/// Maps one bus event to a host call. A merged row (occurrences > 1) never rings again.
fn deliver(state: &AppState, hook: &NotifyHook, event: &NotificationEvent) {
    let delivery_os = event.payload["delivery"]["os"].as_bool().unwrap_or(false);
    let first = event.payload["occurrences"].as_i64() == Some(1);
    if !delivery_os || !first {
        return;
    }
    let notification = HostNotification {
        category: event.generic.category.to_owned(),
        severity: event.payload["severity"].as_str().unwrap_or("info").to_owned(),
        title: event.generic.title.to_owned(),
        only_when_unfocused: only_when_unfocused(state, &event.user_id),
    };
    hook(&notification);
}

/// Subscribes now, so no event published after this call is missed, then forwards in one task.
pub fn spawn_subscriber(state: &AppState, hook: NotifyHook) -> JoinHandle<()> {
    let mut rx = state.events.subscribe();
    let token = state.events.shutdown_token();
    let state = state.clone();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = token.cancelled() => break,
                received = rx.recv() => match received {
                    Ok(event) => deliver(&state, &hook, &event),
                    Err(RecvError::Lagged(skipped)) => {
                        tracing::warn!(skipped, "host notification subscriber lagged");
                    }
                    Err(RecvError::Closed) => break,
                },
            }
        }
    })
}
