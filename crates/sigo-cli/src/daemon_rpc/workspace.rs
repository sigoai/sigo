//! Workspace replica calls over the authenticated local daemon connection.

use std::time::Duration;

use super::{CliDaemonClient, LocalClientError, deadline};
use sigo_protocol::workspaces::v1::{
    AnnounceUnsentChangesRequest, AnnounceUnsentChangesResponse, CatalogRequest, CatalogResponse,
    DiscardUnsentChangesRequest, DiscardUnsentChangesResponse, ForgetRequest, ForgetResponse,
    GetDocumentRequest, GetDocumentResponse, GetProjectRequest, GetProjectResponse, GetTaskRequest,
    GetTaskResponse, ListDocumentsRequest, ListDocumentsResponse, ListProjectsRequest,
    ListProjectsResponse, ListTasksRequest, ListTasksResponse, ListUnsentChangesRequest,
    ListUnsentChangesResponse, MutateRequest, MutateResponse, SelectWorkspaceRequest,
    SelectWorkspaceResponse, WorkspaceReplicaServiceClient,
};

impl CliDaemonClient {
    /// Calls `WorkspaceReplicaService/Catalog`.
    pub async fn workspace_catalog(
        &self,
        req: &CatalogRequest,
        timeout: Duration,
    ) -> Result<CatalogResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc().clone())
            .catalog(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `WorkspaceReplicaService/SelectWorkspace`.
    pub async fn workspace_select(
        &self,
        req: &SelectWorkspaceRequest,
        timeout: Duration,
    ) -> Result<SelectWorkspaceResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc().clone())
            .select_workspace(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `WorkspaceReplicaService/ListTasks`.
    pub async fn workspace_list_tasks(
        &self,
        req: &ListTasksRequest,
        timeout: Duration,
    ) -> Result<ListTasksResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc().clone())
            .list_tasks(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `WorkspaceReplicaService/GetTask`.
    pub async fn workspace_get_task(
        &self,
        req: &GetTaskRequest,
        timeout: Duration,
    ) -> Result<GetTaskResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc().clone())
            .get_task(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `WorkspaceReplicaService/ListDocuments`.
    pub async fn workspace_list_documents(
        &self,
        req: &ListDocumentsRequest,
        timeout: Duration,
    ) -> Result<ListDocumentsResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc().clone())
            .list_documents(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `WorkspaceReplicaService/GetDocument`.
    pub async fn workspace_get_document(
        &self,
        req: &GetDocumentRequest,
        timeout: Duration,
    ) -> Result<GetDocumentResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc().clone())
            .get_document(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `WorkspaceReplicaService/ListProjects`.
    pub async fn workspace_list_projects(
        &self,
        req: &ListProjectsRequest,
        timeout: Duration,
    ) -> Result<ListProjectsResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc().clone())
            .list_projects(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `WorkspaceReplicaService/GetProject`.
    pub async fn workspace_get_project(
        &self,
        req: &GetProjectRequest,
        timeout: Duration,
    ) -> Result<GetProjectResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc().clone())
            .get_project(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `WorkspaceReplicaService/Mutate`.
    pub async fn workspace_mutate(
        &self,
        req: &MutateRequest,
        timeout: Duration,
    ) -> Result<MutateResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc().clone())
            .mutate(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `WorkspaceReplicaService/Forget`.
    pub async fn workspace_forget(
        &self,
        req: &ForgetRequest,
        timeout: Duration,
    ) -> Result<ForgetResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc().clone())
            .forget(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `WorkspaceReplicaService/ListUnsentChanges`.
    pub async fn workspace_list_unsent(
        &self,
        req: &ListUnsentChangesRequest,
        timeout: Duration,
    ) -> Result<ListUnsentChangesResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc().clone())
            .list_unsent_changes(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `WorkspaceReplicaService/DiscardUnsentChanges`.
    pub async fn workspace_discard_unsent(
        &self,
        req: &DiscardUnsentChangesRequest,
        timeout: Duration,
    ) -> Result<DiscardUnsentChangesResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc().clone())
            .discard_unsent_changes(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }

    /// Calls `WorkspaceReplicaService/AnnounceUnsentChanges`.
    pub async fn workspace_announce_unsent(
        &self,
        req: &AnnounceUnsentChangesRequest,
        timeout: Duration,
    ) -> Result<AnnounceUnsentChangesResponse, LocalClientError> {
        WorkspaceReplicaServiceClient::new(self.rpc().clone())
            .announce_unsent_changes(req, deadline(timeout))
            .await
            .map_err(Into::into)
    }
}
