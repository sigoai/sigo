//! Connection secret codec, transaction helpers, and row mappers for Connectors.

use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension, Row, params};
use sigo_store::{StoreError, row_id};
use sigo_types::id::{ConnectionId, ConnectorId, EnvironmentId, ExternalAccountId};
use sigo_types::secret::SecretString;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::mcp_manifest::{
    McpFrozenManifest, McpFrozenTool, McpLiveTool, NEVER_APPROVED, live_manifest_hash,
};
use crate::policy::GrantLevel;

use super::credentials::ConnectionSecretPayload;
use super::{
    ConnectorStoreError, SetGrantInput, SignInGrant, SignedInConnection, StoredConnection,
    StoredConnectionSecret, StoredGrant, StoredMcpFrozenTool,
};
use crate::vault::{ConnectorVault, EncryptedSecretEnvelope, build_aad};

pub(super) struct SecretRow {
    pub(super) id: ConnectionId,
    pub(super) environment_id: EnvironmentId,
    pub(super) connector_id: ConnectorId,
    pub(super) key_version: Option<i64>,
    pub(super) wrapped_dek: Option<String>,
    pub(super) dek_iv: Option<String>,
    pub(super) dek_tag: Option<String>,
    pub(super) secret_ciphertext: Option<String>,
    pub(super) secret_iv: Option<String>,
    pub(super) secret_tag: Option<String>,
}

/// What [`read_secret_columns`] reads.
pub(super) const SECRET_COLUMNS: &str = "id, environment_id, connector_id, key_version,
    wrapped_dek, dek_iv, dek_tag, secret_ciphertext, secret_iv, secret_tag";

pub(super) fn read_secret_columns(row: &Row<'_>) -> rusqlite::Result<SecretRow> {
    Ok(SecretRow {
        id: row_id(row, 0)?,
        environment_id: row_id(row, 1)?,
        connector_id: row_id(row, 2)?,
        key_version: row.get(3)?,
        wrapped_dek: row.get(4)?,
        dek_iv: row.get(5)?,
        dek_tag: row.get(6)?,
        secret_ciphertext: row.get(7)?,
        secret_iv: row.get(8)?,
        secret_tag: row.get(9)?,
    })
}

pub(super) fn decrypt_secret_row(
    vault: Option<&ConnectorVault>,
    row: &SecretRow,
) -> Result<Option<StoredConnectionSecret>, ConnectorStoreError> {
    let any_present = row.key_version.is_some()
        || row.wrapped_dek.is_some()
        || row.dek_iv.is_some()
        || row.dek_tag.is_some()
        || row.secret_ciphertext.is_some()
        || row.secret_iv.is_some()
        || row.secret_tag.is_some();
    if !any_present {
        return Ok(None);
    }
    let (
        Some(key_version),
        Some(wrapped_dek),
        Some(dek_iv),
        Some(dek_tag),
        Some(secret_ciphertext),
        Some(secret_iv),
        Some(secret_tag),
    ) = (
        row.key_version,
        row.wrapped_dek.clone(),
        row.dek_iv.clone(),
        row.dek_tag.clone(),
        row.secret_ciphertext.clone(),
        row.secret_iv.clone(),
        row.secret_tag.clone(),
    )
    else {
        return Err(ConnectorStoreError::CorruptedCredential);
    };

    let Some(vault) = vault else {
        return Err(ConnectorStoreError::CorruptedCredential);
    };
    let envelope = EncryptedSecretEnvelope {
        key_version,
        wrapped_dek,
        dek_iv,
        dek_tag,
        secret_ciphertext,
        secret_iv,
        secret_tag,
    };
    let aad = build_aad(&row.environment_id, &row.id, &row.connector_id);
    let plaintext = vault
        .decrypt(&envelope, &aad)
        .map_err(|_| ConnectorStoreError::CorruptedCredential)?;
    let parsed: StoredConnectionSecret = serde_json::from_str(plaintext.expose_secret())
        .map_err(|_| ConnectorStoreError::CorruptedCredential)?;
    Ok(Some(parsed))
}

