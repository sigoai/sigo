//! Rust Model Access domain, persistence, HTTP provider verification, live balance queries,
//! CLI runtime discovery, and coding-plan sign-in terminal lifecycle inside `sigo-runtime`
//! (ADR-0057, ADR-0070, ADR-0072, SIGO-848).

pub mod catalog;
pub mod choices;
pub mod crypto;
pub mod discovery;
pub mod endpoint_guard;
pub mod probe;
pub mod readiness;
pub mod service;
pub mod sign_in;
pub mod store;

pub use service::{ModelAccessServiceState, register_model_access_handlers};
pub use store::{MODEL_ACCESS_SCHEMA_PLAN, ModelAccessStore, ModelStoreError};
