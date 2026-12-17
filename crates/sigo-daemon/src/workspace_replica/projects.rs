//! Canonical Workspace Project domain types, validation, repository normalization,
//! link reference resolution, optimistic overlay, progress calculation, and Protobuf
//! conversions matching `@sigo/workspaces/contract` and `@sigo/tasks/contract`.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sigo_protocol::workspaces::v1::{ProjectEntry, ProjectProgressEntry};
use sigo_service_client::workspaces::WorkspaceRole;
use url::Url;

use super::types::{
    ReplicaValidationError, TaskProjectContext, TaskRow, TaskStatusCategory, TaskStatusRow,
    is_valid_iso_date,
};

pub const CREATE_PROJECT_MUTATION: &str = "projects.create";
pub const UPDATE_PROJECT_MUTATION: &str = "projects.update";
pub const DELETE_PROJECT_MUTATION: &str = "projects.delete";
pub const RESTORE_PROJECT_MUTATION: &str = "projects.restore";

/// 30 days in milliseconds (matches `PROJECT_RESTORE_WINDOW_MS`).
pub const PROJECT_RESTORE_WINDOW_MS: i64 = 30 * 24 * 60 * 60 * 1000;
pub const MAX_PROJECT_BRIEF_BYTES: usize = 512 * 1024;
pub const MAX_PROJECT_REPOSITORIES: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjectStatus {
    Backlog,
    Planned,
    InProgress,
    Paused,
    Completed,
    Canceled,
}

impl ProjectStatus {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "backlog" => Some(Self::Backlog),
            "planned" => Some(Self::Planned),
            "in_progress" => Some(Self::InProgress),
            "paused" => Some(Self::Paused),
            "completed" => Some(Self::Completed),
            "canceled" => Some(Self::Canceled),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Backlog => "backlog",
            Self::Planned => "planned",
            Self::InProgress => "in_progress",
            Self::Paused => "paused",
            Self::Completed => "completed",
            Self::Canceled => "canceled",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Backlog => "Backlog",
            Self::Planned => "Planned",
            Self::InProgress => "In progress",
            Self::Paused => "Paused",
            Self::Completed => "Completed",
            Self::Canceled => "Canceled",
        }
    }

    pub fn sort_order(self) -> u8 {
        match self {
            Self::InProgress => 0,
            Self::Planned => 1,
            Self::Backlog => 2,
            Self::Paused => 3,
            Self::Completed => 4,
            Self::Canceled => 5,
        }
    }

    pub fn is_closed(self) -> bool {
        matches!(self, Self::Completed | Self::Canceled)
    }
}

fn default_project_color() -> String {
    "tile-1".to_owned()
}

/// Full Workspace Project row matching `canonicalWorkspaceProjectSchema` and `workspaceProjectSchema`.
///
/// Every field always serializes (using `null` for `None`) to match `docs/cli-output.schema.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceProject {
    pub id: String,
    #[serde(default)]
    pub short_id: String,
    pub name: String,
    pub summary: String,
    pub icon: Option<String>,
    #[serde(default = "default_project_color")]
    pub color: String,
    #[serde(default)]
    pub brief_markdown: String,
    pub status: ProjectStatus,
    pub lead_account_id: Option<String>,
    pub target_date: Option<String>,
    pub repositories: Vec<String>,
    #[serde(default)]
    pub created_by: Option<String>,
    pub created_at: i64,
    #[serde(default)]
    pub started_at: Option<i64>,
    #[serde(default)]
    pub closed_at: Option<i64>,
    #[serde(default)]
    pub deleted_at: Option<i64>,
    #[serde(default)]
    pub deleted_by: Option<String>,
    #[serde(default)]
    pub deleted_by_name: Option<String>,
    pub updated_at: i64,
}

impl WorkspaceProject {
    /// Ensures `short_id` is populated from `id` when deserialized from a legacy row.
    pub fn with_default_short_id(mut self) -> Self {
        if self.short_id.is_empty() {
            self.short_id = project_short_id(&self.id);
        }
        self
    }

