//! Workspace replica calls over the authenticated local daemon connection.

use std::time::Duration;

use super::{LocalClientError, LocalDaemonClient, deadline, map_rpc_error};
use sigo_protocol::workspaces::v1::{
    CatalogRequest, CatalogResponse, ForgetRequest, ForgetResponse, GetDocumentRequest,
    GetDocumentResponse, GetProjectRequest, GetProjectResponse, GetTaskRequest, GetTaskResponse,
    ListDocumentsRequest, ListDocumentsResponse, ListProjectsRequest, ListProjectsResponse,
    ListTasksRequest, ListTasksResponse, MutateRequest, MutateResponse, SelectWorkspaceRequest,
    SelectWorkspaceResponse, WorkspaceReplicaServiceClient,
};

impl LocalDaemonClient {
    /// Calls `WorkspaceReplicaService/Catalog`.
    pub async fn workspace_catalog(
        &self,
        req: &CatalogRequest,
        timeout: Duration,
    ) -> Result<CatalogResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .catalog(req, deadline(timeout))
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/SelectWorkspace`.
    pub async fn workspace_select(
        &self,
        req: &SelectWorkspaceRequest,
        timeout: Duration,
    ) -> Result<SelectWorkspaceResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .select_workspace(req, deadline(timeout))
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/ListTasks`.
    pub async fn workspace_list_tasks(
        &self,
        req: &ListTasksRequest,
        timeout: Duration,
    ) -> Result<ListTasksResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .list_tasks(req, deadline(timeout))
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/GetTask`.
    pub async fn workspace_get_task(
        &self,
        req: &GetTaskRequest,
        timeout: Duration,
    ) -> Result<GetTaskResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .get_task(req, deadline(timeout))
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/ListDocuments`.
    pub async fn workspace_list_documents(
        &self,
        req: &ListDocumentsRequest,
        timeout: Duration,
    ) -> Result<ListDocumentsResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .list_documents(req, deadline(timeout))
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/GetDocument`.
    pub async fn workspace_get_document(
        &self,
        req: &GetDocumentRequest,
        timeout: Duration,
    ) -> Result<GetDocumentResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .get_document(req, deadline(timeout))
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/ListProjects`.
    pub async fn workspace_list_projects(
        &self,
        req: &ListProjectsRequest,
        timeout: Duration,
    ) -> Result<ListProjectsResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .list_projects(req, deadline(timeout))
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/GetProject`.
    pub async fn workspace_get_project(
        &self,
        req: &GetProjectRequest,
        timeout: Duration,
    ) -> Result<GetProjectResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .get_project(req, deadline(timeout))
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/Mutate`.
    pub async fn workspace_mutate(
        &self,
        req: &MutateRequest,
        timeout: Duration,
    ) -> Result<MutateResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .mutate(req, deadline(timeout))
            .await
            .map_err(map_rpc_error)
    }

    /// Calls `WorkspaceReplicaService/Forget`.
    pub async fn workspace_forget(
        &self,
        req: &ForgetRequest,
        timeout: Duration,
    ) -> Result<ForgetResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc.clone())
            .forget(req, deadline(timeout))
            .await
            .map_err(map_rpc_error)
    }
}
