use crate::short_id::ProjectShortId;
use sigo_types::id::{AccountId, ProjectId};

use serde::{Deserialize, Serialize};

use crate::project_validation::{is_strict_uuid, is_valid_short_id, project_short_id};
use crate::types::TaskProjectContext;

pub const ADD_OUTCOME_MUTATION: &str = "projects.addOutcome";
pub const UPDATE_OUTCOME_MUTATION: &str = "projects.updateOutcome";
pub const MOVE_OUTCOME_MUTATION: &str = "projects.moveOutcome";
pub const DELETE_OUTCOME_MUTATION: &str = "projects.deleteOutcome";
pub const MARK_MET_MUTATION: &str = "projects.markMet";
pub const REOPEN_OUTCOME_MUTATION: &str = "projects.reopenOutcome";

pub const ADD_DECISION_MUTATION: &str = "projects.addDecision";
pub const UPDATE_DECISION_MUTATION: &str = "projects.updateDecision";
pub const TAKE_BACK_DECISION_MUTATION: &str = "projects.takeBackDecision";
pub const RESTORE_DECISION_MUTATION: &str = "projects.restoreDecision";

pub const CREATE_PROJECT_MUTATION: &str = "projects.create";
pub const UPDATE_PROJECT_MUTATION: &str = "projects.update";
pub const DELETE_PROJECT_MUTATION: &str = "projects.delete";
pub const RESTORE_PROJECT_MUTATION: &str = "projects.restore";

/// 30 days in milliseconds (matches `PROJECT_RESTORE_WINDOW_MS`).
pub const PROJECT_RESTORE_WINDOW_MS: i64 = 30 * 24 * 60 * 60 * 1000;
pub const MAX_PROJECT_REPOSITORIES: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjectStatus {
    Planned,
    InProgress,
    Paused,
    Completed,
    Canceled,
}

impl ProjectStatus {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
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
            Self::Planned => "planned",
            Self::InProgress => "in_progress",
            Self::Paused => "paused",
            Self::Completed => "completed",
            Self::Canceled => "canceled",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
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
            Self::Paused => 2,
            Self::Completed => 3,
            Self::Canceled => 4,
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
    pub id: ProjectId,
    #[serde(default)]
    pub short_id: ProjectShortId,
    pub name: String,
    pub summary: String,
    pub icon: Option<String>,
    #[serde(default = "default_project_color")]
    pub color: String,
    pub status: ProjectStatus,
    pub lead_account_id: Option<AccountId>,
    pub target_date: Option<String>,
    pub repositories: Vec<String>,
    #[serde(default)]
    pub created_by: Option<AccountId>,
    pub created_at: i64,
    #[serde(default)]
    pub started_at: Option<i64>,
    #[serde(default)]
    pub closed_at: Option<i64>,
    #[serde(default)]
    pub deleted_at: Option<i64>,
    #[serde(default)]
    pub deleted_by: Option<AccountId>,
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
    Id(ProjectId),
    ShortId(ProjectShortId),
}