    pub fn into_task_context(self) -> Option<TaskProjectContext> {
        if self.deleted_at.is_some() {
            return None;
        }
        Some(TaskProjectContext {
            id: self.id,
            brief_markdown: self.brief_markdown,
            default_repository: self.repositories.into_iter().next(),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectProgress {
    pub completed: i64,
    pub total: i64,
    pub ratio: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProjectLinkLookup {
    Id(String),
    ShortId(String),
}

#[derive(Debug, Clone, Default)]
pub struct ProjectUpdateFields {
    pub name: Option<String>,
    pub summary: Option<String>,
    pub icon: Option<Option<String>>,
    pub color: Option<String>,
    pub status: Option<ProjectStatus>,
    pub lead_account_id: Option<Option<String>>,
    pub target_date: Option<Option<String>>,
    pub repositories: Option<Vec<String>>,
}

impl ProjectUpdateFields {
    pub fn is_empty(&self) -> bool {
        self.name.is_none()
            && self.summary.is_none()
            && self.icon.is_none()
            && self.color.is_none()
            && self.status.is_none()
            && self.lead_account_id.is_none()
            && self.target_date.is_none()
            && self.repositories.is_none()
    }
}

#[derive(Debug, Clone)]
pub enum ProjectOverlay {
    Update {
        now: i64,
        fields: ProjectUpdateFields,
    },
    Delete {
        now: i64,
        actor_id: Option<String>,
        actor_name: Option<String>,
    },
    Restore {
        now: i64,
    },
    AutoStart {
        now: i64,
    },
}

/// Validates a hyphenated UUID matching Zod v4 `z.uuid()`.
pub fn is_strict_uuid(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() != 36 || b[8] != b'-' || b[13] != b'-' || b[18] != b'-' || b[23] != b'-' {
        return false;
    }
    for (idx, &ch) in b.iter().enumerate() {
        if matches!(idx, 8 | 13 | 18 | 23) {
            continue;
        }
        if !ch.is_ascii_hexdigit() {
            return false;
        }
    }
    if value.eq_ignore_ascii_case("00000000-0000-0000-0000-000000000000")
        || value.eq_ignore_ascii_case("ffffffff-ffff-ffff-ffff-ffffffffffff")
    {
        return true;
    }
    let version = b[14];
    let variant = b[19].to_ascii_lowercase();
    (b'1'..=b'8').contains(&version) && matches!(variant, b'8' | b'9' | b'a' | b'b')
}

pub fn is_valid_short_id(value: &str) -> bool {
    value.len() == 12
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn project_short_id(id: &str) -> String {
    if id.len() >= 13 && id.is_char_boundary(8) && id.is_char_boundary(9) && id.is_char_boundary(13)
    {
        let mut out = String::with_capacity(12);
        out.push_str(&id[0..8]);
        out.push_str(&id[9..13]);
        out.make_ascii_lowercase();
        out
    } else {
        String::new()
    }
}

pub fn project_restore_deadline(deleted_at: i64) -> i64 {
    deleted_at.saturating_add(PROJECT_RESTORE_WINDOW_MS)
}

pub fn can_restore_project(
    project: &WorkspaceProject,
    account_id: Option<&str>,
    role: WorkspaceRole,
    now: i64,
) -> bool {
    let Some(deleted_at) = project.deleted_at else {
        return false;
    };
    if now >= project_restore_deadline(deleted_at) {
        return false;
    }
    match role {
        WorkspaceRole::Owner => true,
        WorkspaceRole::Member => {
            account_id.is_some() && account_id == project.deleted_by.as_deref()
        }
        WorkspaceRole::Guest => false,
    }
}

pub fn deleted_project_message(project: &WorkspaceProject) -> String {
    match project.deleted_by_name.as_deref().filter(|s| !s.is_empty()) {
        Some(name) => format!("{} was deleted by {name}.", project.name),
        None => format!("{} was deleted.", project.name),
    }
}

/// Checks Unicode General Category `Cf` (Format) codepoints to mirror `/\p{Cf}/u`.
fn is_unicode_format(ch: char) -> bool {
    let cp = ch as u32;
    matches!(
        cp,
        0x00AD
            | 0x0600..=0x0605
            | 0x061C
            | 0x06DD
            | 0x070F
            | 0x0890..=0x0891
            | 0x08E2
            | 0x180E
            | 0x200B..=0x200F
            | 0x202A..=0x202E
            | 0x2060..=0x2064
            | 0x2066..=0x206F
            | 0xFEFF
            | 0xFFF9..=0xFFFB
            | 0x110BD
            | 0x110CD
            | 0x13430..=0x1343F
            | 0x1BCA0..=0x1BCA3
            | 0x1D173..=0x1D17A
            | 0xE0001
            | 0xE0020..=0xE007F
    )
}

fn has_control_or_format(s: &str) -> bool {
    s.chars().any(|ch| ch.is_control() || is_unicode_format(ch))
}

pub fn is_valid_workspace_color(value: &str) -> bool {
    matches!(value, "tile-1" | "tile-2" | "tile-3" | "tile-4")
}

pub fn is_valid_project_name(raw: &str) -> bool {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    (1..=120).contains(&count) && !has_control_or_format(trimmed)
}

pub fn is_valid_project_summary(raw: &str) -> bool {
    let trimmed = raw.trim();
    trimmed.chars().count() <= 300 && !has_control_or_format(trimmed)
}

pub fn is_valid_project_icon(raw: &str) -> bool {
    let trimmed = raw.trim();
    let bytes = trimmed.as_bytes();
    if bytes.is_empty() || bytes.len() > 48 {
        return false;
    }
    bytes[0].is_ascii_lowercase()
        && bytes[1..]
            .iter()
            .all(|&b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub fn is_valid_account_id(raw: &str) -> bool {
    !raw.is_empty() && raw.chars().count() <= 128
}

fn is_valid_hostname_label(label: &str) -> bool {
    !label.is_empty()
        && label
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn is_valid_remote_hostname(host: &str) -> bool {
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    let mut parts = host.split('.');
    let Some(first) = parts.next() else {
        return false;
    };
    let mut count = 1usize;
    if !is_valid_hostname_label(first) {
        return false;
    }
    for part in parts {
        if !is_valid_hostname_label(part) {
            return false;
        }
        count += 1;
    }
    count >= 2
}

fn parse_scp_remote(value: &str) -> Option<(&str, &str)> {
    let rest = if value.len() >= 4 && value[..4].eq_ignore_ascii_case("git@") {
        &value[4..]
    } else {
        return None;
    };
    let (host, path) = rest.split_once(':')?;
    if host.is_empty()
        || path.is_empty()
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
    {
        return None;
    }
    Some((host, path))
}

fn has_host_prefix_slash(raw: &str) -> bool {
    let Some((prefix, _)) = raw.split_once('/') else {
        return false;
    };
    if prefix.is_empty() {
        return false;
    }
    let (host_part, port_part) = match prefix.split_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (prefix, None),
    };
    if host_part.is_empty()
        || !host_part
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
    {
        return false;
    }
    if let Some(port) = port_part
        && (port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()))
    {
        return false;
    }
    true
}

fn is_valid_repo_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix('/') else {
        return false;
    };
    if rest.is_empty() {
        return false;
    }
    for segment in rest.split('/') {
        let bytes = segment.as_bytes();
        if bytes.is_empty() {
            return false;
        }
        if !(bytes[0].is_ascii_alphanumeric() || bytes[0] == b'_' || bytes[0] == b'-') {
            return false;
        }
        if !bytes[1..]
            .iter()
            .all(|&b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        {
            return false;
        }
    }
    true
}

/// Normalizes a Git remote reference into canonical `<host>/<path>` form matching
/// `projectRepositorySchema` / `normalizeProjectRepository` in `project-contract.ts`.
pub fn normalize_project_repository(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 512 {
        return None;
    }
    let raw = if let Some((host, path)) = parse_scp_remote(trimmed) {
        format!("ssh://git@{host}/{path}")
    } else {
        trimmed.to_owned()
    };
    if !raw.contains("://") && !has_host_prefix_slash(&raw) {
        return None;
    }
    let parse_input = if raw.contains("://") {
        raw
    } else {
        format!("https://{raw}")
    };
    let remote = Url::parse(&parse_input).ok()?;
    let scheme = remote.scheme();
    if !matches!(scheme, "https" | "http" | "ssh" | "git") {
        return None;
    }
    let hostname = remote.host_str()?;
    if !is_valid_remote_hostname(hostname) {
        return None;
    }
    if remote.password().is_some() {
        return None;
    }
    if !remote.username().is_empty() && scheme != "ssh" {
        return None;
    }
    if remote.query().is_some_and(|q| !q.is_empty())
        || remote.fragment().is_some_and(|f| !f.is_empty())
    {
        return None;
    }
    // Reject empty `?` or `#` suffixes as well (invalid in Git remotes).
    if remote.query().is_some() || remote.fragment().is_some() {
        return None;
    }

    let mut path = remote.path().trim_end_matches('/');
    while path.len() >= 4 && path[path.len() - 4..].eq_ignore_ascii_case(".git") {
        path = &path[..path.len() - 4];
    }
    if !is_valid_repo_path(path) {
        return None;
    }

    let host = match remote.port() {
        Some(port) => format!("{hostname}:{port}"),
        None => hostname.to_owned(),
    };
    let canonical = format!("{host}{path}");
    if canonical.chars().count() > 512 {
        return None;
    }
    Some(canonical)
}

/// Normalizes and deduplicates a list of repository references preserving insertion order.
pub fn normalize_project_repositories(
    raw: &[String],
) -> Result<Vec<String>, ReplicaValidationError> {
    if raw.len() > MAX_PROJECT_REPOSITORIES {
        return Err(ReplicaValidationError::Rule("too many repositories"));
    }
    let mut seen = HashSet::with_capacity(raw.len());
    let mut out = Vec::with_capacity(raw.len());
    for entry in raw {
        let canonical = normalize_project_repository(entry).ok_or(ReplicaValidationError::Rule(
            "Enter a repository Git remote.",
        ))?;
        if seen.insert(canonical.clone()) {
            out.push(canonical);
        }
    }
    Ok(out)
}

/// Validates and normalizes a `projects.create` payload matching `createProjectInputSchema`.
pub fn normalize_create_project_payload(payload: &Value) -> Result<Value, ReplicaValidationError> {
    let obj = payload
        .as_object()
        .ok_or(ReplicaValidationError::Rule("payload must be an object"))?;
    for key in obj.keys() {
        if !matches!(
            key.as_str(),
            "id" | "name"
                | "summary"
                | "icon"
                | "color"
                | "status"
                | "leadAccountId"
                | "targetDate"
                | "repositories"
                | "briefMarkdown"
        ) {
            return Err(ReplicaValidationError::UnexpectedField(key.clone()));
        }
    }
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| is_strict_uuid(s))
        .ok_or(ReplicaValidationError::Rule("invalid project id"))?;
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| is_valid_project_name(s))
        .map(|s| s.trim().to_owned())
        .ok_or(ReplicaValidationError::Rule("invalid project name"))?;

    let mut out = Map::new();
    out.insert("id".to_owned(), Value::String(id.to_owned()));
    out.insert("name".to_owned(), Value::String(name));

    normalize_optional_project_fields(obj, &mut out)?;

    if let Some(brief_val) = obj.get("briefMarkdown") {
        let brief = brief_val.as_str().ok_or(ReplicaValidationError::Rule(
            "briefMarkdown must be a string",
        ))?;
        if brief.len() > MAX_PROJECT_BRIEF_BYTES {
            return Err(ReplicaValidationError::Rule("briefMarkdown exceeds 512 KB"));
        }
        out.insert("briefMarkdown".to_owned(), Value::String(brief.to_owned()));
    }

    Ok(Value::Object(out))
}

/// Validates and normalizes a `projects.update` payload matching `updateProjectInputSchema`.
pub fn normalize_update_project_payload(payload: &Value) -> Result<Value, ReplicaValidationError> {
    let obj = payload
        .as_object()
        .ok_or(ReplicaValidationError::Rule("payload must be an object"))?;
    for key in obj.keys() {
        if !matches!(
            key.as_str(),
            "id" | "name"
                | "summary"
                | "icon"
                | "color"
                | "status"
                | "leadAccountId"
                | "targetDate"
                | "repositories"
        ) {
            return Err(ReplicaValidationError::UnexpectedField(key.clone()));
        }
    }
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| is_strict_uuid(s))
        .ok_or(ReplicaValidationError::Rule("invalid project id"))?;

    let mut out = Map::new();
    out.insert("id".to_owned(), Value::String(id.to_owned()));

    if let Some(name_val) = obj.get("name") {
        let name = name_val
            .as_str()
            .filter(|s| is_valid_project_name(s))
            .map(|s| s.trim().to_owned())
            .ok_or(ReplicaValidationError::Rule("invalid project name"))?;
        out.insert("name".to_owned(), Value::String(name));
    }

    normalize_optional_project_fields(obj, &mut out)?;

    if out.len() <= 1 {
        return Err(ReplicaValidationError::Rule(
            "update requires at least one field",
        ));
    }
    Ok(Value::Object(out))
}

/// Validates a `projects.delete` or `projects.restore` payload matching `projectLifecycleInputSchema`.
pub fn validate_project_lifecycle_payload(payload: &Value) -> Result<(), ReplicaValidationError> {
    let obj = payload
        .as_object()
        .ok_or(ReplicaValidationError::Rule("payload must be an object"))?;
    if obj.len() != 1 || !obj.contains_key("id") {
        return Err(ReplicaValidationError::Rule(
            "lifecycle payload must contain only id",
        ));
    }
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .ok_or(ReplicaValidationError::Rule("missing id"))?;
    if !is_strict_uuid(id) {
        return Err(ReplicaValidationError::Rule("invalid project id"));
    }
    Ok(())
}

fn normalize_optional_project_fields(
    obj: &Map<String, Value>,
    out: &mut Map<String, Value>,
) -> Result<(), ReplicaValidationError> {
    if let Some(val) = obj.get("summary") {
        let summary = val
            .as_str()
            .filter(|s| is_valid_project_summary(s))
            .map(|s| s.trim().to_owned())
            .ok_or(ReplicaValidationError::Rule("invalid summary"))?;
        out.insert("summary".to_owned(), Value::String(summary));
    }
    if let Some(val) = obj.get("icon") {
        if val.is_null() {
            out.insert("icon".to_owned(), Value::Null);
        } else {
            let icon = val
                .as_str()
                .filter(|s| is_valid_project_icon(s))
                .map(|s| s.trim().to_owned())
                .ok_or(ReplicaValidationError::Rule("invalid icon"))?;
            out.insert("icon".to_owned(), Value::String(icon));
        }
    }
    if let Some(val) = obj.get("color") {
        let color = val
            .as_str()
            .filter(|s| is_valid_workspace_color(s))
            .ok_or(ReplicaValidationError::Rule("invalid color"))?;
        out.insert("color".to_owned(), Value::String(color.to_owned()));
    }
    if let Some(val) = obj.get("status") {
        let status = val
            .as_str()
            .filter(|s| ProjectStatus::parse(s).is_some())
            .ok_or(ReplicaValidationError::Rule("invalid status"))?;
        out.insert("status".to_owned(), Value::String(status.to_owned()));
    }
    if let Some(val) = obj.get("leadAccountId") {
        if val.is_null() {
            out.insert("leadAccountId".to_owned(), Value::Null);
        } else {
            let lead = val
                .as_str()
                .filter(|s| is_valid_account_id(s))
                .ok_or(ReplicaValidationError::Rule("invalid leadAccountId"))?;
            out.insert("leadAccountId".to_owned(), Value::String(lead.to_owned()));
        }
    }
    if let Some(val) = obj.get("targetDate") {
        if val.is_null() {
            out.insert("targetDate".to_owned(), Value::Null);
        } else {
            let date = val
                .as_str()
                .filter(|s| is_valid_iso_date(s))
                .ok_or(ReplicaValidationError::Rule("invalid targetDate"))?;
            out.insert("targetDate".to_owned(), Value::String(date.to_owned()));
        }
    }
    if let Some(val) = obj.get("repositories") {
        let arr = val.as_array().ok_or(ReplicaValidationError::Rule(
            "repositories must be an array",
        ))?;
        let mut raw_repos = Vec::with_capacity(arr.len());
        for item in arr {
            let s = item
                .as_str()
                .ok_or(ReplicaValidationError::Rule("repository must be a string"))?;
            raw_repos.push(s.to_owned());
        }
        let normalized = normalize_project_repositories(&raw_repos)?;
        out.insert(
            "repositories".to_owned(),
            Value::Array(normalized.into_iter().map(Value::String).collect()),
        );
    }
    Ok(())
}

pub fn validate_project_mutation(
    mutation_type: &str,
    payload: &Value,
) -> Result<(), ReplicaValidationError> {
    match mutation_type {
        CREATE_PROJECT_MUTATION => normalize_create_project_payload(payload).map(|_| ()),
        UPDATE_PROJECT_MUTATION => normalize_update_project_payload(payload).map(|_| ()),
        DELETE_PROJECT_MUTATION | RESTORE_PROJECT_MUTATION => {
            validate_project_lifecycle_payload(payload)
        }
        other => Err(ReplicaValidationError::UnsupportedProjectMutation(
            other.to_owned(),
        )),
    }
}

/// Constructs an optimistic `WorkspaceProject` from a `projects.create` payload matching
/// `createWorkspaceProject` in `project-contract.ts`.
pub fn create_workspace_project_from_payload(
    payload: &Value,
    actor_id: Option<&str>,
    now: i64,
) -> Option<WorkspaceProject> {
    let normalized = normalize_create_project_payload(payload).ok()?;
    let obj = normalized.as_object()?;
    let id = obj.get("id")?.as_str()?.to_owned();
    let short_id = project_short_id(&id);
    let name = obj.get("name")?.as_str()?.to_owned();
    let summary = obj
        .get("summary")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let icon = obj
        .get("icon")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let color = obj
        .get("color")
        .and_then(Value::as_str)
        .unwrap_or("tile-1")
        .to_owned();
    let brief_markdown = obj
        .get("briefMarkdown")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let status = obj
        .get("status")
        .and_then(Value::as_str)
        .and_then(ProjectStatus::parse)
        .unwrap_or(ProjectStatus::Planned);
    let lead_account_id = match obj.get("leadAccountId") {
        None => actor_id.map(ToOwned::to_owned),
        Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(_) => None,
    };
    let target_date = obj
        .get("targetDate")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let repositories = obj
        .get("repositories")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToOwned::to_owned)
                .collect()
        })
        .unwrap_or_default();

    Some(WorkspaceProject {
        id,
        short_id,
        name,
        summary,
        icon,
        color,
        brief_markdown,
        status,
        lead_account_id,
        target_date,
        repositories,
        created_by: actor_id.map(ToOwned::to_owned),
        created_at: now,
        started_at: (status == ProjectStatus::InProgress).then_some(now),
        closed_at: status.is_closed().then_some(now),
        deleted_at: None,
        deleted_by: None,
        deleted_by_name: None,
        updated_at: now,
    })
}

pub fn update_fields_from_payload(payload: &Value) -> Option<ProjectUpdateFields> {
    let normalized = normalize_update_project_payload(payload).ok()?;
    let obj = normalized.as_object()?;
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let summary = obj
        .get("summary")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let icon = obj.get("icon").map(|v| v.as_str().map(ToOwned::to_owned));
    let color = obj
        .get("color")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let status = obj
        .get("status")
        .and_then(Value::as_str)
        .and_then(ProjectStatus::parse);
    let lead_account_id = obj
        .get("leadAccountId")
        .map(|v| v.as_str().map(ToOwned::to_owned));
    let target_date = obj
        .get("targetDate")
        .map(|v| v.as_str().map(ToOwned::to_owned));
    let repositories = obj
        .get("repositories")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToOwned::to_owned)
                .collect()
        });
    Some(ProjectUpdateFields {
        name,
        summary,
        icon,
        color,
        status,
        lead_account_id,
        target_date,
        repositories,
    })
}

