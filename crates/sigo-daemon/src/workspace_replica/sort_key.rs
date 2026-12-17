//! Fractional-index sort keys, UUIDv7 Document IDs/links, Task tree move previews,
//! and legacy Task outbox upgrade helpers matching `@sigo/workspaces/contract`,
//! `@sigo/documents/contract`, and `@sigo/tasks/contract`.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use serde::Deserialize;
use serde_json::{Value, json};
use sigo_types::time::{Clock, SystemClock};
use uuid::Uuid;

use super::projects::{is_strict_uuid, is_valid_short_id, slugify_link_reference};
use super::types::{
    MOVE_TASK_MUTATION, ReplicaMutation, TaskRow, UPDATE_TASK_MUTATION, WorkspaceDocumentListItem,
};

const BASE62: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE62_LEN: usize = BASE62.len();
const FIRST_CHAR: char = '0';
const LAST_CHAR: char = 'z';
const MID_CHAR: char = 'V'; // BASE62[31]

pub const LEGACY_TASK_MOVE_MESSAGE: &str = "An older Task change needs review because it edits several fields. Open the Task and reapply any missing changes.";

fn random_base62(len: usize) -> String {
    let bytes = *Uuid::new_v4().as_bytes();
    let mut out = String::with_capacity(len);
    for &b in bytes.iter().take(len) {
        out.push(BASE62[(b as usize) % BASE62_LEN] as char);
    }
    out
}

fn char_index(value: &str, pos: usize, fallback: usize) -> usize {
    let Some(byte) = value.as_bytes().get(pos) else {
        return fallback;
    };
    BASE62
        .iter()
        .position(|&candidate| candidate == *byte)
        .unwrap_or(fallback)
}

fn midpoint_between(before: &str, after: &str) -> String {
    let mut pos = 0usize;
    let mut prefix = String::new();
    loop {
        let lo = char_index(before, pos, 0);
        let hi = char_index(after, pos, BASE62_LEN);
        if lo == hi {
            prefix.push(BASE62[lo] as char);
            pos += 1;
            continue;
        }
        if hi > lo + 1 {
            let mid = (lo + hi) / 2;
            prefix.push(BASE62[mid] as char);
            return prefix;
        }
        // Adjacent digits: keep `lo` and find a digit strictly greater than `before[pos + 1]`.
        prefix.push(BASE62[lo] as char);
        pos += 1;
        loop {
            let next_lo = char_index(before, pos, 0);
            if next_lo < BASE62_LEN - 1 {
                let mid = (next_lo + BASE62_LEN) / 2;
                prefix.push(BASE62[mid] as char);
                return prefix;
            }
            prefix.push(LAST_CHAR);
            pos += 1;
        }
    }
}

/// No sort key fits because `before` is not ordered before `after`.
#[derive(Debug, thiserror::Error)]
#[error("Sort key bounds must satisfy before < after ({before} vs {after}).")]
pub struct SortKeyBoundsError {
    before: String,
    after: String,
}

/// Generates a jittered lexicographical fractional-index string strictly between `before` and `after`
/// (matching `generateSortKeyBetween` in `contexts/workspaces/src/contract/sort-key.ts`).
pub fn generate_sort_key_between(
    before: Option<&str>,
    after: Option<&str>,
) -> Result<String, SortKeyBoundsError> {
    let lo = before.unwrap_or("");
    let hi = after.unwrap_or("");
    if !lo.is_empty() && !hi.is_empty() && lo >= hi {
        return Err(SortKeyBoundsError {
            before: lo.to_owned(),
            after: hi.to_owned(),
        });
    }

    let base = if lo.is_empty() && hi.is_empty() {
        format!("a{MID_CHAR}")
    } else if lo.is_empty() {
        let mut candidate = midpoint_between(&FIRST_CHAR.to_string(), hi);
        if candidate.as_str() >= hi {
            candidate = format!("{FIRST_CHAR}{candidate}");
        }
        candidate
    } else if hi.is_empty() {
        let head = char_index(lo, 0, 0);
        if head < BASE62_LEN - 2 {
            (BASE62[head + 1] as char).to_string()
        } else {
            format!("{lo}{MID_CHAR}")
        }
    } else {
        midpoint_between(lo, hi)
    };

    // Append 2 base-62 jitter characters so concurrent sibling inserts rarely collide.
    let jittered = format!("{base}{}", random_base62(2));
    if (lo.is_empty() || lo < jittered.as_str()) && (hi.is_empty() || jittered.as_str() < hi) {
        return Ok(jittered);
    }
    Ok(base)
}

