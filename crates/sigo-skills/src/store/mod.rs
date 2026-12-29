//! SQLite WAL repository for `@sigo/skills` (`skill_*` tables inside `bots.sqlite`) using `sigo-store`.

use std::collections::{HashMap, HashSet, VecDeque};

use crate::records::{
    AffectedRevocationSkill, CascadeRevocationPreview, CascadeRevocationResult, SkillReferenceFile,
    SkillVersion,
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use sigo_store::{Migration, SchemaPlan, SqliteStore, StoreError};
use sigo_types::id::{BotId, SkillId, SkillVersionId, TurnId};
use uuid::Uuid;

use crate::model::{is_safe_relative_reference_path, sha256_hex};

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
pub(crate) const SKILLS_SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "skills",
    migrations: SKILLS_MIGRATIONS,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StoredSkillRow {
    pub id: SkillId,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub user_authored_description: bool,
    pub source_kind: String,
    pub tainted: bool,
    pub taint_source: Option<String>,
    pub forked_from_official_slug: Option<String>,
    pub enabled: bool,
    pub active_version_id: Option<SkillVersionId>,
    pub active_version_number: u32,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct BotSkillBindingRow {
    pub bot_id: BotId,
    pub skill_ref: String,
    pub enabled: bool,
    pub updated_at: i64,
}

/// Input for creating or appending a new immutable `SkillVersion` row.
#[derive(Debug, Clone)]
pub(crate) struct CommitSkillVersionInput {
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
    pub origin_turn_id: Option<TurnId>,
    pub derived_from_skill_id: Option<SkillId>,
    pub derived_from_version_id: Option<SkillVersionId>,
    pub created_by: String,
    pub enabled: Option<bool>,
    pub now_ms: i64,
}

#[derive(Debug, Clone)]
pub(crate) struct CommitSkillVersionResult {
    pub skill: StoredSkillRow,
    pub version: SkillVersion,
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
    skill_id: &'a SkillId,
    slug: &'a str,
    name: &'a str,
    current_version_id: &'a SkillVersionId,
    current_version_number: u32,
    action: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    revert_to_version_id: Option<&'a SkillVersionId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    revert_to_version_number: Option<u32>,
    depth: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    taint_source: Option<&'a str>,
}

/// SQLite repository backing `@sigo/skills` inside shared `bots.sqlite`.
#[derive(Clone)]
pub(crate) struct SkillStore {
    sqlite: SqliteStore,
}

impl SkillStore {
    /// Wraps an already-migrated `sqlite` (`bots.sqlite`) authored by the Runtime schema shell.
    pub(crate) fn open(sqlite: SqliteStore) -> Self {
        Self { sqlite }
    }

    pub(crate) async fn list_skills(&self) -> Result<Vec<StoredSkillRow>, StoreError> {
        self.sqlite
            .read_async(move |conn| list_skills_conn(conn).map_err(StoreError::from))
            .await
    }

    pub(crate) async fn get_skill_by_id(
        &self,
        skill_id: &SkillId,
    ) -> Result<Option<StoredSkillRow>, StoreError> {
        let id = skill_id.to_owned();
        self.sqlite
            .read_async(move |conn| get_skill_by_id_conn(conn, &id).map_err(StoreError::from))
            .await
    }

    pub(crate) async fn get_skill_by_slug(
        &self,
        slug: &str,
    ) -> Result<Option<StoredSkillRow>, StoreError> {
        let slug = slug.to_owned();
        self.sqlite
            .read_async(move |conn| get_skill_by_slug_conn(conn, &slug).map_err(StoreError::from))
            .await
    }

    pub(crate) async fn get_version_by_id(
        &self,
        version_id: &SkillVersionId,
    ) -> Result<Option<SkillVersion>, StoreError> {
        let id = version_id.to_owned();
        self.sqlite
            .read_async(move |conn| get_version_by_id_conn(conn, &id).map_err(StoreError::from))
            .await
    }

    pub(crate) async fn list_versions(
        &self,
        skill_id: &SkillId,
    ) -> Result<Vec<SkillVersion>, StoreError> {
        let id = skill_id.to_owned();
        self.sqlite
            .read_async(move |conn| list_versions_conn(conn, &id).map_err(StoreError::from))
            .await
    }

    pub(crate) async fn commit_skill_version_with_bindings(
        &self,
        input: CommitSkillVersionInput,
        bindings: &[(BotId, String, bool)],
    ) -> Result<CommitSkillVersionResult, StoreError> {
        let bindings = bindings.to_vec();
        self.sqlite
            .write_async(move |conn| {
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
            .await
    }

    pub(crate) async fn set_skill_enabled(
        &self,
        skill_id: &SkillId,
        enabled: bool,
        now_ms: i64,
    ) -> Result<Option<StoredSkillRow>, StoreError> {
        let id = skill_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                if get_skill_by_id_conn(&tx, &id)?.is_none() {
                    return Ok(None);
                }
                tx.execute(
                    "UPDATE skill_skills SET enabled = ?1, updated_at = ?2 WHERE id = ?3",
                    params![i64::from(enabled), now_ms, id.as_str()],
                )?;
                let updated = get_skill_by_id_conn(&tx, &id)?;
                tx.commit()?;
                Ok(updated)
            })
            .await
    }

    pub(crate) async fn delete_skill(&self, skill_id: &SkillId) -> Result<bool, StoreError> {
        let id = skill_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                if get_skill_by_id_conn(&tx, &id)?.is_none() {
                    return Ok(false);
                }
                tx.execute(
                    "DELETE FROM skill_bot_bindings WHERE skill_ref = ?1",
                    params![format!("skill:{id}")],
                )?;
                let changed = tx.execute(
                    "DELETE FROM skill_skills WHERE id = ?1",
                    params![id.as_str()],
                )?;
                tx.commit()?;
                Ok(changed > 0)
            })
            .await
    }

    pub(crate) async fn set_bot_binding(
        &self,
        bot_id: &BotId,
        skill_ref: &str,
        enabled: bool,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        let bot_id = bot_id.to_owned();
        let skill_ref = skill_ref.to_owned();
        self.sqlite
            .write_async(move |conn| {
                set_bot_binding_conn(conn, &bot_id, &skill_ref, enabled, now_ms)
                    .map_err(StoreError::from)
            })
            .await
    }

    pub(crate) async fn list_bot_bindings(
        &self,
        bot_id: &BotId,
    ) -> Result<Vec<BotSkillBindingRow>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .read_async(move |conn| list_bot_bindings_conn(conn, &bot_id).map_err(StoreError::from))
            .await
    }

    pub(crate) async fn delete_bot_bindings(&self, bot_id: &BotId) -> Result<(), StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "DELETE FROM skill_bot_bindings WHERE bot_id = ?1",
                    params![bot_id.as_str()],
                )?;
                Ok(())
            })
            .await
    }
}

