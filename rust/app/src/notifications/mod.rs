pub mod bus;
pub mod publish;
pub mod sources;
pub mod sources_connection;
pub mod stage_dedupe;
pub mod stage_prefs;
pub mod stage_redact;
pub mod stage_retention;
#[cfg(test)]
mod connection_tests;
#[cfg(test)]
mod tests;
pub mod types;

use crate::{ApiResult, AppError, AppState, User};
use axum::{
    Extension, Json, Router,
    body::Bytes,
    extract::{Path, Query, State},
    http::HeaderMap,
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::{get, patch, post},
};
use serde_json::{Value, json};
use std::{collections::HashMap, convert::Infallible, time::Duration};
use tokio::sync::broadcast::error::RecvError;
use types::{CATEGORIES, COLUMNS, SEVERITIES, to_api};

const DEFAULT_LIMIT: usize = 30;
const MAX_LIMIT: usize = 100;
const REPLAY_MAX: usize = 100;
const STREAM_MAX_AGE: Duration = Duration::from_secs(30 * 60);
const KEEP_ALIVE: Duration = Duration::from_secs(15);

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/notifications", get(list))
        .route("/api/notifications/unread-count", get(unread_count))
        .route("/api/notifications/read-all", post(read_all))
        .route("/api/notifications/prefs", get(prefs).put(prefs))
        .route("/api/notifications/stream", get(stream))
        .route("/api/notifications/{id}", patch(update))
}

fn unread(state: &AppState, user_id: &str) -> Result<i64, AppError> {
    Ok(state
        .db
        .one(
            "SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND read_at IS NULL AND done_at IS NULL",
            &[json!(user_id)],
        )?
        .and_then(|row| row["n"].as_i64())
        .unwrap_or(0))
}

fn optional_choice(
    query: &HashMap<String, String>,
    key: &str,
    allowed: &[&str],
) -> Result<Option<String>, AppError> {
    match query.get(key).map(|value| value.trim()).filter(|v| !v.is_empty()) {
        None => Ok(None),
        Some(value) if allowed.contains(&value) => Ok(Some(value.to_owned())),
        Some(_) => Err(AppError::bad_request(format!("Invalid {key}."))),
    }
}

fn parse_int(value: &str, name: &str) -> Result<i64, AppError> {
    value
        .trim()
        .parse::<i64>()
        .map_err(|_| AppError::bad_request(format!("Invalid {name}.")))
}

async fn list(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Query(query): Query<HashMap<String, String>>,
) -> ApiResult {
    let limit = match query.get("limit") {
        Some(value) => usize::try_from(parse_int(value, "limit")?)
            .ok()
            .filter(|n| (1..=MAX_LIMIT).contains(n))
            .ok_or_else(|| AppError::bad_request("limit must be 1-100."))?,
        None => DEFAULT_LIMIT,
    };
    let mut sql = format!("SELECT {COLUMNS} FROM notifications WHERE user_id=?");
    let mut params = vec![json!(user.id)];
    if matches!(query.get("unread").map(String::as_str), Some("1" | "true")) {
        sql.push_str(" AND read_at IS NULL AND done_at IS NULL");
    }
    if let Some(category) = optional_choice(&query, "category", &CATEGORIES)? {
        sql.push_str(" AND category=?");
        params.push(json!(category));
    }
    if let Some(severity) = optional_choice(&query, "severity", &SEVERITIES)? {
        sql.push_str(" AND severity=?");
        params.push(json!(severity));
    }
    if let Some(cursor) = query.get("cursor").filter(|c| !c.trim().is_empty()) {
        sql.push_str(" AND seq<?");
        params.push(json!(parse_int(cursor, "cursor")?));
    }
    sql.push_str(" ORDER BY seq DESC LIMIT ?");
    params.push(json!(limit + 1));
    let mut rows = state.db.query(&sql, &params)?;
    let more = rows.len() > limit;
    rows.truncate(limit);
    let next_cursor = if more { rows.last().map(|r| r["seq"].clone()) } else { None };
    Ok(Json(json!({
        "notifications": rows.iter().map(to_api).collect::<Vec<_>>(),
        "nextCursor": next_cursor,
        "unreadCount": unread(&state, &user.id)?,
    })))
}

async fn unread_count(State(state): State<AppState>, Extension(user): Extension<User>) -> ApiResult {
    Ok(Json(json!({"unreadCount": unread(&state, &user.id)?})))
}

fn flag(body: &Value, key: &str) -> Result<Option<bool>, AppError> {
    match body.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(value)) => Ok(Some(*value)),
        Some(_) => Err(AppError::bad_request(format!("{key} must be a boolean."))),
    }
}

