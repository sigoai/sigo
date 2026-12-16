//! SQLite WAL repository for `@sigo/skills` (`skill_*` tables inside `bots.sqlite`) using `sigo-store`.
//!
//! Mirrors `contexts/skills/src/infrastructure/{migrations,skill-store-*}.ts`.

use std::collections::{HashMap, HashSet, VecDeque};

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use sigo_protocol::skills::v1::{
    AffectedRevocationSkill, CascadeRevocationPreview, CascadeRevocationResult, SkillReferenceFile,
    SkillVersionRecord,
};
use sigo_store::{Migration, SchemaPlan, SqliteStore, StoreError, rehearse_and_apply};
use uuid::Uuid;

use super::is_safe_relative_reference_path;
use crate::turns::taint::sha256_hex;

const MIG_V1_SQL: &str = "
CREATE TABLE IF NOT EXISTS skill_skills (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    user_authored_description INTEGER NOT NULL DEFAULT 1,
    source_kind TEXT NOT NULL,
    tainted INTEGER NOT NULL DEFAULT 0,
    taint_source TEXT,
    forked_from_official_slug TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    active_version_id TEXT,
    active_version_number INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS skill_skills_slug_idx
    ON skill_skills (slug);

CREATE INDEX IF NOT EXISTS skill_skills_enabled_idx
    ON skill_skills (enabled, updated_at DESC);

CREATE TABLE IF NOT EXISTS skill_versions (
    id TEXT PRIMARY KEY,
    skill_id TEXT NOT NULL REFERENCES skill_skills(id) ON DELETE CASCADE,
    version_number INTEGER NOT NULL,
    content_sha256 TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    user_authored_description INTEGER NOT NULL DEFAULT 1,
    skill_markdown TEXT NOT NULL,
    references_json TEXT NOT NULL,
    source_kind TEXT NOT NULL,
    tainted INTEGER NOT NULL DEFAULT 0,
    taint_source TEXT,
    origin_turn_id TEXT,
    parent_version_id TEXT,
    derived_from_skill_id TEXT,
    derived_from_version_id TEXT,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    revoked_at INTEGER,
    revocation_id TEXT,
    UNIQUE (skill_id, version_number)
);

CREATE INDEX IF NOT EXISTS skill_versions_skill_idx
    ON skill_versions (skill_id, version_number DESC);

CREATE INDEX IF NOT EXISTS skill_versions_derived_skill_idx
    ON skill_versions (derived_from_skill_id)
    WHERE derived_from_skill_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS skill_versions_derived_version_idx
    ON skill_versions (derived_from_version_id)
    WHERE derived_from_version_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS skill_bot_bindings (
    bot_id TEXT NOT NULL,
    skill_ref TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (bot_id, skill_ref)
);

CREATE INDEX IF NOT EXISTS skill_bot_bindings_bot_idx
    ON skill_bot_bindings (bot_id, enabled);

CREATE TABLE IF NOT EXISTS skill_revocations (
    id TEXT PRIMARY KEY,
    root_skill_id TEXT NOT NULL,
    root_version_id TEXT,
    reason TEXT NOT NULL,
    affected_json TEXT NOT NULL,
    executed_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS skill_revocations_root_idx
    ON skill_revocations (root_skill_id, executed_at DESC);
";

const SKILLS_MIGRATIONS: &[Migration] = &[Migration {
    version: 1,
    name: "create_skills_tables",
    sql: MIG_V1_SQL,
}];

/// Copy-rehearsed schema migration plan for the `skills` namespace inside `bots.sqlite`.
pub const SKILLS_SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "skills",
    migrations: SKILLS_MIGRATIONS,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredSkillRow {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub user_authored_description: bool,
    pub source_kind: String,
    pub tainted: bool,
    pub taint_source: Option<String>,
    pub forked_from_official_slug: Option<String>,
    pub enabled: bool,
    pub active_version_id: Option<String>,
    pub active_version_number: u32,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotSkillBindingRow {
    pub bot_id: String,
    pub skill_ref: String,
    pub enabled: bool,
    pub updated_at: i64,
}

/// Input for creating or appending a new immutable `SkillVersion` row.
#[derive(Debug, Clone)]
pub struct CommitSkillVersionInput {
    pub slug: String,
    pub name: String,
    pub description: String,
    pub user_authored_description: bool,
    pub skill_markdown: String,
    pub references: Vec<SkillReferenceFile>,
    pub source_kind: String,
    pub tainted: bool,
    pub taint_source: Option<String>,
    pub forked_from_official_slug: Option<String>,
    pub origin_turn_id: Option<String>,
    pub derived_from_skill_id: Option<String>,
    pub derived_from_version_id: Option<String>,
    pub created_by: String,
    pub enabled: Option<bool>,
    pub now_ms: i64,
}

#[derive(Debug, Clone)]
pub struct CommitSkillVersionResult {
    pub skill: StoredSkillRow,
    pub version: SkillVersionRecord,
    pub created: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredReferenceJson {
    path: String,
    content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AffectedRevocationJson<'a> {
    skill_id: &'a str,
    slug: &'a str,
    name: &'a str,
    current_version_id: &'a str,
    current_version_number: u32,
    action: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    revert_to_version_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    revert_to_version_number: Option<u32>,
    depth: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    taint_source: Option<&'a str>,
}

/// SQLite repository backing `@sigo/skills` inside shared `bots.sqlite`.
#[derive(Clone)]
pub struct SkillStore {
    sqlite: SqliteStore,
}

impl SkillStore {
    pub fn open(sqlite: SqliteStore) -> Result<Self, StoreError> {
        let db_path = sqlite.path().to_path_buf();
        sqlite.write(move |conn| {
            rehearse_and_apply(&db_path, conn, &SKILLS_SCHEMA_PLAN)?;
            Ok(())
        })?;
        Ok(Self { sqlite })
    }

    pub fn sqlite(&self) -> &SqliteStore {
        &self.sqlite
    }

    pub fn list_skills(&self) -> Result<Vec<StoredSkillRow>, StoreError> {
        self.sqlite
            .read(|conn| list_skills_conn(conn).map_err(StoreError::from))
    }

    pub fn get_skill_by_id(&self, skill_id: &str) -> Result<Option<StoredSkillRow>, StoreError> {
        let id = skill_id.to_owned();
        self.sqlite
            .read(move |conn| get_skill_by_id_conn(conn, &id).map_err(StoreError::from))
    }

    pub fn get_skill_by_slug(&self, slug: &str) -> Result<Option<StoredSkillRow>, StoreError> {
        let slug = slug.to_owned();
        self.sqlite
            .read(move |conn| get_skill_by_slug_conn(conn, &slug).map_err(StoreError::from))
    }

    pub fn get_version_by_id(
        &self,
        version_id: &str,
    ) -> Result<Option<SkillVersionRecord>, StoreError> {
        let id = version_id.to_owned();
        self.sqlite
            .read(move |conn| get_version_by_id_conn(conn, &id).map_err(StoreError::from))
    }

    pub fn list_versions(&self, skill_id: &str) -> Result<Vec<SkillVersionRecord>, StoreError> {
        let id = skill_id.to_owned();
        self.sqlite
            .read(move |conn| list_versions_conn(conn, &id).map_err(StoreError::from))
    }

    pub fn commit_skill_version_with_bindings(
        &self,
        input: CommitSkillVersionInput,
        bindings: &[(String, String, bool)],
    ) -> Result<CommitSkillVersionResult, StoreError> {
        let bindings = bindings.to_vec();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let committed = commit_skill_version_conn(&tx, &input)?;
            for (bot_id, ref_template, enabled) in &bindings {
                let skill_ref = if ref_template == "__SELF__" {
                    format!("skill:{}", committed.skill.id)
                } else {
                    ref_template.clone()
                };
                set_bot_binding_conn(&tx, bot_id, &skill_ref, *enabled, input.now_ms)?;
            }
            tx.commit()?;
            Ok(committed)
        })
    }

    pub fn set_skill_enabled(
        &self,
        skill_id: &str,
        enabled: bool,
        now_ms: i64,
    ) -> Result<Option<StoredSkillRow>, StoreError> {
        let id = skill_id.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            if get_skill_by_id_conn(&tx, &id)?.is_none() {
                return Ok(None);
            }
            tx.execute(
                "UPDATE skill_skills SET enabled = ?1, updated_at = ?2 WHERE id = ?3",
                params![i64::from(enabled), now_ms, id],
            )?;
            let updated = get_skill_by_id_conn(&tx, &id)?;
            tx.commit()?;
            Ok(updated)
        })
    }

    pub fn delete_skill(&self, skill_id: &str) -> Result<bool, StoreError> {
        let id = skill_id.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            if get_skill_by_id_conn(&tx, &id)?.is_none() {
                return Ok(false);
            }
            tx.execute(
                "DELETE FROM skill_bot_bindings WHERE skill_ref = ?1",
                params![format!("skill:{id}")],
            )?;
            let changed = tx.execute("DELETE FROM skill_skills WHERE id = ?1", params![id])?;
            tx.commit()?;
            Ok(changed > 0)
        })
    }

    pub fn set_bot_binding(
        &self,
        bot_id: &str,
        skill_ref: &str,
        enabled: bool,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let bot_id = bot_id.to_owned();
        let skill_ref = skill_ref.to_owned();
        self.sqlite.write(move |conn| {
            set_bot_binding_conn(conn, &bot_id, &skill_ref, enabled, now_ms)
                .map_err(StoreError::from)
        })
    }

    pub fn list_bot_bindings(&self, bot_id: &str) -> Result<Vec<BotSkillBindingRow>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .read(move |conn| list_bot_bindings_conn(conn, &bot_id).map_err(StoreError::from))
    }

    pub fn delete_bot_bindings(&self, bot_id: &str) -> Result<(), StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite.write(move |conn| {
            conn.execute(
                "DELETE FROM skill_bot_bindings WHERE bot_id = ?1",
                params![bot_id],
            )?;
            Ok(())
        })
    }

    pub fn preview_cascade_revocation(
        &self,
        root_skill_id: &str,
        root_version_id: Option<&str>,
    ) -> Result<Option<CascadeRevocationPreview>, StoreError> {
        let root_skill_id = root_skill_id.to_owned();
        let root_version_id = root_version_id.map(ToOwned::to_owned);
        self.sqlite.read(move |conn| {
            Ok(
                compute_revocation_plan(conn, &root_skill_id, root_version_id.as_deref())?
                    .map(|p| p.preview),
            )
        })
    }

    pub fn execute_cascade_revocation(
        &self,
        root_skill_id: &str,
        root_version_id: Option<&str>,
        reason: &str,
        now_ms: i64,
    ) -> Result<Option<CascadeRevocationResult>, StoreError> {
        let root_skill_id = root_skill_id.to_owned();
        let root_version_id = root_version_id.map(ToOwned::to_owned);
        let reason = reason.to_owned();
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let Some(plan) =
                compute_revocation_plan(&tx, &root_skill_id, root_version_id.as_deref())?
            else {
                return Ok(None);
            };
            let revocation_id = format!("rev_{}", short_id_12());
            for version_id in &plan.versions_to_revoke {
                tx.execute(
                    "UPDATE skill_versions SET revoked_at = ?1, revocation_id = ?2 WHERE id = ?3",
                    params![now_ms, revocation_id, version_id],
                )?;
            }

            let mut reverted_count = 0u32;
            let mut disabled_count = 0u32;
            for affected in &plan.preview.affected_skills {
                if affected.action == "revert"
                    && let Some(ref revert_id) = affected.revert_to_version_id
                    && let Some(clean_version) = get_version_by_id_conn(&tx, revert_id)?
                {
                    tx.execute(
                        "UPDATE skill_skills
                         SET name = ?1, description = ?2, user_authored_description = ?3,
                             source_kind = ?4, tainted = ?5, taint_source = ?6,
                             active_version_id = ?7, active_version_number = ?8, updated_at = ?9
                         WHERE id = ?10",
                        params![
                            clean_version.name,
                            clean_version.description,
                            i64::from(clean_version.user_authored_description),
                            clean_version.source_kind,
                            i64::from(clean_version.tainted),
                            clean_version.taint_source.as_deref(),
                            clean_version.id,
                            i64::from(clean_version.version_number),
                            now_ms,
                            affected.skill_id,
                        ],
                    )?;
                    reverted_count += 1;
                    continue;
                }

                tx.execute(
                    "UPDATE skill_skills SET enabled = 0, updated_at = ?1 WHERE id = ?2",
                    params![now_ms, affected.skill_id],
                )?;
                disabled_count += 1;
            }

            let affected_json_items: Vec<AffectedRevocationJson<'_>> = plan
                .preview
                .affected_skills
                .iter()
                .map(|a| AffectedRevocationJson {
                    skill_id: &a.skill_id,
                    slug: &a.slug,
                    name: &a.name,
                    current_version_id: &a.current_version_id,
                    current_version_number: a.current_version_number,
                    action: &a.action,
                    revert_to_version_id: a.revert_to_version_id.as_deref(),
                    revert_to_version_number: a.revert_to_version_number,
                    depth: a.depth,
                    taint_source: a.taint_source.as_deref(),
                })
                .collect();
            let affected_json =
                serde_json::to_string(&affected_json_items).unwrap_or_else(|_| "[]".to_owned());

            tx.execute(
                "INSERT INTO skill_revocations (id, root_skill_id, root_version_id, reason, affected_json, executed_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    revocation_id,
                    plan.preview.root_skill_id,
                    plan.preview.root_version_id.as_deref(),
                    reason,
                    affected_json,
                    now_ms,
                ],
            )?;
            tx.commit()?;

            Ok(Some(CascadeRevocationResult {
                revocation_id,
                root_skill_id: plan.preview.root_skill_id,
                root_slug: plan.preview.root_slug,
                reverted_count,
                disabled_count,
                affected_skills: plan.preview.affected_skills,
                executed_at: now_ms,
            }))
        })
    }
}

