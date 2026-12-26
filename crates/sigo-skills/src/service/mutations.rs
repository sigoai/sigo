use super::rpc::{binding_map_for, to_checkout_summary, validate_references};
use super::{
    CascadeRevocationPreview, CascadeRevocationResult, CommitSkillVersionInput,
    DiscoverCheckoutSkillsRequest, DiscoverCheckoutSkillsResponse, ExecuteRevocationRequest,
    ExecuteRevocationResponse, ExportSkillRequest, ExportSkillResponse, ForkOfficialSkillRequest,
    ForkOfficialSkillResponse, GetSkillCatalogRequest, GetSkillCatalogResponse, ImportSkillRequest,
    ImportSkillResponse, ListSkillVersionsRequest, ListSkillVersionsResponse, MAX_SKILL_FILE_BYTES,
    PreviewRevocationRequest, PreviewRevocationResponse, SkillBundle, SkillCatalogSnapshot,
    SkillError, SkillReferenceFile, SkillsServiceState, build_skill_catalog, find_official_skill,
    format_skill_markdown, get_official_skill, is_official_skill_slug, is_valid_skill_slug,
    normalize_skill_slug, parse_skill_markdown,
};
use super::{optional_id, parse_id};
use crate::files::SkillFileStore;
use sigo_types::id::BotId;

impl SkillsServiceState {
    pub async fn fork_official_skill(
        &self,
        req: &ForkOfficialSkillRequest,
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
            if self.store.get_skill_by_slug(trimmed).await?.is_some() {
                return Err(SkillError::SlugConflict(format!(
                    "Skill \"{trimmed}\" already exists."
                )));
            }
            trimmed.to_owned()
        } else {
            let mut candidate = format!("{}-custom", official.slug);
            if self.store.get_skill_by_slug(&candidate).await?.is_some() {
                let mut suffix = 2u32;
                while self
                    .store
                    .get_skill_by_slug(&format!("{}-custom-{suffix}", official.slug))
                    .await?
                    .is_some()
                {
                    suffix += 1;
                }
                candidate = format!("{}-custom-{suffix}", official.slug);
            }
            candidate
        };

        let now_ms = self.now_ms();
        let fork_name = req
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map_or_else(|| format!("{} (Custom)", official.name), ToOwned::to_owned);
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
        let bot_id = optional_id::<BotId>(req.bot_id.as_deref())?;
        if let Some(bid) = &bot_id {
            bindings.push((bid.clone(), "__SELF__".to_owned(), true));
            bindings.push((bid.clone(), official.id.to_owned(), false));
        }

        let committed = self
            .store
            .commit_skill_version_with_bindings(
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
            )
            .await?;