/// Generates a jittered sort key ordered after `last` (or an initial key when the list is empty).
pub fn generate_trailing_sort_key(last: Option<&str>) -> String {
    generate_sort_key_between(last, None).unwrap_or_else(|_| format!("a{MID_CHAR}"))
}

// ---- RFC 9562 UUIDv7 Document IDs & Canonical Links (ADR-0069) ----

/// Generates an RFC 9562 UUIDv7 at `now_ms` (Unix ms timestamp in top 48 bits, random trailing 48 bits).
pub fn create_document_id_at(now_ms: i64) -> String {
    let mut bytes = *Uuid::new_v4().as_bytes();
    let ts = u64::try_from(now_ms).unwrap_or(0);
    bytes[0] = ((ts >> 40) & 0xff) as u8;
    bytes[1] = ((ts >> 32) & 0xff) as u8;
    bytes[2] = ((ts >> 24) & 0xff) as u8;
    bytes[3] = ((ts >> 16) & 0xff) as u8;
    bytes[4] = ((ts >> 8) & 0xff) as u8;
    bytes[5] = (ts & 0xff) as u8;
    // Version 7 (0111xxxx) and RFC 4122/9562 variant (10xxxxxx).
    bytes[6] = 0x70 | (bytes[6] & 0x0f);
    bytes[8] = 0x80 | (bytes[8] & 0x3f);
    Uuid::from_bytes(bytes).hyphenated().to_string()
}

/// Generates an RFC 9562 UUIDv7 using the current system clock.
pub fn create_document_id() -> String {
    create_document_id_at(SystemClock.now().0)
}

/// Derives a Document's canonical 12-hex-character `shortId` from the trailing 48 bits of its UUID.
pub fn document_short_id_from_id(id: &str) -> Option<String> {
    let compact: String = id
        .bytes()
        .filter(|&b| b != b'-')
        .map(|b| (b as char).to_ascii_lowercase())
        .collect();
    if compact.len() != 32
        || !compact
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return None;
    }
    Some(compact[20..32].to_owned())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DocumentLinkLookup {
    Id(String),
    ShortId(String),
}

/// Parses a Document link reference (`<uuid>`, `<shortId>`, or `<slug>-<shortId>`).
pub fn parse_document_link_reference(reference: &str) -> Option<DocumentLinkLookup> {
    let normalized = reference.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return None;
    }
    if is_strict_uuid(&normalized) {
        return Some(DocumentLinkLookup::Id(normalized));
    }
    let short_id = normalized.rsplit('-').next()?;
    if is_valid_short_id(short_id) {
        return Some(DocumentLinkLookup::ShortId(short_id.to_owned()));
    }
    None
}

/// Builds the canonical Document link reference (`<slug>-<shortId>`).
pub fn document_link_reference(title: &str, short_id: &str) -> String {
    slugify_link_reference(title, short_id, "document")
}

/// Resolves a Document from a list by exact UUID or canonical link reference (`shortId` / `<slug>-<shortId>`).
pub fn find_linked_document<'a>(
    documents: &'a [WorkspaceDocumentListItem],
    reference: &str,
) -> Option<&'a WorkspaceDocumentListItem> {
    match parse_document_link_reference(reference)? {
        DocumentLinkLookup::Id(id) => documents
            .iter()
            .find(|doc| doc.id.eq_ignore_ascii_case(&id)),
        DocumentLinkLookup::ShortId(short) => documents
            .iter()
            .find(|doc| doc.short_id.eq_ignore_ascii_case(&short)),
    }
}

// ---- Sub-task ordering & tree-aware move preview (SIGO-883..893) ----

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskSibling {
    pub id: String,
    pub sort_key: String,
}

pub fn compare_task_positions(
    a_id: &str,
    a_key: Option<&str>,
    b_id: &str,
    b_key: Option<&str>,
) -> Ordering {
    let ak = a_key.unwrap_or("");
    let bk = b_key.unwrap_or("");
    ak.cmp(bk).then_with(|| a_id.cmp(b_id))
}

