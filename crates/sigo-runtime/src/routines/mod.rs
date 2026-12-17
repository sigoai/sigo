//! Rust Routines subsystem inside `sigo-runtime` (SIGO-850):
//! - Schedule (interval & 5-field Vixie cron) computation and wake scheduling
//! - Deterministic repository/connector Condition state machine with hysteresis
//! - Sealed X25519 + HKDF-SHA-256 + AES-256-GCM Webhook decryption & HMAC-SHA-256 verification
//! - SQLite WAL persistence in `bots.sqlite` (`routine_*` tables + cross-restart dedup ledger)
//! - Signed `Sigo-Environment` Relay webhook route registration & mailbox drain/ack fallback
//! - All 11 `sigo.routines.v1.RoutinesService` Protobuf RPC handlers

pub mod condition;
pub mod crypto;
pub mod error;
pub mod relay_http;
pub mod schedule;
pub mod service;
pub mod store;

pub use service::{RoutinesServiceState, register_routines_handlers};
pub use store::{ROUTINES_SCHEMA_PLAN, RoutineStore};
