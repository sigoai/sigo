use super::rpc::{
    binding_map_for, to_checkout_detail, to_checkout_summary, to_official_detail,
    to_official_summary, to_stored_summary, validate_references,
};
use super::{
    CommitSkillVersionInput, DeleteSkillRequest, DeleteSkillResponse, GetSkillRequest,
    GetSkillResponse, HashSet, ListSkillsRequest, ListSkillsResponse, MAX_SKILL_FILE_BYTES,
    OFFICIAL_SKILLS, SaveSkillRequest, SaveSkillResponse, SkillDetail, SkillError, SkillSummary,
    SkillsServiceState, ToggleSkillRequest, ToggleSkillResponse, build_skill_catalog,
    find_official_skill, format_skill_markdown, is_official_skill_slug, is_valid_skill_slug,
};
use crate::files::SkillFileStore;

impl SkillsServiceState {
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
            for ws in SkillFileStore::discover_checkout_skills(root) {
                if seen_slugs.contains(&ws.slug) {
                    continue;
                }
                seen_slugs.insert(ws.slug.clone());
                results.push(to_checkout_summary(&ws));
            }
        }

        Ok(results)
    }

    pub fn list_skills(&self, req: &ListSkillsRequest) -> Result<ListSkillsResponse, SkillError> {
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
            if let Some(ws) = SkillFileStore::discover_checkout_skills(root)
                .into_iter()
                .find(|item| item.slug == ws_slug || item.id == slug_or_id)
            {
                return Ok(Some(to_checkout_detail(&ws)));
            }
        }
        Ok(None)
    }

    pub fn get_skill(&self, req: &GetSkillRequest) -> Result<GetSkillResponse, SkillError> {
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

        let now_ms = self.now_ms();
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
                    .map_or_else(|| "user".to_owned(), |e| e.source_kind.clone()),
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

    pub fn toggle_skill(
        &self,
        req: &ToggleSkillRequest,
    ) -> Result<ToggleSkillResponse, SkillError> {
        let skill_ref = req.skill_ref.trim();
        if skill_ref.is_empty() || skill_ref.len() > 128 {
            return Err(SkillError::InvalidRequest("Invalid skillRef.".to_owned()));
        }
        let bot_id = req.bot_id.as_deref().filter(|s| !s.is_empty());
        let now_ms = self.now_ms();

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
}
