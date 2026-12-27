//! Map domain file operations to a connected Environment.

use super::{
    Arc, BoxFuture, ChannelError, EnvironmentClientError, FilesReadDiffResult, FilesReadFileResult,
    FilesReadPurpose, FilesRootInfo, FilesSearchStreamPort, FilesSessionId, FilesTarget,
    FilesTerminalResolveModeInfo, FilesTerminalSource, FilesTerminalTarget,
    FilesWatchChangesStreamPort, FilesWatchStreamPort, ListDirInfo, OpenRootForFileInfo,
    OperationId, ResolveTerminalPathInfo, SpaceId,
};
use sigo_environment_client::{ConnectedCoreHandle, CoreLocation, EnvironmentClient};

/// An open connection to the computer of one [`FilesTarget`].
pub struct FilesConnection {
    pub port: Arc<dyn ShellFilesPort>,
    /// Name of the Computer or Remote machine; empty when it is not known.
    pub computer_name: String,
    /// `true` only for files confirmed to be on this Mac.
    pub is_local: bool,
}

/// Consumer-owned port that reaches computers and runs the background work of `FilesProjection`.
pub trait FilesConnector: Send + Sync {
    /// Connects again when the connection was lost.
    fn connect<'a>(
        &'a self,
        target: &'a FilesTarget,
    ) -> BoxFuture<'a, Result<FilesConnection, ChannelError>>;

    fn spawn(&self, task: BoxFuture<'static, ()>);
}

/// Consumer-owned async port wrapping `FilesService` RPCs for `FilesProjection`.
pub trait ShellFilesPort: Send + Sync {
    fn open_root_for_space<'a>(
        &'a self,
        files_target: &'a FilesTarget,
        space_id: &'a SpaceId,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<FilesRootInfo, EnvironmentClientError>>;

    fn open_root_for_file<'a>(
        &'a self,
        files_target: &'a FilesTarget,
        path: &'a str,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<OpenRootForFileInfo, EnvironmentClientError>>;

    fn resolve_terminal_path<'a>(
        &'a self,
        source: &'a FilesTerminalSource,
        target: &'a FilesTerminalTarget,
        mode: FilesTerminalResolveModeInfo,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<ResolveTerminalPathInfo, EnvironmentClientError>>;

    fn list_dir<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<ListDirInfo, EnvironmentClientError>>;

    fn read_file<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        max_bytes: Option<u64>,
        purpose: FilesReadPurpose,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<FilesReadFileResult, EnvironmentClientError>>;

    fn read_diff<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<FilesReadDiffResult, EnvironmentClientError>>;

    fn watch_files<'a>(
        &'a self,
        root: &'a str,
        operation_id: &'a OperationId,
        session_id: &'a FilesSessionId,
    ) -> BoxFuture<'a, Result<Box<dyn FilesWatchStreamPort>, EnvironmentClientError>>;

    fn watch_changes<'a>(
        &'a self,
        root: &'a str,
        operation_id: &'a OperationId,
        session_id: &'a FilesSessionId,
    ) -> BoxFuture<'a, Result<Box<dyn FilesWatchChangesStreamPort>, EnvironmentClientError>>;

    fn search_files<'a>(
        &'a self,
        root: &'a str,
        query: &'a str,
        limit: Option<u32>,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<Box<dyn FilesSearchStreamPort>, EnvironmentClientError>>;

    fn set_open_files<'a>(
        &'a self,
        session_id: &'a FilesSessionId,
        root: &'a str,
        paths: &'a [String],
    ) -> BoxFuture<'a, Result<(), EnvironmentClientError>>;

    fn cancel_operation<'a>(
        &'a self,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>>;
}

