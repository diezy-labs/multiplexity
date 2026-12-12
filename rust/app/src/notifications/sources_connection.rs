use super::{
    publish::{publish, publish_done},
    types::{Category, NotificationInput, Severity},
};
use crate::AppState;
use serde_json::json;

pub const EVENT_VM_OFFLINE: &str = "vm.offline";
pub const EVENT_VM_UNREACHABLE: &str = "vm.unreachable";
pub const EVENT_VM_ONLINE: &str = "vm.online";
const SOURCE_TYPE: &str = "vm";
// "/" is the VM list page (src/client/main.tsx:40); there is no per-VM route.
const TARGET_URL: &str = "/";

/// Publishes a VM status change seen by the status handler. `old` is None on the first check.
/// No host, IP or credential text: only the user's own VM label.
pub fn publish_vm_transition(
    state: &AppState,
    user_id: &str,
    vm_id: &str,
    label: &str,
    old: Option<&str>,
    new: &str,
) {
    let (severity, event_type, title, body) = match (old, new) {
        (Some("online"), "offline") => (
            Severity::Warning,
            EVENT_VM_OFFLINE,
            format!("{label} is offline"),
            "The VM did not answer a connection check.",
        ),
        (Some("online" | "offline"), "unreachable") => (
            Severity::Critical,
            EVENT_VM_UNREACHABLE,
            format!("{label} is unreachable"),
            "The VM failed three connection checks in a row.",
        ),
        (Some("offline" | "unreachable"), "online") => {
            close_open(state, user_id, vm_id);
            (
                Severity::Success,
                EVENT_VM_ONLINE,
                format!("{label} is back online"),
                "The VM answers connection checks again.",
            )
        }
        _ => return,
    };
    publish(
        state,
        user_id,
        NotificationInput {
            category: Category::Connection,
            event_type: event_type.to_owned(),
            severity,
            title,
            body: body.to_owned(),
            source_type: SOURCE_TYPE.to_owned(),
            source_id: vm_id.to_owned(),
            target_url: TARGET_URL.to_owned(),
            case_id: None,
            environment: String::new(),
            // Separate key per status so offline -> unreachable is a second row, not a silent merge.
            dedupe_key: if event_type == EVENT_VM_ONLINE {
                String::new()
            } else {
                dedupe_key(event_type, vm_id)
            },
            group_key: String::new(),
        },
    );
}

fn dedupe_key(event_type: &str, vm_id: &str) -> String {
    format!("connection:{event_type}:{vm_id}")
}

/// Marks the VM's open offline/unreachable rows done so a later outage starts a fresh row,
/// then announces each closed row (doneAt set, fresh seq) so live inboxes drop it.
fn close_open(state: &AppState, user_id: &str, vm_id: &str) {
    let closed = state.db.query(
        "SELECT id FROM notifications WHERE user_id=? AND done_at IS NULL AND dedupe_key IN (?,?)",
        &[
            json!(user_id),
            json!(dedupe_key(EVENT_VM_OFFLINE, vm_id)),
            json!(dedupe_key(EVENT_VM_UNREACHABLE, vm_id)),
        ],
    );
    match closed {
        Ok(rows) => rows
            .iter()
            .filter_map(|row| row["id"].as_str())
            .for_each(|id| publish_done(state, user_id, id, Category::Connection)),
        Err(error) => tracing::warn!(error = %error, "closing vm notifications failed"),
    }
}