async fn update(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult {
    let mut sets = Vec::new();
    if let Some(read) = flag(&body, "read")? {
        sets.push(if read { "read_at=COALESCE(read_at,CURRENT_TIMESTAMP)" } else { "read_at=NULL" });
    }
    if let Some(done) = flag(&body, "done")? {
        sets.push(if done { "done_at=COALESCE(done_at,CURRENT_TIMESTAMP)" } else { "done_at=NULL" });
    }
    if let Some(saved) = flag(&body, "saved")? {
        sets.push(if saved { "saved=1" } else { "saved=0" });
    }
    if sets.is_empty() {
        return Err(AppError::bad_request("Provide read, done or saved."));
    }
    let changed = state.db.execute(
        &format!("UPDATE notifications SET {} WHERE id=? AND user_id=?", sets.join(",")),
        &[json!(id), json!(user.id)],
    )?;
    if changed == 0 {
        return Err(AppError::not_found("Notification not found"));
    }
    let row = state
        .db
        .one(
            &format!("SELECT {COLUMNS} FROM notifications WHERE id=? AND user_id=?"),
            &[json!(id), json!(user.id)],
        )?
        .ok_or_else(|| AppError::not_found("Notification not found"))?;
    Ok(Json(json!({"notification": to_api(&row)})))
}

async fn read_all(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    body: Bytes,
) -> ApiResult {
    let body: Value = if body.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(&body).map_err(|_| AppError::bad_request("Invalid JSON body."))?
    };
    let mut sql = "UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE user_id=? AND read_at IS NULL AND done_at IS NULL".to_owned();
    let mut params = vec![json!(user.id)];
    match body.get("category") {
        None | Some(Value::Null) => {}
        Some(Value::String(category)) if CATEGORIES.contains(&category.as_str()) => {
            sql.push_str(" AND category=?");
            params.push(json!(category));
        }
        Some(_) => return Err(AppError::bad_request("Invalid category.")),
    }
    Ok(Json(json!({"updated": state.db.execute(&sql, &params)?})))
}

// shortcut: fixed defaults and PUT ignores its body; Phase 2 stores and reads notification_prefs/settings.
async fn prefs(Extension(_user): Extension<User>) -> ApiResult {
    let prefs: Vec<Value> = CATEGORIES
        .iter()
        .map(|category| json!({"category": category, "toast": true, "inbox": true, "os": false, "minSeverity": "info"}))
        .collect();
    Ok(Json(json!({
        "prefs": prefs,
        "settings": {
            "dndUntil": null,
            "toastDurationMs": null,
            "osOnlyWhenUnfocused": true,
            "osContentLevel": "generic",
        },
    })))
}

fn sse_event(name: &str, id: Option<i64>, data: &Value) -> Event {
    let event = Event::default().event(name).data(data.to_string());
    match id {
        Some(seq) => event.id(seq.to_string()),
        None => event,
    }
}

async fn stream(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let last_id = match headers.get("last-event-id").and_then(|v| v.to_str().ok()) {
        Some(value) => Some(parse_int(value, "Last-Event-ID")?),
        None => None,
    };
    // Subscribe before replaying so no event falls between the two.
    let mut rx = state.events.subscribe();
    let shutdown = state.events.shutdown_token();
    let ready = json!({"unreadCount": unread(&state, &user.id)?});
    let replay = match last_id {
        Some(last) => state.db.query(
            &format!("SELECT {COLUMNS} FROM notifications WHERE user_id=? AND seq>? ORDER BY seq ASC LIMIT ?"),
            &[json!(user.id), json!(last), json!(REPLAY_MAX + 1)],
        )?,
        None => Vec::new(),
    };
    let user_id = user.id;
    let events = async_stream::stream! {
        yield Ok::<Event, Infallible>(sse_event("ready", None, &ready));
        let mut sent = last_id.unwrap_or(0);
        if replay.len() > REPLAY_MAX {
            yield Ok(sse_event("resync", None, &json!({})));
            return;
        }
        for row in &replay {
            sent = row["seq"].as_i64().unwrap_or(sent);
            yield Ok(sse_event("notification", Some(sent), &to_api(row)));
        }
        let deadline = tokio::time::Instant::now() + STREAM_MAX_AGE;
        loop {
            let received = tokio::select! {
                _ = shutdown.cancelled() => break,
                received = tokio::time::timeout_at(deadline, rx.recv()) => received,
            };
            match received {
                Err(_) | Ok(Err(RecvError::Closed)) => break,
                Ok(Err(RecvError::Lagged(_))) => {
                    yield Ok(sse_event("resync", None, &json!({})));
                    break;
                }
                Ok(Ok(event)) => {
                    // Per-user filter: the bus carries every user's events.
                    if event.user_id == user_id && event.seq > sent {
                        sent = event.seq;
                        yield Ok(sse_event("notification", Some(event.seq), &event.payload));
                    }
                }
            }
        }
    };
    Ok(Sse::new(events)
        .keep_alive(KeepAlive::new().interval(KEEP_ALIVE).text("ping"))
        .into_response())
}
