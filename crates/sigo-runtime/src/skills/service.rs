//! Protobuf `sigo.skills.v1.SkillsService` handlers and Bot turn integration (SIGO-375, SIGO-868).

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde_json::Value;
use sigo_protocol::skills::v1::{
    CascadeRevocationPreview, CascadeRevocationResult, DeleteSkillRequest, DeleteSkillResponse,
    DiscoverCheckoutSkillsRequest, DiscoverCheckoutSkillsResponse, ExecuteRevocationRequest,
    ExecuteRevocationResponse, ExportSkillRequest, ExportSkillResponse, ForkOfficialSkillRequest,
    ForkOfficialSkillResponse, GetSkillCatalogRequest, GetSkillCatalogResponse, GetSkillRequest,
    GetSkillResponse, ImportSkillRequest, ImportSkillResponse, ListSkillVersionsRequest,
    ListSkillVersionsResponse, ListSkillsRequest, ListSkillsResponse, PreviewRevocationRequest,
    PreviewRevocationResponse, SaveSkillRequest, SaveSkillResponse, SkillBundle,
    SkillCatalogSnapshot, SkillDetail, SkillReferenceFile, SkillSummary, SkillVersionRecord,
    SkillsService, ToggleSkillRequest, ToggleSkillResponse,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_store::SqliteStore;
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, SystemClock};
use uuid::Uuid;

use super::catalog::{build_skill_catalog, is_skill_catalog_eligible};
use super::files::{CheckoutSkillRecord, SkillFileStore};
use super::official::{
    OFFICIAL_SKILLS, OfficialSkillDef, find_official_skill, get_official_skill,
    is_official_skill_slug, official_skill_for_preset,
};
use super::store::{BotSkillBindingRow, CommitSkillVersionInput, SkillStore, StoredSkillRow};
use super::{
    MAX_SKILL_FILE_BYTES, MAX_SKILL_REFERENCE_FILES, SkillError, format_skill_markdown,
    is_safe_relative_reference_path, is_valid_skill_slug, normalize_skill_slug,
    parse_skill_markdown, parse_slash_skill_invocation,
};
use crate::rpc_auth::{RuntimeAuthorizer, WorkbenchCtx};
use crate::turns::store::ToolExecutionResult;
use crate::turns::taint::wrap_untrusted_content;
use crate::wake::RuntimeActivityTracker;

/// Turn-scoped taint lineage remembered when an untrusted skill is read or slash-invoked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnTaintLineage {
    pub skill_id: String,
    pub version_id: Option<String>,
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
    pub result: ToolExecutionResult,
    pub activity_receipt: Option<Value>,
    pub tainted_output: bool,
}

/// Shared state backing `sigo.skills.v1.SkillsService` inside `sigo-runtime`.
#[derive(Clone)]
pub struct SkillsServiceState {
    pub store: SkillStore,
    pub files: SkillFileStore,
    pub activity: RuntimeActivityTracker,
    turn_taint_lineage: Arc<Mutex<HashMap<String, TurnTaintLineage>>>,
}

impl SkillsServiceState {
    pub fn open(
        sqlite: SqliteStore,
        state_dir: &Path,
        activity: RuntimeActivityTracker,
    ) -> Result<Self, SkillError> {
        let store = SkillStore::open(sqlite)?;
        let files = SkillFileStore::new(state_dir.join("skills"), None);
        let state = Self {
            store,
            files,
            activity,
            turn_taint_lineage: Arc::new(Mutex::new(HashMap::new())),
        };
        state.sync_all_active_skills_to_disk();
        Ok(state)
    }

    pub fn sync_all_active_skills_to_disk(&self) {
        if let Ok(rows) = self.store.list_skills() {
            for row in rows {
                let _ = self.sync_stored_skill_to_disk(&row);
            }
        }
    }

    fn sync_stored_skill_to_disk(&self, row: &StoredSkillRow) -> Result<(), SkillError> {
        if !row.enabled {
            return self.files.remove_synced_skill(&row.slug);
        }
        let Some(ref version_id) = row.active_version_id else {
            return self.files.remove_synced_skill(&row.slug);
        };
        let Some(version) = self.store.get_version_by_id(version_id)? else {
            return self.files.remove_synced_skill(&row.slug);
        };
        if version.has_revoked_at {
            return self.files.remove_synced_skill(&row.slug);
        }
        self.files
            .sync_active_skill(&row.slug, &version.skill_markdown, &version.references)?;
        Ok(())
    }

    /// Binds the Official skill matching a Bot creation preset by reference without touching SOUL.md.
    pub fn bind_preset_official_skill(&self, bot_id: &str, preset: &str) {
        if let Some(def) = official_skill_for_preset(preset) {
            let _ = self
                .store
                .set_bot_binding(bot_id, def.id, true, SystemClock.now().0);
        }
    }

    /// Removes Bot-scoped bindings and turn taint lineage when a Bot is deleted.
    pub fn delete_bot_bindings(&self, bot_id: &str) {
        self.turn_taint_lineage.lock_unpoisoned().remove(bot_id);
        let _ = self.store.delete_bot_bindings(bot_id);
    }

    /// Returns the compact `SkillCatalog` prompt section for `bot_id`, or `None` if empty.
    pub fn prompt_section_for_bot(&self, bot_id: &str) -> Option<String> {
        let catalog = self.get_skill_catalog(Some(bot_id), None, None).ok()?;
        if catalog.prompt_text.trim().is_empty() {
            None
        } else {
            Some(catalog.prompt_text)
        }
    }

