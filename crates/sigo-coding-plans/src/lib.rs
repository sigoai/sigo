//! The coding plans of a computer (ADR-0057): which agents are installed and signed in, and what a Bot
//! without a chosen model answers with.
//!
//! The Runtime owns the model of each Bot (`sigo-model-access`). The Host daemon describes the first
//! Bot while no Runtime runs (ADR-0118), so what both have to say the same way is here.

mod discovery;
mod plans;
mod readiness;

pub use discovery::{login_shell_environment, probe_host_runtimes, target_login_argv};
pub use plans::{
    CLI_SUBSCRIPTION_KINDS, CodingPlanSetup, DetectedCliAgent, brain_adapter_for_cli_kind,
    get_coding_plan_setup, undiscovered_host_runtimes,
};
pub use readiness::{
    LimitedPlan, ModelReadiness, ModelReadinessFix, ModelReadinessState, StoredModelFacts,
    coding_plan_fix, first_bot_readiness, first_ready_plan, model_readiness_to_json, plan_problem,
};
