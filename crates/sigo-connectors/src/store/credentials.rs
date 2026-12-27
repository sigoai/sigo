//! The credential of a connection: what is stored encrypted, and the writes that replace or end it.

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sigo_store::{StoreError, row_id};
use sigo_types::id::{ConnectionId, ConnectorId};
use sigo_types::secret::SecretString;

use super::rows::{
    SECRET_COLUMNS, SecretRow, decrypt_secret_row, encrypt_secret, read_secret_columns,
};
use super::{ConnectorStore, ConnectorStoreError};
use crate::oauth::OAuthSession;

pub(crate) const UNREADABLE_CREDENTIAL: &str =
    "The stored credential could not be read. Reconnect to continue.";

/// Decrypted secret payload stored envelope-encrypted inside `conn_connections`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredConnectionSecret {
    #[serde(default)]
    pub access_token: Option<SecretString>,
    #[serde(default)]
    pub refresh_token: Option<SecretString>,
    #[serde(default)]
    pub token_type: Option<String>,
    #[serde(default)]
    pub expires_at: Option<i64>,
    #[serde(default)]
    pub bearer_token: Option<SecretString>,
    /// How to refresh and revoke the tokens. Absent for a token that the owner pasted.
    #[serde(default)]
    pub oauth: Option<OAuthSession>,
}

/// Which write a credential comes from. Every write encrypts under a new key, so the ciphertext
/// tells two of them apart, and a decision made about one is never applied to the next.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CredentialRevision(Option<String>);

/// The credential of a connection, as it is stored now. It is empty for a server without a sign-in.
#[derive(Debug, Clone)]
pub(crate) struct Credential {
    pub secret: StoredConnectionSecret,
    pub revision: CredentialRevision,
}

/// Borrowed plaintext payload of [`StoredConnectionSecret`], built only to be encrypted.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ConnectionSecretPayload<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub access_token: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_type: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bearer_token: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub oauth: Option<&'a OAuthSession>,
}

impl StoredConnectionSecret {
    /// The token to send to the server, whichever way the owner signed in.
    pub(crate) fn token(&self) -> Option<&SecretString> {
        self.access_token.as_ref().or(self.bearer_token.as_ref())
    }
}

impl ConnectorStore {
    /// Reads and decrypts the credential of `connection_id`: `None` when there is no such connection,
    /// `Err(CorruptedCredential)` when what is stored cannot be decrypted or parsed.
    pub(crate) async fn credential(
        &self,
        connection_id: &ConnectionId,
    ) -> Result<Option<Credential>, ConnectorStoreError> {
        let (env_id, conn_id) = (self.environment_id.clone(), connection_id.clone());
        let row = self
            .sqlite
            .read_async(move |conn| {
                conn.query_row(
                    &format!(
                        "SELECT {SECRET_COLUMNS} FROM conn_connections
                 WHERE id = ?1 AND environment_id = ?2"
                    ),
                    params![conn_id.as_str(), env_id.as_str()],
                    read_secret_columns,
                )
                .optional()
                .map_err(StoreError::from)
            })
            .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        Ok(Some(Credential {
            secret: decrypt_secret_row(self.vault.as_ref(), &row)?.unwrap_or_default(),
            revision: CredentialRevision(row.secret_ciphertext),
        }))
    }