    /// Preprocesses a fresh user message for leading `/<slug>` invocation and resets prior lineage.
    pub fn preprocess_user_message(
        &self,
        bot_id: &str,
        text: &str,
    ) -> Option<PreprocessedSkillMessage> {
        self.turn_taint_lineage.lock_unpoisoned().remove(bot_id);
        let invocation = parse_slash_skill_invocation(text)?;
        let detail = self
            .get_skill_detail(&invocation.slug, Some(bot_id), None)
            .ok()??;
        let summary = detail.summary.as_ref()?;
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
            let wrapped = wrap_untrusted_content(
                &detail.skill_markdown,
                Some(&format!("skill:{}", summary.slug)),
            );
            self.turn_taint_lineage.lock_unpoisoned().insert(
                bot_id.to_owned(),
                TurnTaintLineage {
                    skill_id: summary.id.clone(),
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

    /// Executes `read_skill` on the Bot brain path, wrapping untrusted skills with nonce fences.
    pub fn execute_read_skill(&self, bot_id: &str, args: &Value) -> ExecutedSkillTool {
        let slug = args
            .get("slug")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if !is_valid_skill_slug(slug) {
            return ExecutedSkillTool {
                result: ToolExecutionResult {
                    text: format!("Invalid skill slug \"{slug}\"."),
                    is_error: true,
                    details: None,
                },
                activity_receipt: None,
                tainted_output: false,
            };
        }
        let reference_path = args
            .get("referencePath")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(ref_path) = reference_path
            && !is_safe_relative_reference_path(ref_path)
        {
            return ExecutedSkillTool {
                result: ToolExecutionResult {
                    text: format!(
                        "Reference path \"{ref_path}\" is not a safe relative text file."
                    ),
                    is_error: true,
                    details: None,
                },
                activity_receipt: None,
                tainted_output: false,
            };
        }

        let detail = match self.get_skill_detail(slug, Some(bot_id), None) {
            Ok(Some(d)) => d,
            Ok(None) => {
                return ExecutedSkillTool {
                    result: ToolExecutionResult {
                        text: format!("Skill \"{slug}\" was not found."),
                        is_error: true,
                        details: None,
                    },
                    activity_receipt: None,
                    tainted_output: false,
                };
            }
            Err(err) => {
                return ExecutedSkillTool {
                    result: ToolExecutionResult {
                        text: format!("Failed to load skill \"{slug}\": {err}"),
                        is_error: true,
                        details: None,
                    },
                    activity_receipt: None,
                    tainted_output: false,
                };
            }
        };
        let Some(summary) = detail.summary.as_ref() else {
            return ExecutedSkillTool {
                result: ToolExecutionResult {
                    text: format!("Skill \"{slug}\" was not found."),
                    is_error: true,
                    details: None,
                },
                activity_receipt: None,
                tainted_output: false,
            };
        };
        if !summary.enabled || !summary.enabled_for_bot {
            return ExecutedSkillTool {
                result: ToolExecutionResult {
                    text: format!("Skill \"{slug}\" is currently disabled for this Bot."),
                    is_error: true,
                    details: None,
                },
                activity_receipt: None,
                tainted_output: false,
            };
        }

        let (raw_text, target_label) = if let Some(ref_path) = reference_path {
            let Some(found) = detail.references.iter().find(|r| r.path == ref_path) else {
                return ExecutedSkillTool {
                    result: ToolExecutionResult {
                        text: format!(
                            "Reference \"{ref_path}\" not found in skill \"{}\".",
                            summary.slug
                        ),
                        is_error: true,
                        details: None,
                    },
                    activity_receipt: None,
                    tainted_output: false,
                };
            };
            (
                found.content.as_str(),
                format!("{}/{}", summary.slug, found.path),
            )
        } else {
            (
                detail.skill_markdown.as_str(),
                format!("{}/SKILL.md", summary.slug),
            )
        };

        let ref_paths: Vec<&str> = detail.references.iter().map(|r| r.path.as_str()).collect();
        if summary.tainted {
            let taint_source = summary
                .taint_source
                .clone()
                .unwrap_or_else(|| format!("skill:{}", summary.slug));
            let wrapped =
                wrap_untrusted_content(raw_text, Some(&format!("skill:{}", summary.slug)));
            self.turn_taint_lineage.lock_unpoisoned().insert(
                bot_id.to_owned(),
                TurnTaintLineage {
                    skill_id: summary.id.clone(),
                    version_id: summary.active_version_id.clone(),
                    taint_source: Some(taint_source.clone()),
                },
            );
            return ExecutedSkillTool {
                result: ToolExecutionResult {
                    text: wrapped.wrapped,
                    is_error: false,
                    details: Some(serde_json::json!({
                        "skillId": summary.id,
                        "slug": summary.slug,
                        "target": target_label,
                        "tainted": true,
                        "taintSource": taint_source,
                        "nonce": wrapped.nonce,
                        "versionId": summary.active_version_id,
                        "references": ref_paths,
                    })),
                },
                activity_receipt: None,
                tainted_output: true,
            };
        }

        let ref_list = if reference_path.is_none() && !detail.references.is_empty() {
            let bullets = detail
                .references
                .iter()
                .map(|r| format!("- {}", r.path))
                .collect::<Vec<_>>()
                .join("\n");
            format!("\n\nAvailable reference files:\n{bullets}")
        } else {
            String::new()
        };

        ExecutedSkillTool {
            result: ToolExecutionResult {
                text: format!("{}{ref_list}", raw_text.trim_end()),
                is_error: false,
                details: Some(serde_json::json!({
                    "skillId": summary.id,
                    "slug": summary.slug,
                    "target": target_label,
                    "tainted": false,
                    "sourceKind": summary.source_kind,
                    "versionId": summary.active_version_id,
                    "references": ref_paths,
                })),
            },
            activity_receipt: None,
            tainted_output: false,
        }
    }

    /// Executes `save_skill` on the Bot brain path (after CapabilityGate approval if tainted).
    pub fn execute_save_skill(
        &self,
        bot_id: &str,
        turn_id: &str,
        tainted: bool,
        args: &Value,
    ) -> ExecutedSkillTool {
        let slug = args
            .get("slug")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let name = args
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let description = args
            .get("description")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let body = args.get("body").and_then(Value::as_str).unwrap_or("");
        if !is_valid_skill_slug(slug)
            || name.is_empty()
            || name.chars().count() > 120
            || description.is_empty()
            || description.chars().count() > 500
            || body.is_empty()
            || body.len() > MAX_SKILL_FILE_BYTES
        {
            return ExecutedSkillTool {
                result: ToolExecutionResult {
                    text: "save_skill requires valid slug, name, description, and body.".to_owned(),
                    is_error: true,
                    details: None,
                },
                activity_receipt: None,
                tainted_output: false,
            };
        }
        if is_official_skill_slug(slug) {
            return ExecutedSkillTool {
                result: ToolExecutionResult {
                    text: format!(
                        "Official skill \"{slug}\" cannot be overwritten directly; fork it under a new slug."
                    ),
                    is_error: true,
                    details: None,
                },
                activity_receipt: None,
                tainted_output: false,
            };
        }

        let mut references = Vec::new();
        if let Some(arr) = args.get("references").and_then(Value::as_array) {
            if arr.len() > MAX_SKILL_REFERENCE_FILES {
                return ExecutedSkillTool {
                    result: ToolExecutionResult {
                        text: format!(
                            "Skill cannot have more than {MAX_SKILL_REFERENCE_FILES} reference files."
                        ),
                        is_error: true,
                        details: None,
                    },
                    activity_receipt: None,
                    tainted_output: false,
                };
            }
            for item in arr {
                let Some(path) = item.get("path").and_then(Value::as_str).map(str::trim) else {
                    continue;
                };
                let Some(content) = item.get("content").and_then(Value::as_str) else {
                    continue;
                };
                if !is_safe_relative_reference_path(path) || content.len() > MAX_SKILL_FILE_BYTES {
                    return ExecutedSkillTool {
                        result: ToolExecutionResult {
                            text: format!("Invalid reference file \"{path}\"."),
                            is_error: true,
                            details: None,
                        },
                        activity_receipt: None,
                        tainted_output: false,
                    };
                }
                references.push(SkillReferenceFile {
                    path: path.to_owned(),
                    content: content.to_owned(),
                    sha256: item
                        .get("sha256")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned),
                });
            }
        }

        let lineage = if tainted {
            self.turn_taint_lineage
                .lock_unpoisoned()
                .get(bot_id)
                .cloned()
        } else {
            None
        };
        let derived_from_skill_id = args
            .get("derivedFromSkillId")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned)
            .or_else(|| lineage.as_ref().map(|l| l.skill_id.clone()));
        let derived_from_version_id = args
            .get("derivedFromVersionId")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned)
            .or_else(|| lineage.as_ref().and_then(|l| l.version_id.clone()));
        let taint_source = if tainted {
            lineage
                .as_ref()
                .and_then(|l| l.taint_source.clone())
                .or_else(|| Some("tainted_turn".to_owned()))
        } else {
            None
        };

        let existing = self.store.get_skill_by_slug(slug).ok().flatten();
        let is_tainted = tainted || existing.as_ref().is_some_and(|e| e.tainted);
        let now_ms = SystemClock.now().0;
        let skill_markdown = format_skill_markdown(name, description, body, None);

        let committed = match self.store.commit_skill_version_with_bindings(
            CommitSkillVersionInput {
                slug: slug.to_owned(),
                name: name.to_owned(),
                description: description.to_owned(),
                user_authored_description: !is_tainted,
                skill_markdown,
                references,
                source_kind: if is_tainted {
                    "tainted_turn".to_owned()
                } else {
                    existing
                        .as_ref()
                        .map(|e| e.source_kind.clone())
                        .unwrap_or_else(|| "user".to_owned())
                },
                tainted: is_tainted,
                taint_source: if is_tainted {
                    taint_source
                        .or_else(|| existing.as_ref().and_then(|e| e.taint_source.clone()))
                        .or_else(|| Some("tainted_turn".to_owned()))
                } else {
                    None
                },
                forked_from_official_slug: None,
                origin_turn_id: Some(turn_id.to_owned()),
                derived_from_skill_id,
                derived_from_version_id,
                created_by: "bot".to_owned(),
                enabled: None,
                now_ms,
            },
            &[(bot_id.to_owned(), "__SELF__".to_owned(), true)],
        ) {
            Ok(res) => res,
            Err(err) => {
                return ExecutedSkillTool {
                    result: ToolExecutionResult {
                        text: format!("Failed to save skill \"/{slug}\": {err}"),
                        is_error: true,
                        details: None,
                    },
                    activity_receipt: None,
                    tainted_output: false,
                };
            }
        };

        let _ = self.sync_stored_skill_to_disk(&committed.skill);
        let bindings = self
            .store
            .list_bot_bindings(bot_id)
            .ok()
            .map(|b| binding_map_for(&b));
        let versions = self
            .store
            .list_versions(&committed.skill.id)
            .unwrap_or_default();
        let summary = to_stored_summary(&committed.skill, &versions, bindings.as_ref());
        let catalog_note = if summary.in_catalog {
            "Added to Skill catalog."
        } else {
            "Marked untrusted; requires a user-authored description before entering Skill catalog."
        };
        let trust_note = if summary.tainted { " (untrusted)" } else { "" };
        let receipt = serde_json::json!({
            "kind": "skill_receipt",
            "id": format!("skrec_{}", &Uuid::new_v4().simple().to_string()[..12]),
            "summary": format!(
                "Saved skill /{} v{}{trust_note}",
                summary.slug, committed.version.version_number
            ),
            "skillSlug": summary.slug,
            "versionNumber": committed.version.version_number,
            "tainted": summary.tainted,
            "createdAt": committed.version.created_at,
        });

        ExecutedSkillTool {
            result: ToolExecutionResult {
                text: format!(
                    "Saved skill /{} (v{}). {catalog_note}",
                    summary.slug, committed.version.version_number
                ),
                is_error: false,
                details: Some(serde_json::json!({
                    "skillId": summary.id,
                    "slug": summary.slug,
                    "versionId": committed.version.id,
                    "versionNumber": committed.version.version_number,
                    "tainted": summary.tainted,
                    "inCatalog": summary.in_catalog,
                })),
            },
            activity_receipt: Some(receipt),
            tainted_output: false,
        }
    }

