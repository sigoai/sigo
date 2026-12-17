//! Generated `sigo.workspaces.v1.WorkspaceReplicaService` implementation over the manager.

use sigo_protocol::workspaces::v1::{
    CatalogRequest, CatalogResponse, ForgetRequest, ForgetResponse, GetDocumentRequest,
    GetDocumentResponse, GetProjectRequest, GetProjectResponse, GetTaskRequest, GetTaskResponse,
    ListDocumentsRequest, ListDocumentsResponse, ListProjectsRequest, ListProjectsResponse,
    ListTasksRequest, ListTasksResponse, MutateRequest, MutateResponse, SelectWorkspaceRequest,
    SelectWorkspaceResponse, WorkspaceReplicaService,
};
use sigo_rpc::{RpcAuthorizer, Trailer};
use sigo_types::error::DomainError;

use crate::error::ReplicaError;
use crate::manager::WorkspaceReplicaManager;

fn into_trailer(err: ReplicaError) -> Trailer {
    DomainError::from(err).into()
}

/// Generated `WorkspaceReplicaService` implementation over a constructor-injected manager handle.
pub struct WorkspaceReplicaRpc {
    manager: WorkspaceReplicaManager,
}

impl WorkspaceReplicaRpc {
    pub fn new(manager: WorkspaceReplicaManager) -> Self {
        Self { manager }
    }
}

impl<A> WorkspaceReplicaService<A> for WorkspaceReplicaRpc
where
    A: RpcAuthorizer,
{
    async fn catalog(
        &self,
        _caller: A::LocalOwnerCtx,
        request: CatalogRequest,
    ) -> Result<CatalogResponse, Trailer> {
        self.manager
            .handle_catalog(request)
            .await
            .map_err(into_trailer)
    }

    async fn select_workspace(
        &self,
        _caller: A::LocalOwnerCtx,
        request: SelectWorkspaceRequest,
    ) -> Result<SelectWorkspaceResponse, Trailer> {
        self.manager
            .handle_select_workspace(request)
            .await
            .map_err(into_trailer)
    }

    async fn list_tasks(
        &self,
        _caller: A::LocalOwnerCtx,
        request: ListTasksRequest,
    ) -> Result<ListTasksResponse, Trailer> {
        self.manager
            .handle_list_tasks(request)
            .await
            .map_err(into_trailer)
    }

    async fn get_task(
        &self,
        _caller: A::LocalOwnerCtx,
        request: GetTaskRequest,
    ) -> Result<GetTaskResponse, Trailer> {
        self.manager
            .handle_get_task(request)
            .await
            .map_err(into_trailer)
    }

    async fn list_documents(
        &self,
        _caller: A::LocalOwnerCtx,
        request: ListDocumentsRequest,
    ) -> Result<ListDocumentsResponse, Trailer> {
        self.manager
            .handle_list_documents(request)
            .await
            .map_err(into_trailer)
    }

    async fn get_document(
        &self,
        _caller: A::LocalOwnerCtx,
        request: GetDocumentRequest,
    ) -> Result<GetDocumentResponse, Trailer> {
        self.manager
            .handle_get_document(request)
            .await
            .map_err(into_trailer)
    }

    async fn list_projects(
        &self,
        _caller: A::LocalOwnerCtx,
        request: ListProjectsRequest,
    ) -> Result<ListProjectsResponse, Trailer> {
        self.manager
            .handle_list_projects(request)
            .await
            .map_err(into_trailer)
    }

    async fn get_project(
        &self,
        _caller: A::LocalOwnerCtx,
        request: GetProjectRequest,
    ) -> Result<GetProjectResponse, Trailer> {
        self.manager
            .handle_get_project(request)
            .await
            .map_err(into_trailer)
    }

    async fn mutate(
        &self,
        _caller: A::LocalOwnerCtx,
        request: MutateRequest,
    ) -> Result<MutateResponse, Trailer> {
        self.manager
            .handle_mutate(request)
            .await
            .map_err(into_trailer)
    }

    async fn forget(
        &self,
        _caller: A::LocalOwnerCtx,
        request: ForgetRequest,
    ) -> Result<ForgetResponse, Trailer> {
        self.manager
            .handle_forget(request)
            .await
            .map_err(into_trailer)
    }
}
