use super::{
    LayoutManager, LayoutResult, VersionedSnapshot, codes, invalid_req, validate_id, wire,
};
use sigo_protocol::layout::v1::{
    self as proto, EditLayoutRequest, EditLayoutResponse, LayoutService, ReadLayoutRequest,
    ReadLayoutResponse, VersionedLayoutDocument, WatchLayoutRequest, WatchLayoutResponse,
};
use sigo_rpc::{ResponseSink, RpcAuthorizer, StatusCode, Trailer, WorkbenchCall};

impl VersionedSnapshot {
    pub(super) fn to_proto(&self) -> Result<VersionedLayoutDocument, Trailer> {
        let value_json = match &self.value {
            Some(v) => Some(serde_json::to_string(v).map_err(|err| {
                Trailer::error(
                    StatusCode::Internal,
                    codes::LAYOUT_UNAVAILABLE,
                    format!("Failed to serialize layout document: {err}"),
                )
            })?),
            None => None,
        };
        Ok(VersionedLayoutDocument {
            version: self.version,
            value_json,
        })
    }
}

fn edit_response(result: LayoutResult) -> Result<EditLayoutResponse, Trailer> {
    use proto::edit_layout_response::Result;
    let result = match result {
        LayoutResult::Conflict(snapshot) => Result::Conflict(proto::LayoutEditConflict {
            snapshot: Some(snapshot.to_proto()?),
        }),
        LayoutResult::Rejected(code) => Result::Rejected(proto::LayoutEditRejected { code }),
        LayoutResult::Created {
            snapshot,
            position,
            tab_created,
        } => Result::TerminalCreated(proto::LayoutTerminalCreated {
            snapshot: Some(snapshot.to_proto()?),
            space_id: position.space_id.into_inner(),
            tab_id: position.tab_id.into_inner(),
            pane_id: position.pane_id.into_inner(),
            tab_created,
        }),
        LayoutResult::Settled(settled) => Result::Settled(proto::LayoutEditSettled {
            snapshot: Some(settled.snapshot.to_proto()?),
            obsolete: settled.obsolete,
            created_tab_id: settled
                .created_tab_id
                .map(sigo_types::id::TabId::into_inner),
            created_pane_id: settled
                .created_pane_id
                .map(sigo_types::id::PaneId::into_inner),
            focused_pane_id: settled
                .focused_pane_id
                .map(sigo_types::id::PaneId::into_inner),
            release_failures: settled
                .release_failures
                .into_iter()
                .map(|failure| proto::LayoutReleaseFailure {
                    terminal_id: failure.terminal_id.into_inner(),
                    operation: failure.operation,
                    reason: failure.reason,
                })
                .collect(),
            restored: settled.restored.map(|restored| proto::LayoutRestored {
                space_id: restored.space_id.into_inner(),
                tab_id: restored.tab_id.into_inner(),
                pane_id: restored.pane_id.into_inner(),
                moved: restored.moved,
                already_open: restored.already_open,
                exited: restored.exited,
            }),
            needs_confirmation: settled.needs_confirmation,
        }),
    };
    Ok(EditLayoutResponse {
        result: Some(result),
    })
}

/// Generated `sigo.layout.v1.LayoutService` implementation (ADR-0081).
pub struct LayoutRpcService {
    layout: LayoutManager,
}

impl LayoutRpcService {
    pub fn new(layout: LayoutManager) -> Self {
        Self { layout }
    }
}

impl<A> LayoutService<A> for LayoutRpcService
where
    A: RpcAuthorizer,
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn read_layout(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReadLayoutRequest,
    ) -> Result<ReadLayoutResponse, Trailer> {
        self.layout.read_layout(request).await
    }

    async fn edit_layout(
        &self,
        caller: A::WorkbenchCtx,
        request: EditLayoutRequest,
    ) -> Result<EditLayoutResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.layout.config.allow_remote_writes;
        validate_id(&request.core_id, "core_id")?;
        let core_id = request
            .core_id
            .parse()
            .map_err(|_| invalid_req("Invalid core_id."))?;
        let intent = wire::parse_proto_intent(request.intent)?;
        let result = self
            .layout
            .edit_layout(
                core_id,
                request.version,
                intent,
                may_control,
                Some(&self.layout.config.state_dir),
            )
            .await?;
        edit_response(result)
    }

    async fn watch_layout(
        &self,
        caller: A::WorkbenchCtx,
        request: WatchLayoutRequest,
        responses: ResponseSink<WatchLayoutResponse>,
    ) -> Result<(), Trailer> {
        self.layout
            .watch_layout(request, &responses, caller.rpc_context())
            .await
    }
}
