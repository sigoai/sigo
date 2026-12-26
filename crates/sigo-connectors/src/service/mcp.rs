//! The review of a server that the owner added: checking it again, approving its tools, removing it.

use super::{
    ApproveMcpDriftRequest, ApproveMcpDriftResponse, ConnectionKind, ConnectorHttpError,
    ConnectorStoreError, ConnectorsServiceState, RefreshMcpServerRequest, RefreshMcpServerResponse,
    RemoveMcpServerRequest, RemoveMcpServerResponse, StatusCode, StoredConnectionSecret, Trailer,
    UNREADABLE_CREDENTIAL, auth_failed, codes, connection_not_found, diff_mcp_manifest,
    hash_live_mcp_tools, internal_err, invalid_request, is_valid_id, map_http_err,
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
        let store = self.store.clone();
        let conn_id = req.connection_id.clone();
        let clock_now = self.clock.now().0;
        let (connection, secret) = tokio::task::spawn_blocking(move || {
            let conn = store.get_connection(&conn_id)?;
            let sec = match store.get_decrypted_secret(&conn_id) {
                Ok(s) => Ok(s),
                Err(ConnectorStoreError::CorruptedCredential) => {
                    let _ = store.mark_reauth_required(&conn_id, UNREADABLE_CREDENTIAL, clock_now);
                    Err(ConnectorStoreError::CorruptedCredential)
                }
                Err(other) => Err(other),
            };
            Ok::<_, sigo_store::StoreError>((conn, sec))
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        let Some(connection) = connection else {
            return Err(connection_not_found(&req.connection_id));
        };
        let Some(existing_manifest) = connection.mcp_manifest.clone() else {
            return Err(connection_not_found(&req.connection_id));
        };
        let secret = match secret {
            Ok(s) => s,
            Err(ConnectorStoreError::CorruptedCredential) => {
                return Err(auth_failed(UNREADABLE_CREDENTIAL));
            }
            Err(err) => return Err(internal_err(err)),
        };

        let live_res = self
            .http
            .list_tools(
                &existing_manifest.server_url,
                secret.as_ref().and_then(StoredConnectionSecret::token),
            )
            .await;

        let live_tools = match live_res {
            Ok(listing) => listing.tools,
            Err(ConnectorHttpError::AuthFailed { message, .. }) => {
                self.mark_reauth_required(&req.connection_id, &message)
                    .await;
                return Err(auth_failed(message));
            }
            Err(err) => return Err(map_http_err(err)),
        };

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
        let store = self.store.clone();
        let conn_id = req.connection_id.clone();
        let clock_now = self.clock.now().0;
        let (connection, secret) = tokio::task::spawn_blocking(move || {
            let conn = store.get_connection(&conn_id)?;
            let sec = match store.get_decrypted_secret(&conn_id) {
                Ok(s) => Ok(s),
                Err(ConnectorStoreError::CorruptedCredential) => {
                    let _ = store.mark_reauth_required(&conn_id, UNREADABLE_CREDENTIAL, clock_now);
                    Err(ConnectorStoreError::CorruptedCredential)
                }
                Err(other) => Err(other),
            };
            Ok::<_, sigo_store::StoreError>((conn, sec))
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;

        let Some(connection) = connection else {
            return Err(connection_not_found(&req.connection_id));
        };
        let Some(existing_manifest) = connection.mcp_manifest.clone() else {
            return Err(connection_not_found(&req.connection_id));
        };
        let secret = match secret {
            Ok(s) => s,
            Err(ConnectorStoreError::CorruptedCredential) => {
                return Err(auth_failed(UNREADABLE_CREDENTIAL));
            }
            Err(err) => return Err(internal_err(err)),
        };

        let live_tools = self
            .http
            .list_tools(
                &existing_manifest.server_url,
                secret.as_ref().and_then(StoredConnectionSecret::token),
            )
            .await
            .map_err(map_http_err)?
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

    pub fn remove_mcp_server(
        &self,
        req: RemoveMcpServerRequest,
    ) -> Result<RemoveMcpServerResponse, Trailer> {
        if !is_valid_id(&req.connection_id) {
            return Err(invalid_request("Invalid connectionId."));
        }
        let existing = self
            .store
            .get_connection(&req.connection_id)
            .map_err(internal_err)?;
        let Some(existing) = existing else {
            return Err(connection_not_found(&req.connection_id));
        };
        if existing.kind != ConnectionKind::OwnerAdded.as_str() {
            return Err(connection_not_found(&req.connection_id));
        }
        let deleted = self
            .store
            .delete_connection(&req.connection_id)
            .map_err(internal_err)?;
        if !deleted {
            return Err(connection_not_found(&req.connection_id));
        }
        self.notify_changed();
        Ok(RemoveMcpServerResponse {
            removed: true,
            connection_id: req.connection_id,
        })
    }
}
