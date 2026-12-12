use super::types::NotificationInput;
use crate::AppState;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Delivery {
    pub toast: bool,
    pub inbox: bool,
    pub os: bool,
}

// shortcut: fixed defaults, no per-user prefs read yet; Phase 2 reads notification_prefs/settings.
pub fn resolve_prefs(_state: &AppState, _user_id: &str, _input: &NotificationInput) -> Delivery {
    Delivery {
        toast: true,
        inbox: true,
        os: false,
    }
}
