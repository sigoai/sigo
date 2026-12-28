use super::{
    CoreId, CreateProgress, LayoutIntentId, LayoutManager, MutexExt, RepositoryProjection, codes,
    created_terminal_position, home_dir, invalid_req, map_layout_core_error, read_layout_doc,
    space_places, validate_id,
};
use sigo_protocol::layout::v1::{ReadLayoutRequest, ReadLayoutResponse};
use sigo_rpc::{StatusCode, Trailer};
impl LayoutManager {
    /// Handles `LayoutService/ReadLayout`.
    pub async fn read_layout(&self, req: ReadLayoutRequest) -> Result<ReadLayoutResponse, Trailer> {
        validate_id(&req.core_id, "core_id")?;
        let core_id: CoreId = req
            .core_id
            .parse()
            .map_err(|_| invalid_req("Invalid core_id."))?;
        let create_proof = if let Some(id) = req.create_operation_id {
            validate_id(&id, "create_operation_id")?;
            let id: LayoutIntentId = id
                .parse()
                .map_err(|_| invalid_req("Invalid create_operation_id."))?;
            let progress = self
                .creates
                .lock_unpoisoned()
                .get(&(core_id.clone(), id.clone()))
                .cloned();
            match progress {
                Some(CreateProgress::Launched(binding)) => Some((id, binding)),
                _ => None,
            }
        } else {
            None
        };
        let Some((session, on)) = self.resolve_layout_target(&core_id).await else {
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::CORE_UNAVAILABLE,
                format!("Core `{}` is unavailable.", req.core_id),
            ));
        };

        let snapshot = read_layout_doc(&session, on.as_deref())
            .await
            .map_err(|err| map_layout_core_error(&err))?;
        let cwds = self.config.agent_projection.terminal_cwds(&core_id);
        let places = space_places(snapshot.value.as_ref(), &cwds);
        let repositories = if on.is_some() {
            RepositoryProjection::none()
        } else {
            self.repositories
                .refresh(snapshot.value.as_ref(), &cwds)
                .await
        };

        let verified_create_placement = if let Some((operation_id, binding)) = create_proof
            && let Some(position) = snapshot.value.as_ref().and_then(|doc| {
                created_terminal_position(doc, &operation_id, Some(binding.address.as_str()))
            })
            && binding.exists(&session, on.as_deref()).await
        {
            Some(sigo_protocol::layout::v1::VerifiedCreatePlacement {
                operation_id: operation_id.into_inner(),
                pane_id: position.pane_id.into_inner(),
                terminal_id: binding.address.into_inner(),
            })
        } else {
            None
        };

        Ok(ReadLayoutResponse {
            snapshot: Some(snapshot.to_proto()?),
            places,
            home: home_dir(),
            pending_repositories: repositories.pending,
            repositories_json: repositories.repositories_json,
            verified_create_placement,
        })
    }
}
