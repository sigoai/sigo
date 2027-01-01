use crate::short_id::ProjectShortId;
use sigo_types::id::{AccountId, ProjectId};
use std::collections::HashSet;

use serde_json::{Map, Value};
use sigo_service_client::WorkspaceRole;
use url::Url;

use crate::comments::is_agent_name;
use crate::mutations::ReplicaValidationError;
use crate::projects::{
    CREATE_PROJECT_MUTATION, DELETE_PROJECT_MUTATION, MAX_PROJECT_BRIEF_BYTES,
    MAX_PROJECT_REPOSITORIES, PROJECT_RESTORE_WINDOW_MS, ProjectStatus, ProjectUpdateFields,
    RESTORE_PROJECT_MUTATION, UPDATE_PROJECT_MUTATION, WorkspaceProject,
};
use crate::types::is_valid_iso_date;

pub fn is_strict_uuid(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() != 36 || [8, 13, 18, 23].iter().any(|&idx| b.get(idx) != Some(&b'-')) {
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
    let (Some(&version), Some(&variant)) = (b.get(14), b.get(19)) else {
        return false;
    };
    (b'1'..=b'8').contains(&version)
        && matches!(variant.to_ascii_lowercase(), b'8' | b'9' | b'a' | b'b')
}

pub fn is_valid_short_id(value: &str) -> bool {
    value.len() == 12
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn project_short_id(id: &ProjectId) -> ProjectShortId {
    let id = id.as_str();
    if id.len() >= 13 && id.is_char_boundary(8) && id.is_char_boundary(9) && id.is_char_boundary(13)
    {
        let mut out = String::with_capacity(12);
        out.push_str(&id[0..8]);
        out.push_str(&id[9..13]);
        out.make_ascii_lowercase();
        out.into()
    } else {
        ProjectShortId::default()
    }
}

pub fn project_restore_deadline(deleted_at: i64) -> i64 {
    deleted_at.saturating_add(PROJECT_RESTORE_WINDOW_MS)
}

pub fn can_restore_project(
    project: &WorkspaceProject,
    account_id: Option<&AccountId>,
    role: WorkspaceRole,
    now: i64,
) -> bool {
    let Some(deleted_at) = project.deleted_at else {
        return false;
    };
    if now >= project_restore_deadline(deleted_at) {
        return false;
    }
    can_manage_project(project, account_id, role)
}

pub(crate) fn can_manage_project(
    project: &WorkspaceProject,
    account_id: Option<&AccountId>,
    role: WorkspaceRole,
) -> bool {
    match role {
        WorkspaceRole::Owner => true,
        WorkspaceRole::Member => {
            account_id.is_some() && account_id == project.lead_account_id.as_ref()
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
    if bytes.len() > 48 {
        return false;
    }
    let Some((&first, rest)) = bytes.split_first() else {
        return false;
    };
    first.is_ascii_lowercase()
        && rest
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
        let Some((&first, rest)) = segment.as_bytes().split_first() else {
            return false;
        };
        if !(first.is_ascii_alphanumeric() || first == b'_' || first == b'-') {
            return false;
        }
        if !rest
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
                | "via"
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

    if let Some(via) = project_agent(obj)? {
        out.insert("via".to_owned(), via.clone());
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
                | "via"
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
    if let Some(via) = project_agent(obj)? {
        out.insert("via".to_owned(), via.clone());
    }
    Ok(Value::Object(out))
}

fn project_agent(obj: &Map<String, Value>) -> Result<Option<&Value>, ReplicaValidationError> {
    let via = obj.get("via");
    if via.is_some_and(|value| value.as_str().is_none_or(|name| !is_agent_name(name))) {
        return Err(ReplicaValidationError::Rule("invalid Project agent name"));
    }
    Ok(via)
}

/// Validates a `projects.delete` or `projects.restore` payload matching `projectLifecycleInputSchema`.
pub fn validate_project_lifecycle_payload(payload: &Value) -> Result<(), ReplicaValidationError> {
    let obj = payload
        .as_object()
        .ok_or(ReplicaValidationError::Rule("payload must be an object"))?;
    project_agent(obj)?;
    if obj.keys().any(|key| !matches!(key.as_str(), "id" | "via")) {
        return Err(ReplicaValidationError::Rule(
            "unexpected Project lifecycle field",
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
    actor_id: Option<&AccountId>,
    now: i64,
) -> Option<WorkspaceProject> {
    let normalized = normalize_create_project_payload(payload).ok()?;
    let obj = normalized.as_object()?;
    let id = obj.get("id")?.as_str()?.parse().ok()?;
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
        Some(Value::String(s)) => Some(s.parse().ok()?),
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
        .map(|v| v.as_str().and_then(|id| id.parse().ok()));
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