    // ---- 13 SkillsService Operations ----

    pub fn list_skills_summaries(
        &self,
        bot_id: Option<&str>,
        checkout_root: Option<&str>,
    ) -> Result<Vec<SkillSummary>, SkillError> {
        let bot_bindings = match bot_id {
            Some(bid) => Some(binding_map_for(&self.store.list_bot_bindings(bid)?)),
            None => None,
        };
        let mut results = Vec::new();
        let mut seen_slugs = HashSet::new();

        for row in self.store.list_skills()? {
            let versions = self.store.list_versions(&row.id)?;
            results.push(to_stored_summary(&row, &versions, bot_bindings.as_ref()));
            seen_slugs.insert(row.slug);
        }

        for def in OFFICIAL_SKILLS {
            results.push(to_official_summary(def, bot_bindings.as_ref()));
            seen_slugs.insert(def.slug.to_owned());
        }

        if let Some(root) = checkout_root {
            for ws in self.files.discover_checkout_skills(root) {
                if seen_slugs.contains(&ws.slug) {
                    continue;
                }
                seen_slugs.insert(ws.slug.clone());
                results.push(to_checkout_summary(&ws));
            }
        }

        Ok(results)
    }

    pub fn list_skills(&self, req: ListSkillsRequest) -> Result<ListSkillsResponse, SkillError> {
        let bot_id = req.bot_id.as_deref().filter(|s| !s.is_empty());
        let checkout_root = req.checkout_root.as_deref().filter(|s| !s.is_empty());
        let skills = self.list_skills_summaries(bot_id, checkout_root)?;
        let catalog = build_skill_catalog(&skills, None, None);
        Ok(ListSkillsResponse {
            skills,
            catalog: Some(catalog),
        })
    }

