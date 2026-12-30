//! Model Access domain crate (ADR-0082 Layer 3, ADR-0057, ADR-0070, ADR-0072).
//!
//! Owns the LLM provider catalog, credential vault, SSRF guard, provider probes, OAuth/CLI
//! sign-in, and quota/readiness state. The generated `ModelAccessService` implementation receives
//! narrow ports at construction and the Runtime process shell keeps only wiring adapters.

mod catalog;
mod choices;
mod config;
mod conversion;
mod crypto;
mod discovery;
mod endpoint_guard;
mod error;
mod probe;
mod readiness;
mod service;
mod sign_in;
mod store;

pub use catalog::DetectedCliAgent;
pub use config::{
    ActivityLease, ActivityPort, BotExistsPort, CliSeesImages, Config, WorkbenchCall,
};
pub use error::{ModelAccessError, ModelAccessHttpError, ModelTargetError};
pub use readiness::{ModelReadiness, ModelReadinessFix};
pub use service::{ModelAccessRpc, ModelAccessServiceState, ResolvedModelTarget};
pub use store::SaveCredentialInput;

/// Display name for a coding plan, including plans that are no longer ready.
pub fn coding_plan_name(id: &str) -> Option<&'static str> {
    catalog::get_coding_plan_setup(id).map(|plan| plan.display_name)
}

/// Copy-rehearsed schema migration plan for the `model-access` namespace inside `bots.sqlite`.
pub fn schema_plan() -> sigo_store::SchemaPlan {
    store::MODEL_ACCESS_SCHEMA_PLAN
}
