//! Local Environment identity, account linking, Core selection and their RPC services.

mod access;
mod account_link;
mod computer;
mod computer_update;
mod core_host;
mod core_log_rpc;
mod core_manage;
mod core_probe;
mod environment_service;
mod inbox;
mod restart;
mod supervision_rpc;

pub use access::AccessEnvironment;
pub use account_link::{AccountLinker, load_or_create_environment_id};
pub use computer_update::ComputerUpdates;
pub use core_host::CoreHost;
pub use core_manage::{CoreManagement, CoreManagementDeps, CoreManager};
pub use core_probe::{CoreConfig, CoreReportJson, describe_core_human, format_core_report_json};
pub use environment_service::{Environment, EnvironmentDeps, EnvironmentStream, relay_health};
pub use inbox::InboxCore;
pub use restart::{RestartError, RestartReceipt, RestartRequest};