/// Returns ordered keys for inserting `count` siblings before `before_task_id` (or at the end when omitted).
pub fn order_task_insertion(
    siblings: &[TaskSibling],
    count: usize,
    before_task_id: Option<&str>,
) -> Option<Vec<String>> {
    let mut ordered = siblings.to_vec();
    ordered
        .sort_by(|a, b| compare_task_positions(&a.id, Some(&a.sort_key), &b.id, Some(&b.sort_key)));

    let index = match before_task_id {
        None => ordered.len(),
        Some(target) => ordered.iter().position(|s| s.id == target)?,
    };
    let after = ordered.get(index).map(|s| s.sort_key.as_str());
    let mut before = index
        .checked_sub(1)
        .and_then(|prev| ordered.get(prev))
        .map(|s| s.sort_key.clone());
    if let (Some(b), Some(a)) = (before.as_deref(), after)
        && b == a
    {
        return None;
    }

    let mut keys = Vec::with_capacity(count);
    for _ in 0..count {
        let next = generate_sort_key_between(before.as_deref(), after).ok()?;
        before = Some(next.clone());
        keys.push(next);
    }
    Some(keys)
}

pub fn task_siblings<'a>(
    tasks: impl IntoIterator<Item = &'a TaskRow>,
    parent_task_id: &str,
    exclude: &HashSet<String>,
) -> Vec<TaskSibling> {
    let mut siblings = Vec::new();
    for task in tasks {
        if task.parent_task_id.as_deref() == Some(parent_task_id)
            && let Some(ref key) = task.sort_key
            && !exclude.contains(&task.id)
        {
            siblings.push(TaskSibling {
                id: task.id.clone(),
                sort_key: key.clone(),
            });
        }
    }
    siblings
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MoveTaskPositionInput {
    pub ids: Vec<String>,
    pub parent_task_id: Option<String>,
    #[serde(default)]
    pub before_task_id: Option<String>,
    #[serde(default)]
    pub keep_position_in_parent: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskMovePatch {
    pub parent_task_id: Option<Option<String>>,
    pub sort_key: Option<Option<String>>,
    pub project_id: Option<Option<String>>,
    pub updated_at: Option<i64>,
}

/// Computes optimistic field patches for a `tasks.move` position mutation (matching `previewTaskMove`).
pub fn preview_task_move(
    tasks: &[TaskRow],
    mv: &MoveTaskPositionInput,
    now: i64,
) -> HashMap<String, TaskMovePatch> {
    let rows: HashMap<&str, &TaskRow> = tasks.iter().map(|t| (t.id.as_str(), t)).collect();
    let unique: HashSet<&str> = mv.ids.iter().map(String::as_str).collect();
    let mut patches: HashMap<String, TaskMovePatch> = HashMap::new();
    if unique.len() != mv.ids.len() || mv.ids.iter().any(|id| !rows.contains_key(id.as_str())) {
        return patches;
    }

    let ids: Vec<String> = if mv.keep_position_in_parent == Some(true) {
        mv.ids
            .iter()
            .filter(|id| {
                rows.get(id.as_str())
                    .is_some_and(|t| t.parent_task_id != mv.parent_task_id)
            })
            .cloned()
            .collect()
    } else {
        mv.ids.clone()
    };
    let moving: HashSet<String> = ids.iter().cloned().collect();

    let parent: Option<&TaskRow> = match mv.parent_task_id.as_deref() {
        None => {
            if mv.before_task_id.is_some() {
                return patches;
            }
            None
        }
        Some(pid) => match rows.get(pid) {
            Some(p) => Some(*p),
            None => return patches,
        },
    };

    // Guard cycles and deleted ancestors.
    let mut seen: HashSet<&str> = moving.iter().map(String::as_str).collect();
    let mut ancestor = parent;
    while let Some(row) = ancestor {
        if seen.contains(row.id.as_str()) || row.deleted_at.is_some() {
            return patches;
        }
        seen.insert(row.id.as_str());
        ancestor = row
            .parent_task_id
            .as_deref()
            .and_then(|pid| rows.get(pid).copied());
    }

    let keys: Option<Vec<String>> = match parent {
        Some(p) => {
            let sibs = task_siblings(tasks.iter(), &p.id, &moving);
            let Some(generated) =
                order_task_insertion(&sibs, moving.len(), mv.before_task_id.as_deref())
            else {
                return patches;
            };
            Some(generated)
        }
        None => None,
    };

    let mut children: HashMap<&str, Vec<&TaskRow>> = HashMap::new();
    for task in tasks {
        if let Some(ref pid) = task.parent_task_id
            && !moving.contains(&task.id)
        {
            children.entry(pid.as_str()).or_default().push(task);
        }
    }

    for (index, id) in ids.iter().enumerate() {
        let Some(task) = rows.get(id.as_str()).copied() else {
            return HashMap::new();
        };
        if task.deleted_at.is_some() {
            return HashMap::new();
        }
        let project_id = match parent {
            None => task.project_id.clone(),
            Some(p) => p.project_id.clone(),
        };
        patches.insert(
            id.clone(),
            TaskMovePatch {
                parent_task_id: Some(mv.parent_task_id.clone()),
                sort_key: Some(keys.as_ref().and_then(|k| k.get(index)).cloned()),
                project_id: Some(project_id.clone()),
                updated_at: Some(now),
            },
        );
        let mut pending: Vec<&TaskRow> = children.get(id.as_str()).cloned().unwrap_or_default();
        while let Some(child) = pending.pop() {
            if patches.contains_key(&child.id) {
                continue;
            }
            patches.insert(
                child.id.clone(),
                TaskMovePatch {
                    parent_task_id: None,
                    sort_key: None,
                    project_id: Some(project_id.clone()),
                    updated_at: None,
                },
            );
            if let Some(descendants) = children.get(child.id.as_str()) {
                pending.extend(descendants.iter().copied());
            }
        }
    }

    patches
}

// ---- Legacy outbox task.update(parentTaskId) upgrade ----

#[derive(Debug, Clone, PartialEq)]
pub enum UpgradedOutboxMutation {
    Keep,
    Replace(ReplicaMutation),
    Archive,
}

/// Upgrades legacy pending `tasks.update` mutations carrying `parentTaskId`
/// (matching `upgradeWorkspaceOutboxMutation` in `contexts/workspaces/src/contract/replica-upgrade.ts`).
pub fn upgrade_workspace_outbox_mutation(mutation: &ReplicaMutation) -> UpgradedOutboxMutation {
    if mutation.mutation_type != UPDATE_TASK_MUTATION {
        return UpgradedOutboxMutation::Keep;
    }
    let Some(obj) = mutation.payload.as_object() else {
        return UpgradedOutboxMutation::Keep;
    };
    if !obj.contains_key("parentTaskId") {
        return UpgradedOutboxMutation::Keep;
    }
    // Lossless upgrade only when payload has strictly `{ id, parentTaskId }`.
    if obj.len() != 2 {
        return UpgradedOutboxMutation::Archive;
    }
    let Some(id) = obj.get("id").and_then(Value::as_str) else {
        return UpgradedOutboxMutation::Archive;
    };
    if id.is_empty() || id.len() > 64 {
        return UpgradedOutboxMutation::Archive;
    }
    let parent_val = match obj.get("parentTaskId") {
        Some(Value::Null) => Value::Null,
        Some(Value::String(s)) if !s.is_empty() && s.len() <= 64 => Value::String(s.clone()),
        _ => return UpgradedOutboxMutation::Archive,
    };
    UpgradedOutboxMutation::Replace(ReplicaMutation {
        mutation_id: mutation.mutation_id.clone(),
        mutation_type: MOVE_TASK_MUTATION.to_owned(),
        payload: json!({
            "ids": [id],
            "parentTaskId": parent_val,
            "keepPositionInParent": true,
        }),
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::workspace_replica::types::TaskPriority;

    fn sample_task(
        id: &str,
        parent: Option<&str>,
        sort_key: Option<&str>,
        project: Option<&str>,
    ) -> TaskRow {
        TaskRow {
            id: id.to_owned(),
            number: Some(1),
            identifier: Some("PAY-1".to_owned()),
            title: id.to_owned(),
            status_id: "status_planned".to_owned(),
            priority: TaskPriority::None,
            owner_id: None,
            due_date: None,
            description_markdown: String::new(),
            description_source: "client".to_owned(),
            project_id: project.map(ToOwned::to_owned),
            parent_task_id: parent.map(ToOwned::to_owned),
            sort_key: sort_key.map(ToOwned::to_owned),
            created_by: "acct-1".to_owned(),
            created_at: 100,
            updated_at: 100,
            deleted_at: None,
            deleted_by: None,
        }
    }

    #[test]
    fn sort_keys_maintain_strict_lexicographical_order() {
        let first = generate_trailing_sort_key(None);
        let second = generate_trailing_sort_key(Some(&first));
        assert!(first < second, "{first} < {second}");

        let middle = generate_sort_key_between(Some(&first), Some(&second)).expect("midpoint");
        assert!(
            first < middle && middle < second,
            "{first} < {middle} < {second}"
        );

        let leading = generate_sort_key_between(None, Some(&first)).expect("leading");
        assert!(leading < first, "{leading} < {first}");
    }

    #[test]
    fn uuidv7_and_document_links_match_contract() {
        let id = create_document_id_at(1_765_700_000_000);
        let parsed = Uuid::parse_str(&id).expect("valid uuid");
        assert_eq!(parsed.get_version_num(), 7);
        let short = document_short_id_from_id(&id).expect("short id");
        assert_eq!(short.len(), 12);
        assert!(id.ends_with(&short));

        assert_eq!(
            document_link_reference("Field guide", &short),
            format!("field-guide-{short}")
        );
        assert_eq!(
            document_link_reference("中文文档", &short),
            format!("document-{short}")
        );
        assert_eq!(
            document_link_reference("12345678-1234-4234-8234", "000000000001"),
            "document-12345678-1234-4234-8234-000000000001"
        );
        assert_eq!(
            parse_document_link_reference(&format!("field-guide-{short}")),
            Some(DocumentLinkLookup::ShortId(short))
        );
    }

    #[test]
    fn preview_task_move_reorders_and_propagates_project_to_descendants() {
        let tasks = vec![
            sample_task("p1", None, None, Some("proj_1")),
            sample_task("p2", None, None, Some("proj_2")),
            sample_task("c1", Some("p1"), Some("aV"), Some("proj_1")),
            sample_task("c2", Some("p1"), Some("bV"), Some("proj_1")),
            sample_task("gc1", Some("c1"), Some("aV"), Some("proj_1")),
        ];
        let patches = preview_task_move(
            &tasks,
            &MoveTaskPositionInput {
                ids: vec!["c1".to_owned()],
                parent_task_id: Some("p2".to_owned()),
                before_task_id: None,
                keep_position_in_parent: None,
            },
            500,
        );
        let c1 = patches.get("c1").expect("c1 patch");
        assert_eq!(c1.parent_task_id, Some(Some("p2".to_owned())));
        assert_eq!(c1.project_id, Some(Some("proj_2".to_owned())));
        assert!(matches!(c1.sort_key, Some(Some(_))));
        assert_eq!(c1.updated_at, Some(500));

        let gc1 = patches.get("gc1").expect("descendant patch");
        assert_eq!(gc1.project_id, Some(Some("proj_2".to_owned())));
        assert_eq!(gc1.parent_task_id, None);
    }

    #[test]
    fn upgrade_workspace_outbox_mutation_converts_pure_parent_edit_and_archives_multi_field() {
        let pure = ReplicaMutation {
            mutation_id: Uuid::new_v4().to_string(),
            mutation_type: UPDATE_TASK_MUTATION.to_owned(),
            payload: json!({ "id": "third", "parentTaskId": null }),
        };
        assert_eq!(
            upgrade_workspace_outbox_mutation(&pure),
            UpgradedOutboxMutation::Replace(ReplicaMutation {
                mutation_id: pure.mutation_id.clone(),
                mutation_type: MOVE_TASK_MUTATION.to_owned(),
                payload: json!({
                    "ids": ["third"],
                    "parentTaskId": null,
                    "keepPositionInParent": true,
                }),
            })
        );

        let multi = ReplicaMutation {
            mutation_id: Uuid::new_v4().to_string(),
            mutation_type: UPDATE_TASK_MUTATION.to_owned(),
            payload: json!({ "id": "first", "parentTaskId": null, "title": "Keep this title" }),
        };
        assert_eq!(
            upgrade_workspace_outbox_mutation(&multi),
            UpgradedOutboxMutation::Archive
        );

        let normal = ReplicaMutation {
            mutation_id: Uuid::new_v4().to_string(),
            mutation_type: UPDATE_TASK_MUTATION.to_owned(),
            payload: json!({ "id": "first", "title": "Just title" }),
        };
        assert_eq!(
            upgrade_workspace_outbox_mutation(&normal),
            UpgradedOutboxMutation::Keep
        );
    }
}
