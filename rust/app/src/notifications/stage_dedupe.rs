use super::types::NotificationInput;
use crate::AppState;

#[allow(dead_code)] // Merge is built by Phase 4a/4c
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DedupeOutcome {
    Insert,
    /// Merge into the existing row with this `seq`.
    Merge(i64),
}

// shortcut: always inserts; Phase 4a/4c look up `dedupe_key` and return Merge.
pub fn dedupe(_state: &AppState, _user_id: &str, _input: &mut NotificationInput) -> DedupeOutcome {
    DedupeOutcome::Insert
}
