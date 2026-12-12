use super::{
    stage_prefs::{DEFAULT_DELIVERY, DEFAULT_MIN_SEVERITY},
    types::{CATEGORIES, SEVERITIES},
};
use crate::{ApiResult, AppError, AppState, User};
use axum::{Extension, Json, body::Bytes, extract::State};
use serde_json::{Value, json};

pub const BODY_MAX_BYTES: usize = 16 * 1024;
const DND_MAX_DAYS: i64 = 7;
const DND_MAX_LEN: usize = 64;
pub const TOAST_MIN_MS: i64 = 1_000;
pub const TOAST_MAX_MS: i64 = 60_000;
const CONTENT_GENERIC: &str = "generic";

pub async fn get_prefs(State(state): State<AppState>, Extension(user): Extension<User>) -> ApiResult {
    Ok(Json(read(&state, &user.id)?))
}

pub async fn put_prefs(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    body: Bytes,
) -> ApiResult {
    let body: Value =
        serde_json::from_slice(&body).map_err(|_| AppError::bad_request("Invalid JSON body."))?;
    // Validate everything first so a bad request writes nothing.
    let rows = validate_prefs(&body)?;
    let settings = validate_settings(&body)?;
    for row in &rows {
        state.db.execute(
            "INSERT INTO notification_prefs(user_id,category,toast,inbox,os,min_severity) VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,category) DO UPDATE SET toast=excluded.toast,inbox=excluded.inbox,os=excluded.os,min_severity=excluded.min_severity",
            &[json!(user.id), json!(row.category), json!(row.toast), json!(row.inbox), json!(row.os), json!(row.min_severity)],
        )?;
    }
    if let Some(settings) = settings {
        write_settings(&state, &user.id, &settings)?;
    }
    Ok(Json(read(&state, &user.id)?))
}

struct PrefRow {
    category: String,
    toast: bool,
    inbox: bool,
    os: bool,
    min_severity: String,
}

/// Fields present in the request; absent ones keep their stored value.
#[derive(Default)]
struct SettingsPatch {
    dnd_until: Option<Option<String>>,
    toast_duration_ms: Option<Option<i64>>,
    os_only_when_unfocused: Option<bool>,
}

fn required_bool(item: &Value, key: &str) -> Result<bool, AppError> {
    item.get(key)
        .and_then(Value::as_bool)
        .ok_or_else(|| AppError::bad_request(format!("{key} must be a boolean.")))
}

fn validate_prefs(body: &Value) -> Result<Vec<PrefRow>, AppError> {
    let items = match body.get("prefs") {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(items)) if items.len() <= CATEGORIES.len() => items,
        Some(_) => return Err(AppError::bad_request("prefs must be an array of at most 7 items.")),
    };
    let mut rows: Vec<PrefRow> = Vec::new();
    for item in items {
        let category = item
            .get("category")
            .and_then(Value::as_str)
            .filter(|c| CATEGORIES.contains(c))
            .ok_or_else(|| AppError::bad_request("Invalid category."))?;
        if rows.iter().any(|row| row.category == category) {
            return Err(AppError::bad_request("Duplicate category."));
        }
        let min_severity = item
            .get("minSeverity")
            .and_then(Value::as_str)
            .filter(|s| SEVERITIES.contains(s))
            .ok_or_else(|| AppError::bad_request("Invalid minSeverity."))?;
        let (toast, inbox) = (required_bool(item, "toast")?, required_bool(item, "inbox")?);
        if toast && !inbox {
            return Err(AppError::bad_request("toast requires inbox."));
        }
        rows.push(PrefRow {
            category: category.to_owned(),
            toast,
            inbox,
            os: required_bool(item, "os")?,
            min_severity: min_severity.to_owned(),
        });
    }
    Ok(rows)
}

fn validate_dnd(value: &Value) -> Result<Option<String>, AppError> {
    match value {
        Value::Null => Ok(None),
        Value::String(text) if text.len() <= DND_MAX_LEN => {
            let until = chrono::DateTime::parse_from_rfc3339(text)
                .map_err(|_| AppError::bad_request("dndUntil must be null or an RFC 3339 time."))?;
            if until > chrono::Utc::now() + chrono::Duration::days(DND_MAX_DAYS) {
                return Err(AppError::bad_request("dndUntil must be within 7 days."));
            }
            Ok(Some(text.clone()))
        }
        _ => Err(AppError::bad_request("dndUntil must be null or an RFC 3339 time.")),
    }
}

