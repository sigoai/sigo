use sigo_protocol::skills::v1::{
    DeleteSkillRequest, DeleteSkillResponse, DiscoverCheckoutSkillsRequest,
    DiscoverCheckoutSkillsResponse, ExecuteRevocationRequest, ExecuteRevocationResponse,
    ExportSkillRequest, ExportSkillResponse, ForkOfficialSkillRequest, ForkOfficialSkillResponse,
    GetSkillCatalogRequest, GetSkillCatalogResponse, GetSkillRequest, GetSkillResponse,
    ImportSkillRequest, ImportSkillResponse, ListSkillVersionsRequest, ListSkillVersionsResponse,
    ListSkillsRequest, ListSkillsResponse, PreviewRevocationRequest, PreviewRevocationResponse,
    SaveSkillRequest, SaveSkillResponse, SkillsService, ToggleSkillRequest, ToggleSkillResponse,
};
use sigo_rpc::{RpcAuthorizer, Trailer, WorkbenchCall};
use sigo_types::error::IntoDomainError;
use std::sync::Arc;

use super::{SkillError, SkillsServiceState, build_skill_catalog, optional_id};

fn trailer(error: SkillError) -> Trailer {
    error.into_domain_error().into()
}

/// A Skill may be addressed by its ID, slug or qualified source reference.
fn skill_reference(raw: &str) -> Result<&str, Trailer> {
    let reference = raw.trim();
    if reference.is_empty() || reference.len() > 128 {
        return Err(trailer(SkillError::InvalidRequest(
            "Invalid slugOrId.".to_owned(),
        )));
    }
    Ok(reference)
}

/// Generated RPC service adapter for `sigo.skills.v1.SkillsService`.
pub struct SkillsRpc {
    state: Arc<SkillsServiceState>,
}

impl SkillsRpc {
    pub fn new(state: Arc<SkillsServiceState>) -> Self {
        Self { state }
    }
}

