//! What a page finds for the native Command palette (ADR-0065).

use serde::{Deserialize, Serialize};

use crate::id::{WorkspaceEntityId, WorkspaceId};

/// A label of a Task, as the page sends it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteWebResultLabel {
    pub name: String,
    pub color: String,
}

/// What a page finds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PaletteWebResultKind {
    Task,
    Project,
    Document,
    Explainer,
}

impl PaletteWebResultKind {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Task => "task",
            Self::Project => "project",
            Self::Document => "document",
            Self::Explainer => "explainer",
        }
    }
}

/// Web-owned entity (Task, Project, Document, Explainer) returned over `sigo.desktop_bridge.v1` for the
/// Command palette (`SIGO-1106`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteWebResultItem {
    pub kind: PaletteWebResultKind,
    pub id: WorkspaceEntityId,
    pub title: String,
    pub subtitle: String,
    pub route: String,
    pub workspace_id: Option<WorkspaceId>,
    pub workspace_name: String,
    pub unread: bool,
    /// The labels that the page found a Task by, when its title is not enough.
    pub labels: Vec<PaletteWebResultLabel>,
}
