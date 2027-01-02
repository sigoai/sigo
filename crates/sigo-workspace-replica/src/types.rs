//! Canonical Workspace replica domain types matching `@sigo/tasks/contract` and
//! `@sigo/workspaces/contract`.

use crate::comments::{COMMENT_THREADS_COLLECTION, COMMENTS_COLLECTION};
use crate::deliveries::{TASK_DELIVERIES_COLLECTION, TaskDeliverySummary};
use crate::short_id::DocumentShortId;
use crate::sort_key::{document_short_id_from_id, generate_trailing_sort_key};
use serde::{Deserialize, Serialize};
use sigo_types::id::AccountId;
use sigo_types::id::ReceiptId;
use sigo_types::id::{
    DocumentId, ProjectId, ProjectOutcomeId, TaskId, TaskLabelId, TaskStatusId, WorkspaceBotId,
};
use unicode_normalization::UnicodeNormalization;

pub const REPLICA_DATABASE_FILE: &str = "workspace-replica.sqlite";

pub const TASKS_COLLECTION: &str = "tasks";
pub const TASK_LABELS_COLLECTION: &str = "task_labels";
pub const TASK_STATUSES_COLLECTION: &str = "task_statuses";
pub const DOCUMENTS_COLLECTION: &str = "documents";
pub const PROJECTS_COLLECTION: &str = "projects";
pub const PROJECT_EVIDENCE_COLLECTION: &str = "project_evidence";
pub const PROJECT_OUTCOMES_COLLECTION: &str = "project_outcomes";
pub(crate) const PROJECT_PINS_COLLECTION: &str = "project_pins";
pub const PROJECT_DECISIONS_COLLECTION: &str = "project_decisions";
pub const PROJECT_EVENTS_COLLECTION: &str = "project_events";
pub const TASK_RELATIONS_COLLECTION: &str = "task_relations";

pub const CREATE_TASK_MUTATION: &str = "tasks.create";
pub const MOVE_TASK_MUTATION: &str = "tasks.move";
pub const UPDATE_TASK_MUTATION: &str = "tasks.update";
pub const CREATE_MANY_TASKS_MUTATION: &str = "tasks.createMany";
pub const CHANGE_TASK_RELATIONS_MUTATION: &str = "tasks.changeRelations";
/// Most Tasks that one `tasks.createMany` may create.
pub const MAX_CREATE_TASK_BATCH_SIZE: usize = 100;
pub const CREATE_DOCUMENT_MUTATION: &str = "documents.create";
pub const GET_DOCUMENT_QUERY: &str = "documents.get";

/// 7 days in milliseconds (matches `WORKSPACE_MUTATION_RETENTION_MS`).
pub const WORKSPACE_MUTATION_RETENTION_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// Scope identifying a single `(service_origin, account_id)` replica partition and optional credential receipt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceReplicaScope {
    pub service: String,
    pub account_id: AccountId,
    pub receipt_id: Option<ReceiptId>,
}

impl WorkspaceReplicaScope {
    pub fn scope_key(&self) -> WorkspaceScopeKey {
        workspace_scope_key(&self.service, &self.account_id)
    }
}

/// A composite key serialized exactly as the service and account tuple on disk.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct WorkspaceScopeKey(String);

impl rusqlite::ToSql for WorkspaceScopeKey {
    fn to_sql(&self, assign: rusqlite::types::Assign<'_>) -> rusqlite::Result<()> {
        self.0.to_sql(assign)
    }
}

/// Canonical SQLite scope key matching `crates/sigo-cli/src/completion.rs` and TS `workspaceScopeKey`.
pub fn workspace_scope_key(service: &str, account_id: &AccountId) -> WorkspaceScopeKey {
    WorkspaceScopeKey(serde_json::json!([service, account_id]).to_string())
}

