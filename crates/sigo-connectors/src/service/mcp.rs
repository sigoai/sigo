//! The review of a server that the owner added: checking it again, approving its tools, removing it.

use super::{
    ApproveMcpDriftRequest, ApproveMcpDriftResponse, ConnectionKind, ConnectorsServiceState,
    RefreshMcpServerRequest, RefreshMcpServerResponse, RemoveMcpServerRequest,
    RemoveMcpServerResponse, SecretString, StatusCode, Trailer, codes, connection_not_found,
    diff_mcp_manifest, hash_live_mcp_tools, internal_err, invalid_request, is_valid_id,
    reapprove_mcp_manifest,
};

impl ConnectorsServiceState {
    pub async fn refresh_mcp_server(
        &self,
        req: RefreshMcpServerRequest,
    ) -> Result<RefreshMcpServerResponse, Trailer> {
        if !is_valid_id(&req.connection_id) {
            return Err(invalid_request("Invalid connectionId."));
        }
        let connection = self.require_connection(&req.connection_id).await?;
        let Some(existing_manifest) = connection.mcp_manifest.clone() else {
            return Err(connection_not_found(&req.connection_id));
        };

        let (http, server_url) = (&self.http, &existing_manifest.server_url);
        let live_tools = self
            .signed_in(&connection, |token| async move {
                http.list_tools(server_url, token.as_ref().map(SecretString::expose_secret))
                    .await
            })
            .await
            .map_err(|error| error.into_trailer(&req.connection_id))?
            .tools;

        let now_ms = self.clock.now().0;
        let (next_manifest, diff) = diff_mcp_manifest(&existing_manifest, &live_tools, now_ms);
        let store = self.store.clone();
        let manifest_to_save = next_manifest.clone();
        let updated =
            tokio::task::spawn_blocking(move || store.save_mcp_manifest(manifest_to_save, now_ms))
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?
                .ok_or_else(|| connection_not_found(&req.connection_id))?;

        self.notify_changed();
        Ok(RefreshMcpServerResponse {
            connection: Some(updated),
            manifest: Some(next_manifest),
            diff: Some(diff),
        })
    }

    pub async fn approve_mcp_drift(
        &self,
        req: ApproveMcpDriftRequest,
    ) -> Result<ApproveMcpDriftResponse, Trailer> {
        if !is_valid_id(&req.connection_id) {
            return Err(invalid_request("Invalid connectionId."));
        }
        let connection = self.require_connection(&req.connection_id).await?;
        let Some(existing_manifest) = connection.mcp_manifest.clone() else {
            return Err(connection_not_found(&req.connection_id));
        };

        let (http, server_url) = (&self.http, &existing_manifest.server_url);
        let live_tools = self
            .signed_in(&connection, |token| async move {
                http.list_tools(server_url, token.as_ref().map(SecretString::expose_secret))
                    .await
            })
            .await
            .map_err(|error| error.into_trailer(&req.connection_id))?
            .tools;

        if hash_live_mcp_tools(&live_tools) != req.expected_manifest_hash {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::MANIFEST_CHANGED_DURING_REVIEW,
                "Remote MCP tool manifest changed again while under review.",
            ));
        }

        let now_ms = self.clock.now().0;
        let approved_by = req
            .approved_by
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "local-owner".to_owned());
        let reapproved =
            reapprove_mcp_manifest(&existing_manifest, &live_tools, &approved_by, now_ms);
        let store = self.store.clone();
        let manifest_to_save = reapproved.clone();
        let updated =
            tokio::task::spawn_blocking(move || store.save_mcp_manifest(manifest_to_save, now_ms))
                .await
                .map_err(internal_err)?
                .map_err(internal_err)?
                .ok_or_else(|| connection_not_found(&req.connection_id))?;

        self.notify_changed();
        Ok(ApproveMcpDriftResponse {
            connection: Some(updated),
            manifest: Some(reapproved),
        })
    }

    /// Deletes a server that the owner added, as `Disconnect` does.
    pub async fn remove_mcp_server(
        &self,
        req: RemoveMcpServerRequest,
    ) -> Result<RemoveMcpServerResponse, Trailer> {
        if !is_valid_id(&req.connection_id) {
            return Err(invalid_request("Invalid connectionId."));
        }
        let connection = self.require_connection(&req.connection_id).await?;
        if connection.kind != ConnectionKind::OwnerAdded.as_str() {
            return Err(connection_not_found(&req.connection_id));
        }
        self.end_connection(&connection).await?;
        Ok(RemoveMcpServerResponse {
            removed: true,
            connection_id: req.connection_id,
        })
    }
}
