//! Layer 3 Workbench domain (ADR-0082): `herdr-app` layout CAS editing, Worktree entrance and
//! repository projection, TerminalDirectory, and Environment projection.
//!
//! Exports only the minimal service facade: handles, `Config`, narrow Port traits, public DTOs,
//! `schema_plan()`, and generated service implementations.

mod catalog;
mod catalog_service;
pub use catalog::{checkout_root, resolve_local_home};
pub use catalog_service::WorkbenchRpcService;
mod config;
mod environment_projection;
mod layout;
mod shell_completion;
mod terminal_directory;
mod worktree;

pub use config::{
    AgentChatHook, AgentLaunchHookPort, AgentProjectionPort, Config, CoreStatePort,
    DocInvalidatedEvent, DocInvalidationReason, EnvironmentScopePort, LocalEnvironment,
};
pub use environment_projection::*;
pub use layout::{LayoutManager, LayoutRpcService, VersionedSnapshot, select_machine_by_id};
pub use terminal_directory::{
    MAX_TERMINAL_IMAGE_BYTES, TerminalDirectoryManager, TerminalDirectoryRpcService,
    TerminalImageType, core_display_name, image_type_for_name, is_valid_upload_name,
    resolve_program, shown_title, trim_preview_screen, valid_terminal_image,
};
pub use worktree::{WorktreeManager, WorktreeRpcService};

/// The Workbench domain owns no SQLite database; migrations live in the host-owned stores.
pub const fn schema_plan() -> Option<&'static sigo_store::SchemaPlan> {
    None
}