pub fn update_workspace_project(
    project: &WorkspaceProject,
    fields: &ProjectUpdateFields,
    now: i64,
) -> WorkspaceProject {
    let status = fields.status.unwrap_or(project.status);
    let is_closed = status.is_closed();
    let status_changed_at = (status != project.status).then_some(now);

    WorkspaceProject {
        id: project.id.clone(),
        short_id: project.short_id.clone(),
        name: fields.name.clone().unwrap_or_else(|| project.name.clone()),
        summary: fields
            .summary
            .clone()
            .unwrap_or_else(|| project.summary.clone()),
        icon: match &fields.icon {
            Some(v) => v.clone(),
            None => project.icon.clone(),
        },
        color: fields
            .color
            .clone()
            .unwrap_or_else(|| project.color.clone()),
        brief_markdown: project.brief_markdown.clone(),
        status,
        lead_account_id: match &fields.lead_account_id {
            Some(v) => v.clone(),
            None => project.lead_account_id.clone(),
        },
        target_date: match &fields.target_date {
            Some(v) => v.clone(),
            None => project.target_date.clone(),
        },
        repositories: fields
            .repositories
            .clone()
            .unwrap_or_else(|| project.repositories.clone()),
        created_by: project.created_by.clone(),
        created_at: project.created_at,
        started_at: project.started_at.or_else(|| {
            (status == ProjectStatus::InProgress)
                .then_some(status_changed_at)
                .flatten()
        }),
        closed_at: if is_closed {
            project.closed_at.or(status_changed_at)
        } else {
            None
        },
        deleted_at: project.deleted_at,
        deleted_by: project.deleted_by.clone(),
        deleted_by_name: project.deleted_by_name.clone(),
        updated_at: now,
    }
}

