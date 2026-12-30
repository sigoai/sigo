//! Routines domain crate (ADR-0082 Layer 3).
//!
//! Owns schedule, condition, and webhook Routines, 5-field Vixie cron schedule evaluation,
//! routine vault/sealed webhook cryptography, and Relay webhook synchronization. The public
//! facade exposes only service handles, [`Config`], narrow Port traits, public DTOs and errors,
//! [`schema_plan()`], and generated service trait implementations.

mod condition;
mod config;
mod conversion;
mod crypto;
mod error;
mod migration;
mod model;
mod moved_delivery;
mod moved_hit;
mod relay_http;
mod schedule;
mod service;
mod store;

pub use config::{
    ActivityLease, BotDirectoryPort, Config, RoutineActivityPort, RoutineTurn, RoutineTurnPort,
    WebhookCall,
};
pub use crypto::{
    GeneratedWebhookCrypto, RoutineCryptoError, SealedBoxWire, WebhookPlaintextEnvelope,
    generate_webhook_crypto_material, scrub_webhook_tokens, seal_webhook_payload,
};
pub use error::{AutomationError, RoutineError, RoutinesOpenError};
pub use migration::{
    BotRoutinesMigrationBundle, PreparedWebhookKeys, RepointedWebhookRoute, RoutineMigrationEntry,
    WebhookRouteMigrationRecord,
};
pub use model::{
    ConditionSource, ConditionStateSnapshot, ConditionTrigger, HitConversation, HitState,
    RecentReport, RelayDelivery, RelaySync, RoutineHit, RoutineSummary, RoutineTrigger,
    ScheduleTrigger, WebhookOutcome, WebhookTrigger,
};
pub use moved_delivery::MovedDelivery;
pub use moved_hit::{MovedHit, snapshot_hit};
pub use schedule::{
    DEFAULT_CONDITION_POLL_INTERVAL_MS, DEFAULT_ROUTINE_COOLDOWN_MS,
    MAX_CONDITION_POLL_INTERVAL_MS, MAX_ROUTINE_COOLDOWN_MS, MAX_SCHEDULE_INTERVAL_MS,
    MIN_ROUTINE_INTERVAL_MS, MIN_SCHEDULE_INTERVAL_MS, ParsedCron, ScheduleError,
    WEBHOOK_DELIVERY_MAX_AGE_MS, bot_proposal_label, civil_from_days, compute_next_schedule_at,
    compute_stagger_offset_ms, days_from_civil, format_trigger_summary, initial_next_run_at,
    parse_cron_expression, validate_schedule_trigger,
};
pub use service::{
    RoutineChangeHook, RoutineRuntimeSnapshot, RoutinesRpc, RoutinesServiceState,
    routine_trigger_kind,
};
pub use store::{
    PushableRoutineReport, WebhookEndpointRecord, admit_turn_tx, fail_turn_tx, report_turn_tx,
    share_routine_tx,
};

/// Copy-rehearsed schema migration plan for the `routines` namespace inside `bots.sqlite`.
pub const fn schema_plan() -> sigo_store::SchemaPlan {
    store::ROUTINES_SCHEMA_PLAN
}