impl<A: RpcAuthorizer> SkillsService<A> for SkillsRpc
where
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn list_skills(
        &self,
        _caller: A::WorkbenchCtx,
        request: ListSkillsRequest,
    ) -> Result<ListSkillsResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let bot = optional_id(request.bot_id.as_deref()).map_err(trailer)?;
        let root = request
            .checkout_root
            .as_deref()
            .filter(|root| !root.is_empty());
        let skills = self
            .state
            .list_skills_summaries(bot.as_ref(), root)
            .await
            .map_err(trailer)?;
        let catalog = build_skill_catalog(&skills, None, None);
        Ok(ListSkillsResponse {
            skills: skills.into_iter().map(Into::into).collect(),
            catalog: Some(catalog.into()),
        })
    }

    async fn get_skill(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetSkillRequest,
    ) -> Result<GetSkillResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let bot = optional_id(request.bot_id.as_deref()).map_err(trailer)?;
        let root = request
            .checkout_root
            .as_deref()
            .filter(|root| !root.is_empty());
        let skill = self
            .state
            .get_skill(skill_reference(&request.slug_or_id)?, bot.as_ref(), root)
            .await
            .map_err(trailer)?;
        Ok(GetSkillResponse {
            skill: Some(skill.into()),
        })
    }

    async fn save_skill(
        &self,
        _caller: A::WorkbenchCtx,
        request: SaveSkillRequest,
    ) -> Result<SaveSkillResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let saved = self
            .state
            .save_skill(request.try_into().map_err(trailer)?)
            .await
            .map_err(trailer)?;
        Ok(SaveSkillResponse {
            skill: Some(saved.detail.into()),
            version: Some(saved.version.into()),
        })
    }

    async fn delete_skill(
        &self,
        _caller: A::WorkbenchCtx,
        request: DeleteSkillRequest,
    ) -> Result<DeleteSkillResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .delete_skill(&request.skill_id)
            .await
            .map_err(trailer)?;
        Ok(DeleteSkillResponse {
            deleted: true,
            skill_id: request.skill_id,
        })
    }

    async fn toggle_skill(
        &self,
        _caller: A::WorkbenchCtx,
        request: ToggleSkillRequest,
    ) -> Result<ToggleSkillResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let bot = optional_id(request.bot_id.as_deref()).map_err(trailer)?;
        let skill = self
            .state
            .toggle_skill(&request.skill_ref, request.enabled, bot)
            .await
            .map_err(trailer)?;
        Ok(ToggleSkillResponse {
            skill: Some(skill.into()),
        })
    }

    async fn fork_official_skill(
        &self,
        _caller: A::WorkbenchCtx,
        request: ForkOfficialSkillRequest,
    ) -> Result<ForkOfficialSkillResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let saved = self
            .state
            .fork_official_skill(
                &request.official_slug,
                request.new_slug.as_deref(),
                request.name.as_deref(),
                optional_id(request.bot_id.as_deref()).map_err(trailer)?,
            )
            .await
            .map_err(trailer)?;
        Ok(ForkOfficialSkillResponse {
            skill: Some(saved.detail.into()),
            version: Some(saved.version.into()),
        })
    }

    async fn import_skill(
        &self,
        _caller: A::WorkbenchCtx,
        request: ImportSkillRequest,
    ) -> Result<ImportSkillResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let saved = self
            .state
            .import_skill(request.try_into().map_err(trailer)?)
            .await
            .map_err(trailer)?;
        Ok(ImportSkillResponse {
            skill: Some(saved.detail.into()),
            version: Some(saved.version.into()),
        })
    }

    async fn export_skill(
        &self,
        _caller: A::WorkbenchCtx,
        request: ExportSkillRequest,
    ) -> Result<ExportSkillResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let (bundle, exported_path) = self
            .state
            .export_skill(
                skill_reference(&request.slug_or_id)?,
                request.target_directory.as_deref(),
            )
            .await
            .map_err(trailer)?;
        Ok(ExportSkillResponse {
            bundle: Some(bundle.into()),
            exported_path,
        })
    }

    async fn preview_revocation(
        &self,
        _caller: A::WorkbenchCtx,
        request: PreviewRevocationRequest,
    ) -> Result<PreviewRevocationResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let version = optional_id(request.version_id.as_deref()).map_err(trailer)?;
        let preview = self
            .state
            .preview_revocation(&request.skill_id, version.as_ref())
            .await
            .map_err(trailer)?;
        Ok(PreviewRevocationResponse {
            preview: Some(preview.into()),
        })
    }

    async fn execute_revocation(
        &self,
        _caller: A::WorkbenchCtx,
        request: ExecuteRevocationRequest,
    ) -> Result<ExecuteRevocationResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let version = optional_id(request.version_id.as_deref()).map_err(trailer)?;
        let result = self
            .state
            .execute_revocation(
                &request.skill_id,
                version.as_ref(),
                request.reason.as_deref(),
            )
            .await
            .map_err(trailer)?;
        Ok(ExecuteRevocationResponse {
            result: Some(result.into()),
        })
    }

    async fn list_skill_versions(
        &self,
        _caller: A::WorkbenchCtx,
        request: ListSkillVersionsRequest,
    ) -> Result<ListSkillVersionsResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let versions = self
            .state
            .list_versions(&request.skill_id)
            .await
            .map_err(trailer)?;
        Ok(ListSkillVersionsResponse {
            versions: versions.into_iter().map(Into::into).collect(),
        })
    }

    async fn discover_checkout_skills(
        &self,
        _caller: A::WorkbenchCtx,
        request: DiscoverCheckoutSkillsRequest,
    ) -> Result<DiscoverCheckoutSkillsResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let root = request.checkout_root.trim();
        let skills = self
            .state
            .discover_checkout_skills(root)
            .await
            .map_err(trailer)?;
        Ok(DiscoverCheckoutSkillsResponse {
            checkout_root: root.to_owned(),
            skills: skills.into_iter().map(Into::into).collect(),
        })
    }

    async fn get_skill_catalog(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetSkillCatalogRequest,
    ) -> Result<GetSkillCatalogResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        let bot = optional_id(request.bot_id.as_deref()).map_err(trailer)?;
        let root = request
            .checkout_root
            .as_deref()
            .filter(|root| !root.is_empty());
        if let Some(max) = request.max_tokens
            && !(128..=8000).contains(&max)
        {
            return Err(trailer(SkillError::InvalidRequest(
                "maxTokens must be between 128 and 8000.".to_owned(),
            )));
        }
        let catalog = self
            .state
            .get_skill_catalog(bot.as_ref(), root, request.max_tokens)
            .await
            .map_err(trailer)?;
        Ok(GetSkillCatalogResponse {
            catalog: Some(catalog.into()),
        })
    }
}