pub(super) fn encrypt_secret(
    vault: &ConnectorVault,
    environment_id: &EnvironmentId,
    connection_id: &ConnectionId,
    connector_id: &ConnectorId,
    secret: &StoredConnectionSecret,
) -> Result<EncryptedSecretEnvelope, StoreError> {
    let payload = ConnectionSecretPayload {
        access_token: secret
            .access_token
            .as_ref()
            .map(SecretString::expose_secret),
        refresh_token: secret
            .refresh_token
            .as_ref()
            .map(SecretString::expose_secret),
        token_type: secret.token_type.as_deref(),
        expires_at: secret.expires_at,
        bearer_token: secret
            .bearer_token
            .as_ref()
            .map(SecretString::expose_secret),
        oauth: secret.oauth.as_ref(),
    };
    let serialized = serde_json::to_string(&payload)
        .map(Zeroizing::new)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    let aad = build_aad(environment_id, connection_id, connector_id);
    vault
        .encrypt(&serialized, &aad)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))
}

pub(super) fn save_connection_tx(
    conn: &Connection,
    vault: &ConnectorVault,
    environment_id: &EnvironmentId,
    input: &SignedInConnection,
) -> Result<StoredConnection, StoreError> {
    let id = match &input.reconnect {
        Some(id) => id.clone(),
        None => new_connection_id()?,
    };
    let secret = input
        .secret
        .as_ref()
        .map(|secret| encrypt_secret(vault, environment_id, &id, &input.connector_id, secret))
        .transpose()?;
    let account = input.account.as_ref();
    let scopes_json = serde_json::to_string(&input.scopes)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    conn.execute(
        "INSERT INTO conn_connections (
            id, environment_id, connector_id, kind, display_name,
            external_account_id, external_account_label, server_url, scopes_json, status,
            key_version, wrapped_dek, dek_iv, dek_tag, secret_ciphertext, secret_iv, secret_tag,
            authorized_at, created_at, updated_at
         ) VALUES (
            ?1, ?2, ?3, ?4, ?5, COALESCE(?6, ''), COALESCE(?7, ''), ?8, ?17, 'active',
            ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16, ?16
         )
         ON CONFLICT (id) DO UPDATE SET
            display_name = excluded.display_name,
            external_account_id = excluded.external_account_id,
            external_account_label = excluded.external_account_label,
            server_url = excluded.server_url,
            scopes_json = excluded.scopes_json,
            status = 'active',
            last_error = NULL,
            key_version = excluded.key_version,
            wrapped_dek = excluded.wrapped_dek,
            dek_iv = excluded.dek_iv,
            dek_tag = excluded.dek_tag,
            secret_ciphertext = excluded.secret_ciphertext,
            secret_iv = excluded.secret_iv,
            secret_tag = excluded.secret_tag,
            authorized_at = excluded.authorized_at,
            updated_at = excluded.updated_at",
        params![
            id.as_str(),
            environment_id.as_str(),
            input.connector_id.as_str(),
            input.kind.as_str(),
            input.display_name,
            account.map(|account| account.id.as_str()),
            account.map(|account| account.label.as_str()),
            input.server_url,
            secret.as_ref().map(|e| e.key_version),
            secret.as_ref().map(|e| e.wrapped_dek.as_str()),
            secret.as_ref().map(|e| e.dek_iv.as_str()),
            secret.as_ref().map(|e| e.dek_tag.as_str()),
            secret.as_ref().map(|e| e.secret_ciphertext.as_str()),
            secret.as_ref().map(|e| e.secret_iv.as_str()),
            secret.as_ref().map(|e| e.secret_tag.as_str()),
            input.now_ms,
            scopes_json,
        ],
    )?;
    require_connection(conn, environment_id, &id)
}

/// How many servers the owner added.
pub(super) fn count_added_servers(
    conn: &Connection,
    environment_id: &EnvironmentId,
) -> Result<u32, StoreError> {
    conn.query_row(
        "SELECT COUNT(*) FROM conn_connections
         WHERE environment_id = ?1 AND kind = 'owner_added'",
        params![environment_id.as_str()],
        |row| row.get(0),
    )
    .map_err(StoreError::from)
}