/// A stored version number as `u32`: negative values read as 0, oversized ones saturate.
fn saturating_u32(value: i64) -> u32 {
    u32::try_from(value.max(0)).unwrap_or(u32::MAX)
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

    let skill_id: SkillId = match &existing {
        Some(row) => row.id.clone(),
        None => format!("skill_{}", short_id_12())
            .parse()
            .map_err(|err| rusqlite::Error::ToSqlConversionFailure(Box::new(err)))?,
    };
    let version_id: SkillVersionId = format!("skv_{}", short_id_12())
        .parse()
        .map_err(|err| rusqlite::Error::ToSqlConversionFailure(Box::new(err)))?;
    let max_ver: i64 = conn.query_row(
        "SELECT COALESCE(MAX(version_number), 0) FROM skill_versions WHERE skill_id = ?1",
        params![skill_id.as_str()],
        |row| row.get(0),
    )?;
    let next_version_number = u32::try_from(max_ver + 1)
        .map_err(|_| rusqlite::Error::IntegralValueOutOfRange(0, max_ver + 1))?;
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
                skill_id.as_str(),
                input.slug,
                input.name,
                input.description,
                i64::from(input.user_authored_description),
                resolved_source_kind,
                i64::from(is_tainted),
                resolved_taint_source.as_deref(),
                forked_from.as_deref(),
                i64::from(enabled),
                version_id.as_str(),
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
            version_id.as_str(),
            skill_id.as_str(),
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
            input.origin_turn_id.as_ref().map(TurnId::as_str),
            existing.as_ref().and_then(|e| e.active_version_id.as_ref().map(SkillVersionId::as_str)),
            input.derived_from_skill_id.as_ref().map(SkillId::as_str),
            input.derived_from_version_id.as_ref().map(SkillVersionId::as_str),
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
                version_id.as_str(),
                i64::from(next_version_number),
                input.now_ms,
                skill_id.as_str(),
            ],
        )?;
    }

    let skill =
        get_skill_by_id_conn(conn, &skill_id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    let version =
        get_version_by_id_conn(conn, &version_id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    let _ = existing;
    Ok(CommitSkillVersionResult { skill, version })
}

fn list_skills_conn(conn: &Connection) -> rusqlite::Result<Vec<StoredSkillRow>> {
    let mut stmt = conn.prepare("SELECT * FROM skill_skills ORDER BY updated_at DESC, slug ASC")?;
    let rows = stmt
        .query_map([], row_to_stored_skill)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub(crate) fn get_skill_by_id_conn(
    conn: &Connection,
    skill_id: &SkillId,
) -> rusqlite::Result<Option<StoredSkillRow>> {
    conn.query_row(
        "SELECT * FROM skill_skills WHERE id = ?1",
        params![skill_id.as_str()],
        row_to_stored_skill,
    )
    .optional()
}

pub(crate) fn get_skill_by_slug_conn(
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
    version_id: &SkillVersionId,
) -> rusqlite::Result<Option<SkillVersion>> {
    conn.query_row(
        "SELECT * FROM skill_versions WHERE id = ?1",
        params![version_id.as_str()],
        row_to_version,
    )
    .optional()
}

fn list_versions_conn(
    conn: &Connection,
    skill_id: &SkillId,
) -> rusqlite::Result<Vec<SkillVersion>> {
    let mut stmt = conn
        .prepare("SELECT * FROM skill_versions WHERE skill_id = ?1 ORDER BY version_number DESC")?;
    let rows = stmt
        .query_map(params![skill_id.as_str()], row_to_version)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub(crate) fn set_bot_binding_conn(
    conn: &Connection,
    bot_id: &BotId,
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
        params![bot_id.as_str(), skill_ref, i64::from(enabled), now_ms],
    )?;
    Ok(())
}

fn list_bot_bindings_conn(
    conn: &Connection,
    bot_id: &BotId,
) -> rusqlite::Result<Vec<BotSkillBindingRow>> {
    let mut stmt = conn.prepare(
        "SELECT bot_id, skill_ref, enabled, updated_at FROM skill_bot_bindings WHERE bot_id = ?1",
    )?;
    let rows = stmt
        .query_map(params![bot_id.as_str()], |row| {
            Ok(BotSkillBindingRow {
                bot_id: sigo_store::row_id(row, 0)?,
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
    let active_version_id = optional_stored_id(row, "active_version_id")?;
    Ok(StoredSkillRow {
        id: sigo_store::row_id(row, 0)?,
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
        active_version_number: saturating_u32(row.get("active_version_number")?),
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn row_to_version(row: &Row<'_>) -> rusqlite::Result<SkillVersion> {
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
    Ok(SkillVersion {
        id: sigo_store::row_id(row, row.as_ref().column_index("id")?)?,
        skill_id: sigo_store::row_id(row, row.as_ref().column_index("skill_id")?)?,
        version_number: saturating_u32(row.get("version_number")?),
        content_sha256: row.get("content_sha256")?,
        name: row.get("name")?,
        description: row.get("description")?,
        user_authored_description: row.get::<_, i64>("user_authored_description")? != 0,
        skill_markdown: row.get("skill_markdown")?,
        references,
        source_kind: normalize_source_kind(&raw_source).to_owned(),
        tainted: row.get::<_, i64>("tainted")? != 0,
        taint_source: non_empty_opt(row.get("taint_source")?),
        origin_turn_id: optional_stored_id(row, "origin_turn_id")?,
        parent_version_id: optional_stored_id(row, "parent_version_id")?,
        derived_from_skill_id: optional_stored_id(row, "derived_from_skill_id")?,
        derived_from_version_id: optional_stored_id(row, "derived_from_version_id")?,
        created_by: normalize_creator(&raw_creator).to_owned(),
        created_at: row.get("created_at")?,
        revoked_at: revoked_opt,
        revocation_id: optional_stored_id(row, "revocation_id")?,
    })
}

// Earlier Skills writers used both NULL and the empty string for absent links.
fn optional_stored_id<T: std::str::FromStr<Err = sigo_types::id::IdError>>(
    row: &Row<'_>,
    column: &str,
) -> rusqlite::Result<Option<T>> {
    let index = row.as_ref().column_index(column)?;
    non_empty_opt(row.get(index)?)
        .map(|value| {
            value.parse().map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    index,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })
        })
        .transpose()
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

pub(crate) fn with_reference_hashes(references: &[SkillReferenceFile]) -> Vec<SkillReferenceFile> {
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

pub(crate) fn compute_content_sha256(
    skill_markdown: &str,
    references: &[SkillReferenceFile],
) -> String {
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

    #[tokio::test]
    async fn sticky_taint_and_cascade_revocation_work_atomically() {
        let dir = std::env::temp_dir().join(format!("sigo-skills-store-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        let sqlite = SqliteStore::open(
            dir.join("bots.sqlite"),
            Some(&SKILLS_SCHEMA_PLAN),
            sigo_store::StoreConfig::default(),
        )
        .unwrap();
        let store = SkillStore::open(sqlite);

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
            .await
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
                    origin_turn_id: Some("turn_1".parse().unwrap()),
                    derived_from_skill_id: Some(imported.skill.id.clone()),
                    derived_from_version_id: Some(imported.version.id.clone()),
                    created_by: "bot".to_owned(),
                    enabled: None,
                    now_ms: 2000,
                },
                &[],
            )
            .await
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
            .await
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
                    origin_turn_id: Some("turn_2".parse().unwrap()),
                    derived_from_skill_id: Some(derived.skill.id.clone()),
                    derived_from_version_id: Some(derived.version.id.clone()),
                    created_by: "bot".to_owned(),
                    enabled: None,
                    now_ms: 3000,
                },
                &[],
            )
            .await
            .unwrap();

        // 4. Preview & execute cascade revocation from root `vendor-playbook`.
        let preview = store
            .preview_cascade_revocation(&imported.skill.id, None)
            .await
            .unwrap()
            .expect("preview");
        assert_eq!(preview.total_affected, 3);
        let actions: HashMap<&str, &str> = preview
            .affected_skills
            .iter()
            .map(|a| (a.slug.as_str(), a.action()))
            .collect();
        assert_eq!(actions["vendor-playbook"], "disable");
        assert_eq!(actions["derived-rule"], "disable");
        assert_eq!(actions["mixed-skill"], "revert");

        let result = store
            .execute_cascade_revocation(&imported.skill.id, None, "test revoke", 4000)
            .await
            .unwrap()
            .expect("result");
        assert_eq!(result.disabled_count, 2);
        assert_eq!(result.reverted_count, 1);

        assert!(
            !store
                .get_skill_by_id(&imported.skill.id)
                .await
                .unwrap()
                .unwrap()
                .enabled
        );
        assert!(
            !store
                .get_skill_by_id(&derived.skill.id)
                .await
                .unwrap()
                .unwrap()
                .enabled
        );
        let reverted = store
            .get_skill_by_slug("mixed-skill")
            .await
            .unwrap()
            .unwrap();
        assert!(reverted.enabled);
        assert!(!reverted.tainted);
        assert_eq!(reverted.active_version_number, 1);
        assert_eq!(reverted.name, "Mixed v1");

        let _ = fs::remove_dir_all(&dir);
    }
}

mod revocation;

fn table_exists(conn: &Connection, table: &str) -> rusqlite::Result<bool> {
    let found: Option<i32> = conn
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1",
            params![table],
            |row| row.get(0),
        )
        .optional()?;
    Ok(found.is_some())
}

/// Exports Bot-scoped skill bindings for the Runtime migration bundle.
pub(crate) fn export_bot_bindings(
    conn: &Connection,
    bot_id: &BotId,
) -> Result<Vec<(String, bool)>, StoreError> {
    if !table_exists(conn, "skill_bot_bindings")? {
        return Ok(Vec::new());
    }
    let mut stmt = conn.prepare(
        "SELECT skill_ref, enabled FROM skill_bot_bindings WHERE bot_id = ?1 ORDER BY skill_ref ASC",
    )?;
    let rows = stmt.query_map(params![bot_id.as_str()], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? != 0))
    })?;
    let mut bindings = Vec::new();
    for row in rows {
        bindings.push(row?);
    }
    Ok(bindings)
}

/// Imports Bot-scoped skill bindings inside the caller's atomic `bots.sqlite` transaction.
pub(crate) fn import_bot_bindings(
    conn: &Connection,
    bot_id: &BotId,
    bindings: &[(String, bool)],
    now_ms: i64,
) -> Result<u32, StoreError> {
    if !table_exists(conn, "skill_bot_bindings")? {
        return Ok(0);
    }
    let mut imported = 0u32;
    for (skill_ref, enabled) in bindings {
        conn.execute(
            "INSERT INTO skill_bot_bindings (bot_id, skill_ref, enabled, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (bot_id, skill_ref) DO UPDATE SET
                enabled = excluded.enabled,
                updated_at = excluded.updated_at",
            params![bot_id.as_str(), skill_ref, i32::from(*enabled), now_ms],
        )?;
        imported += 1;
    }
    Ok(imported)
}
