//! Protobuf `sigo.skills.v1.SkillsService` handlers and Bot turn integration (SIGO-375, SIGO-868).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use crate::records::{
    CascadeRevocationPreview, CascadeRevocationResult, SkillBundle, SkillCatalogSnapshot,
    SkillDetail, SkillReferenceFile, SkillSummary, SkillVersion,
};
use serde_json::Value;
use sigo_types::id::{BotId, SkillId, SkillVersionId};
use sigo_types::sync::MutexExt;
use sigo_types::time::Clock;
use uuid::Uuid;

use crate::catalog::{build_skill_catalog, is_skill_catalog_eligible};
use crate::config::{ActivityPort, Config, RuntimeEventSink, SkillRuntimeEvent, SkillToolResult};
use crate::error::SkillError;
use crate::files::{CheckoutSkillRecord, SkillFileStore};
use crate::model::{
    MAX_SKILL_FILE_BYTES, MAX_SKILL_REFERENCE_FILES, format_skill_markdown,
    is_safe_relative_reference_path, is_valid_skill_slug, normalize_skill_slug,
    parse_skill_markdown, parse_slash_skill_invocation,
};
use crate::official::{
    OFFICIAL_SKILLS, OfficialSkillDef, find_official_skill, get_official_skill,
    is_official_skill_slug, official_skill_for_preset,
};
use crate::store::{BotSkillBindingRow, CommitSkillVersionInput, SkillStore, StoredSkillRow};

/// A Skill identified on the proposal by its stable ID and displayed name.
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProposalSkill {
    pub id: SkillId,
    pub name: String,
}

/// Turn-scoped taint lineage remembered when an untrusted skill is read or slash-invoked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnTaintLineage {
    pub skill_id: SkillId,
    pub version_id: Option<SkillVersionId>,
    pub taint_source: Option<String>,
}

/// Preprocessed user chat message produced when a leading `/<slug>` skill is invoked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreprocessedSkillMessage {
    pub content: String,
    pub tainted: bool,
    pub taint_source: Option<String>,
}

/// Outcome of executing `read_skill` or `save_skill` on the Bot brain path.
#[derive(Debug, Clone)]
pub struct ExecutedSkillTool {
    pub result: SkillToolResult,
    pub activity_receipt: Option<Value>,
    pub tainted_output: bool,
}

struct SkillDraft {
    slug: String,
    name: String,
    description: String,
    body: String,
    references: Vec<SkillReferenceFile>,
    user_authored_description: Option<bool>,
    bot_id: Option<BotId>,
}

struct SkillImport {
    slug: Option<String>,
    name: Option<String>,
    description: Option<String>,
    skill_markdown: Option<String>,
    references: Vec<SkillReferenceFile>,
    directory_path: Option<String>,
    source_label: Option<String>,
    user_authored_description: Option<bool>,
    bot_id: Option<BotId>,
}

struct SavedSkill {
    detail: SkillDetail,
    version: SkillVersion,
}

/// Shared state backing `sigo.skills.v1.SkillsService` inside `sigo-runtime`.
#[derive(Clone)]
pub struct SkillsServiceState {
    store: SkillStore,
    files: SkillFileStore,
    clock: Arc<dyn Clock>,
    activity: Arc<dyn ActivityPort>,
    runtime_events: Arc<dyn RuntimeEventSink>,
    turn_taint_lineage: Arc<Mutex<HashMap<BotId, TurnTaintLineage>>>,
}

fn parse_id<T: std::str::FromStr<Err = sigo_types::id::IdError>>(
    value: &str,
) -> Result<T, SkillError> {
    Ok(value.parse()?)
}

fn optional_id<T: std::str::FromStr<Err = sigo_types::id::IdError>>(
    value: Option<&str>,
) -> Result<Option<T>, SkillError> {
    value.filter(|id| !id.is_empty()).map(parse_id).transpose()
}