/// The connection of an address that the owner added.
pub(super) fn find_added_server(
    conn: &Connection,
    environment_id: &EnvironmentId,
    server_url: &str,
) -> Result<Option<ConnectionId>, StoreError> {
    conn.query_row(
        "SELECT id FROM conn_connections
         WHERE environment_id = ?1 AND server_url = ?2",
        params![environment_id.as_str(), server_url],
        |row| row_id(row, 0),
    )
    .optional()
    .map_err(StoreError::from)
}

/// A connection that this transaction just wrote.
pub(super) fn require_connection(
    conn: &Connection,
    environment_id: &EnvironmentId,
    connection_id: &ConnectionId,
) -> Result<StoredConnection, StoreError> {
    query_connection_by_id(conn, environment_id, connection_id)?
        .ok_or_else(|| StoreError::Io(std::io::Error::other("Connection missing after save")))
}

/// Does nothing for a connection that the owner disconnected meanwhile.
pub(super) fn save_tool_list_tx(
    conn: &Connection,
    connection_id: &ConnectionId,
    tools: &[McpLiveTool],
    now_ms: i64,
) -> Result<(), StoreError> {
    let tools_json =
        serde_json::to_string(tools).map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    conn.execute(
        "INSERT INTO conn_tool_lists (connection_id, tools_json, listed_at)
         SELECT id, ?2, ?3 FROM conn_connections WHERE id = ?1
         ON CONFLICT (connection_id) DO UPDATE SET
           tools_json = excluded.tools_json,
           listed_at = excluded.listed_at",
        params![connection_id.as_str(), tools_json, now_ms],
    )?;
    Ok(())
}

pub(super) fn grant_sign_in_tx(
    conn: &Connection,
    connection_id: &ConnectionId,
    grant: Option<SignInGrant>,
    now_ms: i64,
) -> Result<Option<StoredGrant>, StoreError> {
    let Some(grant) = grant else {
        return Ok(None);
    };
    let proposal: Option<String> = conn
        .query_row(
            "SELECT level FROM conn_proposal_grants WHERE bot_id = ?1 AND connector_id =
          (SELECT connector_key FROM conn_connections WHERE id = ?2)",
            params![grant.bot_id.as_str(), connection_id.as_str()],
            |row| row.get(0),
        )
        .optional()?;
    if proposal.as_deref() == Some("off") || (grant.from_proposal && proposal.is_none()) {
        return Ok(None);
    }
    let level = if let Some(level) = proposal.as_deref().and_then(GrantLevel::parse) {
        level
    } else if let Some(level) = grant.level {
        level
    } else {
        let kept: Option<String> = conn
            .query_row(
                "SELECT level FROM conn_grants
             WHERE bot_id = ?1 AND connection_id = ?2 AND level != 'off'",
                params![grant.bot_id.as_str(), connection_id.as_str()],
                |row| row.get(0),
            )
            .optional()?;
        kept.and_then(|level| GrantLevel::parse(&level))
            .unwrap_or(grant.default_level)
    };
    upsert_grant_tx(
        conn,
        SetGrantInput {
            bot_id: grant.bot_id,
            connection_id: connection_id.clone(),
            level,
            now_ms,
        },
    )
    .map(Some)
}

/// Writes one grant. Call it in a transaction: a level other than `off` first turns off the grant the
/// Bot has on another connection of the same connector.
pub(crate) fn upsert_grant_tx(
    conn: &Connection,
    input: SetGrantInput,
) -> Result<StoredGrant, StoreError> {
    conn.execute(
        "UPDATE conn_proposal_grants SET level = 'off' WHERE bot_id = ?1 AND connector_id =
          (SELECT connector_key FROM conn_connections WHERE id = ?2)",
        params![input.bot_id.as_str(), input.connection_id.as_str()],
    )?;
    if input.level != GrantLevel::Off {
        conn.execute(
            "UPDATE conn_grants SET level = 'off', updated_at = ?3
             WHERE bot_id = ?1 AND connection_id != ?2 AND level != 'off'
               AND connector_key = (SELECT connector_key FROM conn_connections WHERE id = ?2)",
            params![
                input.bot_id.as_str(),
                input.connection_id.as_str(),
                input.now_ms
            ],
        )?;
    }
    conn.execute(
        "INSERT INTO conn_grants (bot_id, connection_id, connector_key, level, updated_at)
         VALUES (?1, ?2, (SELECT connector_key FROM conn_connections WHERE id = ?2), ?3, ?4)
         ON CONFLICT (bot_id, connection_id) DO UPDATE SET
           level = excluded.level,
           updated_at = excluded.updated_at",
        params![
            input.bot_id.as_str(),
            input.connection_id.as_str(),
            input.level.as_str(),
            input.now_ms
        ],
    )?;
    Ok(StoredGrant {
        bot_id: input.bot_id,
        connection_id: input.connection_id,
        level: input.level.as_str().to_owned(),
        updated_at: input.now_ms,
    })
}

