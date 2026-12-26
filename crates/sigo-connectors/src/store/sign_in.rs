//! Sign-ins whose page is open, and Sigo's registrations with authorization servers. Both hold
//! secrets, so what matters of them is one encrypted column.

use rusqlite::{Connection, OptionalExtension, params};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use sigo_store::StoreError;

use super::{ConnectorStore, ConnectorStoreError};
use crate::oauth::{Authorization, DeviceAuthorization, OAuthClient, Registration};
use crate::policy::GrantLevel;
use crate::store::rows::short_hex_12;
use crate::vault::ConnectorVault;

/// What the owner asked for when starting a sign-in.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct SignInRequest {
    pub connector_id: String,
    pub bot_id: Option<String>,
    pub grant_level: Option<GrantLevel>,
    pub reconnect: Option<String>,
}

/// A server that is added by its address once the owner signed in.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct ServerToAdd {
    pub server_url: String,
    pub bot_id: Option<String>,
}

/// What a sign-in is for.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SignInTarget {
    Catalog(SignInRequest),
    Server(ServerToAdd),
}

/// A sign-in that waits for the browser to come back.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PendingSignIn {
    pub target: SignInTarget,
    pub authorization: Authorization,
    pub expires_at: i64,
}

/// A sign-in with a code. It keeps its answer until the code expires, for a client that lost it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PendingDeviceSignIn {
    pub request: SignInRequest,
    pub expires_at: i64,
    pub state: DeviceSignInState,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) enum DeviceSignInState {
    Waiting {
        authorization: DeviceAuthorization,
        /// The service must not be asked before.
        next_ask_at: i64,
    },
    Done {
        connection_id: String,
        /// When to look again whether the owner chose what Sigo may see. `None` once they did.
        next_look_at: Option<i64>,
    },
}

/// Sigo's registration with one authorization server for one callback address.
#[derive(Debug, Clone)]
pub(crate) struct SavedClient {
    pub id: String,
    pub client: OAuthClient,
}

impl ConnectorStore {
    fn sign_in_aad(&self, kind: &str, id: &str) -> String {
        format!("sigo:conn-{kind}:v1:{}:{id}", self.environment_id)
    }

    fn seal(&self, value: &impl Serialize, aad: &str) -> Result<String, ConnectorStoreError> {
        Ok(self.resolve_vault()?.seal(value, aad)?)
    }

    /// Something sealed that cannot be opened any more is as good as gone: the owner signs in again.
    fn unseal<T: DeserializeOwned>(&self, sealed: &str, aad: &str) -> Option<T> {
        self.vault
            .as_ref()
            .and_then(|vault: &ConnectorVault| vault.unseal(sealed, aad).ok())
    }