impl ShellFilesPort for EnvironmentClient {
    fn open_root_for_space<'a>(
        &'a self,
        files_target: &'a FilesTarget,
        space_id: &'a SpaceId,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<FilesRootInfo, EnvironmentClientError>> {
        Box::pin(async move {
            self.files_open_root_for_space(files_target, space_id, operation_id)
                .await
        })
    }

    fn open_root_for_file<'a>(
        &'a self,
        files_target: &'a FilesTarget,
        path: &'a str,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<OpenRootForFileInfo, EnvironmentClientError>> {
        Box::pin(async move {
            self.files_open_root_for_file(files_target, path, operation_id)
                .await
        })
    }

    fn resolve_terminal_path<'a>(
        &'a self,
        source: &'a FilesTerminalSource,
        target: &'a FilesTerminalTarget,
        mode: FilesTerminalResolveModeInfo,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<ResolveTerminalPathInfo, EnvironmentClientError>> {
        Box::pin(async move {
            self.files_resolve_terminal_path(source, target, mode, operation_id)
                .await
        })
    }

    fn list_dir<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<ListDirInfo, EnvironmentClientError>> {
        Box::pin(async move { self.files_list_dir(root, path, operation_id).await })
    }

    fn read_file<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        max_bytes: Option<u64>,
        purpose: FilesReadPurpose,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<FilesReadFileResult, EnvironmentClientError>> {
        Box::pin(async move {
            self.files_read_file(root, path, max_bytes, purpose, operation_id)
                .await
        })
    }

    fn read_diff<'a>(
        &'a self,
        root: &'a str,
        path: &'a str,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<FilesReadDiffResult, EnvironmentClientError>> {
        Box::pin(async move { self.files_read_diff(root, path, operation_id).await })
    }

    fn watch_files<'a>(
        &'a self,
        root: &'a str,
        operation_id: &'a OperationId,
        session_id: &'a FilesSessionId,
    ) -> BoxFuture<'a, Result<Box<dyn FilesWatchStreamPort>, EnvironmentClientError>> {
        Box::pin(async move { self.files_watch(root, operation_id, session_id).await })
    }

    fn watch_changes<'a>(
        &'a self,
        root: &'a str,
        operation_id: &'a OperationId,
        session_id: &'a FilesSessionId,
    ) -> BoxFuture<'a, Result<Box<dyn FilesWatchChangesStreamPort>, EnvironmentClientError>> {
        Box::pin(async move {
            self.files_watch_changes(root, operation_id, session_id)
                .await
        })
    }

    fn search_files<'a>(
        &'a self,
        root: &'a str,
        query: &'a str,
        limit: Option<u32>,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<Box<dyn FilesSearchStreamPort>, EnvironmentClientError>> {
        Box::pin(async move { self.files_search(root, query, limit, operation_id).await })
    }

    fn set_open_files<'a>(
        &'a self,
        session_id: &'a FilesSessionId,
        root: &'a str,
        paths: &'a [String],
    ) -> BoxFuture<'a, Result<(), EnvironmentClientError>> {
        Box::pin(async move { self.files_set_open_files(session_id, root, paths).await })
    }

    fn cancel_operation<'a>(
        &'a self,
        operation_id: &'a OperationId,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        Box::pin(async move { self.files_cancel_operation(operation_id).await })
    }
}

/// The matching core decides locality. Remote machines can share the local Environment.
pub fn connected(
    target: &FilesTarget,
    selected: Option<ConnectedCoreHandle>,
    client: EnvironmentClient,
    local_environment: bool,
    computer_name: String,
) -> FilesConnection {
    let core = selected.filter(|core| {
        &core.core_id == target.core_id() && &core.environment_id == target.environment_id()
    });
    let is_local = local_environment
        && core
            .as_ref()
            .is_some_and(|core| core.origin.is_local() && !core.location.is_machine());
    let name = match core.map(|core| core.location) {
        Some(CoreLocation::Machine { name }) => name,
        _ => computer_name,
    };
    FilesConnection {
        port: Arc::new(client),
        computer_name: name,
        is_local,
    }
}