    /// Replaces a credential, in one write, with what a refresh of `replaced` brought. Returns `None`
    /// and changes nothing when the owner disconnected or signed in again meanwhile.
    pub(crate) async fn replace_credential(
        &self,
        connection_id: &ConnectionId,
        replaced: &CredentialRevision,
        secret: StoredConnectionSecret,
        scopes: Option<Vec<String>>,
    ) -> Result<Option<Credential>, ConnectorStoreError> {
        let vault = self.resolve_vault()?;
        let env_id = self.environment_id.clone();
        let conn_id = connection_id.clone();
        let replaced = replaced.0.clone();
        let scopes_json = scopes
            .map(|scopes| serde_json::to_string(&scopes))
            .transpose()
            .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let connector_id: Option<ConnectorId> = tx
                    .query_row(
                        "SELECT connector_id FROM conn_connections
                         WHERE id = ?1 AND environment_id = ?2 AND secret_ciphertext IS ?3",
                        params![conn_id.as_str(), env_id.as_str(), replaced],
                        |row| row_id(row, 0),
                    )
                    .optional()?;
                let Some(connector_id) = connector_id else {
                    return Ok(None);
                };
                let sealed = encrypt_secret(&vault, &env_id, &conn_id, &connector_id, &secret)?;
                tx.execute(
                    "UPDATE conn_connections
                     SET key_version = ?2, wrapped_dek = ?3, dek_iv = ?4, dek_tag = ?5,
                         secret_ciphertext = ?6, secret_iv = ?7, secret_tag = ?8,
                         scopes_json = COALESCE(?9, scopes_json)
                     WHERE id = ?1",
                    params![
                        conn_id.as_str(),
                        sealed.key_version,
                        sealed.wrapped_dek,
                        sealed.dek_iv,
                        sealed.dek_tag,
                        sealed.secret_ciphertext,
                        sealed.secret_iv,
                        sealed.secret_tag,
                        scopes_json,
                    ],
                )?;
                tx.commit()?;
                Ok(Some(Credential {
                    secret,
                    revision: CredentialRevision(Some(sealed.secret_ciphertext)),
                }))
            })
            .await
            .map_err(ConnectorStoreError::from)
    }

    /// Records that the service no longer takes the credential `refused`. Returns `false` and changes
    /// nothing when the connection is gone or holds another credential by now.
    pub(crate) async fn end_sign_in(
        &self,
        connection_id: &ConnectionId,
        refused: &CredentialRevision,
        reason: &str,
        now_ms: i64,
    ) -> Result<bool, StoreError> {
        let env_id = self.environment_id.clone();
        let conn_id = connection_id.clone();
        let refused = refused.0.clone();
        let reason = reason.to_owned();
        self.sqlite
            .write_async(move |conn| {
                let changed = conn.execute(
                    "UPDATE conn_connections
                 SET status = 'reauth_required', last_error = ?1, updated_at = ?2
                 WHERE id = ?3 AND environment_id = ?4 AND secret_ciphertext IS ?5",
                    params![reason, now_ms, conn_id.as_str(), env_id.as_str(), refused],
                )?;
                Ok(changed > 0)
            })
            .await
    }

    /// Verifies every encrypted connection row on startup and quarantines ONLY those whose
    /// credential blob cannot be decrypted, leaving all healthy connections intact.
    pub(crate) async fn quarantine_unreadable_connections(
        &self,
        now_ms: i64,
    ) -> Result<usize, StoreError> {
        let env_id = self.environment_id.clone();
        let rows: Vec<SecretRow> = self
            .sqlite
            .read_async(move |conn| {
                let mut stmt = conn.prepare(&format!(
                    "SELECT {SECRET_COLUMNS} FROM conn_connections
                 WHERE environment_id = ?1
                   AND status != 'reauth_required'
                   AND (key_version IS NOT NULL OR wrapped_dek IS NOT NULL OR dek_iv IS NOT NULL
                        OR dek_tag IS NOT NULL OR secret_ciphertext IS NOT NULL
                        OR secret_iv IS NOT NULL OR secret_tag IS NOT NULL)"
                ))?;
                let mapped = stmt.query_map(params![env_id.as_str()], read_secret_columns)?;
                let mut out = Vec::new();
                for row in mapped {
                    out.push(row?);
                }
                Ok(out)
            })
            .await?;

        let mut quarantined = 0usize;
        for row in rows {
            if let Ok(Some(_)) = decrypt_secret_row(self.vault.as_ref(), &row) {
            } else {
                let unreadable = CredentialRevision(row.secret_ciphertext);
                let _ = self
                    .end_sign_in(&row.id, &unreadable, UNREADABLE_CREDENTIAL, now_ms)
                    .await;
                quarantined += 1;
            }
        }
        Ok(quarantined)
    }
}