    /// The registration to use again. One that a sign-in still waits on is not: a service that forgot
    /// a client says so only on its own page, and then nobody comes back.
    pub(crate) fn oauth_client(
        &self,
        issuer: &str,
        redirect_uri: &str,
        now_ms: i64,
    ) -> Result<Option<SavedClient>, StoreError> {
        let row: Option<(String, String)> = self.sqlite.read(|conn| {
            conn.query_row(
                "SELECT id, sealed_client FROM conn_oauth_clients
                 WHERE environment_id = ?1 AND issuer = ?2 AND redirect_uri = ?3
                   AND (expires_at IS NULL OR expires_at > ?4)
                   AND id NOT IN (
                       SELECT registration_id FROM conn_oauth_states
                       WHERE registration_id IS NOT NULL
                   )",
                params![self.environment_id, issuer, redirect_uri, now_ms],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(StoreError::from)
        })?;
        Ok(row.and_then(|(id, sealed)| {
            let client = self.unseal(&sealed, &self.sign_in_aad("oauth-client", &id))?;
            Some(SavedClient { id, client })
        }))
    }

    pub(crate) fn save_oauth_client(
        &self,
        issuer: &str,
        redirect_uri: &str,
        registration: Registration,
        now_ms: i64,
    ) -> Result<SavedClient, ConnectorStoreError> {
        let id = format!("client_{}", short_hex_12());
        let sealed = self.seal(&registration.client, &self.sign_in_aad("oauth-client", &id))?;
        let env_id = self.environment_id.clone();
        let (row_id, issuer, redirect_uri) =
            (id.clone(), issuer.to_owned(), redirect_uri.to_owned());
        self.sqlite.write(move |conn| {
            conn.execute(
                "INSERT INTO conn_oauth_clients (
                    id, environment_id, issuer, redirect_uri, sealed_client, expires_at, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT (environment_id, issuer, redirect_uri) DO UPDATE SET
                    id = excluded.id,
                    sealed_client = excluded.sealed_client,
                    expires_at = excluded.expires_at,
                    created_at = excluded.created_at",
                params![
                    row_id,
                    env_id,
                    issuer,
                    redirect_uri,
                    sealed,
                    registration.expires_at,
                    now_ms
                ],
            )?;
            Ok(())
        })?;
        Ok(SavedClient {
            id,
            client: registration.client,
        })
    }

    /// Saves a sign-in under `state`. `registration` is the saved client it uses, if it uses one.
    pub(crate) fn save_pending_sign_in(
        &self,
        state: &str,
        pending: &PendingSignIn,
        registration: Option<String>,
        now_ms: i64,
    ) -> Result<(), ConnectorStoreError> {
        let sealed = self.seal(pending, &self.sign_in_aad("oauth-state", state))?;
        self.add_sign_in(state, sealed, registration, pending.expires_at, now_ms)
    }

    fn add_sign_in(
        &self,
        state: &str,
        sealed: String,
        registration: Option<String>,
        expires_at: i64,
        now_ms: i64,
    ) -> Result<(), ConnectorStoreError> {
        let env_id = self.environment_id.clone();
        let state = state.to_owned();
        self.sqlite
            .write(move |conn| {
                let tx = conn.transaction()?;
                forget_unanswered_tx(&tx, now_ms)?;
                tx.execute(
                    "INSERT INTO conn_oauth_states (
                        state, environment_id, registration_id, sealed_sign_in, expires_at, created_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![state, env_id, registration, sealed, expires_at, now_ms],
                )?;
                tx.commit()?;
                Ok(())
            })
            .map_err(ConnectorStoreError::from)
    }

    /// Takes the sign-in of `state`, which works once.
    pub(crate) fn take_pending_sign_in(
        &self,
        state: &str,
    ) -> Result<Option<PendingSignIn>, StoreError> {
        let env_id = self.environment_id.clone();
        let key = state.to_owned();
        let sealed: Option<String> = self.sqlite.write(move |conn| {
            conn.query_row(
                "DELETE FROM conn_oauth_states WHERE state = ?1 AND environment_id = ?2
                 RETURNING sealed_sign_in",
                params![key, env_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(StoreError::from)
        })?;
        Ok(sealed.and_then(|sealed| self.unseal(&sealed, &self.sign_in_aad("oauth-state", state))))
    }

    /// Saves a sign-in with a code in the table of the others, under its own kind of seal.
    pub(crate) fn add_device_sign_in(
        &self,
        id: &str,
        pending: &PendingDeviceSignIn,
        now_ms: i64,
    ) -> Result<(), ConnectorStoreError> {
        let sealed = self.seal(pending, &self.sign_in_aad("device-sign-in", id))?;
        self.add_sign_in(id, sealed, None, pending.expires_at, now_ms)
    }

    pub(crate) fn device_sign_in(
        &self,
        id: &str,
    ) -> Result<Option<PendingDeviceSignIn>, StoreError> {
        let sealed: Option<String> = self.sqlite.read(|conn| {
            conn.query_row(
                "SELECT sealed_sign_in FROM conn_oauth_states
                 WHERE state = ?1 AND environment_id = ?2",
                params![id, self.environment_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(StoreError::from)
        })?;
        Ok(sealed.and_then(|sealed| self.unseal(&sealed, &self.sign_in_aad("device-sign-in", id))))
    }

    pub(crate) fn save_device_sign_in(
        &self,
        id: &str,
        pending: &PendingDeviceSignIn,
    ) -> Result<(), ConnectorStoreError> {
        let sealed = self.seal(pending, &self.sign_in_aad("device-sign-in", id))?;
        let (id, env_id) = (id.to_owned(), self.environment_id.clone());
        self.sqlite
            .write(move |conn| {
                conn.execute(
                    "UPDATE conn_oauth_states SET sealed_sign_in = ?1
                     WHERE state = ?2 AND environment_id = ?3",
                    params![sealed, id, env_id],
                )?;
                Ok(())
            })
            .map_err(ConnectorStoreError::from)
    }

    pub(crate) fn end_device_sign_in(&self, id: &str) -> Result<(), StoreError> {
        let (id, env_id) = (id.to_owned(), self.environment_id.clone());
        self.sqlite.write(move |conn| {
            conn.execute(
                "DELETE FROM conn_oauth_states WHERE state = ?1 AND environment_id = ?2",
                params![id, env_id],
            )?;
            Ok(())
        })
    }

    /// Forgets a client that its authorization server does not know, so the next sign-in registers.
    pub(crate) fn forget_oauth_client(&self, issuer: &str) -> Result<(), StoreError> {
        let env_id = self.environment_id.clone();
        let issuer = issuer.to_owned();
        self.sqlite.write(move |conn| {
            conn.execute(
                "DELETE FROM conn_oauth_clients WHERE environment_id = ?1 AND issuer = ?2",
                params![env_id, issuer],
            )?;
            Ok(())
        })
    }
}

/// Drops the sign-ins nobody came back from, with the registrations that they used.
fn forget_unanswered_tx(conn: &Connection, now_ms: i64) -> Result<(), StoreError> {
    conn.execute(
        "DELETE FROM conn_oauth_clients WHERE id IN (
            SELECT registration_id FROM conn_oauth_states WHERE expires_at <= ?1
         )",
        params![now_ms],
    )?;
    conn.execute(
        "DELETE FROM conn_oauth_states WHERE expires_at <= ?1",
        params![now_ms],
    )?;
    Ok(())
}