fn tools_json(manifest: &McpFrozenManifest) -> Result<String, StoreError> {
    let tools: Vec<StoredMcpFrozenTool> = manifest
        .tools
        .iter()
        .map(StoredMcpFrozenTool::from)
        .collect();
    serde_json::to_string(&tools).map_err(|e| StoreError::Io(std::io::Error::other(e)))
}

/// Writes the result of a check beside the review that it was made against. Returns `false` when the
/// stored review is another one by now.
pub(super) fn save_manifest_check_tx(
    conn: &Connection,
    checked: &McpFrozenManifest,
    now_ms: i64,
) -> Result<bool, StoreError> {
    let changed = conn.execute(
        "UPDATE conn_mcp_manifests
         SET tools_json = ?4, has_drift = ?5, last_checked_at = ?6, updated_at = ?7
         WHERE connection_id = ?1 AND manifest_hash = ?2 AND approved_at = ?3",
        params![
            checked.connection_id.as_str(),
            checked.manifest_hash,
            checked.approved_at,
            tools_json(checked)?,
            i32::from(checked.has_drift),
            checked.last_checked_at,
            now_ms,
        ],
    )?;
    Ok(changed > 0)
}

/// Does nothing for a connection that the owner disconnected meanwhile.
pub(super) fn save_mcp_manifest_tx(
    conn: &Connection,
    manifest: &McpFrozenManifest,
    now_ms: i64,
) -> Result<(), StoreError> {
    let tools_json = tools_json(manifest)?;
    conn.execute(
        "INSERT INTO conn_mcp_manifests (
            connection_id, server_url, server_name, manifest_hash, tools_json,
            has_drift, approved_at, approved_by, last_checked_at, updated_at
         ) SELECT id, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10 FROM conn_connections WHERE id = ?1
         ON CONFLICT (connection_id) DO UPDATE SET
            server_url = excluded.server_url,
            server_name = excluded.server_name,
            manifest_hash = excluded.manifest_hash,
            tools_json = excluded.tools_json,
            has_drift = excluded.has_drift,
            approved_at = excluded.approved_at,
            approved_by = excluded.approved_by,
            last_checked_at = excluded.last_checked_at,
            updated_at = excluded.updated_at",
        params![
            manifest.connection_id.as_str(),
            manifest.server_url,
            manifest.server_name,
            manifest.manifest_hash,
            tools_json,
            i32::from(manifest.has_drift),
            manifest.approved_at,
            manifest.approved_by,
            manifest.last_checked_at,
            now_ms,
        ],
    )?;
    Ok(())
}

pub(crate) fn query_connection_by_id(
    conn: &Connection,
    environment_id: &EnvironmentId,
    connection_id: &ConnectionId,
) -> Result<Option<StoredConnection>, StoreError> {
    let manifest = query_manifest_by_id(conn, connection_id)?;
    let mut manifests = HashMap::new();
    if let Some(m) = manifest {
        manifests.insert(m.connection_id.clone(), m);
    }
    conn.query_row(
        "SELECT id, environment_id, connector_id, kind, display_name,
                external_account_id, external_account_label, server_url,
                scopes_json, status, last_error, authorized_at, updated_at
         FROM conn_connections
         WHERE id = ?1 AND environment_id = ?2",
        params![connection_id.as_str(), environment_id.as_str()],
        |row| map_connection_row(row, &manifests),
    )
    .optional()
    .map_err(StoreError::from)
}

pub(super) fn query_manifest_by_id(
    conn: &Connection,
    connection_id: &ConnectionId,
) -> Result<Option<McpFrozenManifest>, StoreError> {
    conn.query_row(
        "SELECT connection_id, server_url, server_name, manifest_hash, tools_json,
                has_drift, approved_at, approved_by, last_checked_at
         FROM conn_mcp_manifests
         WHERE connection_id = ?1",
        params![connection_id.as_str()],
        map_manifest_row,
    )
    .optional()
    .map_err(StoreError::from)
}

