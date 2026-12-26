use crate::binding_id::OptionalJsId;
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_types::id::{CoreId, EnvironmentId, SpaceId};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum FilesRailTab {
    #[default]
    Files,
    Changes,
}

impl From<&str> for FilesRailTab {
    fn from(value: &str) -> Self {
        match value {
            "changes" => Self::Changes,
            _ => Self::Files,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum FilesChangesState {
    #[default]
    Loading,
    NotGit,
    Unavailable,
    Ready,
}

impl From<&str> for FilesChangesState {
    fn from(value: &str) -> Self {
        match value {
            "loading" => Self::Loading,
            "notGit" => Self::NotGit,
            "ready" => Self::Ready,
            _ => Self::Unavailable,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum FilePeekSource {
    #[default]
    Rail,
    Terminal,
    Chat,
    Link,
    Pane,
}

impl From<&str> for FilePeekSource {
    fn from(value: &str) -> Self {
        match value {
            "terminal" => Self::Terminal,
            "chat" => Self::Chat,
            "link" => Self::Link,
            "pane" => Self::Pane,
            _ => Self::Rail,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum FileViewMode {
    #[default]
    File,
    Diff,
    Preview,
}

impl From<&str> for FileViewMode {
    fn from(value: &str) -> Self {
        match value {
            "diff" => Self::Diff,
            "preview" => Self::Preview,
            _ => Self::File,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum FilePeekKind {
    #[default]
    Text,
    Image,
    Binary,
    Loading,
    Error,
}

impl From<&str> for FilePeekKind {
    fn from(value: &str) -> Self {
        match value {
            "text" => Self::Text,
            "image" => Self::Image,
            "binary" => Self::Binary,
            "loading" => Self::Loading,
            _ => Self::Error,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum FileFreshnessVm {
    #[default]
    Live,
    Offline,
    Deleted,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum FileChangeStatus {
    #[prop(rename = "A")]
    #[serde(rename = "A")]
    Added,
    #[default]
    #[prop(rename = "M")]
    #[serde(rename = "M")]
    Modified,
    #[prop(rename = "D")]
    #[serde(rename = "D")]
    Deleted,
}

impl FileChangeStatus {
    pub(crate) fn from_code(code: &str) -> Option<Self> {
        match code {
            "A" => Some(Self::Added),
            "M" => Some(Self::Modified),
            "D" => Some(Self::Deleted),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct FilesDirectoryVm {
    pub expanded: bool,
    pub loading: bool,
    /// The rows of this folder are known, so it opens also while its computer is away.
    pub listed: bool,
}

// The NSH view uses a nullable folder. The files.snapshot automation reply keeps its flat fields.
mod directory_wire {
    use super::FilesDirectoryVm;
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    #[derive(Serialize, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct DirectoryWire {
        is_directory: bool,
        #[serde(flatten)]
        directory: FilesDirectoryVm,
    }

    #[expect(
        clippy::ref_option,
        reason = "serde with passes the field by reference"
    )]
    pub(super) fn serialize<S: Serializer>(
        value: &Option<FilesDirectoryVm>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        DirectoryWire {
            is_directory: value.is_some(),
            directory: value.clone().unwrap_or_default(),
        }
        .serialize(serializer)
    }

    pub(super) fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Option<FilesDirectoryVm>, D::Error> {
        let wire = DirectoryWire::deserialize(deserializer)?;
        Ok(wire.is_directory.then_some(wire.directory))
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct FilesRailEntrySliceVm {
    pub path: String,
    pub name: String,
    #[serde(flatten, with = "directory_wire")]
    pub directory: Option<FilesDirectoryVm>,
    pub depth: u32,
    pub git_status: Option<FileChangeStatus>,
    pub contains_changes: bool,
    pub ignored: bool,
    pub live_agent: Option<String>,
    pub match_start: Option<u32>,
    pub match_end: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct FilesChangeEntrySliceVm {
    pub path: String,
    pub name: String,
    pub dir: String,
    pub status: FileChangeStatus,
    pub untracked: bool,
    pub added: u64,
    pub removed: u64,
    pub binary: bool,
    pub live_agent: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct FilesRootVm {
    pub is_git_repo: bool,
    pub is_local: bool,
    pub pinned: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct FilesFilterVm {
    #[serde(rename = "filterOpen")]
    pub open: bool,
    #[serde(rename = "filterQuery")]
    pub query: String,
    #[serde(rename = "filterTotalMatches")]
    pub total_matches: Option<u64>,
    #[serde(rename = "filterTruncated")]
    pub truncated: bool,
    /// The most matches that are listed.
    #[serde(rename = "filterLimit")]
    pub limit: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct FilesRailSliceVm {
    pub open: bool,
    pub active_tab: FilesRailTab,
    pub environment_id: OptionalJsId<EnvironmentId>,
    pub core_id: OptionalJsId<CoreId>,
    pub space_id: OptionalJsId<SpaceId>,
    pub root_handle: String,
    pub root_name: String,
    pub root_detail: String,
    pub root_path: String,
    #[serde(flatten)]
    pub root: FilesRootVm,
    pub offline: bool,
    pub offline_title: String,
    pub offline_detail: String,
    pub loading: bool,
    #[serde(flatten)]
    pub filter: FilesFilterVm,
    pub selected_path: Option<String>,
    pub entries: Vec<FilesRailEntrySliceVm>,
    pub changes: Vec<FilesChangeEntrySliceVm>,
    pub changes_state: FilesChangesState,
    pub changes_file_count: u64,
    pub changes_added: u64,
    pub changes_removed: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
pub struct FileLineRangeVm {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct FileViewsVm {
    pub has_diff: bool,
    pub is_markdown: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct FileActionsVm {
    pub is_local: bool,
    pub can_open_externally: bool,
    pub can_pin_as_pane: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct FilePeekSliceVm {
    pub open: bool,
    pub source: FilePeekSource,
    pub environment_id: OptionalJsId<EnvironmentId>,
    pub core_id: OptionalJsId<CoreId>,
    pub root_handle: String,
    pub path: String,
    pub resolved_path: String,
    pub name: String,
    pub dir: String,
    pub view_mode: FileViewMode,
    #[serde(flatten)]
    pub views: FileViewsVm,
    pub kind: FilePeekKind,
    pub freshness: FileFreshnessVm,
    pub mime: String,
    pub content: String,
    pub image_id: Option<u64>,
    pub written_lines: Vec<FileLineRangeVm>,
    pub diff_patch: String,
    pub added: u64,
    pub removed: u64,
    pub line_count: u64,
    pub total_line_count: u64,
    pub truncated: bool,
    pub size_bytes: u64,
    #[serde(flatten)]
    pub actions: FileActionsVm,
    pub live_agent: Option<String>,
    pub origin_label: Option<String>,
    pub highlight_line: Option<u32>,
    pub highlight_column: Option<u32>,
    pub error: Option<String>,
}
