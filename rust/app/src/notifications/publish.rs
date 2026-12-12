use super::{
    bus::{GenericText, NotificationEvent},
    stage_dedupe::{DedupeOutcome, dedupe},
    stage_prefs::{Delivery, resolve_prefs},
    stage_redact::redact,
    stage_retention::purge,
    types::{COLUMNS, Category, NotificationInput, to_api_live},
};
use crate::{AppError, AppState};
use serde_json::{Value, json};
use uuid::Uuid;

// shortcut: errors are logged, never returned, because publish() runs after the main
// operation (receipt/turn/run) is already saved and must not fail it.
pub fn publish(state: &AppState, user_id: &str, input: NotificationInput) {
    if let Err(error) = try_publish(state, user_id, input) {
        tracing::warn!(error = %error, "notification publish failed");
    }
}

fn generic_for(category: Category) -> GenericText {
    let title = match category {
        Category::Ops => "Operation needs attention",
        Category::Guard => "Operation denied",
        Category::Agent => "Agent finished",
        Category::Board => "Board updated",
        Category::Job => "Job finished",
        Category::Connection => "Connection changed",
        Category::System => "System notice",
    };
    GenericText {
        title,
        category: category.as_str(),
    }
}

fn try_publish(
    state: &AppState,
    user_id: &str,
    mut input: NotificationInput,
) -> Result<(), AppError> {
    redact(state, user_id, &mut input);
    let delivery = resolve_prefs(state, user_id, &input);
    if !delivery.inbox {
        return Ok(());
    }
    let row = write(state, user_id, &mut input)?;
    purge(state, user_id);
    let seq = row["seq"].as_i64().unwrap_or(0);
    state.events.publish_event(NotificationEvent {
        user_id: user_id.to_owned(),
        seq,
        payload: to_api_live(&row, delivery),
        generic: generic_for(input.category),
    });
    Ok(())
}

fn write(
    state: &AppState,
    user_id: &str,
    input: &mut NotificationInput,
) -> Result<Value, AppError> {
    if let DedupeOutcome::Merge(_) = dedupe(state, user_id, input)
        && let Some(row) = merge(state, user_id, &input.dedupe_key)?
    {
        return Ok(row);
    }
    match insert(state, user_id, input) {
        Ok(row) => Ok(row),
        // A concurrent publish with the same key won the unique index: merge into it.
        Err(error) if !input.dedupe_key.is_empty() => {
            merge(state, user_id, &input.dedupe_key)?.ok_or(error)
        }
        Err(error) => Err(error),
    }
}

fn insert(state: &AppState, user_id: &str, input: &NotificationInput) -> Result<Value, AppError> {
    let id = Uuid::new_v4().to_string();
    state.db.execute(
        "INSERT INTO notifications(id,user_id,category,event_type,severity,title,body,source_type,source_id,target_url,case_id,environment,dedupe_key,group_key) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        &[
            json!(id),
            json!(user_id),
            json!(input.category.as_str()),
            json!(input.event_type),
            json!(input.severity.as_str()),
            json!(input.title),
            json!(input.body),
            json!(input.source_type),
            json!(input.source_id),
            json!(input.target_url),
            input.case_id.as_ref().map_or(Value::Null, |c| json!(c)),
            json!(input.environment),
            json!(input.dedupe_key),
            json!(input.group_key),
        ],
    )?;
    fetch(state, "id=?", user_id, json!(id))
}

/// One atomic UPDATE by key (not by seq, which every merge changes). It gives the row a
/// fresh seq so SSE, replay and list cursors see it again. None when no open row has the
/// key; a done row is never reopened.
fn merge(state: &AppState, user_id: &str, dedupe_key: &str) -> Result<Option<Value>, AppError> {
    // sqlite_sequence is not bumped by a rowid UPDATE, so take the larger of both.
    let updated = state.db.query(
        "UPDATE notifications SET seq=MAX((SELECT COALESCE(MAX(seq),0) FROM notifications),(SELECT COALESCE(MAX(seq),0) FROM sqlite_sequence WHERE name='notifications'))+1, occurrences=occurrences+1, updated_at=CURRENT_TIMESTAMP, read_at=NULL WHERE user_id=? AND dedupe_key=? AND dedupe_key<>'' AND done_at IS NULL RETURNING id",
        &[json!(user_id), json!(dedupe_key)],
    )?;
    match updated.first().and_then(|row| row["id"].as_str()) {
        Some(id) => fetch(state, "id=?", user_id, json!(id)).map(Some),
        None => Ok(None),
    }
}

fn fetch(state: &AppState, key: &str, user_id: &str, value: Value) -> Result<Value, AppError> {
    state
        .db
        .one(
            &format!("SELECT {COLUMNS} FROM notifications WHERE {key} AND user_id=?"),
            &[value, json!(user_id)],
        )?
        .ok_or_else(|| AppError::internal("Notification row missing after write"))
}

/// Marks an open row done with a fresh seq and sends it on the bus without delivery (no toast, no OS),
/// so live clients drop it and replay/list cursors see it. Errors are logged like `publish`.
pub fn publish_done(state: &AppState, user_id: &str, id: &str, category: Category) {
    if let Err(error) = try_publish_done(state, user_id, id, category) {
        tracing::warn!(error = %error, "notification done publish failed");
    }
}

fn try_publish_done(
    state: &AppState,
    user_id: &str,
    id: &str,
    category: Category,
) -> Result<(), AppError> {
    // Same seq rule as `merge`: sqlite_sequence is not bumped by a rowid UPDATE.
    let updated = state.db.query(
        "UPDATE notifications SET done_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP, seq=MAX((SELECT COALESCE(MAX(seq),0) FROM notifications),(SELECT COALESCE(MAX(seq),0) FROM sqlite_sequence WHERE name='notifications'))+1 WHERE id=? AND user_id=? AND done_at IS NULL RETURNING id",
        &[json!(id), json!(user_id)],
    )?;
    if updated.is_empty() {
        return Ok(());
    }
    let row = fetch(state, "id=?", user_id, json!(id))?;
    state.events.publish_event(NotificationEvent {
        user_id: user_id.to_owned(),
        seq: row["seq"].as_i64().unwrap_or(0),
        payload: to_api_live(&row, Delivery { toast: false, inbox: true, os: false }),
        generic: generic_for(category),
    });
    Ok(())
}
