use super::{
    publish::publish,
    types::{
        AgentTurnOutcome, BoardRunOutcome, Category, EVENT_AGENT_TURN_COMPLETED,
        EVENT_AGENT_TURN_FAILED, EVENT_BOARD_RUN_COMPLETED, EVENT_BOARD_RUN_FAILED,
        EVENT_BOARD_RUN_WAITING_APPROVAL, EVENT_RECEIPT_DENIED, EVENT_RECEIPT_TIMEOUT, EVENT_RECEIPT_UNKNOWN,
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

/// Generic text only: never the prompt, the answer or the conversation title.
pub fn publish_agent_turn(
    state: &AppState,
    user_id: &str,
    conversation_id: &str,
    outcome: AgentTurnOutcome,
) {
    let (severity, event_type, title, body) = match outcome {
        AgentTurnOutcome::Completed => (
            Severity::Success,
            EVENT_AGENT_TURN_COMPLETED,
            "Agent finished",
            "The agent finished its answer.",
        ),
        AgentTurnOutcome::Failed => (
            Severity::Critical,
            EVENT_AGENT_TURN_FAILED,
            "Agent turn failed",
            "The agent turn failed or timed out.",
        ),
    };
    publish(
        state,
        user_id,
        NotificationInput {
            category: Category::Agent,
            event_type: event_type.to_owned(),
            severity,
            title: title.to_owned(),
            body: body.to_owned(),
            source_type: "conversation".to_owned(),
            source_id: conversation_id.to_owned(),
            target_url: format!("/chat?conversation={conversation_id}"),
            case_id: None,
            environment: String::new(),
            dedupe_key: String::new(),
            group_key: String::new(),
        },
    );
}

/// Generic text only: never the run output or the error message.
pub fn publish_board_run(
    state: &AppState,
    user_id: &str,
    card_id: &str,
    run_id: &str,
    outcome: BoardRunOutcome,
) {
    let (severity, event_type, title, body) = match outcome {
        BoardRunOutcome::WaitingApproval => (
            Severity::Warning,
            EVENT_BOARD_RUN_WAITING_APPROVAL,
            "Board run needs approval",
            "A board run finished and is waiting for your approval.",
        ),
        BoardRunOutcome::Completed => (
            Severity::Success,
            EVENT_BOARD_RUN_COMPLETED,
            "Board run completed",
            "A board run completed.",
        ),
        BoardRunOutcome::Failed => (
            Severity::Critical,
            EVENT_BOARD_RUN_FAILED,
            "Board run failed",
            "A board run failed or timed out.",
        ),
    };
    publish(
        state,
        user_id,
        NotificationInput {
            category: Category::Board,
            event_type: event_type.to_owned(),
            severity,
            title: title.to_owned(),
            body: body.to_owned(),
            source_type: "board_run".to_owned(),
            source_id: run_id.to_owned(),
            target_url: format!("/board?card={card_id}&run={run_id}"),
            case_id: None,
            environment: String::new(),
            dedupe_key: String::new(),
            group_key: String::new(),
        },
    );
}
