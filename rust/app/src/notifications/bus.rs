use serde::Serialize;
use serde_json::Value;
use tokio::sync::broadcast;
use tokio_util::sync::CancellationToken;

const CAPACITY: usize = 256;

/// Text safe to show outside the app window (OS notifications); never carries detail.
#[derive(Clone, Debug, Serialize)]
pub struct GenericText {
    pub title: &'static str,
    pub category: &'static str,
}

#[derive(Clone, Debug, Serialize)]
pub struct NotificationEvent {
    pub user_id: String,
    pub seq: i64,
    /// The camelCase notification shape `N` plus `delivery {toast, os}` for this live event.
    pub payload: Value,
    pub generic: GenericText,
}

pub struct EventBus {
    tx: broadcast::Sender<NotificationEvent>,
    shutdown: CancellationToken,
}

impl Default for EventBus {
    fn default() -> Self {
        Self::new()
    }
}

impl EventBus {
    pub fn new() -> Self {
        Self {
            tx: broadcast::channel(CAPACITY).0,
            shutdown: CancellationToken::new(),
        }
    }
    pub fn publish_event(&self, event: NotificationEvent) {
        // An error only means nobody is subscribed.
        let _ = self.tx.send(event);
    }
    pub fn subscribe(&self) -> broadcast::Receiver<NotificationEvent> {
        self.tx.subscribe()
    }
    /// Ends open streams so graceful shutdown does not wait on them.
    pub fn shutdown(&self) {
        self.shutdown.cancel();
    }
    pub fn shutdown_token(&self) -> CancellationToken {
        self.shutdown.clone()
    }
}