pub fn is_replica_collection(collection: &str) -> bool {
    matches!(
        collection,
        TASKS_COLLECTION
            | TASK_LABELS_COLLECTION
            | TASK_STATUSES_COLLECTION
            | COMMENT_THREADS_COLLECTION
            | COMMENTS_COLLECTION
            | DOCUMENTS_COLLECTION
            | PROJECTS_COLLECTION
            | PROJECT_EVIDENCE_COLLECTION
            | PROJECT_OUTCOMES_COLLECTION
            | PROJECT_DECISIONS_COLLECTION
            | PROJECT_PINS_COLLECTION
            | PROJECT_EVENTS_COLLECTION
            | TASK_RELATIONS_COLLECTION
            | TASK_DELIVERIES_COLLECTION
    )
}

pub fn is_valid_workspace_key(key: &str) -> bool {
    let bytes = key.as_bytes();
    (2..=5).contains(&bytes.len()) && bytes.iter().all(u8::is_ascii_uppercase)
}

pub fn format_task_identifier(workspace_key: &str, number: i64) -> String {
    format!("{workspace_key}-{number}")
}

/// Parses `<KEY>-<number>` (case-insensitive key of 2..=5 ASCII letters, positive integer number).
pub fn parse_task_identifier(raw: &str) -> Option<(String, i64)> {
    let trimmed = raw.trim();
    let (raw_key, raw_num) = trimmed.split_once('-')?;
    if !(2..=5).contains(&raw_key.len()) || !raw_key.bytes().all(|b| b.is_ascii_alphabetic()) {
        return None;
    }
    if raw_num.is_empty()
        || raw_num.starts_with('0')
        || !raw_num.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let number: i64 = raw_num.parse().ok()?;
    if number <= 0 {
        return None;
    }
    Some((raw_key.to_ascii_uppercase(), number))
}

/// Validates a calendar date in `YYYY-MM-DD` format (rejecting impossible dates such as `2026-02-29`).
pub fn is_valid_iso_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10
        || !bytes.iter().enumerate().all(|(index, byte)| {
            if matches!(index, 4 | 7) {
                *byte == b'-'
            } else {
                byte.is_ascii_digit()
            }
        })
    {
        return false;
    }
    let Ok(year) = value[0..4].parse::<i32>() else {
        return false;
    };
    let Ok(month) = value[5..7].parse::<u32>() else {
        return false;
    };
    let Ok(day) = value[8..10].parse::<u32>() else {
        return false;
    };
    if !(1..=12).contains(&month) || day == 0 {
        return false;
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    day <= max_day
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TaskPriority {
    Urgent,
    High,
    Medium,
    Low,
    None,
}

impl TaskPriority {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "urgent" => Some(Self::Urgent),
            "high" => Some(Self::High),
            "medium" => Some(Self::Medium),
            "low" => Some(Self::Low),
            "none" => Some(Self::None),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Urgent => "urgent",
            Self::High => "high",
            Self::Medium => "medium",
            Self::Low => "low",
            Self::None => "none",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Urgent => "Urgent",
            Self::High => "High",
            Self::Medium => "Medium",
            Self::Low => "Low",
            Self::None => "No priority",
        }
    }

    pub fn weight(self) -> u8 {
        match self {
            Self::Urgent => 0,
            Self::High => 1,
            Self::Medium => 2,
            Self::Low => 3,
            Self::None => 4,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TaskStatusCategory {
    Backlog,
    Unstarted,
    Started,
    Completed,
    Canceled,
}

impl TaskStatusCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Backlog => "backlog",
            Self::Unstarted => "unstarted",
            Self::Started => "started",
            Self::Completed => "completed",
            Self::Canceled => "canceled",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "backlog" => Some(Self::Backlog),
            "unstarted" => Some(Self::Unstarted),
            "started" => Some(Self::Started),
            "completed" => Some(Self::Completed),
            "canceled" => Some(Self::Canceled),
            _ => None,
        }
    }

    pub fn list_order() -> &'static [Self] {
        &[
            Self::Started,
            Self::Unstarted,
            Self::Backlog,
            Self::Completed,
            Self::Canceled,
        ]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatusRole {
    NewTask,
    WorkStarted,
    ReviewRequested,
    ChangesRequested,
    Accepted,
    Canceled,
    Duplicate,
}