pub fn apply_project_overlay(
    project: &WorkspaceProject,
    overlay: ProjectOverlay,
) -> WorkspaceProject {
    match overlay {
        ProjectOverlay::Restore { now } => {
            if project.deleted_at.is_none() {
                return project.clone();
            }
            let mut next = project.clone();
            next.deleted_at = None;
            next.deleted_by = None;
            next.deleted_by_name = None;
            next.updated_at = now.max(project.updated_at);
            next
        }
        ProjectOverlay::Update { now, fields } => {
            if project.deleted_at.is_some() {
                return project.clone();
            }
            let mut next = update_workspace_project(project, &fields, now);
            next.updated_at = now.max(project.updated_at);
            next
        }
        ProjectOverlay::Delete {
            now,
            actor_id,
            actor_name,
        } => {
            if project.deleted_at.is_some() {
                return project.clone();
            }
            let mut next = project.clone();
            next.deleted_at = Some(now);
            next.deleted_by = actor_id;
            next.deleted_by_name = actor_name;
            next.updated_at = now.max(project.updated_at);
            next
        }
        ProjectOverlay::AutoStart { now } => {
            if project.deleted_at.is_some() {
                return project.clone();
            }
            if !matches!(
                project.status,
                ProjectStatus::Backlog | ProjectStatus::Planned
            ) {
                return project.clone();
            }
            let fields = ProjectUpdateFields {
                status: Some(ProjectStatus::InProgress),
                ..Default::default()
            };
            let mut next = update_workspace_project(project, &fields, now);
            next.updated_at = now.max(project.updated_at);
            next
        }
    }
}