impl SkillsServiceState {
    pub async fn open(config: Config) -> Result<Self, SkillError> {
        let store = SkillStore::open(config.sqlite);
        let files = SkillFileStore::new(config.state_dir.join("skills"));
        let state = Self {
            store,
            files,
            clock: config.clock,
            activity: config.activity,
            runtime_events: config.runtime_events,
            turn_taint_lineage: Arc::new(Mutex::new(HashMap::new())),
        };
        state.sync_all_active_skills_to_disk().await;
        Ok(state)
    }

    fn now_ms(&self) -> i64 {
        self.clock.now().0
    }

    pub async fn sync_all_active_skills_to_disk(&self) {
        if let Ok(rows) = self.store.list_skills().await {
            for row in rows {
                let _ = self.sync_stored_skill_to_disk(&row).await;
            }
        }
    }

    async fn sync_stored_skill_to_disk(&self, row: &StoredSkillRow) -> Result<(), SkillError> {
        if !row.enabled {
            return self.files.remove_synced_skill(&row.slug).await;
        }
        let Some(ref version_id) = row.active_version_id else {
            return self.files.remove_synced_skill(&row.slug).await;
        };
        let Some(version) = self.store.get_version_by_id(version_id).await? else {
            return self.files.remove_synced_skill(&row.slug).await;
        };
        if version.revoked_at.is_some() {
            return self.files.remove_synced_skill(&row.slug).await;
        }
        self.files
            .sync_active_skill(&row.slug, &version.skill_markdown, &version.references)
            .await?;
        Ok(())
    }

    /// Binds the Official skill matching a Bot creation preset by reference without touching SOUL.md.
    pub async fn bind_preset_official_skill(&self, bot_id: &BotId, preset: &str) {
        if let Some(def) = official_skill_for_preset(preset) {
            let _ = self
                .store
                .set_bot_binding(bot_id, def.id, true, self.now_ms())
                .await;
        }
    }

    /// Bind the preset Skill in the transaction that creates the Bot.
    pub fn bind_preset_official_skill_tx(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot_id: &BotId,
        preset: &str,
    ) -> Result<(), sigo_store::StoreError> {
        if let Some(def) = official_skill_for_preset(preset) {
            crate::store::set_bot_binding_conn(tx, bot_id, def.id, true, self.now_ms())?;
        }
        Ok(())
    }

    /// Resolve names from the current computer, retaining stable identities for approval.
    pub fn proposal_skill(
        &self,
        tx: &rusqlite::Transaction<'_>,
        slug: &str,
    ) -> Result<Option<ProposalSkill>, sigo_store::StoreError> {
        if let Some(skill) = get_official_skill(slug) {
            return Ok(Some(ProposalSkill {
                id: SkillId::from_static(skill.id),
                name: skill.name.to_owned(),
            }));
        }
        Ok(crate::store::get_skill_by_slug_conn(tx, slug)?
            .filter(|row| row.enabled && row.active_version_id.is_some())
            .map(|row| ProposalSkill {
                id: row.id,
                name: row.name,
            }))
    }

    /// Bind only approved Skills, returning the names that disappeared since approval.
    pub fn bind_proposal_skills_tx(
        &self,
        tx: &rusqlite::Transaction<'_>,
        bot_id: &BotId,
        skills: &[ProposalSkill],
    ) -> Result<Vec<String>, sigo_store::StoreError> {
        let now = self.now_ms();
        crate::store::set_bot_binding_conn(
            tx,
            bot_id,
            projection::STORED_SKILLS_DEFAULT,
            false,
            now,
        )?;
        let mut missing = Vec::new();
        for skill in skills {
            let reference = if let Some(official) = find_official_skill(skill.id.as_str()) {
                official.id.to_owned()
            } else if crate::store::get_skill_by_id_conn(tx, &skill.id)?.is_some_and(|row| {
                row.enabled && row.active_version_id.is_some() && row.name == skill.name
            }) {
                format!("skill:{}", skill.id)
            } else {
                missing.push(skill.name.clone());
                continue;
            };
            crate::store::set_bot_binding_conn(tx, bot_id, &reference, true, now)?;
        }
        Ok(missing)
    }