impl TaskStatusRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NewTask => "new_task",
            Self::WorkStarted => "work_started",
            Self::ReviewRequested => "review_requested",
            Self::ChangesRequested => "changes_requested",
            Self::Accepted => "accepted",
            Self::Canceled => "canceled",
            Self::Duplicate => "duplicate",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "new_task" => Some(Self::NewTask),
            "work_started" => Some(Self::WorkStarted),
            "review_requested" => Some(Self::ReviewRequested),
            "changes_requested" => Some(Self::ChangesRequested),
            "accepted" => Some(Self::Accepted),
            "canceled" => Some(Self::Canceled),
            "duplicate" => Some(Self::Duplicate),
            _ => None,
        }
    }

    pub fn allowed_categories(self) -> &'static [TaskStatusCategory] {
        match self {
            Self::NewTask => &[TaskStatusCategory::Backlog, TaskStatusCategory::Unstarted],
            Self::WorkStarted | Self::ReviewRequested | Self::ChangesRequested => {
                &[TaskStatusCategory::Started]
            }
            Self::Accepted => &[TaskStatusCategory::Completed],
            Self::Canceled | Self::Duplicate => &[TaskStatusCategory::Canceled],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskStatusRow {
    pub id: TaskStatusId,
    pub name: String,
    #[serde(default)]
    pub name_key: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub color: String,
    pub category: TaskStatusCategory,
    pub position: i64,
    #[serde(default)]
    pub roles: Vec<TaskStatusRole>,
    #[serde(default)]
    pub merged_into_id: Option<TaskStatusId>,
    #[serde(default)]
    pub deleted_at: Option<i64>,
    #[serde(default)]
    pub created_by: String,
    #[serde(default)]
    pub updated_by: String,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

#[expect(
    clippy::expect_used,
    reason = "Built-in statuses have fixed, valid nonempty IDs"
)]
pub fn default_task_statuses() -> Vec<TaskStatusRow> {
    vec![
        TaskStatusRow {
            id: "status_backlog".parse().expect("valid built-in status ID"),
            name: "Backlog".to_owned(),
            name_key: "backlog".to_owned(),
            description: String::new(),
            color: "label-gray".to_owned(),
            category: TaskStatusCategory::Backlog,
            position: 0,
            roles: Vec::new(),
            merged_into_id: None,
            deleted_at: None,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
        TaskStatusRow {
            id: "status_planned".parse().expect("valid built-in status ID"),
            name: "Todo".to_owned(),
            name_key: "todo".to_owned(),
            description: String::new(),
            color: "label-gray".to_owned(),
            category: TaskStatusCategory::Unstarted,
            position: 0,
            roles: vec![TaskStatusRole::NewTask],
            merged_into_id: None,
            deleted_at: None,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
        TaskStatusRow {
            id: "status_in_progress"
                .parse()
                .expect("valid built-in status ID"),
            name: "In progress".to_owned(),
            name_key: "in progress".to_owned(),
            description: String::new(),
            color: "label-yellow".to_owned(),
            category: TaskStatusCategory::Started,
            position: 0,
            roles: vec![TaskStatusRole::WorkStarted],
            merged_into_id: None,
            deleted_at: None,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
        TaskStatusRow {
            id: "status_in_review"
                .parse()
                .expect("valid built-in status ID"),
            name: "In review".to_owned(),
            name_key: "in review".to_owned(),
            description: String::new(),
            color: "label-blue".to_owned(),
            category: TaskStatusCategory::Started,
            position: 1,
            roles: vec![TaskStatusRole::ReviewRequested],
            merged_into_id: None,
            deleted_at: None,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
        TaskStatusRow {
            id: "status_changes_requested"
                .parse()
                .expect("valid built-in status ID"),
            name: "Changes requested".to_owned(),
            name_key: "changes requested".to_owned(),
            description: String::new(),
            color: "label-red".to_owned(),
            category: TaskStatusCategory::Started,
            position: 2,
            roles: vec![TaskStatusRole::ChangesRequested],
            merged_into_id: None,
            deleted_at: None,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
        TaskStatusRow {
            id: "status_accepted".parse().expect("valid built-in status ID"),
            name: "Done".to_owned(),
            name_key: "done".to_owned(),
            description: String::new(),
            color: "label-green".to_owned(),
            category: TaskStatusCategory::Completed,
            position: 0,
            roles: vec![TaskStatusRole::Accepted],
            merged_into_id: None,
            deleted_at: None,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
        TaskStatusRow {
            id: "status_canceled".parse().expect("valid built-in status ID"),
            name: "Canceled".to_owned(),
            name_key: "canceled".to_owned(),
            description: String::new(),
            color: "label-gray".to_owned(),
            category: TaskStatusCategory::Canceled,
            position: 0,
            roles: vec![TaskStatusRole::Canceled],
            merged_into_id: None,
            deleted_at: None,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
        TaskStatusRow {
            id: "status_duplicate"
                .parse()
                .expect("valid built-in status ID"),
            name: "Duplicate".to_owned(),
            name_key: "duplicate".to_owned(),
            description: String::new(),
            color: "label-gray".to_owned(),
            category: TaskStatusCategory::Canceled,
            position: 1,
            roles: vec![TaskStatusRole::Duplicate],
            merged_into_id: None,
            deleted_at: None,
            created_by: String::new(),
            updated_by: String::new(),
            created_at: 0,
            updated_at: 0,
        },
    ]
}

/// Follows `merged_into_id` from a stored status reference to a live, non-merged status.
pub fn resolve_task_status<'a>(
    status_id: &TaskStatusId,
    statuses: &'a [TaskStatusRow],
) -> Option<&'a TaskStatusRow> {
    let mut visited = std::collections::HashSet::new();
    let mut current = statuses.iter().find(|status| &status.id == status_id)?;
    loop {
        if !visited.insert(current.id.as_str()) {
            return None;
        }
        if current.deleted_at.is_none() && current.merged_into_id.is_none() {
            return Some(current);
        }
        let next_id = current.merged_into_id.as_ref()?;
        current = statuses.iter().find(|status| &status.id == next_id)?;
    }
}

/// Finds the status that holds a role, resolving a deleted or merged holder to its live receiver.
pub fn task_status_for_role(
    statuses: &[TaskStatusRow],
    role: TaskStatusRole,
) -> Option<&TaskStatusRow> {
    statuses.iter().find_map(|status| {
        if status.roles.contains(&role) {
            resolve_task_status(&status.id, statuses)
        } else {
            None
        }
    })
}

/// Normalizes a status name like `taskStatusNameKey` / `taskLabelNameKey` in the shared contract:
/// NFKC, trim, collapse whitespace runs to one space, then default Unicode case folding per character.
pub fn task_status_name_key(name: &str) -> String {
    let normalized: String = name
        .nfkc()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let mut key = String::with_capacity(normalized.len());
    for character in normalized.chars() {
        key.push_str(&case_fold_char(character));
    }
    key
}

fn case_fold_char(character: char) -> String {
    // Default Unicode case folding keeps dotless I and folds Cherokee to uppercase.
    if character == '\u{0131}' {
        return character.to_string();
    }
    if is_cherokee(character) {
        return character.to_uppercase().collect();
    }
    let mut folded = String::new();
    for lower in character.to_lowercase() {
        for upper in lower.to_uppercase() {
            folded.extend(upper.to_lowercase());
        }
    }
    folded
}

fn is_cherokee(character: char) -> bool {
    let code = character as u32;
    (0x13A0..=0x13FF).contains(&code) || (0xAB70..=0xABBF).contains(&code)
}

fn status_stored_name_key(status: &TaskStatusRow) -> String {
    if status.name_key.is_empty() {
        task_status_name_key(&status.name)
    } else {
        status.name_key.clone()
    }
}

/// Resolves a status name or ID to the live status a Task should use.
///
/// A deleted or merged status resolves through `resolve_task_status` to its live receiver. When a
/// deleted status name was reused by a live status, the live status wins. Unknown names return
/// `None` and never create a status.
pub fn find_task_status_by_name<'a>(
    query: &str,
    statuses: &'a [TaskStatusRow],
) -> Option<&'a TaskStatusRow> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(status) = statuses
        .iter()
        .find(|status| status.id.as_str().eq_ignore_ascii_case(trimmed))
        && let Some(resolved) = resolve_task_status(&status.id, statuses)
    {
        return Some(resolved);
    }
    let key = task_status_name_key(trimmed);
    if key.is_empty() {
        return None;
    }
    if let Some(live) = statuses.iter().find(|status| {
        status.deleted_at.is_none()
            && status.merged_into_id.is_none()
            && status_stored_name_key(status) == key
    }) {
        return Some(live);
    }
    statuses
        .iter()
        .filter(|status| status_stored_name_key(status) == key)
        .find_map(|status| resolve_task_status(&status.id, statuses))
}

fn is_dash_punctuation(character: char) -> bool {
    matches!(
        character,
        '-' | '\u{058A}' | '\u{05BE}' | '\u{1400}' | '\u{1806}' | '\u{2010}'
            ..='\u{2015}'
                | '\u{2E17}'
                | '\u{2E1A}'
                | '\u{2E3A}'
                | '\u{2E3B}'
                | '\u{2E40}'
                | '\u{301C}'
                | '\u{3030}'
                | '\u{30A0}'
                | '\u{FE31}'
                | '\u{FE32}'
                | '\u{FE58}'
                | '\u{FE63}'
                | '\u{FF0D}'
    )
}

fn names_match_key(name_key: &str) -> String {
    name_key
        .chars()
        .filter(|character| !character.is_whitespace() && !is_dash_punctuation(*character))
        .collect()
}

fn singular_forms(name: &str) -> Vec<String> {
    let characters: Vec<char> = name.chars().collect();
    let length = characters.len();
    if name.ends_with("ies") && length >= 3 {
        let stem: String = characters
            .get(..length - 3)
            .unwrap_or_default()
            .iter()
            .collect();
        let without_last: String = characters
            .get(..length - 1)
            .unwrap_or_default()
            .iter()
            .collect();
        return vec![format!("{stem}y"), without_last];
    }
    if (name.ends_with("ches")
        || name.ends_with("shes")
        || name.ends_with("xes")
        || name.ends_with("zes")
        || name.ends_with("ses"))
        && length >= 2
    {
        let without_two: String = characters
            .get(..length - 2)
            .unwrap_or_default()
            .iter()
            .collect();
        let without_one: String = characters
            .get(..length - 1)
            .unwrap_or_default()
            .iter()
            .collect();
        return vec![without_two, without_one];
    }
    if name.ends_with('s') && length > 1 {
        return vec![
            characters
                .get(..length - 1)
                .unwrap_or_default()
                .iter()
                .collect(),
        ];
    }
    Vec::new()
}

fn is_one_letter_apart(left: &str, right: &str) -> bool {
    let a: Vec<char> = left.chars().collect();
    let b: Vec<char> = right.chars().collect();
    if a.len().abs_diff(b.len()) > 1 {
        return false;
    }
    let first_difference = a.iter().zip(&b).position(|(left, right)| left != right);
    let index = first_difference.unwrap_or(a.len().min(b.len()));
    if a.len() == b.len() {
        let (Some(left_char), Some(right_char)) = (a.get(index), b.get(index)) else {
            return false;
        };
        return left_char.is_alphabetic()
            && right_char.is_alphabetic()
            && a.get(index + 1..) == b.get(index + 1..);
    }
    let (shorter, longer) = if a.len() < b.len() {
        (&a, &b)
    } else {
        (&b, &a)
    };
    longer
        .get(index)
        .is_some_and(|character| character.is_alphabetic())
        && shorter.get(index..) == longer.get(index + 1..)
}

/// Near-name rule shared by status suggestions, mirroring `areTaskLabelNamesSimilar`.
pub fn task_status_names_similar(left: &str, right: &str) -> bool {
    let a = names_match_key(&task_status_name_key(left));
    let b = names_match_key(&task_status_name_key(right));
    if a.is_empty() || b.is_empty() {
        return false;
    }
    a == b
        || singular_forms(&a).iter().any(|form| form == &b)
        || singular_forms(&b).iter().any(|form| form == &a)
        || is_one_letter_apart(&a, &b)
}

fn levenshtein_distance(left: &str, right: &str) -> usize {
    let left: Vec<char> = left.chars().collect();
    let right: Vec<char> = right.chars().collect();
    let mut previous: Vec<usize> = (0..=right.len()).collect();
    let mut current = Vec::with_capacity(right.len() + 1);
    for (i, left_char) in left.iter().enumerate() {
        current.clear();
        current.push(i + 1);
        // `previous` holds one more entry than `right`, so each window is `[diagonal, above]`.
        for (right_char, window) in right.iter().zip(previous.windows(2)) {
            let &[diagonal, above] = window else {
                continue;
            };
            let cost = usize::from(left_char != right_char);
            let before = current.last().copied().unwrap_or(i + 1);
            current.push((above + 1).min(before + 1).min(diagonal + cost));
        }
        std::mem::swap(&mut previous, &mut current);
    }
    previous.last().copied().unwrap_or(0)
}

/// Returns the closest live statuses for an unknown name, ranked by the shared near-name rule and
/// edit distance. Status descriptions stay attached as data.
pub fn suggest_task_statuses<'a>(
    query: &str,
    statuses: &'a [TaskStatusRow],
    limit: usize,
) -> Vec<&'a TaskStatusRow> {
    let query_key = task_status_name_key(query);
    if query_key.is_empty() || limit == 0 {
        return Vec::new();
    }
    let query_match_key = names_match_key(&query_key);
    let mut ranked: Vec<(u8, usize, usize, &TaskStatusRow)> = statuses
        .iter()
        .enumerate()
        .filter(|(_, status)| status.deleted_at.is_none() && status.merged_into_id.is_none())
        .map(|(index, status)| {
            let name_key = status_stored_name_key(status);
            let candidate_match_key = names_match_key(&name_key);
            let similar = !query_match_key.is_empty()
                && !candidate_match_key.is_empty()
                && task_status_names_similar(query, &status.name);
            let contains = !name_key.is_empty()
                && (name_key.contains(&query_key) || query_key.contains(&name_key));
            let rank = if similar {
                0
            } else if contains {
                1
            } else {
                2
            };
            let distance = levenshtein_distance(&query_match_key, &candidate_match_key);
            (rank, distance, index, status)
        })
        .collect();
    ranked.sort_by_key(|(rank, distance, index, _)| (*rank, *distance, *index));
    ranked
        .into_iter()
        .take(limit)
        .map(|(_, _, _, status)| status)
        .collect()
}

/// The Workspace contract reserves Bot assignments for a later release.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum TaskAssignee {
    Member { account_id: AccountId },
    Bot { bot_id: WorkspaceBotId },
}

