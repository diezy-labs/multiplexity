use crate::AppState;
use serde_json::json;

pub const RETENTION_DAYS: i64 = 30;
pub const RETENTION_MAX_ROWS: i64 = 2000;

/// One DELETE using notifications_user_seq_idx: rows past the age limit, or older than the newest
/// 2000 rows of this user (saved rows count in the 2000 but are never deleted).
// shortcut: errors are logged, not returned, because purge runs after the row is stored and must not fail publish.
pub fn purge(state: &AppState, user_id: &str) {
    let result = state.db.execute(
        "DELETE FROM notifications WHERE user_id=? AND saved=0 AND (updated_at < datetime('now', ?) OR seq <= COALESCE((SELECT seq FROM notifications WHERE user_id=? ORDER BY seq DESC LIMIT 1 OFFSET ?), 0))",
        &[
            json!(user_id),
            json!(format!("-{RETENTION_DAYS} days")),
            json!(user_id),
            json!(RETENTION_MAX_ROWS),
        ],
    );
    if let Err(error) = result {
        tracing::warn!(error = %error, "notification purge failed");
    }
}
