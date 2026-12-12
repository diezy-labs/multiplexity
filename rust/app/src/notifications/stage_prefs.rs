use super::types::{NotificationInput, SEVERITIES};
use crate::{AppError, AppState};
use serde_json::json;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Delivery {
    pub toast: bool,
    pub inbox: bool,
    pub os: bool,
}

/// Used for a category with no stored row, and when the prefs read fails (fail open: never lose the inbox row).
pub const DEFAULT_DELIVERY: Delivery = Delivery {
    toast: true,
    inbox: true,
    os: false,
};
pub const DEFAULT_MIN_SEVERITY: &str = "info";

/// A stored per-category preference row.
pub struct CategoryPref {
    pub toast: bool,
    pub inbox: bool,
    pub os: bool,
    pub min_severity: String,
}

fn severity_rank(severity: &str) -> usize {
    SEVERITIES.iter().position(|s| *s == severity).unwrap_or(0)
}

/// True while `dnd_until` (RFC 3339) is in the future. An unparsable value counts as off.
pub fn dnd_active(dnd_until: Option<&str>) -> bool {
    dnd_until
        .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
        .is_some_and(|until| until > chrono::Utc::now())
}

/// Pure decision. `min_severity` and DND only gate toast and os; the inbox always stores, and
/// a toast needs the inbox because it is driven by the stored row's event.
pub fn decide(pref: Option<&CategoryPref>, severity: &str, dnd: bool) -> Delivery {
    let Some(pref) = pref else {
        return Delivery {
            toast: DEFAULT_DELIVERY.toast && !dnd,
            ..DEFAULT_DELIVERY
        };
    };
    let loud = !dnd && severity_rank(severity) >= severity_rank(&pref.min_severity);
    Delivery {
        toast: pref.toast && pref.inbox && loud,
        inbox: pref.inbox,
        os: pref.os && loud,
    }
}

pub fn resolve_prefs(state: &AppState, user_id: &str, input: &NotificationInput) -> Delivery {
    match try_resolve(state, user_id, input) {
        Ok(delivery) => delivery,
        Err(error) => {
            tracing::warn!(error = %error, "notification prefs read failed; using defaults");
            DEFAULT_DELIVERY
        }
    }
}

fn try_resolve(
    state: &AppState,
    user_id: &str,
    input: &NotificationInput,
) -> Result<Delivery, AppError> {
    let pref = state
        .db
        .one(
            "SELECT toast,inbox,os,min_severity FROM notification_prefs WHERE user_id=? AND category=?",
            &[json!(user_id), json!(input.category.as_str())],
        )?
        .map(|row| CategoryPref {
            toast: row["toast"].as_i64().unwrap_or(1) != 0,
            inbox: row["inbox"].as_i64().unwrap_or(1) != 0,
            os: row["os"].as_i64().unwrap_or(0) != 0,
            min_severity: row["min_severity"]
                .as_str()
                .unwrap_or(DEFAULT_MIN_SEVERITY)
                .to_owned(),
        });
    let dnd = state
        .db
        .one(
            "SELECT dnd_until FROM notification_settings WHERE user_id=?",
            &[json!(user_id)],
        )?
        .is_some_and(|row| dnd_active(row["dnd_until"].as_str()));
    Ok(decide(pref.as_ref(), input.severity.as_str(), dnd))
}
