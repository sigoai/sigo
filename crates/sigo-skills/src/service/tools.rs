use sigo_types::id::{BotId, SkillId, SkillVersionId, TurnId};
use sigo_types::tool_args::ToolArgumentError;

use super::rpc::{binding_map_for, to_stored_summary};
use super::{
    CommitSkillVersionInput, ExecutedSkillTool, MAX_SKILL_FILE_BYTES, MAX_SKILL_REFERENCE_FILES,
    MutexExt, SkillReferenceFile, SkillRuntimeEvent, SkillToolResult, SkillsServiceState,
    TurnTaintLineage, Uuid, Value, format_skill_markdown, is_official_skill_slug,
    is_safe_relative_reference_path, is_valid_skill_slug,
};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReadSkillArguments {
    slug: String,
    reference_path: Option<String>,
}

impl ReadSkillArguments {
    fn parse(args: &Value) -> Result<Self, ToolArgumentError> {
        let mut input: Self = ToolArgumentError::decode(args)?;
        input.slug = input.slug.trim().to_owned();
        if !is_valid_skill_slug(&input.slug) {
            return Err(ToolArgumentError::new("slug", "provide a valid skill slug"));
        }
        input.reference_path = input
            .reference_path
            .map(|path| path.trim().to_owned())
            .filter(|path| !path.is_empty());
        if let Some(path) = &input.reference_path
            && !is_safe_relative_reference_path(path)
        {
            return Err(ToolArgumentError::new(
                "referencePath",
                "provide a safe relative text file",
            ));
        }
        Ok(input)
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SaveSkillArguments {
    slug: String,
    name: String,
    description: String,
    body: String,
    #[serde(default)]
    references: Vec<ReferenceArgument>,
    derived_from_skill_id: Option<SkillId>,
    derived_from_version_id: Option<SkillVersionId>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct ReferenceArgument {
    path: String,
    content: String,
    sha256: Option<String>,
}

impl SaveSkillArguments {
    fn parse(args: &Value) -> Result<Self, ToolArgumentError> {
        let mut input: Self = ToolArgumentError::decode(args)?;
        input.slug = input.slug.trim().to_owned();
        input.name = input.name.trim().to_owned();
        input.description = input.description.trim().to_owned();
        if !is_valid_skill_slug(&input.slug) {
            return Err(ToolArgumentError::new("slug", "provide a valid skill slug"));
        }
        for (field, text, limit) in [
            ("name", &input.name, 120),
            ("description", &input.description, 500),
        ] {
            if text.is_empty() || text.chars().count() > limit {
                return Err(ToolArgumentError::new(
                    field,
                    "provide nonempty text within the length limit",
                ));
            }
        }
        if input.body.is_empty() || input.body.len() > MAX_SKILL_FILE_BYTES {
            return Err(ToolArgumentError::new(
                "body",
                "provide nonempty text within the file size limit",
            ));
        }
        if input.references.len() > MAX_SKILL_REFERENCE_FILES {
            return Err(ToolArgumentError::new(
                "references",
                "reduce the number of reference files",
            ));
        }
        for (index, file) in input.references.iter_mut().enumerate() {
            file.path = file.path.trim().to_owned();
            if !is_safe_relative_reference_path(&file.path) {
                return Err(ToolArgumentError::new(
                    format!("references[{index}].path"),
                    "provide a safe relative text file",
                ));
            }
            if file.content.len() > MAX_SKILL_FILE_BYTES {
                return Err(ToolArgumentError::new(
                    format!("references[{index}].content"),
                    "reduce the file size",
                ));
            }
        }
        Ok(input)
    }
}

fn invalid_arguments(error: &ToolArgumentError) -> ExecutedSkillTool {
    ExecutedSkillTool {
        result: SkillToolResult {
            text: error.to_string(),
            is_error: true,
            details: None,
        },
        activity_receipt: None,
        tainted_output: false,
    }
}

impl SkillsServiceState {
    pub async fn execute_read_skill(&self, bot_id: &BotId, args: &Value) -> ExecutedSkillTool {
        let input = match ReadSkillArguments::parse(args) {
            Ok(input) => input,
            Err(error) => return invalid_arguments(&error),
        };
        let slug = input.slug.as_str();
        let reference_path = input.reference_path.as_deref();
        let detail = match self.get_skill_detail(slug, Some(bot_id), None).await {
            Ok(Some(d)) => d,
            Ok(None) => {
                return ExecutedSkillTool {
                    result: SkillToolResult {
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
                    result: SkillToolResult {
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
                result: SkillToolResult {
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
                result: SkillToolResult {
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
                    result: SkillToolResult {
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
            let wrapped = self
                .runtime_events
                .wrap_untrusted_content(raw_text, Some(&format!("skill:{}", summary.slug)));
            if let Ok(skill_id) = summary.id.parse::<SkillId>() {
                self.runtime_events
                    .on_event(SkillRuntimeEvent::UntrustedSkillRead {
                        bot_id: bot_id.clone(),
                        skill_id: skill_id.clone(),
                        slug: summary.slug.clone(),
                        taint_source: taint_source.clone(),
                    });
                self.turn_taint_lineage.lock_unpoisoned().insert(
                    bot_id.clone(),
                    TurnTaintLineage {
                        skill_id,
                        version_id: summary
                            .active_version_id
                            .as_deref()
                            .and_then(|id| id.parse().ok()),
                        taint_source: Some(taint_source.clone()),
                    },
                );
            }
            return ExecutedSkillTool {
                result: SkillToolResult {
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
            result: SkillToolResult {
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
    pub async fn execute_save_skill(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        tainted: bool,
        args: &Value,
    ) -> ExecutedSkillTool {
        let input = match SaveSkillArguments::parse(args) {
            Ok(input) => input,
            Err(error) => return invalid_arguments(&error),
        };
        let slug = input.slug.as_str();
        let name = input.name.as_str();
        let description = input.description.as_str();
        let body = input.body.as_str();
        if is_official_skill_slug(slug) {
            return ExecutedSkillTool {
                result: SkillToolResult {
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

        let references = input
            .references
            .into_iter()
            .map(|file| SkillReferenceFile {
                path: file.path,
                content: file.content,
                sha256: file.sha256,
            })
            .collect();

        let lineage = if tainted {
            self.turn_taint_lineage
                .lock_unpoisoned()
                .get(bot_id)
                .cloned()
        } else {
            None
        };
        let derived_from_skill_id = input
            .derived_from_skill_id
            .or_else(|| lineage.as_ref().map(|l| l.skill_id.clone()));
        let derived_from_version_id = input
            .derived_from_version_id
            .or_else(|| lineage.as_ref().and_then(|l| l.version_id.clone()));
        let taint_source = if tainted {
            lineage
                .as_ref()
                .and_then(|l| l.taint_source.clone())
                .or_else(|| Some("tainted_turn".to_owned()))
        } else {
            None
        };

        let existing = self.store.get_skill_by_slug(slug).await.ok().flatten();
        let is_tainted = tainted || existing.as_ref().is_some_and(|e| e.tainted);
        let now_ms = self.now_ms();
        let skill_markdown = format_skill_markdown(name, description, body, None);

        let committed = match self
            .store
            .commit_skill_version_with_bindings(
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
                            .map_or_else(|| "user".to_owned(), |e| e.source_kind.clone())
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
                    origin_turn_id: Some(turn_id.clone()),
                    derived_from_skill_id,
                    derived_from_version_id,
                    created_by: "bot".to_owned(),
                    enabled: None,
                    now_ms,
                },
                &[(bot_id.clone(), "__SELF__".to_owned(), true)],
            )
            .await
        {
            Ok(res) => res,
            Err(err) => {
                return ExecutedSkillTool {
                    result: SkillToolResult {
                        text: format!("Failed to save skill \"/{slug}\": {err}"),
                        is_error: true,
                        details: None,
                    },
                    activity_receipt: None,
                    tainted_output: false,
                };
            }
        };

        let _ = self.sync_stored_skill_to_disk(&committed.skill).await;
        if let Ok(version_id) = committed.version.id.parse() {
            self.runtime_events.on_event(SkillRuntimeEvent::SkillSaved {
                bot_id: bot_id.clone(),
                skill_id: committed.skill.id.clone(),
                slug: committed.skill.slug.clone(),
                version_id,
                tainted: committed.skill.tainted,
            });
        }
        let bindings = self
            .store
            .list_bot_bindings(bot_id)
            .await
            .ok()
            .map(|b| binding_map_for(&b));
        let versions = self
            .store
            .list_versions(&committed.skill.id)
            .await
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
            result: SkillToolResult {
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
}