/// Label catalog entry used for Task writes and display.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskLabel {
    pub id: TaskLabelId,
    pub name: String,
    pub archived_at: Option<i64>,
    pub deleted_at: Option<i64>,
    pub merged_into_id: Option<TaskLabelId>,
}

impl TaskLabel {
    pub fn is_live(&self) -> bool {
        self.deleted_at.is_none() && self.merged_into_id.is_none()
    }
}

/// The shared record of who started work. Private Attempt data stays on the computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskWork {
    pub id: sigo_types::id::WorkspaceMutationId,
    pub environment_id: sigo_types::id::EnvironmentId,
    pub environment_name: String,
    pub agent_name: String,
    pub started_at: u64,
}

/// Full Task row matching `taskRowSchema`.
///
/// NOTE: `deleted_at` MUST always serialize (including `null`) so `crates/sigo-cli/src/completion.rs`'s
/// `json_type(entity.data, '$.deletedAt') = 'null'` filter matches offline tasks!
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRow {
    pub id: TaskId,
    pub number: Option<i64>,
    pub identifier: Option<String>,
    pub title: String,
    pub status_id: TaskStatusId,
    pub priority: TaskPriority,
    pub assignee: Option<TaskAssignee>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub work: Option<TaskWork>,
    /// The newest Delivery revision, when an agent delivered one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery: Option<TaskDeliverySummary>,
    pub due_date: Option<String>,
    pub description_markdown: String,
    pub description_source: String,
    pub project_id: Option<ProjectId>,
    pub outcome_id: Option<ProjectOutcomeId>,
    pub parent_task_id: Option<TaskId>,
    pub sub_task_order_key: Option<String>,
    pub manual_order_key: String,
    #[serde(default)]
    pub label_ids: Vec<TaskLabelId>,
    pub created_by: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
    pub deleted_by: Option<AccountId>,
}