        self.sync_stored_skill_to_disk(&committed.skill).await?;
        let bot_bindings = match bot_id {
            Some(bid) => Some(binding_map_for(&self.store.list_bot_bindings(&bid).await?)),
            None => None,
        };
        let detail = self
            .to_stored_detail(&committed.skill, bot_bindings.as_ref())
            .await?;
        Ok(ForkOfficialSkillResponse {
            skill: Some(detail),
            version: Some(committed.version),
        })
    }

    pub async fn import_skill(
        &self,
        req: ImportSkillRequest,
    ) -> Result<ImportSkillResponse, SkillError> {
        validate_references(&req.references)?;
        let bundle = if let Some(ref dir_path) = req.directory_path
            && !dir_path.trim().is_empty()
        {
            SkillFileStore::import_directory(dir_path.trim()).await?
        } else if let Some(ref raw_md) = req.skill_markdown
            && !raw_md.is_empty()
        {
            if raw_md.len() > MAX_SKILL_FILE_BYTES {
                return Err(SkillError::InvalidSkill(
                    "SKILL.md exceeds 128 KiB limit.".to_owned(),
                ));
            }
            let parsed = parse_skill_markdown(raw_md);
            let candidate_slug =
                if let Some(s) = req.slug.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    if !is_valid_skill_slug(s) {
                        return Err(SkillError::InvalidRequest("Invalid skill slug.".to_owned()));
                    }
                    s.to_owned()
                } else {
                    let seed = req
                        .name
                        .as_deref()
                        .or(parsed.name.as_deref())
                        .unwrap_or("imported-skill");
                    normalize_skill_slug(seed)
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
                .map_or_else(|| format!("Imported skill {name}"), ToOwned::to_owned);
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

        let now_ms = self.now_ms();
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

        let references = if req.references.is_empty() {
            bundle.references
        } else {
            req.references
        };

        let mut bindings = Vec::new();
        let bot_id = optional_id::<BotId>(req.bot_id.as_deref())?;
        if let Some(bid) = &bot_id {
            bindings.push((bid.clone(), "__SELF__".to_owned(), true));
        }

        let committed = self
            .store
            .commit_skill_version_with_bindings(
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
            )
            .await?;

        self.sync_stored_skill_to_disk(&committed.skill).await?;
        let bot_bindings = match bot_id {
            Some(bid) => Some(binding_map_for(&self.store.list_bot_bindings(&bid).await?)),
            None => None,
        };
        let detail = self
            .to_stored_detail(&committed.skill, bot_bindings.as_ref())
            .await?;
        Ok(ImportSkillResponse {
            skill: Some(detail),
            version: Some(committed.version),
        })
    }

    pub async fn export_skill(
        &self,
        req: &ExportSkillRequest,
    ) -> Result<ExportSkillResponse, SkillError> {
        let slug_or_id = req.slug_or_id.trim();
        if slug_or_id.is_empty() || slug_or_id.len() > 128 {
            return Err(SkillError::InvalidRequest("Invalid slugOrId.".to_owned()));
        }
        let Some(detail) = self.get_skill_detail(slug_or_id, None, None).await? else {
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
            Some(dir) => Some(SkillFileStore::export_directory(&bundle, dir).await?),
            None => None,
        };
        Ok(ExportSkillResponse {
            bundle: Some(bundle),
            exported_path,
        })
    }

    pub async fn preview_revocation(
        &self,
        req: &PreviewRevocationRequest,
    ) -> Result<PreviewRevocationResponse, SkillError> {
        let skill_id = req.skill_id.trim();
        if skill_id.is_empty() || skill_id.len() > 128 {
            return Err(SkillError::InvalidRequest("Invalid skillId.".to_owned()));
        }
        let row = match self.store.get_skill_by_id(&parse_id(skill_id)?).await? {
            Some(r) => Some(r),
            None => self.store.get_skill_by_slug(skill_id).await?,
        };
        let Some(row) = row else {
            return Err(SkillError::NotFound(format!(
                "Skill \"{skill_id}\" not found."
            )));
        };
        let version_id = optional_id(req.version_id.as_deref())?;
        let Some(preview): Option<CascadeRevocationPreview> = self
            .store
            .preview_cascade_revocation(&row.id, version_id.as_ref())
            .await?
        else {
            return Err(SkillError::NotFound(format!(
                "Skill \"{skill_id}\" not found."
            )));
        };
        Ok(PreviewRevocationResponse {
            preview: Some(preview),
        })
    }

    pub async fn execute_revocation(
        &self,
        req: &ExecuteRevocationRequest,
    ) -> Result<ExecuteRevocationResponse, SkillError> {
        let skill_id = req.skill_id.trim();
        if skill_id.is_empty() || skill_id.len() > 128 {
            return Err(SkillError::InvalidRequest("Invalid skillId.".to_owned()));
        }
        let row = match self.store.get_skill_by_id(&parse_id(skill_id)?).await? {
            Some(r) => Some(r),
            None => self.store.get_skill_by_slug(skill_id).await?,
        };
        let Some(row) = row else {
            return Err(SkillError::NotFound(format!(
                "Skill \"{skill_id}\" not found."
            )));
        };
        let version_id = optional_id(req.version_id.as_deref())?;
        let reason = req
            .reason
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("User-initiated cascade revocation");
        let Some(result): Option<CascadeRevocationResult> = self
            .store
            .execute_cascade_revocation(&row.id, version_id.as_ref(), reason, self.now_ms())
            .await?
        else {
            return Err(SkillError::NotFound(format!(
                "Skill \"{skill_id}\" not found."
            )));
        };

        // Re-sync every affected skill on disk after single-transaction SQLite commit.
        for affected in &result.affected_skills {
            if let Some(updated) = self
                .store
                .get_skill_by_id(&parse_id(&affected.skill_id)?)
                .await?
            {
                let _ = self.sync_stored_skill_to_disk(&updated).await;
            } else {
                let _ = self.files.remove_synced_skill(&affected.slug).await;
            }
        }
        Ok(ExecuteRevocationResponse {
            result: Some(result),
        })
    }

    pub async fn list_versions(
        &self,
        req: &ListSkillVersionsRequest,
    ) -> Result<ListSkillVersionsResponse, SkillError> {
        let skill_id = req.skill_id.trim();
        if skill_id.is_empty() || skill_id.len() > 128 {
            return Err(SkillError::InvalidRequest("Invalid skillId.".to_owned()));
        }
        let versions = self.store.list_versions(&parse_id(skill_id)?).await?;
        Ok(ListSkillVersionsResponse { versions })
    }

    pub async fn discover_checkout_skills(
        &self,
        req: &DiscoverCheckoutSkillsRequest,
    ) -> Result<DiscoverCheckoutSkillsResponse, SkillError> {
        let checkout_root = req.checkout_root.trim();
        if checkout_root.is_empty() || checkout_root.len() > 4096 {
            return Err(SkillError::InvalidRequest(
                "Invalid checkoutRoot.".to_owned(),
            ));
        }
        let skills = SkillFileStore::discover_checkout_skills(checkout_root)
            .await
            .iter()
            .map(to_checkout_summary)
            .collect();
        Ok(DiscoverCheckoutSkillsResponse {
            checkout_root: checkout_root.to_owned(),
            skills,
        })
    }

    pub async fn get_skill_catalog(
        &self,
        bot_id: Option<&BotId>,
        checkout_root: Option<&str>,
        max_tokens: Option<u32>,
    ) -> Result<SkillCatalogSnapshot, SkillError> {
        let skills = self.list_skills_summaries(bot_id, checkout_root).await?;
        Ok(build_skill_catalog(&skills, max_tokens, None))
    }

    pub async fn get_catalog(
        &self,
        req: &GetSkillCatalogRequest,
    ) -> Result<GetSkillCatalogResponse, SkillError> {
        let bot_id = optional_id::<BotId>(req.bot_id.as_deref())?;
        let checkout_root = req.checkout_root.as_deref().filter(|s| !s.is_empty());
        if let Some(mt) = req.max_tokens
            && !(128..=8000).contains(&mt)
        {
            return Err(SkillError::InvalidRequest(
                "maxTokens must be between 128 and 8000.".to_owned(),
            ));
        }
        let catalog = self
            .get_skill_catalog(bot_id.as_ref(), checkout_root, req.max_tokens)
            .await?;
        Ok(GetSkillCatalogResponse {
            catalog: Some(catalog),
        })
    }
}