    pub fn get_skill_detail(
        &self,
        slug_or_id: &str,
        bot_id: Option<&str>,
        checkout_root: Option<&str>,
    ) -> Result<Option<SkillDetail>, SkillError> {
        let bot_bindings = match bot_id {
            Some(bid) => Some(binding_map_for(&self.store.list_bot_bindings(bid)?)),
            None => None,
        };
        let clean_id = slug_or_id.strip_prefix("skill:").unwrap_or(slug_or_id);
        if let Some(row) = self.store.get_skill_by_id(clean_id)? {
            return Ok(Some(self.to_stored_detail(&row, bot_bindings.as_ref())?));
        }
        if let Some(row) = self.store.get_skill_by_slug(clean_id)? {
            return Ok(Some(self.to_stored_detail(&row, bot_bindings.as_ref())?));
        }
        if let Some(official) = find_official_skill(slug_or_id) {
            return Ok(Some(to_official_detail(official, bot_bindings.as_ref())));
        }
        if let Some(root) = checkout_root {
            let ws_slug = slug_or_id.strip_prefix("checkout:").unwrap_or(slug_or_id);
            if let Some(ws) = self
                .files
                .discover_checkout_skills(root)
                .into_iter()
                .find(|item| item.slug == ws_slug || item.id == slug_or_id)
            {
                return Ok(Some(to_checkout_detail(&ws)));
            }
        }
        Ok(None)
    }

    pub fn get_skill(&self, req: GetSkillRequest) -> Result<GetSkillResponse, SkillError> {
        let slug_or_id = req.slug_or_id.trim();
        if slug_or_id.is_empty() || slug_or_id.len() > 128 {
            return Err(SkillError::InvalidRequest("Invalid slugOrId.".to_owned()));
        }
        let bot_id = req.bot_id.as_deref().filter(|s| !s.is_empty());
        let checkout_root = req.checkout_root.as_deref().filter(|s| !s.is_empty());
        let Some(skill) = self.get_skill_detail(slug_or_id, bot_id, checkout_root)? else {
            return Err(SkillError::NotFound(format!(
                "Skill \"{slug_or_id}\" not found."
            )));
        };
        Ok(GetSkillResponse { skill: Some(skill) })
    }

    pub fn save_skill(&self, req: SaveSkillRequest) -> Result<SaveSkillResponse, SkillError> {
        let slug = req.slug.trim();
        let name = req.name.trim();
        let description = req.description.trim();
        if !is_valid_skill_slug(slug) {
            return Err(SkillError::InvalidRequest("Invalid skill slug.".to_owned()));
        }
        if name.is_empty() || name.chars().count() > 120 {
            return Err(SkillError::InvalidRequest(
                "Skill name must be 1..=120 characters.".to_owned(),
            ));
        }
        if description.is_empty() || description.chars().count() > 500 {
            return Err(SkillError::InvalidRequest(
                "Skill description must be 1..=500 characters.".to_owned(),
            ));
        }
        if req.body.len() > MAX_SKILL_FILE_BYTES {
            return Err(SkillError::InvalidRequest(
                "Skill body exceeds 128 KiB limit.".to_owned(),
            ));
        }
        validate_references(&req.references)?;

        if is_official_skill_slug(slug) {
            return Err(SkillError::OfficialReadOnly(format!(
                "Official skill \"{slug}\" is read-only. Fork it into an editable skill first."
            )));
        }

        let now_ms = SystemClock.now().0;
        let existing = self.store.get_skill_by_slug(slug)?;
        let skill_markdown = format_skill_markdown(name, description, &req.body, None);
        let mut bindings = Vec::new();
        if let Some(ref bid) = req.bot_id
            && !bid.is_empty()
        {
            bindings.push((bid.clone(), "__SELF__".to_owned(), true));
        }

        let committed = self.store.commit_skill_version_with_bindings(
            CommitSkillVersionInput {
                slug: slug.to_owned(),
                name: name.to_owned(),
                description: description.to_owned(),
                user_authored_description: req.user_authored_description.unwrap_or(true),
                skill_markdown,
                references: req.references,
                source_kind: existing
                    .as_ref()
                    .map(|e| e.source_kind.clone())
                    .unwrap_or_else(|| "user".to_owned()),
                tainted: existing.as_ref().is_some_and(|e| e.tainted),
                taint_source: existing.as_ref().and_then(|e| e.taint_source.clone()),
                forked_from_official_slug: None,
                origin_turn_id: None,
                derived_from_skill_id: None,
                derived_from_version_id: None,
                created_by: "user".to_owned(),
                enabled: None,
                now_ms,
            },
            &bindings,
        )?;

        self.sync_stored_skill_to_disk(&committed.skill)?;
        let bot_bindings = match req.bot_id.as_deref().filter(|s| !s.is_empty()) {
            Some(bid) => Some(binding_map_for(&self.store.list_bot_bindings(bid)?)),
            None => None,
        };
        let detail = self.to_stored_detail(&committed.skill, bot_bindings.as_ref())?;
        Ok(SaveSkillResponse {
            skill: Some(detail),
            version: Some(committed.version),
        })
    }

    pub fn delete_skill(&self, req: DeleteSkillRequest) -> Result<DeleteSkillResponse, SkillError> {
        let skill_id = req.skill_id.trim();
        if skill_id.is_empty() || skill_id.len() > 128 {
            return Err(SkillError::InvalidRequest("Invalid skillId.".to_owned()));
        }
        let existing = match self.store.get_skill_by_id(skill_id)? {
            Some(row) => Some(row),
            None => self.store.get_skill_by_slug(skill_id)?,
        };
        let Some(existing) = existing else {
            return Err(SkillError::NotFound(format!(
                "Skill \"{skill_id}\" not found."
            )));
        };
        let deleted = self.store.delete_skill(&existing.id)?;
        if !deleted {
            return Err(SkillError::NotFound(format!(
                "Skill \"{skill_id}\" not found."
            )));
        }
        self.files.remove_synced_skill(&existing.slug)?;
        Ok(DeleteSkillResponse {
            deleted: true,
            skill_id: req.skill_id,
        })
    }

