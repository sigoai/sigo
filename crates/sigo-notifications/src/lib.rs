//! Layer 3 Notifications domain crate (ADR-0082 sections 1-3).
//!
//! Owns push registrations, E2E push encryption, gateway/Expo/Live Activity transport, and
//! `notifications.sqlite`. It subscribes to Inbox events, reacts to Access `DeviceRevoked`
//! events, reconciles leftover registrations against trusted devices on startup, and reads Bot
//! push summaries through [`BotPushSnapshotPort`]. The public facade exposes only service
//! constructors/handles, [`Config`], narrow Port traits, public DTOs and errors,
//! [`schema_plan()`], and generated service trait implementations.

#![forbid(unsafe_code)]

mod bot_push;
mod config;
mod crypto;
mod manager;
mod ports;
mod rpc;
mod store;
mod transport;

pub use bot_push::BotPushAlert;
pub use config::{Config, NOTIFICATIONS_DB_FILE, schema_plan};
pub use crypto::{
    BotPushCategory, BotPushOption, PushPlatform, SealError, is_valid_aes256_b64_key,
    is_valid_expo_token, is_valid_gateway_secret, is_valid_uuid, push_associated_data,
};
pub use manager::{NotificationsManager, OpenInboxResult, resolve_alert};
pub use ports::{
    AccessEvent, BotPushSnapshotPort, DeviceAccessPort, DeviceObserveCallback, InboxPort,
    InboxPublishListener, LinkedEnvironment, LinkedEnvironmentPort, PortFuture, TerminalPort,
};
pub use rpc::NotificationsRpcService;
pub use sigo_inbox::{
    AgentState, HandoffTarget, InboxEntry, InboxEntryIdentity, InboxGroup, InboxRequest,
    InboxResolution, PersistedMarkAction, ProjectedInbox, ProjectionOrigin, TerminalInbox,
    TerminalReference,
};
pub use store::{
    DeliveryRecord, DeliveryState, GatewayCredentialInput, LiveActivityKeyInput,
    NotificationsStoreError, OpenTarget, PushRegistrationInput, Recipient,
};
pub use transport::{
    BotLiveActivitySummary, PushDeliveryError, PushTransportConfig, RECEIPT_MIN_WAIT_MS,
};