/// Parses a Project link reference into an exact UUID or 12-hex short ID lookup
/// matching `parseProjectLinkReference` in `project-links.ts`.
pub fn parse_project_link_reference(reference: &str) -> Option<ProjectLinkLookup> {
    let normalized = reference.to_lowercase();
    if is_strict_uuid(&normalized) {
        return Some(ProjectLinkLookup::Id(normalized));
    }
    let short_id = normalized.rsplit('-').next()?;
    if is_valid_short_id(short_id) {
        return Some(ProjectLinkLookup::ShortId(short_id.to_owned()));
    }
    None
}

/// Strips common Latin diacritics to approximate NFKD + `\p{Mark}` removal for URL slugs.
fn ascii_base_for_slug(ch: char) -> Option<char> {
    if ch.is_ascii_alphanumeric() {
        return Some(ch.to_ascii_lowercase());
    }
    match ch {
        'À'..='Å' | 'à'..='å' | 'Ā'..='ą' => Some('a'),
        'Ç' | 'ç' | 'Ć'..='č' => Some('c'),
        'Ď'..='đ' => Some('d'),
        'È'..='Ë' | 'è'..='ë' | 'Ē'..='ě' => Some('e'),
        'Ĝ'..='ģ' => Some('g'),
        'Ĥ'..='ħ' => Some('h'),
        'Ì'..='Ï' | 'ì'..='ï' | 'Ĩ'..='ı' => Some('i'),
        'Ĵ' | 'ĵ' => Some('j'),
        'Ķ' | 'ķ' => Some('k'),
        'Ĺ'..='ł' => Some('l'),
        'Ñ' | 'ñ' | 'Ń'..='ň' => Some('n'),
        'Ò'..='Ö' | 'Ø' | 'ò'..='ö' | 'ø' | 'Ō'..='ő' => Some('o'),
        'Ŕ'..='ř' => Some('r'),
        'Ś'..='š' => Some('s'),
        'Ţ'..='ŧ' => Some('t'),
        'Ù'..='Ü' | 'ù'..='ü' | 'Ũ'..='ų' => Some('u'),
        'Ŵ' | 'ŵ' => Some('w'),
        'Ý' | 'ý' | 'ÿ' | 'Ŷ'..='Ÿ' => Some('y'),
        'Ź'..='ž' => Some('z'),
        _ => None,
    }
}

