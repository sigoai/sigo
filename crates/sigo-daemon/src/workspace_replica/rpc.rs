//! `sigo.workspaces.v1.WorkspaceReplicaService`: local-owner Workspace replica queries and mutations.

use std::sync::Arc;

use sigo_protocol::workspaces::v1::{
    CatalogRequest, CatalogResponse, ForgetRequest, ForgetResponse, GetDocumentRequest,
    GetDocumentResponse, GetProjectRequest, GetProjectResponse, GetTaskRequest, GetTaskResponse,
    ListDocumentsRequest, ListDocumentsResponse, ListProjectsRequest, ListProjectsResponse,
    ListTasksRequest, ListTasksResponse, MutateRequest, MutateResponse, SelectWorkspaceRequest,
    SelectWorkspaceResponse, WorkspaceReplicaService,
};
use sigo_protocol::{
    DOMAIN_CODE_ACCOUNT_MISMATCH, DOMAIN_CODE_SIGN_IN_REQUIRED, DOMAIN_CODE_SYNC_PENDING,
    DOMAIN_CODE_USAGE,
};
use sigo_rpc::{StatusCode, Trailer};

use crate::rpc_auth::{DaemonAuthorizer, LocalOwnerCtx};
use crate::rpc_server::DaemonRpcState;
use crate::workspace_replica::ReplicaError;

fn replica_error_to_trailer(err: ReplicaError) -> Trailer {
    let status = match err.domain_code {
        DOMAIN_CODE_SIGN_IN_REQUIRED => StatusCode::Unauthenticated,
        DOMAIN_CODE_ACCOUNT_MISMATCH | DOMAIN_CODE_SYNC_PENDING => StatusCode::FailedPrecondition,
        DOMAIN_CODE_USAGE => StatusCode::InvalidArgument,
        _ => StatusCode::Internal,
    };
    Trailer::error(status, err.domain_code, err.message)
}

pub struct WorkspaceReplica {
    state: Arc<DaemonRpcState>,
}

impl WorkspaceReplica {
    pub fn new(state: Arc<DaemonRpcState>) -> Self {
        Self { state }
    }
}

impl WorkspaceReplicaService<DaemonAuthorizer> for WorkspaceReplica {
    async fn catalog(
        &self,
        _caller: LocalOwnerCtx,
        request: CatalogRequest,
    ) -> Result<CatalogResponse, Trailer> {
        self.state
            .workspace_replica
            .handle_catalog(request)
            .await
            .map_err(replica_error_to_trailer)
    }

    async fn select_workspace(
        &self,
        _caller: LocalOwnerCtx,
        request: SelectWorkspaceRequest,
    ) -> Result<SelectWorkspaceResponse, Trailer> {
        self.state
            .workspace_replica
            .handle_select_workspace(request)
            .await
            .map_err(replica_error_to_trailer)
    }

    async fn list_tasks(
        &self,
        _caller: LocalOwnerCtx,
        request: ListTasksRequest,
    ) -> Result<ListTasksResponse, Trailer> {
        self.state
            .workspace_replica
            .handle_list_tasks(request)
            .await
            .map_err(replica_error_to_trailer)
    }

    async fn get_task(
        &self,
        _caller: LocalOwnerCtx,
        request: GetTaskRequest,
    ) -> Result<GetTaskResponse, Trailer> {
        self.state
            .workspace_replica
            .handle_get_task(request)
            .await
            .map_err(replica_error_to_trailer)
    }

    async fn list_documents(
        &self,
        _caller: LocalOwnerCtx,
        request: ListDocumentsRequest,
    ) -> Result<ListDocumentsResponse, Trailer> {
        self.state
            .workspace_replica
            .handle_list_documents(request)
            .await
            .map_err(replica_error_to_trailer)
    }

    async fn get_document(
        &self,
        _caller: LocalOwnerCtx,
        request: GetDocumentRequest,
    ) -> Result<GetDocumentResponse, Trailer> {
        self.state
            .workspace_replica
            .handle_get_document(request)
            .await
            .map_err(replica_error_to_trailer)
    }

    async fn list_projects(
        &self,
        _caller: LocalOwnerCtx,
        request: ListProjectsRequest,
    ) -> Result<ListProjectsResponse, Trailer> {
        self.state
            .workspace_replica
            .handle_list_projects(request)
            .await
            .map_err(replica_error_to_trailer)
    }

    async fn get_project(
        &self,
        _caller: LocalOwnerCtx,
        request: GetProjectRequest,
    ) -> Result<GetProjectResponse, Trailer> {
        self.state
            .workspace_replica
            .handle_get_project(request)
            .await
            .map_err(replica_error_to_trailer)
    }

    async fn mutate(
        &self,
        _caller: LocalOwnerCtx,
        request: MutateRequest,
    ) -> Result<MutateResponse, Trailer> {
        self.state
            .workspace_replica
            .handle_mutate(request)
            .await
            .map_err(replica_error_to_trailer)
    }

    async fn forget(
        &self,
        _caller: LocalOwnerCtx,
        request: ForgetRequest,
    ) -> Result<ForgetResponse, Trailer> {
        self.state
            .workspace_replica
            .handle_forget(request)
            .await
            .map_err(replica_error_to_trailer)
    }
}