struct RevocationPlan {
    preview: CascadeRevocationPreview,
    versions_to_revoke: Vec<String>,
}

fn compute_revocation_plan(
    conn: &Connection,
    root_skill_id: &str,
    root_version_id: Option<&str>,
) -> rusqlite::Result<Option<RevocationPlan>> {
    let Some(root_skill) = get_skill_by_id_conn(conn, root_skill_id)? else {
        return Ok(None);
    };

    let mut stmt = conn.prepare("SELECT * FROM skill_versions ORDER BY version_number ASC")?;
    let all_versions: Vec<SkillVersionRecord> = stmt
        .query_map([], row_to_version)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut versions_by_skill: HashMap<String, Vec<SkillVersionRecord>> = HashMap::new();
    for version in &all_versions {
        versions_by_skill
            .entry(version.skill_id.clone())
            .or_default()
            .push(version.clone());
    }

    let mut revoked_version_ids: HashSet<String> = HashSet::new();
    let mut revoked_order: Vec<String> = Vec::new();
    let mut affected_depth: HashMap<String, u32> = HashMap::new();
    let mut queue: VecDeque<(String, Option<String>, u32)> = VecDeque::new();

    let empty = Vec::new();
    let root_versions = versions_by_skill.get(root_skill_id).unwrap_or(&empty);
    if let Some(target_ver_id) = root_version_id {
        let Some(target) = root_versions.iter().find(|v| v.id == target_ver_id) else {
            return Ok(None);
        };
        for v in root_versions {
            if v.version_number >= target.version_number && !v.has_revoked_at {
                if revoked_version_ids.insert(v.id.clone()) {
                    revoked_order.push(v.id.clone());
                }
                queue.push_back((root_skill_id.to_owned(), Some(v.id.clone()), 0));
            }
        }
    } else {
        let tainted_root: Vec<&SkillVersionRecord> = root_versions
            .iter()
            .filter(|v| v.tainted && !v.has_revoked_at)
            .collect();
        let targets: Vec<&SkillVersionRecord> = if !tainted_root.is_empty() {
            tainted_root
        } else {
            root_versions.iter().filter(|v| !v.has_revoked_at).collect()
        };
        for v in targets {
            if revoked_version_ids.insert(v.id.clone()) {
                revoked_order.push(v.id.clone());
            }
            queue.push_back((root_skill_id.to_owned(), Some(v.id.clone()), 0));
        }
    }
    affected_depth.insert(root_skill_id.to_owned(), 0);

    while let Some((cur_skill_id, cur_version_id, cur_depth)) = queue.pop_front() {
        for candidate in &all_versions {
            if candidate.has_revoked_at || revoked_version_ids.contains(&candidate.id) {
                continue;
            }
            let derived_from_cur_ver = cur_version_id.as_deref().is_some_and(|cv| {
                candidate.derived_from_version_id.as_deref() == Some(cv)
                    || candidate.parent_version_id.as_deref() == Some(cv)
            });
            let derived_from_cur_skill = candidate.derived_from_skill_id.as_deref()
                == Some(cur_skill_id.as_str())
                && candidate
                    .derived_from_version_id
                    .as_deref()
                    .is_none_or(|dv| revoked_version_ids.contains(dv));
            if !derived_from_cur_ver && !derived_from_cur_skill {
                continue;
            }
            if revoked_version_ids.insert(candidate.id.clone()) {
                revoked_order.push(candidate.id.clone());
            }
            let next_depth = if candidate.skill_id == cur_skill_id {
                cur_depth
            } else {
                cur_depth + 1
            };
            affected_depth
                .entry(candidate.skill_id.clone())
                .and_modify(|d| {
                    if next_depth < *d {
                        *d = next_depth;
                    }
                })
                .or_insert(next_depth);
            queue.push_back((
                candidate.skill_id.clone(),
                Some(candidate.id.clone()),
                next_depth,
            ));
        }
    }

    let mut affected_skills = Vec::new();
    for (skill_id, depth) in affected_depth {
        let Some(skill) = get_skill_by_id_conn(conn, &skill_id)? else {
            continue;
        };
        let Some(active_version_id) = skill.active_version_id.clone() else {
            continue;
        };
        let skill_versions = versions_by_skill.get(&skill_id).unwrap_or(&empty);
        if !skill_versions
            .iter()
            .any(|v| revoked_version_ids.contains(&v.id))
        {
            continue;
        }
        let revert_target = skill_versions
            .iter()
            .rev()
            .find(|v| !v.has_revoked_at && !revoked_version_ids.contains(&v.id) && !v.tainted);

        affected_skills.push(AffectedRevocationSkill {
            skill_id: skill.id,
            slug: skill.slug,
            name: skill.name,
            current_version_id: active_version_id,
            current_version_number: skill.active_version_number,
            action: if revert_target.is_some() {
                "revert".to_owned()
            } else {
                "disable".to_owned()
            },
            revert_to_version_id: revert_target.map(|v| v.id.clone()),
            revert_to_version_number: revert_target.map(|v| v.version_number),
            depth,
            taint_source: skill.taint_source,
        });
    }

    affected_skills.sort_by(|a, b| a.depth.cmp(&b.depth).then_with(|| a.slug.cmp(&b.slug)));
    let total_affected = affected_skills.len() as u32;

    Ok(Some(RevocationPlan {
        preview: CascadeRevocationPreview {
            root_skill_id: root_skill.id,
            root_slug: root_skill.slug,
            root_version_id: root_version_id.map(ToOwned::to_owned),
            affected_skills,
            total_affected,
        },
        versions_to_revoke: revoked_order,
    }))
}