#[derive(Debug, Clone, Default)]
pub struct ProjectUpdateFields {
    pub name: Option<String>,
    pub summary: Option<String>,
    pub icon: Option<Option<String>>,
    pub color: Option<String>,
    pub status: Option<ProjectStatus>,
    pub lead_account_id: Option<Option<AccountId>>,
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
        actor_id: Option<AccountId>,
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
            if project.status != ProjectStatus::Planned {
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
        return Some(ProjectLinkLookup::Id(normalized.parse().ok()?));
    }
    let short_id = normalized.rsplit('-').next()?;
    if is_valid_short_id(short_id) {
        return Some(ProjectLinkLookup::ShortId(short_id.to_owned().into()));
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
pub(crate) fn slugify_link_reference(name: &str, alias: &str, fallback: &str) -> String {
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
    let short_lower = alias.to_ascii_lowercase();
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
pub fn project_link_reference(name: &str, short_id: &ProjectShortId) -> String {
    slugify_link_reference(name, short_id.as_str(), "project")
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
    if active.is_empty() {
        matching_names
    } else {
        active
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectOutcome {
    pub id: String,
    pub project_id: ProjectId,
    pub sentence: String,
    pub note: Option<String>,
    pub order_key: String,
    pub met_by: Option<AccountId>,
    pub met_at: Option<i64>,
    pub deleted_at: Option<i64>,
}

impl ProjectOutcome {
    pub fn valid(&self) -> bool {
        is_strict_uuid(&self.id)
            && is_strict_uuid(self.project_id.as_str())
            && !self.sentence.trim().is_empty()
            && crate::project_validation::is_valid_project_summary(&self.sentence)
            && self.note.as_deref().is_none_or(|note| {
                !note.trim().is_empty() && crate::project_validation::is_valid_project_summary(note)
            })
            && !self.order_key.is_empty()
            && self
                .order_key
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric())
            && self.met_at.is_some() == self.met_by.is_some()
            && self.met_at.is_none_or(|time| time >= 0)
            && self.deleted_at.is_none_or(|time| time >= 0)
    }
}

pub fn project_outcomes(
    project_id: &ProjectId,
    mut rows: Vec<ProjectOutcome>,
) -> Vec<ProjectOutcome> {
    rows.retain(|row| row.project_id == *project_id && row.deleted_at.is_none());
    rows.sort_by(|a, b| a.order_key.cmp(&b.order_key));
    rows
}

pub fn calculate_project_progress(outcomes: &[ProjectOutcome]) -> ProjectProgress {
    let mut completed: i32 = 0;
    let mut total: i32 = 0;
    for outcome in outcomes.iter().filter(|row| row.deleted_at.is_none()) {
        total += 1;
        if outcome.met_at.is_some() {
            completed += 1;
        }
    }
    ProjectProgress {
        completed: i64::from(completed),
        total: i64::from(total),
        ratio: (total != 0).then(|| f64::from(completed) / f64::from(total)),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDecision {
    pub id: String,
    pub project_id: ProjectId,
    pub text: String,
    pub author_account_id: AccountId,
    pub created_at: i64,
    pub taken_back_at: Option<i64>,
}

fn valid_decision_text(text: &str) -> bool {
    !text.trim().is_empty()
        && text.trim().encode_utf16().count() <= 300
        && crate::project_validation::is_valid_project_summary(text)
}

impl ProjectDecision {
    pub fn valid(&self) -> bool {
        is_strict_uuid(&self.id)
            && is_strict_uuid(self.project_id.as_str())
            && valid_decision_text(&self.text)
            && crate::project_validation::is_valid_account_id(self.author_account_id.as_str())
            && self.created_at >= 0
            && self.taken_back_at.is_none_or(|time| time >= 0)
    }
}

pub fn project_decisions(
    project_id: &ProjectId,
    mut rows: Vec<ProjectDecision>,
) -> Vec<ProjectDecision> {
    rows.retain(|row| row.project_id == *project_id && row.taken_back_at.is_none());
    rows.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.id.cmp(&a.id))
    });
    rows
}

pub(crate) fn validate_outcome_mutation(
    mutation_type: &str,
    obj: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), crate::mutations::ReplicaValidationError> {
    use crate::mutations::{ReplicaValidationError, validate_uuid_field};
    validate_uuid_field(obj, "projectId", true)?;
    validate_uuid_field(obj, "id", true)?;
    let sentence = matches!(
        mutation_type,
        ADD_OUTCOME_MUTATION | UPDATE_OUTCOME_MUTATION
    );
    let position = matches!(mutation_type, ADD_OUTCOME_MUTATION | MOVE_OUTCOME_MUTATION);
    if sentence
        && !obj
            .get("sentence")
            .and_then(serde_json::Value::as_str)
            .is_some_and(|s| {
                !s.trim().is_empty() && crate::project_validation::is_valid_project_summary(s)
            })
    {
        return Err(ReplicaValidationError::Invalid("sentence"));
    }
    if position {
        validate_uuid_field(obj, "beforeId", false)?;
        validate_uuid_field(obj, "afterId", false)?;
        if mutation_type == MOVE_OUTCOME_MUTATION
            && !obj.contains_key("beforeId")
            && !obj.contains_key("afterId")
        {
            return Err(ReplicaValidationError::Rule(
                "choose an outcome to move before or after",
            ));
        }
    }
    for key in obj.keys() {
        match key.as_str() {
            "id" | "projectId" => (),
            "sentence" if sentence => (),
            "beforeId" | "afterId" if position => (),
            _ => return Err(ReplicaValidationError::UnexpectedField(key.clone())),
        }
    }
    Ok(())
}

pub(crate) fn validate_decision_mutation(
    mutation_type: &str,
    obj: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), crate::mutations::ReplicaValidationError> {
    use crate::mutations::{ReplicaValidationError, validate_uuid_field};
    validate_uuid_field(obj, "projectId", true)?;
    validate_uuid_field(obj, "id", true)?;
    let with_text = matches!(
        mutation_type,
        ADD_DECISION_MUTATION | UPDATE_DECISION_MUTATION
    );
    if with_text
        && !obj
            .get("text")
            .and_then(serde_json::Value::as_str)
            .is_some_and(valid_decision_text)
    {
        return Err(ReplicaValidationError::Invalid("text"));
    }
    for key in obj.keys() {
        match key.as_str() {
            "id" | "projectId" => (),
            "text" if with_text => (),
            _ => return Err(ReplicaValidationError::UnexpectedField(key.clone())),
        }
    }
    Ok(())
}
