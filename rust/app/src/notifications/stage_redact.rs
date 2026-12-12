use super::types::{BODY_MAX, NotificationInput, TITLE_MAX};
use crate::{AppState, pilot::policies::redact_for_user};

const TARGET_URL_MAX: usize = 200;
const ENVIRONMENT_MAX: usize = 64;
const ID_MAX: usize = 128;
const TARGET_PATHS: [&str; 8] = [
    "/activity",
    "/chat",
    "/board",
    "/settings",
    "/investigate",
    "/openshift",
    "/konga",
    "/",
];
const TARGET_QUERY_KEYS: [&str; 7] = ["id", "c", "conversation", "card", "run", "section", "caseId"];

fn cap(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

/// Internal SPA links only: one leading `/`, allowlisted path and query keys.
pub fn valid_target_url(url: &str) -> bool {
    if url.len() > TARGET_URL_MAX
        || !url.starts_with('/')
        || url.starts_with("//")
        || url.contains('\\')
        || url.chars().any(char::is_control)
    {
        return false;
    }
    let (path, query) = match url.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (url, None),
    };
    if !TARGET_PATHS.contains(&path) {
        return false;
    }
    query.is_none_or(|query| {
        !query.is_empty()
            && query.split('&').all(|pair| {
                pair.split_once('=').is_some_and(|(key, value)| {
                    TARGET_QUERY_KEYS.contains(&key)
                        && (1..=64).contains(&value.len())
                        && value
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
                })
            })
    })
}

/// Redacts and bounds free text, and blanks an unsafe `target_url` (the notification is still stored).
pub fn redact(state: &AppState, user_id: &str, input: &mut NotificationInput) {
    input.title = cap(&redact_for_user(state, user_id, &input.title), TITLE_MAX);
    input.body = cap(&redact_for_user(state, user_id, &input.body), BODY_MAX);
    input.environment = cap(&input.environment, ENVIRONMENT_MAX);
    input.source_id = cap(&input.source_id, ID_MAX);
    input.group_key = cap(&input.group_key, ID_MAX);
    input.event_type = cap(&input.event_type, ENVIRONMENT_MAX);
    input.case_id = input.case_id.take().map(|case_id| cap(&case_id, ID_MAX));
    if !input.target_url.is_empty() && !valid_target_url(&input.target_url) {
        tracing::warn!(event_type = %input.event_type, "notification target_url rejected");
        input.target_url.clear();
    }
}
