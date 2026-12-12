use super::types::NotificationInput;
use crate::AppState;
use serde_json::json;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DedupeOutcome {
    Insert,
    /// Merge into the existing row with this `seq`.
    Merge(i64),
}

/// Merges into an open (unread or read, not done) row with the same user and non-empty key.
/// A lookup error falls back to Insert; the unique index then settles any race in publish.
pub fn dedupe(state: &AppState, user_id: &str, input: &mut NotificationInput) -> DedupeOutcome {
    if input.dedupe_key.is_empty() {
        return DedupeOutcome::Insert;
    }
    let found = state.db.one(
        "SELECT seq FROM notifications WHERE user_id=? AND dedupe_key=? AND done_at IS NULL",
        &[json!(user_id), json!(input.dedupe_key)],
    );
    match found {
        Ok(Some(row)) => row["seq"]
            .as_i64()
            .map_or(DedupeOutcome::Insert, DedupeOutcome::Merge),
        Ok(None) => DedupeOutcome::Insert,
        Err(error) => {
            tracing::warn!(error = %error, "notification dedupe lookup failed");
            DedupeOutcome::Insert
        }
    }
}