fn is_combining_mark(ch: char) -> bool {
    let cp = ch as u32;
    matches!(
        cp,
        0x0300..=0x036F | 0x1AB0..=0x1AFF | 0x1DC0..=0x1DFF | 0x20D0..=0x20FF | 0xFE20..=0xFE2F
    )
}

/// Builds a canonical `<slug>-<shortId>` link reference with `fallback` when the slug is empty
/// or the combined string is UUID-shaped.
pub(crate) fn slugify_link_reference(name: &str, short_id: &str, fallback: &str) -> String {
    let mut slug = String::new();
    let mut prev_hyphen = true;
    for ch in name.chars() {
        if is_combining_mark(ch) {
            continue;
        }
        if let Some(base) = ascii_base_for_slug(ch) {
            slug.push(base);
            prev_hyphen = false;
        } else if !prev_hyphen {
            slug.push('-');
            prev_hyphen = true;
        }
    }
    let slug = slug.trim_matches('-');
    let short_lower = short_id.to_ascii_lowercase();
    let reference = if slug.is_empty() {
        format!("{fallback}-{short_lower}")
    } else {
        format!("{slug}-{short_lower}")
    };
    if is_strict_uuid(&reference) {
        format!("{fallback}-{reference}")
    } else {
        reference
    }
}

/// Builds the canonical URL/CLI link reference matching `projectLinkReference` in `project-links.ts`.
pub fn project_link_reference(name: &str, short_id: &str) -> String {
    slugify_link_reference(name, short_id, "project")
}

pub fn find_linked_project<'a>(
    projects: &'a [WorkspaceProject],
    reference: &str,
) -> Option<&'a WorkspaceProject> {
    match parse_project_link_reference(reference)? {
        ProjectLinkLookup::Id(id) => projects.iter().find(|p| p.id == id),
        ProjectLinkLookup::ShortId(short) => projects.iter().find(|p| p.short_id == short),
    }
}

/// Resolves a Project reference by UUID, `<slug>-<shortId>`, `<shortId>`, or case-insensitive name
/// (preferring active projects over deleted projects on name collisions), matching
/// `matchingWorkspaceProjects` in `project-contract.ts`.
pub fn matching_workspace_projects<'a>(
    projects: &'a [WorkspaceProject],
    reference: &str,
) -> Vec<&'a WorkspaceProject> {
    let normalized = reference.to_lowercase();
    if let Some(exact) = find_linked_project(projects, &normalized) {
        return vec![exact];
    }
    let matching_names: Vec<&WorkspaceProject> = projects
        .iter()
        .filter(|p| p.name.to_lowercase() == normalized)
        .collect();
    let active: Vec<&WorkspaceProject> = matching_names
        .iter()
        .copied()
        .filter(|p| p.deleted_at.is_none())
        .collect();
    if !active.is_empty() {
        active
    } else {
        matching_names
    }
}

pub fn sort_workspace_projects(projects: &mut [WorkspaceProject]) {
    projects.sort_by(|a, b| {
        a.status
            .sort_order()
            .cmp(&b.status.sort_order())
            .then_with(|| {
                let da = a.target_date.as_deref().unwrap_or("9999-99-99");
                let db = b.target_date.as_deref().unwrap_or("9999-99-99");
                da.cmp(db)
            })
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.id.cmp(&b.id))
    });
}