    /// Removes Bot-scoped bindings and turn taint lineage when a Bot is deleted.
    pub async fn delete_bot_bindings(&self, bot_id: &BotId) {
        self.turn_taint_lineage.lock_unpoisoned().remove(bot_id);
        let _ = self.store.delete_bot_bindings(bot_id).await;
    }

    /// Returns the compact `SkillCatalog` prompt section for `bot_id`, or `None` if empty.
    pub async fn prompt_section_for_bot(&self, bot_id: &BotId) -> Option<String> {
        let catalog = self
            .get_skill_catalog(Some(bot_id), None, None)
            .await
            .ok()?;
        if catalog.prompt_text.trim().is_empty() {
            None
        } else {
            Some(catalog.prompt_text)
        }
    }

    /// Preprocesses a fresh user message for leading `/<slug>` invocation and resets prior lineage.
    pub async fn preprocess_user_message(
        &self,
        bot_id: &BotId,
        text: &str,
    ) -> Option<PreprocessedSkillMessage> {
        self.turn_taint_lineage.lock_unpoisoned().remove(bot_id);
        let invocation = parse_slash_skill_invocation(text)?;
        let detail = self
            .get_skill_detail(&invocation.slug, Some(bot_id), None)
            .await
            .ok()??;
        let summary = &detail.summary;
        if !summary.enabled || !summary.enabled_for_bot {
            return None;
        }
        let tail = if invocation.args.is_empty() {
            String::new()
        } else {
            format!("\n\nUser request: {}", invocation.args)
        };
        if summary.tainted {
            let taint_source = summary
                .taint_source
                .clone()
                .unwrap_or_else(|| format!("skill:{}", summary.slug));
            let wrapped = self.runtime_events.wrap_untrusted_content(
                &detail.skill_markdown,
                Some(&format!("skill:{}", summary.slug)),
            );
            let skill_id = summary.id.clone();
            self.runtime_events
                .on_event(SkillRuntimeEvent::UntrustedSkillRead {
                    bot_id: bot_id.clone(),
                    skill_id: skill_id.clone(),
                    slug: summary.slug.clone(),
                    taint_source: taint_source.clone(),
                });
            self.turn_taint_lineage.lock_unpoisoned().insert(
                bot_id.to_owned(),
                TurnTaintLineage {
                    skill_id,
                    version_id: summary.active_version_id.clone(),
                    taint_source: Some(taint_source.clone()),
                },
            );
            return Some(PreprocessedSkillMessage {
                content: format!(
                    "[Invoked skill /{} ({})]\n\n{}{tail}",
                    summary.slug, summary.name, wrapped.wrapped
                ),
                tainted: true,
                taint_source: Some(taint_source),
            });
        }
        Some(PreprocessedSkillMessage {
            content: format!(
                "[Invoked skill /{} ({})]\n\n{}{tail}",
                summary.slug, summary.name, detail.skill_markdown
            ),
            tainted: false,
            taint_source: None,
        })
    }

    async fn to_stored_detail(
        &self,
        row: &StoredSkillRow,
        bot_bindings: Option<&HashMap<String, bool>>,
    ) -> Result<SkillDetail, SkillError> {
        let versions = self.store.list_versions(&row.id).await?;
        let active_version = row
            .active_version_id
            .as_ref()
            .and_then(|id| versions.iter().find(|v| &v.id == id))
            .or_else(|| versions.first());
        let summary = to_stored_summary(row, &versions, bot_bindings);
        Ok(SkillDetail {
            summary,
            skill_markdown: active_version
                .map(|v| v.skill_markdown.clone())
                .unwrap_or_default(),
            references: active_version
                .map(|v| v.references.clone())
                .unwrap_or_default(),
            versions,
        })
    }
}

mod conversions;
mod mutations;
mod projection;
mod queries;
mod rpc;
mod tools;

use projection::to_stored_summary;
pub use rpc::SkillsRpc;
