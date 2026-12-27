//! The review of a server that the owner added: checking it again, and approving its tools.

use sigo_types::id::ConnectionId;

use super::{
    ConnectorsError, ConnectorsServiceState, McpFrozenManifest, McpLiveTool, McpManifestDiff,
    SecretString, StoredConnection, diff_mcp_manifest, hash_live_mcp_tools, reapprove_mcp_manifest,
};

pub(crate) struct ApproveMcpDrift {
    pub connection_id: ConnectionId,
    pub expected_manifest_hash: String,
    pub approved_by: Option<String>,
}

pub(crate) struct RefreshedMcpServer {
    pub connection: StoredConnection,
    pub manifest: McpFrozenManifest,
    pub diff: McpManifestDiff,
}

impl ConnectorsServiceState {
    /// The tools of an added server as they were reviewed, and as the server lists them now.
    async fn compare_tools(
        &self,
        connection_id: &ConnectionId,
    ) -> Result<(McpFrozenManifest, Vec<McpLiveTool>), ConnectorsError> {
        let connection = self.require_connection(connection_id).await?;
        let Some(reviewed) = connection.mcp_manifest.clone() else {
            return Err(ConnectorsError::ConnectionNotFound(connection_id.clone()));
        };
        let (http, server_url) = (&self.http, &reviewed.server_url);
        let listing = self
            .signed_in(&connection, |token| async move {
                http.list_tools(server_url, token.as_ref().map(SecretString::expose_secret))
                    .await
            })
            .await
            .map_err(|error| error.for_connection(connection_id))?;
        Ok((reviewed, listing.tools))
    }

    pub(crate) async fn refresh_mcp_server(
        &self,
        connection_id: ConnectionId,
    ) -> Result<RefreshedMcpServer, ConnectorsError> {
        loop {
            let (reviewed, live_tools) = self.compare_tools(&connection_id).await?;
            let now_ms = self.clock.now().0;
            let (manifest, diff) = diff_mcp_manifest(&reviewed, &live_tools, now_ms);
            let saved = self
                .store
                .save_manifest_check(manifest.clone(), now_ms)
                .await?;
            // Otherwise the owner reviewed it meanwhile, on another device, or disconnected it.
            if let Some(connection) = saved {
                self.notify_changed();
                return Ok(RefreshedMcpServer {
                    connection,
                    manifest,
                    diff,
                });
            }
        }
    }

    pub(crate) async fn approve_mcp_drift(
        &self,
        req: ApproveMcpDrift,
    ) -> Result<(StoredConnection, McpFrozenManifest), ConnectorsError> {
        let (reviewed, live_tools) = self.compare_tools(&req.connection_id).await?;
        if hash_live_mcp_tools(&live_tools) != req.expected_manifest_hash {
            return Err(ConnectorsError::ManifestChanged(
                "Remote MCP tool manifest changed again while under review.",
            ));
        }

        let now_ms = self.clock.now().0;
        let approved_by = req
            .approved_by
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "local-owner".to_owned());
        let manifest = reapprove_mcp_manifest(
            &req.connection_id,
            &reviewed,
            &live_tools,
            &approved_by,
            now_ms,
        );
        let connection = self
            .store
            .save_mcp_manifest(manifest.clone(), now_ms)
            .await?
            .ok_or_else(|| ConnectorsError::ConnectionNotFound(req.connection_id.clone()))?;

        self.notify_changed();
        Ok((connection, manifest))
    }
}
