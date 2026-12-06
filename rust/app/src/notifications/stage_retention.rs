use crate::AppState;

// shortcut: no-op; Phase 2 purges beyond 30 days / 2000 rows per user, except saved=1.
pub fn purge(_state: &AppState, _user_id: &str) {}