    pub fn toggle_skill(&self, req: ToggleSkillRequest) -> Result<ToggleSkillResponse, SkillError> {
        let skill_ref = req.skill_ref.trim();
        if skill_ref.is_empty() || skill_ref.len() > 128 {
            return Err(SkillError::InvalidRequest("Invalid skillRef.".to_owned()));
        }
        let bot_id = req.bot_id.as_deref().filter(|s| !s.is_empty());
        let now_ms = SystemClock.now().0;

        if let Some(official) = find_official_skill(skill_ref) {
            let Some(bid) = bot_id else {
                return Err(SkillError::InvalidRequest(
                    "Enabling or disabling an Official skill requires a botId.".to_owned(),
                ));
            };
            self.store
                .set_bot_binding(bid, official.id, req.enabled, now_ms)?;
            let bindings = binding_map_for(&self.store.list_bot_bindings(bid)?);
            return Ok(ToggleSkillResponse {
                skill: Some(to_official_summary(official, Some(&bindings))),
            });
        }

        let clean_id = skill_ref.strip_prefix("skill:").unwrap_or(skill_ref);
        let row = match self.store.get_skill_by_id(clean_id)? {
            Some(r) => Some(r),
            None => self.store.get_skill_by_slug(clean_id)?,
        };
        let Some(row) = row else {
            return Err(SkillError::NotFound(format!(
                "Skill \"{skill_ref}\" not found."
            )));
        };

        if let Some(bid) = bot_id {
            self.store
                .set_bot_binding(bid, &format!("skill:{}", row.id), req.enabled, now_ms)?;
            let latest = if req.enabled && !row.enabled {
                self.store
                    .set_skill_enabled(&row.id, true, now_ms)?
                    .unwrap_or(row)
            } else {
                row
            };
            self.sync_stored_skill_to_disk(&latest)?;
            let bindings = binding_map_for(&self.store.list_bot_bindings(bid)?);
            let versions = self.store.list_versions(&latest.id)?;
            return Ok(ToggleSkillResponse {
                skill: Some(to_stored_summary(&latest, &versions, Some(&bindings))),
            });
        }

        let Some(updated) = self.store.set_skill_enabled(&row.id, req.enabled, now_ms)? else {
            return Err(SkillError::NotFound(format!(
                "Skill \"{skill_ref}\" not found."
            )));
        };
        self.sync_stored_skill_to_disk(&updated)?;
        let versions = self.store.list_versions(&updated.id)?;
        Ok(ToggleSkillResponse {
            skill: Some(to_stored_summary(&updated, &versions, None)),
        })
    }

    pub fn fork_official_skill(
        &self,
        req: ForkOfficialSkillRequest,
    ) -> Result<ForkOfficialSkillResponse, SkillError> {
        let official_slug = req.official_slug.trim();
        let Some(official) =
            find_official_skill(official_slug).or_else(|| get_official_skill(official_slug))
        else {
            return Err(SkillError::NotFound(format!(
                "Official skill \"{official_slug}\" not found."
            )));
        };

        let target_slug = if let Some(ref custom) = req.new_slug {
            let trimmed = custom.trim();
            if !is_valid_skill_slug(trimmed) {
                return Err(SkillError::InvalidRequest("Invalid newSlug.".to_owned()));
            }
            if is_official_skill_slug(trimmed) {
                return Err(SkillError::SlugConflict(format!(
                    "Cannot fork into reserved Official skill slug \"{trimmed}\"."
                )));
            }
            if self.store.get_skill_by_slug(trimmed)?.is_some() {
                return Err(SkillError::SlugConflict(format!(
                    "Skill \"{trimmed}\" already exists."
                )));
            }
            trimmed.to_owned()
        } else {
            let mut candidate = format!("{}-custom", official.slug);
            if self.store.get_skill_by_slug(&candidate)?.is_some() {
                let mut suffix = 2u32;
                while self
                    .store
                    .get_skill_by_slug(&format!("{}-custom-{suffix}", official.slug))?
                    .is_some()
                {
                    suffix += 1;
                }
                candidate = format!("{}-custom-{suffix}", official.slug);
            }
            candidate
        };

        let now_ms = SystemClock.now().0;
        let fork_name = req
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("{} (Custom)", official.name));
        let parsed_official = parse_skill_markdown(official.skill_markdown);
        let skill_markdown = format_skill_markdown(
            &fork_name,
            official.description,
            &parsed_official.body,
            Some(official.version),
        );
        let references: Vec<SkillReferenceFile> = official
            .references
            .iter()
            .map(|r| SkillReferenceFile {
                path: r.path.to_owned(),
                content: r.content.to_owned(),
                sha256: None,
            })
            .collect();

        let mut bindings = Vec::new();
        if let Some(ref bid) = req.bot_id
            && !bid.is_empty()
        {
            bindings.push((bid.clone(), "__SELF__".to_owned(), true));
            bindings.push((bid.clone(), official.id.to_owned(), false));
        }

        let committed = self.store.commit_skill_version_with_bindings(
            CommitSkillVersionInput {
                slug: target_slug,
                name: fork_name,
                description: official.description.to_owned(),
                user_authored_description: true,
                skill_markdown,
                references,
                source_kind: "user".to_owned(),
                tainted: false,
                taint_source: None,
                forked_from_official_slug: Some(official.slug.to_owned()),
                origin_turn_id: None,
                derived_from_skill_id: None,
                derived_from_version_id: None,
                created_by: "user".to_owned(),
                enabled: None,
                now_ms,
            },
            &bindings,
        )?;

