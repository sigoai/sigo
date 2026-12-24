//! Narrow constructor-injected ports for cross-domain dependencies (ADR-0082 section 3).

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use sigo_inbox::{
    HandoffTarget, InboxEntryIdentity, PersistedMarkAction, ProjectedInbox, ProjectionOrigin,
    TerminalInbox, TerminalReference,
};
use sigo_types::error::DomainError;
use sigo_types::id::{CoreId, DeviceId, EnvironmentId, TerminalId};
use sigo_types::secret::SecretBytes;
use sigo_types::time::UnixMs;
use tokio::sync::{mpsc, watch};

use crate::bot_push::BotPushAlert;
use crate::transport::BotLiveActivitySummary;

/// Boxed future returned by port methods that must stay object-safe.
pub type PortFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Listener invoked synchronously on every Inbox projection publication.
pub type InboxPublishListener = Arc<dyn Fn(&ProjectedInbox, ProjectionOrigin) + Send + Sync>;

/// Cross-domain Access event consumed by Notifications.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AccessEvent {
    /// A Trusted device was revoked; its push registration must be deleted immediately.
    DeviceRevoked(DeviceId),
    /// The event stream lagged; reconcile registrations against the trusted device list.
    Resync,
}

/// Narrow port over trusted-device facts and `DeviceRevoked` events.
pub trait DeviceAccessPort: Send + Sync + 'static {
    fn trusted_device_ids(&self) -> Vec<DeviceId>;

    fn is_trusted(&self, device_id: &DeviceId) -> bool;

    fn subscribe_access_events(&self) -> mpsc::UnboundedReceiver<AccessEvent>;
}

/// Narrow port over Inbox projection, marks, and Desktop handoff state.
pub trait InboxPort: Send + Sync + 'static {
    fn current_with_origin(&self) -> Option<(ProjectedInbox, ProjectionOrigin)>;

    fn add_publish_listener(&self, listener: InboxPublishListener);

    fn subscribe_projection(&self) -> watch::Receiver<u64>;

    /// Follows the core if nothing does yet, and waits briefly for its first snapshot.
    fn ensure_projected(&self) -> PortFuture<'_, ()>;

    fn subscribe_marks(&self) -> watch::Receiver<u64>;

    fn subscribe_handoff(&self) -> watch::Receiver<u64>;

    fn decorate(&self, inbox: &TerminalInbox) -> TerminalInbox;

    fn mark(
        &self,
        action: PersistedMarkAction,
        identity: &InboxEntryIdentity,
    ) -> Result<(), DomainError>;

    fn read_inbox_fresh(&self) -> PortFuture<'_, Option<ProjectedInbox>>;

    fn handoff_opened(&self, core_id: &CoreId, terminal_id: &TerminalId);

    fn handoff_focus(&self, target: Option<HandoffTarget>, since: UnixMs);

    fn handoff_presence(&self, away: bool, at: UnixMs);

    fn is_away(&self) -> bool;

    fn close_handoff(&self);
}

/// Narrow callback invoked when a Trusted device opens a terminal.
pub type DeviceObserveCallback = Arc<dyn Fn(&CoreId, &TerminalId) + Send + Sync>;

/// Narrow port over terminal screen tails and Trusted-device observation.
pub trait TerminalPort: Send + Sync + 'static {
    fn read_tail<'a>(
        &'a self,
        reference: &'a TerminalReference,
        max_lines: usize,
    ) -> PortFuture<'a, Vec<String>>;

    fn is_observed_by_device<'a>(
        &'a self,
        reference: &'a TerminalReference,
    ) -> PortFuture<'a, bool>;

    fn set_on_device_observe(&self, callback: DeviceObserveCallback);
}

/// Account-linked Environment identity read without mutating `environment.sqlite`.
#[derive(Debug, Clone)]
pub struct LinkedEnvironment {
    pub environment_id: EnvironmentId,
    pub service_origin: String,
    pub unlinked_at: Option<UnixMs>,
    pub identity_pkcs8: Option<SecretBytes>,
}

/// Narrow port returning the current Account link snapshot.
pub trait LinkedEnvironmentPort: Send + Sync + 'static {
    fn linked_environment(&self) -> Option<LinkedEnvironment>;
}

/// Narrow port supplying Bot DecisionCard alerts and Live Activity counts.
pub trait BotPushSnapshotPort: Send + Sync + 'static {
    fn list_alerts(&self) -> Vec<BotPushAlert>;
    fn live_activity(&self) -> BotLiveActivitySummary;
}
