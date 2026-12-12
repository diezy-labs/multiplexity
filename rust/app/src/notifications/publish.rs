use super::{
    bus::{GenericText, NotificationEvent},
    stage_dedupe::{DedupeOutcome, dedupe},
    stage_prefs::resolve_prefs,
    stage_redact::redact,
    stage_retention::purge,
    types::{COLUMNS, Category, NotificationInput, to_api},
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
    if !resolve_prefs(state, user_id, &input).inbox {
        return Ok(());
    }
    let row = write(state, user_id, &mut input)?;
    purge(state, user_id);
    let seq = row["seq"].as_i64().unwrap_or(0);
    state.events.publish_event(NotificationEvent {
        user_id: user_id.to_owned(),
        seq,
        payload: to_api(&row),
        generic: generic_for(input.category),
    });
    Ok(())
}

// Another publish can move the row's seq between lookup and merge, so retry a few times.
const MERGE_ATTEMPTS: usize = 5;

fn try_merge(
    state: &AppState,
    user_id: &str,
    input: &mut NotificationInput,
) -> Result<Option<Value>, AppError> {
    for _ in 0..MERGE_ATTEMPTS {
        match dedupe(state, user_id, input) {
            DedupeOutcome::Merge(seq) => {
                if let Some(row) = merge(state, user_id, seq)? {
                    return Ok(Some(row));
                }
            }
            DedupeOutcome::Insert => return Ok(None),
        }
    }
    Ok(None)
}

fn write(
    state: &AppState,
    user_id: &str,
    input: &mut NotificationInput,
) -> Result<Value, AppError> {
    if let Some(row) = try_merge(state, user_id, input)? {
        return Ok(row);
    }
    match insert(state, user_id, input) {
        Ok(row) => Ok(row),
        Err(error) => {
            // A concurrent publish with the same key won the unique index: merge into it.
            try_merge(state, user_id, input)?.ok_or(error)
        }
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

/// Gives the row a fresh seq so SSE, Last-Event-ID replay and list cursors see it again.
/// Returns None when the row is gone or done (a done row is never reopened).
fn merge(state: &AppState, user_id: &str, seq: i64) -> Result<Option<Value>, AppError> {
    // sqlite_sequence is not bumped by a rowid UPDATE, so take the larger of both.
    let updated = state.db.query(
        "UPDATE notifications SET seq=MAX((SELECT COALESCE(MAX(seq),0) FROM notifications),(SELECT COALESCE(MAX(seq),0) FROM sqlite_sequence WHERE name='notifications'))+1, occurrences=occurrences+1, updated_at=CURRENT_TIMESTAMP, read_at=NULL WHERE seq=? AND user_id=? AND done_at IS NULL RETURNING id",
        &[json!(seq), json!(user_id)],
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