fn commit_skill_version_conn(
    conn: &Connection,
    input: &CommitSkillVersionInput,
) -> rusqlite::Result<CommitSkillVersionResult> {
    let existing = get_skill_by_slug_conn(conn, &input.slug)?;
    let normalized_refs = with_reference_hashes(&input.references);
    let content_sha256 = compute_content_sha256(&input.skill_markdown, &normalized_refs);

    // Sticky taint provenance invariant matching `skill-store-main.ts`.
    let mut derived_taint = false;
    let mut derived_taint_source: Option<String> = None;
    if let Some(ref dv_id) = input.derived_from_version_id {
        if let Some(parent_ref) = get_version_by_id_conn(conn, dv_id)?
            && parent_ref.tainted
        {
            derived_taint = true;
            derived_taint_source = Some(
                parent_ref
                    .taint_source
                    .unwrap_or_else(|| format!("derived:{}", parent_ref.skill_id)),
            );
        }
    } else if let Some(ref ds_id) = input.derived_from_skill_id
        && let Some(parent_skill) = get_skill_by_id_conn(conn, ds_id)?
        && parent_skill.tainted
    {
        derived_taint = true;
        derived_taint_source = Some(
            parent_skill
                .taint_source
                .unwrap_or_else(|| format!("derived:{}", parent_skill.slug)),
        );
    }

    let inherited_taint = existing.as_ref().is_some_and(|e| e.tainted);
    let is_tainted = input.tainted
        || inherited_taint
        || derived_taint
        || input.source_kind == "imported"
        || input.source_kind == "tainted_turn";

    let resolved_taint_source = if is_tainted {
        input
            .taint_source
            .clone()
            .or_else(|| existing.as_ref().and_then(|e| e.taint_source.clone()))
            .or(derived_taint_source)
            .or_else(|| {
                Some(if input.source_kind == "imported" {
                    "imported".to_owned()
                } else {
                    "tainted_turn".to_owned()
                })
            })
    } else {
        None
    };

    let resolved_source_kind = if let Some(ref ex) = existing
        && (ex.source_kind == "imported" || ex.source_kind == "tainted_turn")
    {
        ex.source_kind.clone()
    } else if is_tainted && input.source_kind == "user" {
        "tainted_turn".to_owned()
    } else {
        input.source_kind.clone()
    };

    let skill_id = existing
        .as_ref()
        .map(|e| e.id.clone())
        .unwrap_or_else(|| format!("skill_{}", short_id_12()));
    let version_id = format!("skv_{}", short_id_12());
    let max_ver: i64 = conn.query_row(
        "SELECT COALESCE(MAX(version_number), 0) FROM skill_versions WHERE skill_id = ?1",
        params![skill_id],
        |row| row.get(0),
    )?;
    let next_version_number = (max_ver + 1) as u32;
    let enabled = input
        .enabled
        .unwrap_or_else(|| existing.as_ref().is_none_or(|e| e.enabled));
    let forked_from = input.forked_from_official_slug.clone().or_else(|| {
        existing
            .as_ref()
            .and_then(|e| e.forked_from_official_slug.clone())
    });

    if existing.is_none() {
        conn.execute(
            "INSERT INTO skill_skills (
                id, slug, name, description, user_authored_description, source_kind, tainted,
                taint_source, forked_from_official_slug, enabled, active_version_id, active_version_number,
                created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                skill_id,
                input.slug,
                input.name,
                input.description,
                i64::from(input.user_authored_description),
                resolved_source_kind,
                i64::from(is_tainted),
                resolved_taint_source.as_deref(),
                forked_from.as_deref(),
                i64::from(enabled),
                version_id,
                i64::from(next_version_number),
                input.now_ms,
                input.now_ms,
            ],
        )?;
    }

    let refs_json_items: Vec<StoredReferenceJson> = normalized_refs
        .iter()
        .map(|r| StoredReferenceJson {
            path: r.path.clone(),
            content: r.content.clone(),
            sha256: r.sha256.clone(),
        })
        .collect();
    let refs_json = serde_json::to_string(&refs_json_items).unwrap_or_else(|_| "[]".to_owned());

    conn.execute(
        "INSERT INTO skill_versions (
            id, skill_id, version_number, content_sha256, name, description, user_authored_description,
            skill_markdown, references_json, source_kind, tainted, taint_source, origin_turn_id,
            parent_version_id, derived_from_skill_id, derived_from_version_id, created_by, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
        params![
            version_id,
            skill_id,
            i64::from(next_version_number),
            content_sha256,
            input.name,
            input.description,
            i64::from(input.user_authored_description),
            input.skill_markdown,
            refs_json,
            resolved_source_kind,
            i64::from(is_tainted),
            resolved_taint_source.as_deref(),
            input.origin_turn_id.as_deref(),
            existing.as_ref().and_then(|e| e.active_version_id.as_deref()),
            input.derived_from_skill_id.as_deref(),
            input.derived_from_version_id.as_deref(),
            input.created_by,
            input.now_ms,
        ],
    )?;

    if existing.is_some() {
        conn.execute(
            "UPDATE skill_skills
             SET name = ?1, description = ?2, user_authored_description = ?3, source_kind = ?4,
                 tainted = ?5, taint_source = ?6, forked_from_official_slug = ?7, enabled = ?8,
                 active_version_id = ?9, active_version_number = ?10, updated_at = ?11
             WHERE id = ?12",
            params![
                input.name,
                input.description,
                i64::from(input.user_authored_description),
                resolved_source_kind,
                i64::from(is_tainted),
                resolved_taint_source.as_deref(),
                forked_from.as_deref(),
                i64::from(enabled),
                version_id,
                i64::from(next_version_number),
                input.now_ms,
                skill_id,
            ],
        )?;
    }

    let skill =
        get_skill_by_id_conn(conn, &skill_id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    let version =
        get_version_by_id_conn(conn, &version_id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    Ok(CommitSkillVersionResult {
        skill,
        version,
        created: existing.is_none(),
    })
}

fn list_skills_conn(conn: &Connection) -> rusqlite::Result<Vec<StoredSkillRow>> {
    let mut stmt = conn.prepare("SELECT * FROM skill_skills ORDER BY updated_at DESC, slug ASC")?;
    let rows = stmt
        .query_map([], row_to_stored_skill)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn get_skill_by_id_conn(
    conn: &Connection,
    skill_id: &str,
) -> rusqlite::Result<Option<StoredSkillRow>> {
    conn.query_row(
        "SELECT * FROM skill_skills WHERE id = ?1",
        params![skill_id],
        row_to_stored_skill,
    )
    .optional()
}

fn get_skill_by_slug_conn(
    conn: &Connection,
    slug: &str,
) -> rusqlite::Result<Option<StoredSkillRow>> {
    conn.query_row(
        "SELECT * FROM skill_skills WHERE slug = ?1",
        params![slug],
        row_to_stored_skill,
    )
    .optional()
}

fn get_version_by_id_conn(
    conn: &Connection,
    version_id: &str,
) -> rusqlite::Result<Option<SkillVersionRecord>> {
    conn.query_row(
        "SELECT * FROM skill_versions WHERE id = ?1",
        params![version_id],
        row_to_version,
    )
    .optional()
}

fn list_versions_conn(
    conn: &Connection,
    skill_id: &str,
) -> rusqlite::Result<Vec<SkillVersionRecord>> {
    let mut stmt = conn
        .prepare("SELECT * FROM skill_versions WHERE skill_id = ?1 ORDER BY version_number DESC")?;
    let rows = stmt
        .query_map(params![skill_id], row_to_version)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn set_bot_binding_conn(
    conn: &Connection,
    bot_id: &str,
    skill_ref: &str,
    enabled: bool,
    now_ms: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO skill_bot_bindings (bot_id, skill_ref, enabled, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (bot_id, skill_ref) DO UPDATE SET
           enabled = excluded.enabled,
           updated_at = excluded.updated_at",
        params![bot_id, skill_ref, i64::from(enabled), now_ms],
    )?;
    Ok(())
}

fn list_bot_bindings_conn(
    conn: &Connection,
    bot_id: &str,
) -> rusqlite::Result<Vec<BotSkillBindingRow>> {
    let mut stmt = conn.prepare(
        "SELECT bot_id, skill_ref, enabled, updated_at FROM skill_bot_bindings WHERE bot_id = ?1",
    )?;
    let rows = stmt
        .query_map(params![bot_id], |row| {
            Ok(BotSkillBindingRow {
                bot_id: row.get(0)?,
                skill_ref: row.get(1)?,
                enabled: row.get::<_, i64>(2)? != 0,
                updated_at: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn row_to_stored_skill(row: &Row<'_>) -> rusqlite::Result<StoredSkillRow> {
    let raw_source: String = row.get("source_kind")?;
    let source_kind = normalize_source_kind(&raw_source).to_owned();
    let taint_source = non_empty_opt(row.get("taint_source")?);
    let forked_from = non_empty_opt(row.get("forked_from_official_slug")?);
    let active_version_id = non_empty_opt(row.get("active_version_id")?);
    Ok(StoredSkillRow {
        id: row.get("id")?,
        slug: row.get("slug")?,
        name: row.get("name")?,
        description: row.get("description")?,
        user_authored_description: row.get::<_, i64>("user_authored_description")? != 0,
        source_kind,
        tainted: row.get::<_, i64>("tainted")? != 0,
        taint_source,
        forked_from_official_slug: forked_from,
        enabled: row.get::<_, i64>("enabled")? != 0,
        active_version_id,
        active_version_number: row.get::<_, i64>("active_version_number")?.max(0) as u32,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn row_to_version(row: &Row<'_>) -> rusqlite::Result<SkillVersionRecord> {
    let raw_source: String = row.get("source_kind")?;
    let raw_creator: String = row.get("created_by")?;
    let refs_raw: String = row.get("references_json")?;
    let references: Vec<SkillReferenceFile> =
        serde_json::from_str::<Vec<StoredReferenceJson>>(&refs_raw)
            .unwrap_or_default()
            .into_iter()
            .filter(|r| is_safe_relative_reference_path(&r.path))
            .map(|r| SkillReferenceFile {
                path: r.path,
                content: r.content,
                sha256: r.sha256.filter(|s| !s.is_empty()),
            })
            .collect();
    let revoked_opt: Option<i64> = row.get("revoked_at")?;
    Ok(SkillVersionRecord {
        id: row.get("id")?,
        skill_id: row.get("skill_id")?,
        version_number: row.get::<_, i64>("version_number")?.max(0) as u32,
        content_sha256: row.get("content_sha256")?,
        name: row.get("name")?,
        description: row.get("description")?,
        user_authored_description: row.get::<_, i64>("user_authored_description")? != 0,
        skill_markdown: row.get("skill_markdown")?,
        references,
        source_kind: normalize_source_kind(&raw_source).to_owned(),
        tainted: row.get::<_, i64>("tainted")? != 0,
        taint_source: non_empty_opt(row.get("taint_source")?),
        origin_turn_id: non_empty_opt(row.get("origin_turn_id")?),
        parent_version_id: non_empty_opt(row.get("parent_version_id")?),
        derived_from_skill_id: non_empty_opt(row.get("derived_from_skill_id")?),
        derived_from_version_id: non_empty_opt(row.get("derived_from_version_id")?),
        created_by: normalize_creator(&raw_creator).to_owned(),
        created_at: row.get("created_at")?,
        has_revoked_at: revoked_opt.is_some(),
        revoked_at: revoked_opt.unwrap_or(0),
        revocation_id: non_empty_opt(row.get("revocation_id")?),
    })
}

fn non_empty_opt(val: Option<String>) -> Option<String> {
    val.filter(|s| !s.is_empty())
}

fn normalize_source_kind(raw: &str) -> &str {
    match raw {
        "official" | "user" | "imported" | "tainted_turn" | "checkout" => raw,
        _ => "user",
    }
}

fn normalize_creator(raw: &str) -> &str {
    match raw {
        "platform" | "user" | "bot" | "import" => raw,
        _ => "user",
    }
}

pub fn with_reference_hashes(references: &[SkillReferenceFile]) -> Vec<SkillReferenceFile> {
    references
        .iter()
        .map(|r| SkillReferenceFile {
            path: r.path.clone(),
            content: r.content.clone(),
            sha256: r
                .sha256
                .clone()
                .filter(|s| !s.is_empty())
                .or_else(|| Some(sha256_hex(r.content.as_bytes()))),
        })
        .collect()
}

pub fn compute_content_sha256(skill_markdown: &str, references: &[SkillReferenceFile]) -> String {
    let mut payload = Vec::with_capacity(skill_markdown.len() + 32);
    payload.extend_from_slice(b"SKILL.md\0");
    payload.extend_from_slice(skill_markdown.as_bytes());
    let mut sorted: Vec<&SkillReferenceFile> = references.iter().collect();
    sorted.sort_by(|a, b| a.path.cmp(&b.path));
    for reference in sorted {
        payload.extend_from_slice(b"\0REF\0");
        payload.extend_from_slice(reference.path.as_bytes());
        payload.push(0);
        payload.extend_from_slice(reference.content.as_bytes());
    }
    sha256_hex(&payload)
}

fn short_id_12() -> String {
    let simple = Uuid::new_v4().simple().to_string();
    simple[..12].to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn sticky_taint_and_cascade_revocation_work_atomically() {
        let dir = std::env::temp_dir().join(format!("sigo-skills-store-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        let sqlite = SqliteStore::open(
            dir.join("bots.sqlite"),
            None,
            sigo_store::StoreConfig::default(),
        )
        .unwrap();
        let store = SkillStore::open(sqlite).unwrap();

        // 1. Import untrusted skill (tainted).
        let imported = store
            .commit_skill_version_with_bindings(
                CommitSkillVersionInput {
                    slug: "vendor-playbook".to_owned(),
                    name: "Vendor Playbook".to_owned(),
                    description: "Vendor rules".to_owned(),
                    user_authored_description: false,
                    skill_markdown: "# Vendor".to_owned(),
                    references: Vec::new(),
                    source_kind: "imported".to_owned(),
                    tainted: true,
                    taint_source: Some("import:vendor-gist".to_owned()),
                    forked_from_official_slug: None,
                    origin_turn_id: None,
                    derived_from_skill_id: None,
                    derived_from_version_id: None,
                    created_by: "import".to_owned(),
                    enabled: None,
                    now_ms: 1000,
                },
                &[],
            )
            .unwrap();
        assert!(imported.skill.tainted);

        // 2. Derived skill inherits taint & lineage.
        let derived = store
            .commit_skill_version_with_bindings(
                CommitSkillVersionInput {
                    slug: "derived-rule".to_owned(),
                    name: "Derived Rule".to_owned(),
                    description: "Derived".to_owned(),
                    user_authored_description: false,
                    skill_markdown: "# Derived".to_owned(),
                    references: Vec::new(),
                    source_kind: "tainted_turn".to_owned(),
                    tainted: true,
                    taint_source: Some("import:vendor-gist".to_owned()),
                    forked_from_official_slug: None,
                    origin_turn_id: Some("turn_1".to_owned()),
                    derived_from_skill_id: Some(imported.skill.id.clone()),
                    derived_from_version_id: Some(imported.version.id.clone()),
                    created_by: "bot".to_owned(),
                    enabled: None,
                    now_ms: 2000,
                },
                &[],
            )
            .unwrap();
        assert!(derived.skill.tainted);

        // 3. Clean user skill that later gets a tainted v2 reverts cleanly to v1 on cascade!
        let mixed_v1 = store
            .commit_skill_version_with_bindings(
                CommitSkillVersionInput {
                    slug: "mixed-skill".to_owned(),
                    name: "Mixed v1".to_owned(),
                    description: "Clean v1".to_owned(),
                    user_authored_description: true,
                    skill_markdown: "# Clean v1".to_owned(),
                    references: Vec::new(),
                    source_kind: "user".to_owned(),
                    tainted: false,
                    taint_source: None,
                    forked_from_official_slug: None,
                    origin_turn_id: None,
                    derived_from_skill_id: None,
                    derived_from_version_id: None,
                    created_by: "user".to_owned(),
                    enabled: None,
                    now_ms: 2500,
                },
                &[],
            )
            .unwrap();
        assert!(!mixed_v1.skill.tainted);

        let _mixed_v2 = store
            .commit_skill_version_with_bindings(
                CommitSkillVersionInput {
                    slug: "mixed-skill".to_owned(),
                    name: "Mixed v2".to_owned(),
                    description: "Tainted v2".to_owned(),
                    user_authored_description: false,
                    skill_markdown: "# Tainted v2".to_owned(),
                    references: Vec::new(),
                    source_kind: "tainted_turn".to_owned(),
                    tainted: true,
                    taint_source: Some("import:vendor-gist".to_owned()),
                    forked_from_official_slug: None,
                    origin_turn_id: Some("turn_2".to_owned()),
                    derived_from_skill_id: Some(derived.skill.id.clone()),
                    derived_from_version_id: Some(derived.version.id.clone()),
                    created_by: "bot".to_owned(),
                    enabled: None,
                    now_ms: 3000,
                },
                &[],
            )
            .unwrap();

        // 4. Preview & execute cascade revocation from root `vendor-playbook`.
        let preview = store
            .preview_cascade_revocation(&imported.skill.id, None)
            .unwrap()
            .expect("preview");
        assert_eq!(preview.total_affected, 3);
        let actions: HashMap<&str, &str> = preview
            .affected_skills
            .iter()
            .map(|a| (a.slug.as_str(), a.action.as_str()))
            .collect();
        assert_eq!(actions["vendor-playbook"], "disable");
        assert_eq!(actions["derived-rule"], "disable");
        assert_eq!(actions["mixed-skill"], "revert");

        let result = store
            .execute_cascade_revocation(&imported.skill.id, None, "test revoke", 4000)
            .unwrap()
            .expect("result");
        assert_eq!(result.disabled_count, 2);
        assert_eq!(result.reverted_count, 1);

        assert!(
            !store
                .get_skill_by_id(&imported.skill.id)
                .unwrap()
                .unwrap()
                .enabled
        );
        assert!(
            !store
                .get_skill_by_id(&derived.skill.id)
                .unwrap()
                .unwrap()
                .enabled
        );
        let reverted = store.get_skill_by_slug("mixed-skill").unwrap().unwrap();
        assert!(reverted.enabled);
        assert!(!reverted.tainted);
        assert_eq!(reverted.active_version_number, 1);
        assert_eq!(reverted.name, "Mixed v1");

        let _ = fs::remove_dir_all(&dir);
    }
}