fn validate_duration(value: &Value) -> Result<Option<i64>, AppError> {
    match value {
        Value::Null => Ok(None),
        Value::Number(n) => n
            .as_i64()
            .filter(|ms| (TOAST_MIN_MS..=TOAST_MAX_MS).contains(ms))
            .map(Some)
            .ok_or_else(|| AppError::bad_request("toastDurationMs must be 1000-60000.")),
        _ => Err(AppError::bad_request("toastDurationMs must be null or a number.")),
    }
}

fn validate_settings(body: &Value) -> Result<Option<SettingsPatch>, AppError> {
    let settings = match body.get("settings") {
        None | Some(Value::Null) => return Ok(None),
        Some(settings) if settings.is_object() => settings,
        Some(_) => return Err(AppError::bad_request("settings must be an object.")),
    };
    let mut patch = SettingsPatch::default();
    if let Some(value) = settings.get("dndUntil") {
        patch.dnd_until = Some(validate_dnd(value)?);
    }
    if let Some(value) = settings.get("toastDurationMs") {
        patch.toast_duration_ms = Some(validate_duration(value)?);
    }
    if settings.get("osOnlyWhenUnfocused").is_some() {
        patch.os_only_when_unfocused = Some(required_bool(settings, "osOnlyWhenUnfocused")?);
    }
    // 'detailed' stays rejected until Phase 3 ships the OS channel and the owner decides.
    match settings.get("osContentLevel").map(Value::as_str) {
        None | Some(Some(CONTENT_GENERIC)) => {}
        Some(_) => return Err(AppError::bad_request("osContentLevel must be generic.")),
    }
    Ok(Some(patch))
}

fn write_settings(state: &AppState, user_id: &str, patch: &SettingsPatch) -> Result<(), AppError> {
    let current = read_settings(state, user_id)?;
    let dnd = patch.dnd_until.clone().unwrap_or_else(|| current["dndUntil"].as_str().map(str::to_owned));
    let duration = patch.toast_duration_ms.unwrap_or_else(|| current["toastDurationMs"].as_i64());
    let only_unfocused = patch
        .os_only_when_unfocused
        .unwrap_or_else(|| current["osOnlyWhenUnfocused"].as_bool().unwrap_or(true));
    state.db.execute(
        "INSERT INTO notification_settings(user_id,dnd_until,toast_duration_ms,os_only_when_unfocused) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET dnd_until=excluded.dnd_until,toast_duration_ms=excluded.toast_duration_ms,os_only_when_unfocused=excluded.os_only_when_unfocused",
        &[json!(user_id), json!(dnd), json!(duration), json!(only_unfocused)],
    )?;
    Ok(())
}

fn read_settings(state: &AppState, user_id: &str) -> Result<Value, AppError> {
    let row = state.db.one(
        "SELECT dnd_until,toast_duration_ms,os_only_when_unfocused,os_content_level FROM notification_settings WHERE user_id=?",
        &[json!(user_id)],
    )?;
    Ok(match row {
        Some(row) => json!({
            "dndUntil": row["dnd_until"],
            "toastDurationMs": row["toast_duration_ms"],
            "osOnlyWhenUnfocused": row["os_only_when_unfocused"].as_i64().unwrap_or(1) != 0,
            "osContentLevel": row["os_content_level"],
        }),
        None => json!({
            "dndUntil": null,
            "toastDurationMs": null,
            "osOnlyWhenUnfocused": true,
            "osContentLevel": CONTENT_GENERIC,
        }),
    })
}

/// All seven categories in `CATEGORIES` order; a category with no stored row shows the defaults.
fn read(state: &AppState, user_id: &str) -> Result<Value, AppError> {
    let stored = state.db.query(
        "SELECT category,toast,inbox,os,min_severity FROM notification_prefs WHERE user_id=?",
        &[json!(user_id)],
    )?;
    let prefs: Vec<Value> = CATEGORIES
        .iter()
        .map(|category| {
            match stored.iter().find(|row| row["category"].as_str() == Some(category)) {
                Some(row) => json!({
                    "category": category,
                    "toast": row["toast"].as_i64().unwrap_or(1) != 0,
                    "inbox": row["inbox"].as_i64().unwrap_or(1) != 0,
                    "os": row["os"].as_i64().unwrap_or(0) != 0,
                    "minSeverity": row["min_severity"],
                }),
                None => json!({
                    "category": category,
                    "toast": DEFAULT_DELIVERY.toast,
                    "inbox": DEFAULT_DELIVERY.inbox,
                    "os": DEFAULT_DELIVERY.os,
                    "minSeverity": DEFAULT_MIN_SEVERITY,
                }),
            }
        })
        .collect();
    Ok(json!({"prefs": prefs, "settings": read_settings(state, user_id)?, "osAvailable": state.host_notify.is_some()}))
}