pub(super) fn load_all_manifests(
    conn: &Connection,
) -> Result<HashMap<ConnectionId, McpFrozenManifest>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT connection_id, server_url, server_name, manifest_hash, tools_json,
                has_drift, approved_at, approved_by, last_checked_at
         FROM conn_mcp_manifests",
    )?;
    let rows = stmt.query_map([], map_manifest_row)?;
    let mut map = HashMap::new();
    for row in rows {
        let m = row?;
        map.insert(m.connection_id.clone(), m);
    }
    Ok(map)
}

pub(super) fn map_manifest_row(row: &Row<'_>) -> rusqlite::Result<McpFrozenManifest> {
    let tools_raw: String = row.get(4)?;
    let has_drift: i32 = row.get(5)?;
    let tools: Vec<McpFrozenTool> = serde_json::from_str::<Vec<StoredMcpFrozenTool>>(&tools_raw)
        .map(|items| items.into_iter().map(McpFrozenTool::from).collect())
        .unwrap_or_default();
    Ok(McpFrozenManifest {
        live_manifest_hash: live_manifest_hash(&tools),
        connection_id: row_id(row, 0)?,
        server_url: row.get(1)?,
        server_name: row.get(2)?,
        manifest_hash: row.get(3)?,
        has_drift: has_drift == 1,
        approved_at: row.get(6)?,
        approved_by: row.get(7)?,
        last_checked_at: row.get(8)?,
        tools,
    })
}

pub(super) fn map_connection_row(
    row: &Row<'_>,
    manifests: &HashMap<ConnectionId, McpFrozenManifest>,
) -> rusqlite::Result<StoredConnection> {
    let id: ConnectionId = row_id(row, 0)?;
    let scopes_raw: String = row.get(8)?;
    let scopes: Vec<String> = serde_json::from_str(&scopes_raw).unwrap_or_default();
    let mcp_manifest = manifests.get(&id).cloned();
    // Stored apart, so that a server whose sign-in expired still waits for its review after the owner
    // signs in again.
    let review = mcp_manifest.as_ref().and_then(|manifest| {
        if manifest.approved_at == NEVER_APPROVED {
            Some("unreviewed")
        } else {
            manifest.has_drift.then_some("changed")
        }
    });
    let status: String = row.get(9)?;
    Ok(StoredConnection {
        id,
        environment_id: row_id(row, 1)?,
        connector_id: row_id(row, 2)?,
        kind: row.get(3)?,
        display_name: row.get(4)?,
        external_account_id: row_account_id(row, 5)?,
        external_account_label: row.get(6)?,
        server_url: row.get(7)?,
        scopes,
        status: match review {
            Some(review) if status == "active" => review.to_owned(),
            _ => status,
        },
        last_error: row.get(10)?,
        authorized_at: row.get(11)?,
        updated_at: row.get(12)?,
        mcp_manifest,
    })
}

pub(super) fn map_grant_row(row: &Row<'_>) -> rusqlite::Result<StoredGrant> {
    Ok(StoredGrant {
        bot_id: row_id(row, 0)?,
        connection_id: row_id(row, 1)?,
        level: row.get(2)?,
        updated_at: row.get(3)?,
    })
}

/// The account of a connection, or `None` for the empty text that stands for an unknown one.
pub(crate) fn row_account_id(
    row: &Row<'_>,
    index: usize,
) -> rusqlite::Result<Option<ExternalAccountId>> {
    if row.get_ref(index)?.as_str()?.is_empty() {
        return Ok(None);
    }
    row_id(row, index).map(Some)
}

pub(crate) fn new_connection_id() -> Result<ConnectionId, StoreError> {
    Ok(format!("conn_{}", short_hex_12())
        .parse()
        .map_err(std::io::Error::other)?)
}

pub(super) fn short_hex_12() -> String {
    let mut buf = Uuid::encode_buffer();
    let hex = Uuid::new_v4().simple().encode_lower(&mut buf);
    hex[..12].to_owned()
}
