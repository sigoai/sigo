//! The words in the route of a page that more than one client reads (decision 0227). The same words
//! for TypeScript are in `packages/commands/src/page-routes.ts`, and
//! `packages/golden-vectors/vectors/navigation/pages.json` holds both to one table.

/// One of the three parts of Sigo that the navigation leads to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
#[cfg_attr(feature = "serde", serde(rename_all = "camelCase"))]
pub enum Place {
    Bots,
    Terminals,
    Workspaces,
}

/// `bot` of the page whose first message makes the Bot, so it has no ID yet.
pub const FIRST_BOT: &str = "first";

/// Ends the route of a page that the app returned to by itself.
pub const RESTORED: &str = "&restored=1";

/// Search params that say what was open in a Workspace.
pub const WORKSPACE_CONTENT: &[&str] = &[
    "tab",
    "task",
    "document",
    "project",
    "sharedExplainer",
    "taskView",
    "taskLabel",
    "taskStatus",
];