pub fn calculate_project_progress<I>(categories: I) -> ProjectProgress
where
    I: IntoIterator<Item = TaskStatusCategory>,
{
    let mut completed: i64 = 0;
    let mut total: i64 = 0;
    for category in categories {
        if category == TaskStatusCategory::Canceled {
            continue;
        }
        total += 1;
        if category == TaskStatusCategory::Completed {
            completed += 1;
        }
    }
    ProjectProgress {
        completed,
        total,
        ratio: if total == 0 {
            None
        } else {
            Some(completed as f64 / total as f64)
        },
    }
}

pub fn task_project_progress(
    project_id: &str,
    tasks: &[TaskRow],
    statuses: &[TaskStatusRow],
) -> ProjectProgress {
    let categories: HashMap<&str, TaskStatusCategory> = statuses
        .iter()
        .map(|s| (s.id.as_str(), s.category))
        .collect();
    calculate_project_progress(
        tasks
            .iter()
            .filter(|t| t.project_id.as_deref() == Some(project_id) && t.deleted_at.is_none())
            .map(|t| {
                categories
                    .get(t.status_id.as_str())
                    .copied()
                    .unwrap_or(TaskStatusCategory::Unstarted)
            }),
    )
}

// ---- Protobuf conversions ----

pub fn project_to_proto(project: &WorkspaceProject) -> ProjectEntry {
    ProjectEntry {
        id: project.id.clone(),
        short_id: project.short_id.clone(),
        name: project.name.clone(),
        summary: project.summary.clone(),
        has_icon: project.icon.is_some(),
        icon: project.icon.clone().unwrap_or_default(),
        color: project.color.clone(),
        brief_markdown: project.brief_markdown.clone(),
        status: project.status.as_str().to_owned(),
        has_lead_account_id: project.lead_account_id.is_some(),
        lead_account_id: project.lead_account_id.clone().unwrap_or_default(),
        has_target_date: project.target_date.is_some(),
        target_date: project.target_date.clone().unwrap_or_default(),
        repositories: project.repositories.clone(),
        has_created_by: project.created_by.is_some(),
        created_by: project.created_by.clone().unwrap_or_default(),
        created_at: project.created_at,
        has_started_at: project.started_at.is_some(),
        started_at: project.started_at.unwrap_or(0),
        has_closed_at: project.closed_at.is_some(),
        closed_at: project.closed_at.unwrap_or(0),
        has_deleted_at: project.deleted_at.is_some(),
        deleted_at: project.deleted_at.unwrap_or(0),
        has_deleted_by: project.deleted_by.is_some(),
        deleted_by: project.deleted_by.clone().unwrap_or_default(),
        has_deleted_by_name: project.deleted_by_name.is_some(),
        deleted_by_name: project.deleted_by_name.clone().unwrap_or_default(),
        updated_at: project.updated_at,
    }
}

pub fn project_from_proto(entry: ProjectEntry) -> WorkspaceProject {
    let short_id = if entry.short_id.is_empty() {
        project_short_id(&entry.id)
    } else {
        entry.short_id
    };
    WorkspaceProject {
        id: entry.id,
        short_id,
        name: entry.name,
        summary: entry.summary,
        icon: entry.has_icon.then_some(entry.icon),
        color: if entry.color.is_empty() {
            "tile-1".to_owned()
        } else {
            entry.color
        },
        brief_markdown: entry.brief_markdown,
        status: ProjectStatus::parse(&entry.status).unwrap_or(ProjectStatus::Planned),
        lead_account_id: entry.has_lead_account_id.then_some(entry.lead_account_id),
        target_date: entry.has_target_date.then_some(entry.target_date),
        repositories: entry.repositories,
        created_by: entry.has_created_by.then_some(entry.created_by),
        created_at: entry.created_at,
        started_at: entry.has_started_at.then_some(entry.started_at),
        closed_at: entry.has_closed_at.then_some(entry.closed_at),
        deleted_at: entry.has_deleted_at.then_some(entry.deleted_at),
        deleted_by: entry.has_deleted_by.then_some(entry.deleted_by),
        deleted_by_name: entry.has_deleted_by_name.then_some(entry.deleted_by_name),
        updated_at: entry.updated_at,
    }
}

pub fn project_progress_to_proto(progress: ProjectProgress) -> ProjectProgressEntry {
    ProjectProgressEntry {
        completed: progress.completed,
        total: progress.total,
        has_ratio: progress.ratio.is_some(),
        ratio: progress.ratio.unwrap_or(0.0),
    }
}

