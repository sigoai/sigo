use super::{
    Arc, BotSkillBindingRow, CheckoutSkillRecord, DeleteSkillRequest, DeleteSkillResponse,
    DiscoverCheckoutSkillsRequest, DiscoverCheckoutSkillsResponse, ExecuteRevocationRequest,
    ExecuteRevocationResponse, ExportSkillRequest, ExportSkillResponse, ForkOfficialSkillRequest,
    ForkOfficialSkillResponse, GetSkillCatalogRequest, GetSkillCatalogResponse, GetSkillRequest,
    GetSkillResponse, HashMap, ImportSkillRequest, ImportSkillResponse, ListSkillVersionsRequest,
    ListSkillVersionsResponse, ListSkillsRequest, ListSkillsResponse, MAX_SKILL_FILE_BYTES,
    MAX_SKILL_REFERENCE_FILES, OfficialSkillDef, PreviewRevocationRequest,
    PreviewRevocationResponse, RpcAuthorizer, SaveSkillRequest, SaveSkillResponse, SkillDetail,
    SkillError, SkillReferenceFile, SkillSummary, SkillVersionRecord, SkillsService,
    SkillsServiceState, StoredSkillRow, ToggleSkillRequest, ToggleSkillResponse, Trailer,
    WorkbenchCall, is_safe_relative_reference_path, is_skill_catalog_eligible,
};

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
        self.state
            .list_skills(&request)
            .await
            .map_err(SkillError::to_trailer)
    }

    async fn get_skill(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetSkillRequest,
    ) -> Result<GetSkillResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .get_skill(&request)
            .await
            .map_err(SkillError::to_trailer)
    }

    async fn save_skill(
        &self,
        _caller: A::WorkbenchCtx,
        request: SaveSkillRequest,
    ) -> Result<SaveSkillResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .save_skill(request)
            .await
            .map_err(SkillError::to_trailer)
    }

    async fn delete_skill(
        &self,
        _caller: A::WorkbenchCtx,
        request: DeleteSkillRequest,
    ) -> Result<DeleteSkillResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .delete_skill(request)
            .await
            .map_err(SkillError::to_trailer)
    }

    async fn toggle_skill(
        &self,
        _caller: A::WorkbenchCtx,
        request: ToggleSkillRequest,
    ) -> Result<ToggleSkillResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .toggle_skill(&request)
            .await
            .map_err(SkillError::to_trailer)
    }

    async fn fork_official_skill(
        &self,
        _caller: A::WorkbenchCtx,
        request: ForkOfficialSkillRequest,
    ) -> Result<ForkOfficialSkillResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .fork_official_skill(&request)
            .await
            .map_err(SkillError::to_trailer)
    }

    async fn import_skill(
        &self,
        _caller: A::WorkbenchCtx,
        request: ImportSkillRequest,
    ) -> Result<ImportSkillResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .import_skill(request)
            .await
            .map_err(SkillError::to_trailer)
    }

    async fn export_skill(
        &self,
        _caller: A::WorkbenchCtx,
        request: ExportSkillRequest,
    ) -> Result<ExportSkillResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .export_skill(&request)
            .await
            .map_err(SkillError::to_trailer)
    }

    async fn preview_revocation(
        &self,
        _caller: A::WorkbenchCtx,
        request: PreviewRevocationRequest,
    ) -> Result<PreviewRevocationResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .preview_revocation(&request)
            .await
            .map_err(SkillError::to_trailer)
    }

    async fn execute_revocation(
        &self,
        _caller: A::WorkbenchCtx,
        request: ExecuteRevocationRequest,
    ) -> Result<ExecuteRevocationResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .execute_revocation(&request)
            .await
            .map_err(SkillError::to_trailer)
    }

    async fn list_skill_versions(
        &self,
        _caller: A::WorkbenchCtx,
        request: ListSkillVersionsRequest,
    ) -> Result<ListSkillVersionsResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .list_versions(&request)
            .await
            .map_err(SkillError::to_trailer)
    }

    async fn discover_checkout_skills(
        &self,
        _caller: A::WorkbenchCtx,
        request: DiscoverCheckoutSkillsRequest,
    ) -> Result<DiscoverCheckoutSkillsResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .discover_checkout_skills(&request)
            .await
            .map_err(SkillError::to_trailer)
    }

    async fn get_skill_catalog(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetSkillCatalogRequest,
    ) -> Result<GetSkillCatalogResponse, Trailer> {
        let _lease = self.state.activity.acquire_lease();
        self.state
            .get_catalog(&request)
            .await
            .map_err(SkillError::to_trailer)
    }
}

pub(super) fn validate_references(references: &[SkillReferenceFile]) -> Result<(), SkillError> {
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

pub(super) fn binding_map_for(bindings: &[BotSkillBindingRow]) -> HashMap<String, bool> {
    bindings
        .iter()
        .map(|row| (row.skill_ref.clone(), row.enabled))
        .collect()
}

pub(super) fn to_official_summary(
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
        reference_count: u32::try_from(def.references.len()).unwrap_or(u32::MAX),
        read_only: true,
        checkout_path: None,
        created_at: 0,
        updated_at: 0,
    }
}

pub(super) fn to_official_detail(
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

pub(super) fn to_checkout_summary(record: &CheckoutSkillRecord) -> SkillSummary {
    SkillSummary {
        id: record.id.to_string(),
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
        reference_count: u32::try_from(record.references.len()).unwrap_or(u32::MAX),
        read_only: true,
        checkout_path: Some(record.checkout_path.clone()),
        created_at: record.updated_at,
        updated_at: record.updated_at,
    }
}

pub(super) fn to_checkout_detail(record: &CheckoutSkillRecord) -> SkillDetail {
    SkillDetail {
        summary: Some(to_checkout_summary(record)),
        skill_markdown: record.skill_markdown.clone(),
        references: record.references.clone(),
        versions: Vec::new(),
    }
}

pub(super) fn to_stored_summary(
    row: &StoredSkillRow,
    versions: &[SkillVersionRecord],
    bot_bindings: Option<&HashMap<String, bool>>,
) -> SkillSummary {
    let active_version = row
        .active_version_id
        .as_ref()
        .map(sigo_types::id::SkillVersionId::as_str)
        .and_then(|id| versions.iter().find(|v| v.id == id))
        .or_else(|| versions.first());
    let ref_key = format!("skill:{}", row.id);
    let enabled_for_bot = match bot_bindings.and_then(|m| m.get(&ref_key).copied()) {
        Some(explicit) => explicit,
        None => row.enabled,
    };
    SkillSummary {
        id: row.id.to_string(),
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
        active_version_id: row.active_version_id.as_ref().map(ToString::to_string),
        active_version_number: row.active_version_number,
        version_count: u32::try_from(versions.len()).unwrap_or(u32::MAX),
        reference_count: active_version
            .map_or(0, |v| u32::try_from(v.references.len()).unwrap_or(u32::MAX)),
        read_only: false,
        checkout_path: None,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}
