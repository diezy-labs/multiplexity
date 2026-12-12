use super::stage_prefs::Delivery;
use serde_json::{Value, json};

// Variants without a source yet (agent/board in 1b, more in Phase 4) are part of the frozen schema enum.
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Severity {
    Info,
    Success,
    Warning,
    Critical,
}

impl Severity {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Info => "info",
            Self::Success => "success",
            Self::Warning => "warning",
            Self::Critical => "critical",
        }
    }
}

#[allow(dead_code)] // see Severity
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Category {
    Ops,
    Guard,
    Agent,
    Board,
    Job,
    Connection,
    System,
}

impl Category {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ops => "ops",
            Self::Guard => "guard",
            Self::Agent => "agent",
            Self::Board => "board",
            Self::Job => "job",
            Self::Connection => "connection",
            Self::System => "system",
        }
    }
}

pub const CATEGORIES: [&str; 7] = ["ops", "guard", "agent", "board", "job", "connection", "system"];
pub const SEVERITIES: [&str; 4] = ["info", "success", "warning", "critical"];

pub const EVENT_RECEIPT_DENIED: &str = "receipt.denied";
pub const EVENT_RECEIPT_TIMEOUT: &str = "receipt.timeout";
pub const EVENT_RECEIPT_UNKNOWN: &str = "receipt.unknown";
pub const EVENT_AGENT_TURN_COMPLETED: &str = "agent.turn.completed";
pub const EVENT_AGENT_TURN_FAILED: &str = "agent.turn.failed";
pub const EVENT_BOARD_RUN_WAITING_APPROVAL: &str = "board.run.waiting_approval";
pub const EVENT_BOARD_RUN_COMPLETED: &str = "board.run.completed";
pub const EVENT_BOARD_RUN_FAILED: &str = "board.run.failed";

/// How an agent turn ended. A user cancel is not an outcome: callers publish nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AgentTurnOutcome {
    Completed,
    Failed,
}

/// Board run statuses that notify. `cancelled` is deliberately absent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BoardRunOutcome {
    WaitingApproval,
    Completed,
    Failed,
}

pub const TITLE_MAX: usize = 200;
pub const BODY_MAX: usize = 500;

/// What a source hands to `publish()`; the owner is passed separately.
#[derive(Clone, Debug)]
pub struct NotificationInput {
    pub category: Category,
    pub event_type: String,
    pub severity: Severity,
    pub title: String,
    pub body: String,
    pub source_type: String,
    pub source_id: String,
    pub target_url: String,
    pub case_id: Option<String>,
    pub environment: String,
    pub dedupe_key: String,
    pub group_key: String,
}

/// Columns returned to clients; never includes `user_id` or `dedupe_key`.
pub const COLUMNS: &str = "seq,id,category,event_type,severity,title,body,source_type,source_id,target_url,case_id,environment,group_key,occurrences,created_at,read_at,done_at,saved";

/// Maps a DB row (snake_case) to the camelCase notification shape `N`.
pub fn to_api(row: &Value) -> Value {
    json!({
        "id": row["id"],
        "seq": row["seq"],
        "category": row["category"],
        "eventType": row["event_type"],
        "severity": row["severity"],
        "title": row["title"],
        "body": row["body"],
        "sourceType": row["source_type"],
        "sourceId": row["source_id"],
        "targetUrl": row["target_url"],
        "caseId": row["case_id"],
        "environment": row["environment"],
        "groupKey": row["group_key"],
        "occurrences": row["occurrences"],
        "createdAt": row["created_at"],
        "readAt": row["read_at"],
        "doneAt": row["done_at"],
        "saved": row["saved"].as_i64().unwrap_or(0) != 0,
    })
}

/// Live (SSE) payload: `N` plus what this event may do outside the inbox. Replay and list rows have no `delivery`.
pub fn to_api_live(row: &Value, delivery: Delivery) -> Value {
    let mut payload = to_api(row);
    payload["delivery"] = json!({"toast": delivery.toast, "os": delivery.os});
    payload
}