pub fn project_progress_from_proto(entry: ProjectProgressEntry) -> ProjectProgress {
    ProjectProgress {
        completed: entry.completed,
        total: entry.total,
        ratio: entry.has_ratio.then_some(entry.ratio),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::workspace_replica::types::default_task_statuses;

    #[test]
    fn normalizes_and_rejects_git_repository_remotes() {
        assert_eq!(
            normalize_project_repository("git@github.com:acme/pay.git"),
            Some("github.com/acme/pay".to_owned())
        );
        assert_eq!(
            normalize_project_repository("https://github.com/acme/pay.git/"),
            Some("github.com/acme/pay".to_owned())
        );
        assert_eq!(
            normalize_project_repository("github.com/acme/pay"),
            Some("github.com/acme/pay".to_owned())
        );
        assert_eq!(
            normalize_project_repository("ssh://git@gitlab.example.com:2222/team/app.git"),
            Some("gitlab.example.com:2222/team/app".to_owned())
        );
        assert_eq!(
            normalize_project_repository("http://localhost:3000/acme/pay"),
            Some("localhost:3000/acme/pay".to_owned())
        );
        // Invalid remotes
        assert_eq!(normalize_project_repository("/github.com/acme/local"), None);
        assert_eq!(
            normalize_project_repository("https://user@github.com/acme/pay"),
            None
        );
        assert_eq!(
            normalize_project_repository("ssh://git:secret@github.com/acme/pay"),
            None
        );
        assert_eq!(
            normalize_project_repository("https://github.com/acme/pay?a=1"),
            None
        );
        assert_eq!(
            normalize_project_repository("https://github.com/acme/pay#main"),
            None
        );
        assert_eq!(
            normalize_project_repository("https://intranet/acme/pay"),
            None
        );
    }

    #[test]
    fn project_link_reference_handles_uuid_shaped_names_and_diacritics() {
        assert_eq!(
            project_link_reference("Payments v2", "000000000001"),
            "payments-v2-000000000001"
        );
        assert_eq!(
            project_link_reference("12345678-1234-4234-8234", "000000000001"),
            "project-12345678-1234-4234-8234-000000000001"
        );
        assert_eq!(
            project_link_reference("Café résumé", "abcdef012345"),
            "cafe-resume-abcdef012345"
        );
        assert_eq!(
            project_link_reference("中文项目", "abcdef012345"),
            "project-abcdef012345"
        );
    }

    #[test]
    fn overlay_handles_update_delete_restore_and_auto_start() {
        let id = "abcdef01-1234-4abc-8abc-123456789abc";
        let created = create_workspace_project_from_payload(
            &json!({ "id": id, "name": "Offline Project", "status": "backlog" }),
            Some("acct_1"),
            1000,
        )
        .expect("valid create payload");
        assert_eq!(created.short_id, "abcdef011234");
        assert_eq!(created.status, ProjectStatus::Backlog);
        assert_eq!(created.lead_account_id.as_deref(), Some("acct_1"));

        let auto_started = apply_project_overlay(&created, ProjectOverlay::AutoStart { now: 1500 });
        assert_eq!(auto_started.status, ProjectStatus::InProgress);
        assert_eq!(auto_started.started_at, Some(1500));

        let deleted = apply_project_overlay(
            &auto_started,
            ProjectOverlay::Delete {
                now: 2000,
                actor_id: Some("acct_1".to_owned()),
                actor_name: Some("Alice".to_owned()),
            },
        );
        assert_eq!(deleted.deleted_at, Some(2000));
        assert_eq!(
            deleted_project_message(&deleted),
            "Offline Project was deleted by Alice."
        );

        // Update on deleted project is ignored by overlay.
        let update_ignored = apply_project_overlay(
            &deleted,
            ProjectOverlay::Update {
                now: 2500,
                fields: ProjectUpdateFields {
                    status: Some(ProjectStatus::Completed),
                    ..Default::default()
                },
            },
        );
        assert_eq!(update_ignored.status, ProjectStatus::InProgress);

        // Restore rules
        assert!(can_restore_project(
            &deleted,
            Some("acct_1"),
            WorkspaceRole::Member,
            2500
        ));
        assert!(!can_restore_project(
            &deleted,
            Some("acct_2"),
            WorkspaceRole::Member,
            2500
        ));
        assert!(can_restore_project(
            &deleted,
            Some("acct_2"),
            WorkspaceRole::Owner,
            2500
        ));
        assert!(!can_restore_project(
            &deleted,
            Some("acct_1"),
            WorkspaceRole::Member,
            2000 + PROJECT_RESTORE_WINDOW_MS
        ));

        let restored = apply_project_overlay(&deleted, ProjectOverlay::Restore { now: 3000 });
        assert_eq!(restored.deleted_at, None);
        assert_eq!(restored.deleted_by, None);
    }

    #[test]
    fn calculates_project_progress_excluding_canceled_and_deleted_tasks() {
        let statuses = default_task_statuses();
        let pid = "11111111-1111-4111-8111-111111111111";
        let make_task = |id: &str, status_id: &str, deleted: Option<i64>| TaskRow {
            id: id.to_owned(),
            number: Some(1),
            identifier: Some("PAY-1".to_owned()),
            title: "t".to_owned(),
            status_id: status_id.to_owned(),
            priority: crate::workspace_replica::types::TaskPriority::None,
            owner_id: None,
            due_date: None,
            description_markdown: String::new(),
            description_source: "client".to_owned(),
            project_id: Some(pid.to_owned()),
            parent_task_id: None,
            sort_key: None,
            created_by: "acct_1".to_owned(),
            created_at: 1,
            updated_at: 1,
            deleted_at: deleted,
            deleted_by: None,
        };
        let tasks = vec![
            make_task("t1", "status_accepted", None),
            make_task("t2", "status_planned", None),
            make_task("t3", "status_duplicate", None),
            make_task("t4", "status_accepted", Some(999)),
        ];
        let progress = task_project_progress(pid, &tasks, &statuses);
        assert_eq!(progress.completed, 1);
        assert_eq!(progress.total, 2);
        assert_eq!(progress.ratio, Some(0.5));
    }

    #[test]
    fn proto_roundtrip_preserves_all_project_fields() {
        let project = create_workspace_project_from_payload(
            &json!({
                "id": "abcdef01-1234-4abc-8abc-123456789abc",
                "name": "Payments v2",
                "summary": "Reconcile payments",
                "icon": "credit-card",
                "color": "tile-3",
                "status": "in_progress",
                "targetDate": "2027-01-14",
                "repositories": ["git@github.com:acme/pay.git"],
                "briefMarkdown": "# Brief"
            }),
            Some("acct_1"),
            1000,
        )
        .expect("project");
        let roundtripped = project_from_proto(project_to_proto(&project));
        assert_eq!(roundtripped, project);
    }
}