        self.sync_stored_skill_to_disk(&committed.skill)?;
        let bot_bindings = match req.bot_id.as_deref().filter(|s| !s.is_empty()) {
            Some(bid) => Some(binding_map_for(&self.store.list_bot_bindings(bid)?)),
            None => None,
        };
        let detail = self.to_stored_detail(&committed.skill, bot_bindings.as_ref())?;
        Ok(ForkOfficialSkillResponse {
            skill: Some(detail),
            version: Some(committed.version),
        })
    }

    pub fn import_skill(&self, req: ImportSkillRequest) -> Result<ImportSkillResponse, SkillError> {
        validate_references(&req.references)?;
        let bundle = if let Some(ref dir_path) = req.directory_path
            && !dir_path.trim().is_empty()
        {
            self.files.import_directory(dir_path.trim())?
        } else if let Some(ref raw_md) = req.skill_markdown
            && !raw_md.is_empty()
        {
            if raw_md.len() > MAX_SKILL_FILE_BYTES {
                return Err(SkillError::InvalidSkill(
                    "SKILL.md exceeds 128 KiB limit.".to_owned(),
                ));
            }
            let parsed = parse_skill_markdown(raw_md);
            let candidate_slug = match req.slug.as_deref().map(str::trim).filter(|s| !s.is_empty())
            {
                Some(s) => {
                    if !is_valid_skill_slug(s) {
                        return Err(SkillError::InvalidRequest("Invalid skill slug.".to_owned()));
                    }
                    s.to_owned()
                }
                None => {
                    let seed = req
                        .name
                        .as_deref()
                        .or(parsed.name.as_deref())
                        .unwrap_or("imported-skill");
                    normalize_skill_slug(seed)
                }
            };
            if candidate_slug.is_empty() {
                return Err(SkillError::InvalidSkill(
                    "Could not derive a valid skill slug.".to_owned(),
                ));
            }
            let name = req
                .name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    parsed
                        .name
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or(&candidate_slug)
                .to_owned();
            let description = req
                .description
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    parsed
                        .description
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                })
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| format!("Imported skill {name}"));
            let trimmed_start = raw_md.trim_start();
            let skill_markdown =
                if trimmed_start.starts_with("---\n") || trimmed_start.starts_with("---\r\n") {
                    raw_md.clone()
                } else {
                    format_skill_markdown(&name, &description, raw_md, None)
                };
            SkillBundle {
                format_version: 1,
                slug: candidate_slug,
                name,
                description,
                skill_markdown,
                references: req.references.clone(),
                source_kind: Some("imported".to_owned()),
                tainted: Some(true),
                taint_source: None,
                user_authored_description: None,
                forked_from_official_slug: None,
            }
        } else {
            return Err(SkillError::InvalidRequest(
                "Import requires either directoryPath or skillMarkdown.".to_owned(),
            ));
        };

        let slug = match req.slug.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => {
                if !is_valid_skill_slug(s) {
                    return Err(SkillError::InvalidRequest("Invalid skill slug.".to_owned()));
                }
                s.to_owned()
            }
            None => bundle.slug.clone(),
        };
        if is_official_skill_slug(&slug) {
            return Err(SkillError::OfficialReadOnly(format!(
                "Cannot import into reserved Official skill slug \"{slug}\"."
            )));
        }

        let now_ms = SystemClock.now().0;
        let name = req
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&bundle.name)
            .to_owned();
        let description = req
            .description
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&bundle.description)
            .to_owned();
        let taint_source = if let Some(label) = req
            .source_label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            format!("import:{label}")
        } else if req
            .directory_path
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
        {
            "import:directory".to_owned()
        } else {
            "import:manual".to_owned()
        };

        let references = if !req.references.is_empty() {
            req.references
        } else {
            bundle.references
        };

        let mut bindings = Vec::new();
        if let Some(ref bid) = req.bot_id
            && !bid.is_empty()
        {
            bindings.push((bid.clone(), "__SELF__".to_owned(), true));
        }

        let committed = self.store.commit_skill_version_with_bindings(
            CommitSkillVersionInput {
                slug,
                name,
                description,
                user_authored_description: req.user_authored_description.unwrap_or(false),
                skill_markdown: bundle.skill_markdown,
                references,
                source_kind: "imported".to_owned(),
                tainted: true,
                taint_source: Some(taint_source),
                forked_from_official_slug: None,
                origin_turn_id: None,
                derived_from_skill_id: None,
                derived_from_version_id: None,
                created_by: "import".to_owned(),
                enabled: None,
                now_ms,
            },
            &bindings,
        )?;

        self.sync_stored_skill_to_disk(&committed.skill)?;
        let bot_bindings = match req.bot_id.as_deref().filter(|s| !s.is_empty()) {
            Some(bid) => Some(binding_map_for(&self.store.list_bot_bindings(bid)?)),
            None => None,
        };
        let detail = self.to_stored_detail(&committed.skill, bot_bindings.as_ref())?;
        Ok(ImportSkillResponse {
            skill: Some(detail),
            version: Some(committed.version),
        })
    }

    pub fn export_skill(&self, req: ExportSkillRequest) -> Result<ExportSkillResponse, SkillError> {
        let slug_or_id = req.slug_or_id.trim();
        if slug_or_id.is_empty() || slug_or_id.len() > 128 {
            return Err(SkillError::InvalidRequest("Invalid slugOrId.".to_owned()));
        }
        let Some(detail) = self.get_skill_detail(slug_or_id, None, None)? else {
            return Err(SkillError::NotFound(format!(
                "Skill \"{slug_or_id}\" not found."
            )));
        };
        let Some(summary) = detail.summary else {
            return Err(SkillError::NotFound(format!(
                "Skill \"{slug_or_id}\" not found."
            )));
        };
        let bundle = SkillBundle {
            format_version: 1,
            slug: summary.slug,
            name: summary.name,
            description: summary.description,
            skill_markdown: detail.skill_markdown,
            references: detail.references,
            source_kind: Some(summary.source_kind),
            tainted: Some(summary.tainted),
            taint_source: summary.taint_source,
            user_authored_description: Some(summary.user_authored_description),
            forked_from_official_slug: summary.forked_from_official_slug,
        };
        let exported_path = match req
            .target_directory
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(dir) => Some(self.files.export_directory(&bundle, dir)?),
            None => None,
        };
        Ok(ExportSkillResponse {
            bundle: Some(bundle),
            exported_path,
        })
    }

    pub fn preview_revocation(
        &self,
        req: PreviewRevocationRequest,
    ) -> Result<PreviewRevocationResponse, SkillError> {
        let skill_id = req.skill_id.trim();
        if skill_id.is_empty() || skill_id.len() > 128 {
            return Err(SkillError::InvalidRequest("Invalid skillId.".to_owned()));
        }
        let row = match self.store.get_skill_by_id(skill_id)? {
            Some(r) => Some(r),
            None => self.store.get_skill_by_slug(skill_id)?,
        };
        let Some(row) = row else {
            return Err(SkillError::NotFound(format!(
                "Skill \"{skill_id}\" not found."
            )));
        };
        let version_id = req.version_id.as_deref().filter(|s| !s.is_empty());
        let Some(preview): Option<CascadeRevocationPreview> =
            self.store.preview_cascade_revocation(&row.id, version_id)?
        else {
            return Err(SkillError::NotFound(format!(
                "Skill \"{skill_id}\" not found."
            )));
        };
        Ok(PreviewRevocationResponse {
            preview: Some(preview),
        })
    }

    pub fn execute_revocation(
        &self,
        req: ExecuteRevocationRequest,
    ) -> Result<ExecuteRevocationResponse, SkillError> {
        let skill_id = req.skill_id.trim();
        if skill_id.is_empty() || skill_id.len() > 128 {
            return Err(SkillError::InvalidRequest("Invalid skillId.".to_owned()));
        }
        let row = match self.store.get_skill_by_id(skill_id)? {
            Some(r) => Some(r),
            None => self.store.get_skill_by_slug(skill_id)?,
        };
        let Some(row) = row else {
            return Err(SkillError::NotFound(format!(
                "Skill \"{skill_id}\" not found."
            )));
        };
        let version_id = req.version_id.as_deref().filter(|s| !s.is_empty());
        let reason = req
            .reason
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("User-initiated cascade revocation");
        let Some(result): Option<CascadeRevocationResult> = self.store.execute_cascade_revocation(
            &row.id,
            version_id,
            reason,
            SystemClock.now().0,
        )?
        else {
            return Err(SkillError::NotFound(format!(
                "Skill \"{skill_id}\" not found."
            )));
        };

        // Re-sync every affected skill on disk after single-transaction SQLite commit.
        for affected in &result.affected_skills {
            if let Some(updated) = self.store.get_skill_by_id(&affected.skill_id)? {
                let _ = self.sync_stored_skill_to_disk(&updated);
            } else {
                let _ = self.files.remove_synced_skill(&affected.slug);
            }
        }
        Ok(ExecuteRevocationResponse {
            result: Some(result),
        })
    }

    pub fn list_versions(
        &self,
        req: ListSkillVersionsRequest,
    ) -> Result<ListSkillVersionsResponse, SkillError> {
        let skill_id = req.skill_id.trim();
        if skill_id.is_empty() || skill_id.len() > 128 {
            return Err(SkillError::InvalidRequest("Invalid skillId.".to_owned()));
        }
        let versions = self.store.list_versions(skill_id)?;
        Ok(ListSkillVersionsResponse { versions })
    }

    pub fn discover_checkout_skills(
        &self,
        req: DiscoverCheckoutSkillsRequest,
    ) -> Result<DiscoverCheckoutSkillsResponse, SkillError> {
        let checkout_root = req.checkout_root.trim();
        if checkout_root.is_empty() || checkout_root.len() > 4096 {
            return Err(SkillError::InvalidRequest(
                "Invalid checkoutRoot.".to_owned(),
            ));
        }
        let skills = self
            .files
            .discover_checkout_skills(checkout_root)
            .iter()
            .map(to_checkout_summary)
            .collect();
        Ok(DiscoverCheckoutSkillsResponse {
            checkout_root: checkout_root.to_owned(),
            skills,
        })
    }

    pub fn get_skill_catalog(
        &self,
        bot_id: Option<&str>,
        checkout_root: Option<&str>,
        max_tokens: Option<u32>,
    ) -> Result<SkillCatalogSnapshot, SkillError> {
        let skills = self.list_skills_summaries(bot_id, checkout_root)?;
        Ok(build_skill_catalog(&skills, max_tokens, None))
    }

    pub fn get_catalog(
        &self,
        req: GetSkillCatalogRequest,
    ) -> Result<GetSkillCatalogResponse, SkillError> {
        let bot_id = req.bot_id.as_deref().filter(|s| !s.is_empty());
        let checkout_root = req.checkout_root.as_deref().filter(|s| !s.is_empty());
        if let Some(mt) = req.max_tokens
            && !(128..=8000).contains(&mt)
        {
            return Err(SkillError::InvalidRequest(
                "maxTokens must be between 128 and 8000.".to_owned(),
            ));
        }
        let catalog = self.get_skill_catalog(bot_id, checkout_root, req.max_tokens)?;
        Ok(GetSkillCatalogResponse {
            catalog: Some(catalog),
        })
    }

    fn to_stored_detail(
        &self,
        row: &StoredSkillRow,
        bot_bindings: Option<&HashMap<String, bool>>,
    ) -> Result<SkillDetail, SkillError> {
        let versions = self.store.list_versions(&row.id)?;
        let active_version = row
            .active_version_id
            .as_deref()
            .and_then(|id| versions.iter().find(|v| v.id == id))
            .or_else(|| versions.first());
        let summary = to_stored_summary(row, &versions, bot_bindings);
        Ok(SkillDetail {
            summary: Some(summary),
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

/// Generated RPC service adapter for `sigo.skills.v1.SkillsService`.
pub struct SkillsRpc {
    state: Arc<SkillsServiceState>,
}

impl SkillsRpc {
    pub fn new(state: Arc<SkillsServiceState>) -> Self {
        Self { state }
    }

    async fn run_blocking<Req, Resp, F>(&self, request: Req, f: F) -> Result<Resp, Trailer>
    where
        Req: Send + 'static,
        Resp: Send + 'static,
        F: FnOnce(&SkillsServiceState, Req) -> Result<Resp, SkillError> + Send + 'static,
    {
        let state = Arc::clone(&self.state);
        let _lease = state.activity.acquire_lease();
        tokio::task::spawn_blocking(move || f(&state, request))
            .await
            .map_err(internal_err)?
            .map_err(|err| err.to_trailer())
    }
}

impl SkillsService<RuntimeAuthorizer> for SkillsRpc {
    async fn list_skills(
        &self,
        _caller: WorkbenchCtx,
        request: ListSkillsRequest,
    ) -> Result<ListSkillsResponse, Trailer> {
        self.run_blocking(request, SkillsServiceState::list_skills)
            .await
    }

    async fn get_skill(
        &self,
        _caller: WorkbenchCtx,
        request: GetSkillRequest,
    ) -> Result<GetSkillResponse, Trailer> {
        self.run_blocking(request, SkillsServiceState::get_skill)
            .await
    }

    async fn save_skill(
        &self,
        _caller: WorkbenchCtx,
        request: SaveSkillRequest,
    ) -> Result<SaveSkillResponse, Trailer> {
        self.run_blocking(request, SkillsServiceState::save_skill)
            .await
    }

    async fn delete_skill(
        &self,
        _caller: WorkbenchCtx,
        request: DeleteSkillRequest,
    ) -> Result<DeleteSkillResponse, Trailer> {
        self.run_blocking(request, SkillsServiceState::delete_skill)
            .await
    }

    async fn toggle_skill(
        &self,
        _caller: WorkbenchCtx,
        request: ToggleSkillRequest,
    ) -> Result<ToggleSkillResponse, Trailer> {
        self.run_blocking(request, SkillsServiceState::toggle_skill)
            .await
    }

    async fn fork_official_skill(
        &self,
        _caller: WorkbenchCtx,
        request: ForkOfficialSkillRequest,
    ) -> Result<ForkOfficialSkillResponse, Trailer> {
        self.run_blocking(request, SkillsServiceState::fork_official_skill)
            .await
    }

    async fn import_skill(
        &self,
        _caller: WorkbenchCtx,
        request: ImportSkillRequest,
    ) -> Result<ImportSkillResponse, Trailer> {
        self.run_blocking(request, SkillsServiceState::import_skill)
            .await
    }

    async fn export_skill(
        &self,
        _caller: WorkbenchCtx,
        request: ExportSkillRequest,
    ) -> Result<ExportSkillResponse, Trailer> {
        self.run_blocking(request, SkillsServiceState::export_skill)
            .await
    }

    async fn preview_revocation(
        &self,
        _caller: WorkbenchCtx,
        request: PreviewRevocationRequest,
    ) -> Result<PreviewRevocationResponse, Trailer> {
        self.run_blocking(request, SkillsServiceState::preview_revocation)
            .await
    }

    async fn execute_revocation(
        &self,
        _caller: WorkbenchCtx,
        request: ExecuteRevocationRequest,
    ) -> Result<ExecuteRevocationResponse, Trailer> {
        self.run_blocking(request, SkillsServiceState::execute_revocation)
            .await
    }

    async fn list_skill_versions(
        &self,
        _caller: WorkbenchCtx,
        request: ListSkillVersionsRequest,
    ) -> Result<ListSkillVersionsResponse, Trailer> {
        self.run_blocking(request, SkillsServiceState::list_versions)
            .await
    }

    async fn discover_checkout_skills(
        &self,
        _caller: WorkbenchCtx,
        request: DiscoverCheckoutSkillsRequest,
    ) -> Result<DiscoverCheckoutSkillsResponse, Trailer> {
        self.run_blocking(request, SkillsServiceState::discover_checkout_skills)
            .await
    }

    async fn get_skill_catalog(
        &self,
        _caller: WorkbenchCtx,
        request: GetSkillCatalogRequest,
    ) -> Result<GetSkillCatalogResponse, Trailer> {
        self.run_blocking(request, SkillsServiceState::get_catalog)
            .await
    }
}

fn validate_references(references: &[SkillReferenceFile]) -> Result<(), SkillError> {
    if references.len() > MAX_SKILL_REFERENCE_FILES {
        return Err(SkillError::InvalidRequest(format!(
            "Skill cannot contain more than {MAX_SKILL_REFERENCE_FILES} reference files."
        )));
    }
    for reference in references {
        if !is_safe_relative_reference_path(reference.path.trim()) {
            return Err(SkillError::InvalidRequest(format!(
                "Reference path \"{}\" must be a safe relative text file.",
                reference.path
            )));
        }
        if reference.content.len() > MAX_SKILL_FILE_BYTES {
            return Err(SkillError::InvalidRequest(format!(
                "Reference file \"{}\" exceeds 128 KiB limit.",
                reference.path
            )));
        }
    }
    Ok(())
}

fn binding_map_for(bindings: &[BotSkillBindingRow]) -> HashMap<String, bool> {
    bindings
        .iter()
        .map(|row| (row.skill_ref.clone(), row.enabled))
        .collect()
}

fn to_official_summary(
    def: &OfficialSkillDef,
    bot_bindings: Option<&HashMap<String, bool>>,
) -> SkillSummary {
    let enabled_for_bot = match bot_bindings {
        Some(map) => map.get(def.id).copied().unwrap_or(false),
        None => true,
    };
    SkillSummary {
        id: def.id.to_owned(),
        slug: def.slug.to_owned(),
        name: def.name.to_owned(),
        description: def.description.to_owned(),
        user_authored_description: true,
        source_kind: "official".to_owned(),
        trust_status: "trusted".to_owned(),
        tainted: false,
        taint_source: None,
        official_version: Some(def.version.to_owned()),
        forked_from_official_slug: None,
        enabled: true,
        enabled_for_bot,
        in_catalog: is_skill_catalog_eligible(true, enabled_for_bot, false, true),
        active_version_id: None,
        active_version_number: 1,
        version_count: 1,
        reference_count: def.references.len() as u32,
        read_only: true,
        checkout_path: None,
        created_at: 0,
        updated_at: 0,
    }
}

fn to_official_detail(
    def: &OfficialSkillDef,
    bot_bindings: Option<&HashMap<String, bool>>,
) -> SkillDetail {
    SkillDetail {
        summary: Some(to_official_summary(def, bot_bindings)),
        skill_markdown: def.skill_markdown.to_owned(),
        references: def
            .references
            .iter()
            .map(|r| SkillReferenceFile {
                path: r.path.to_owned(),
                content: r.content.to_owned(),
                sha256: None,
            })
            .collect(),
        versions: Vec::new(),
    }
}

fn to_checkout_summary(record: &CheckoutSkillRecord) -> SkillSummary {
    SkillSummary {
        id: record.id.clone(),
        slug: record.slug.clone(),
        name: record.name.clone(),
        description: record.description.clone(),
        user_authored_description: true,
        source_kind: "checkout".to_owned(),
        trust_status: "trusted".to_owned(),
        tainted: false,
        taint_source: None,
        official_version: None,
        forked_from_official_slug: None,
        enabled: true,
        enabled_for_bot: true,
        in_catalog: is_skill_catalog_eligible(true, true, false, true),
        active_version_id: None,
        active_version_number: 1,
        version_count: 1,
        reference_count: record.references.len() as u32,
        read_only: true,
        checkout_path: Some(record.checkout_path.clone()),
        created_at: record.updated_at,
        updated_at: record.updated_at,
    }
}

fn to_checkout_detail(record: &CheckoutSkillRecord) -> SkillDetail {
    SkillDetail {
        summary: Some(to_checkout_summary(record)),
        skill_markdown: record.skill_markdown.clone(),
        references: record.references.clone(),
        versions: Vec::new(),
    }
}

fn to_stored_summary(
    row: &StoredSkillRow,
    versions: &[SkillVersionRecord],
    bot_bindings: Option<&HashMap<String, bool>>,
) -> SkillSummary {
    let active_version = row
        .active_version_id
        .as_deref()
        .and_then(|id| versions.iter().find(|v| v.id == id))
        .or_else(|| versions.first());
    let ref_key = format!("skill:{}", row.id);
    let enabled_for_bot = match bot_bindings.and_then(|m| m.get(&ref_key).copied()) {
        Some(explicit) => explicit,
        None => row.enabled,
    };
    SkillSummary {
        id: row.id.clone(),
        slug: row.slug.clone(),
        name: row.name.clone(),
        description: row.description.clone(),
        user_authored_description: row.user_authored_description,
        source_kind: row.source_kind.clone(),
        trust_status: if row.tainted { "untrusted" } else { "trusted" }.to_owned(),
        tainted: row.tainted,
        taint_source: row.taint_source.clone(),
        official_version: None,
        forked_from_official_slug: row.forked_from_official_slug.clone(),
        enabled: row.enabled,
        enabled_for_bot,
        in_catalog: is_skill_catalog_eligible(
            row.enabled,
            enabled_for_bot,
            row.tainted,
            row.user_authored_description,
        ),
        active_version_id: row.active_version_id.clone(),
        active_version_number: row.active_version_number,
        version_count: versions.len() as u32,
        reference_count: active_version.map_or(0, |v| v.references.len() as u32),
        read_only: false,
        checkout_path: None,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

fn internal_err(err: impl std::fmt::Display) -> Trailer {
    Trailer::error(StatusCode::Internal, "", err.to_string())
}
