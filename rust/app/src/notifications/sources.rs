use super::{
    publish::publish,
    types::{
        Category, EVENT_RECEIPT_DENIED, EVENT_RECEIPT_TIMEOUT, EVENT_RECEIPT_UNKNOWN,
        NotificationInput, Severity,
    },
};
use crate::AppState;
use serde_json::Value;

/// Publishes a stored operation receipt. Only non-success outcomes are notified:
/// successes are the user's own action on the page they are looking at.
pub fn publish_receipt(state: &AppState, user_id: &str, receipt: &Value) {
    let text = |key: &str| receipt[key].as_str().unwrap_or("");
    let status = text("status");
    let (category, severity, event_type) = match status {
        "denied" => (Category::Guard, Severity::Critical, EVENT_RECEIPT_DENIED),
        "timeout" => (Category::Ops, Severity::Warning, EVENT_RECEIPT_TIMEOUT),
        "unknown" => (Category::Ops, Severity::Warning, EVENT_RECEIPT_UNKNOWN),
        _ => return,
    };
    let id = text("id");
    publish(
        state,
        user_id,
        NotificationInput {
            category,
            event_type: event_type.to_owned(),
            severity,
            title: format!("{} {status}", text("action_type")),
            body: text("summary").to_owned(),
            source_type: "operation_receipt".to_owned(),
            source_id: id.to_owned(),
            target_url: format!("/activity?id={id}"),
            case_id: receipt["case_id"].as_str().map(str::to_owned),
            environment: text("environment").to_owned(),
            dedupe_key: String::new(),
            group_key: String::new(),
        },
    );
}

// 1b: agent/board sources below