/// Task row emitted by `task list` (omits `descriptionMarkdown`, matching `replicaTaskListRowSchema`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskListRow {
    pub id: TaskId,
    pub number: Option<i64>,
    pub identifier: Option<String>,
    pub title: String,
    pub status_id: TaskStatusId,
    pub priority: TaskPriority,
    pub assignee: Option<TaskAssignee>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub work: Option<TaskWork>,
    /// The newest Delivery revision, when an agent delivered one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery: Option<TaskDeliverySummary>,
    pub due_date: Option<String>,
    pub description_source: String,
    pub project_id: Option<ProjectId>,
    pub outcome_id: Option<ProjectOutcomeId>,
    pub parent_task_id: Option<TaskId>,
    pub sub_task_order_key: Option<String>,
    pub manual_order_key: String,
    #[serde(default)]
    pub label_ids: Vec<TaskLabelId>,
    pub created_by: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
    pub deleted_by: Option<AccountId>,
}

impl From<TaskRow> for TaskListRow {
    fn from(task: TaskRow) -> Self {
        Self {
            id: task.id,
            number: task.number,
            identifier: task.identifier,
            title: task.title,
            status_id: task.status_id,
            priority: task.priority,
            assignee: task.assignee,
            work: task.work,
            delivery: task.delivery,
            due_date: task.due_date,
            description_source: task.description_source,
            project_id: task.project_id,
            outcome_id: task.outcome_id,
            parent_task_id: task.parent_task_id,
            sub_task_order_key: task.sub_task_order_key,
            manual_order_key: task.manual_order_key,
            label_ids: task.label_ids,
            created_by: task.created_by,
            created_at: task.created_at,
            updated_at: task.updated_at,
            deleted_at: task.deleted_at,
            deleted_by: task.deleted_by,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskProjectContext {
    pub id: ProjectId,
    pub default_repository: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredProjectProjection {
    pub id: ProjectId,
    #[serde(default)]
    pub repositories: Vec<String>,
    #[serde(default)]
    pub deleted_at: Option<i64>,
}

impl StoredProjectProjection {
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDocumentListItem {
    pub id: DocumentId,
    pub short_id: DocumentShortId,
    pub parent_id: Option<DocumentId>,
    pub sort_key: String,
    #[serde(default)]
    pub project_id: Option<ProjectId>,
    pub title: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub created_by: Option<AccountId>,
    #[serde(default)]
    pub last_edited_by: Option<AccountId>,
    #[serde(default)]
    pub last_edited_at: Option<i64>,
    #[serde(default)]
    pub deleted_at: Option<i64>,
    #[serde(default)]
    pub deleted_by: Option<AccountId>,
    #[serde(default)]
    pub deleted_by_name: Option<String>,
    #[serde(default)]
    pub delete_root_id: Option<DocumentId>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl WorkspaceDocumentListItem {
    /// Ensures `short_id` and `sort_key` are populated when deserialized from a legacy row.
    pub fn with_defaults(mut self) -> Self {
        if self.short_id.is_empty()
            && let Some(short) = document_short_id_from_id(&self.id)
        {
            self.short_id = short;
        }
        if self.sort_key.is_empty() {
            self.sort_key = generate_trailing_sort_key(None);
        }
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDocument {
    pub id: DocumentId,
    pub short_id: DocumentShortId,
    pub parent_id: Option<DocumentId>,
    pub sort_key: String,
    #[serde(default)]
    pub project_id: Option<ProjectId>,
    pub title: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub created_by: Option<AccountId>,
    #[serde(default)]
    pub last_edited_by: Option<AccountId>,
    #[serde(default)]
    pub last_edited_at: Option<i64>,
    #[serde(default)]
    pub deleted_at: Option<i64>,
    #[serde(default)]
    pub deleted_by: Option<AccountId>,
    #[serde(default)]
    pub deleted_by_name: Option<String>,
    #[serde(default)]
    pub delete_root_id: Option<DocumentId>,
    pub created_at: i64,
    pub updated_at: i64,
    pub markdown: String,
    #[serde(default)]
    pub plain_text: String,
    #[serde(default)]
    pub block_count: i64,
    #[serde(default)]
    pub word_count: i64,
    #[serde(default)]
    pub revision_number: i64,
}

impl WorkspaceDocument {
    /// Wraps metadata-only replica row with empty content fields for offline/fallback reads.
    pub fn from_empty_content(item: WorkspaceDocumentListItem) -> Self {
        Self {
            id: item.id,
            short_id: item.short_id,
            parent_id: item.parent_id,
            sort_key: item.sort_key,
            project_id: item.project_id,
            title: item.title,
            icon: item.icon,
            created_by: item.created_by,
            last_edited_by: item.last_edited_by,
            last_edited_at: item.last_edited_at,
            deleted_at: item.deleted_at,
            deleted_by: item.deleted_by,
            deleted_by_name: item.deleted_by_name,
            delete_root_id: item.delete_root_id,
            created_at: item.created_at,
            updated_at: item.updated_at,
            markdown: String::new(),
            plain_text: String::new(),
            block_count: 0,
            word_count: 0,
            revision_number: 0,
        }
    }

    pub fn with_defaults(mut self) -> Self {
        if self.short_id.is_empty()
            && let Some(short) = document_short_id_from_id(&self.id)
        {
            self.short_id = short;
        }
        if self.sort_key.is_empty() {
            self.sort_key = generate_trailing_sort_key(None);
        }
        self
    }
}

impl From<WorkspaceDocument> for WorkspaceDocumentListItem {
    fn from(doc: WorkspaceDocument) -> Self {
        Self {
            id: doc.id,
            short_id: doc.short_id,
            parent_id: doc.parent_id,
            sort_key: doc.sort_key,
            project_id: doc.project_id,
            title: doc.title,
            icon: doc.icon,
            created_by: doc.created_by,
            last_edited_by: doc.last_edited_by,
            last_edited_at: doc.last_edited_at,
            deleted_at: doc.deleted_at,
            deleted_by: doc.deleted_by,
            deleted_by_name: doc.deleted_by_name,
            delete_root_id: doc.delete_root_id,
            created_at: doc.created_at,
            updated_at: doc.updated_at,
        }
    }
}
