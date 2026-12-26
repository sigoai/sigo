//! Connection secret codec, transaction helpers, and row mappers for Connectors.
use sigo_store::row_id;
use sigo_types::id::{ConnectionId, ConnectorId, EnvironmentId};

use std::collections::HashMap;

use crate::mcp_manifest::{McpFrozenManifest, McpFrozenTool};
use rusqlite::{Connection, OptionalExtension, Row, params};
use sigo_store::StoreError;
use sigo_types::secret::SecretString;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::mcp_manifest::live_manifest_hash;

use super::{
    ConnectionSecretPayload, ConnectorStoreError, ConnectorVault, EncryptedSecretEnvelope,
    SetGrantInput, StoredConnection, StoredConnectionSecret, StoredGrant, StoredMcpFrozenTool,
    UpsertConnectionInput, build_aad,
};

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

pub(super) fn encrypt_secret_opt(
    vault: &ConnectorVault,
    environment_id: &EnvironmentId,
    connection_id: &ConnectionId,
    connector_id: &ConnectorId,
    secret: Option<&StoredConnectionSecret>,
) -> Result<Option<EncryptedSecretEnvelope>, StoreError> {
    let Some(secret) = secret else {
        return Ok(None);
    };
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
    };
    let serialized = serde_json::to_string(&payload)
        .map(Zeroizing::new)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    let aad = build_aad(environment_id, connection_id, connector_id);
    let envelope = vault
        .encrypt(&serialized, &aad)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    Ok(Some(envelope))
}

pub(super) fn upsert_connection_tx(
    conn: &Connection,
    vault: &ConnectorVault,
    environment_id: &EnvironmentId,
    input: &UpsertConnectionInput,
) -> Result<(StoredConnection, bool), StoreError> {
    let existing: Option<(ConnectionId, Option<String>, Option<i64>)> = conn
        .query_row(
            "SELECT id, mcp_server_url, authorized_at
             FROM conn_connections
             WHERE environment_id = ?1 AND connector_id = ?2 AND external_account_id = ?3",
            params![
                environment_id.as_str(),
                input.connector_id.as_str(),
                input.external_account_id.as_str()
            ],
            |r| Ok((row_id(r, 0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;

    let scopes_json = serde_json::to_string(&input.scopes)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;

    if let Some((existing_id, existing_mcp_url, existing_auth_at)) = existing {
        let env_blob = encrypt_secret_opt(
            vault,
            environment_id,
            &existing_id,
            &input.connector_id,
            input.secret.as_ref(),
        )?;
        let authorized_at = if input.status == "active" {
            Some(input.now_ms)
        } else {
            existing_auth_at
        };
        let mcp_url = input.mcp_server_url.clone().or(existing_mcp_url);
        conn.execute(
            "UPDATE conn_connections
             SET display_name = ?1,
                 external_account_label = ?2,
                 api_base_url = ?3,
                 scopes_json = ?4,
                 status = ?5,
                 last_error = ?6,
                 mcp_server_url = ?7,
                 key_version = COALESCE(?8, key_version),
                 wrapped_dek = COALESCE(?9, wrapped_dek),
                 dek_iv = COALESCE(?10, dek_iv),
                 dek_tag = COALESCE(?11, dek_tag),
                 secret_ciphertext = COALESCE(?12, secret_ciphertext),
                 secret_iv = COALESCE(?13, secret_iv),
                 secret_tag = COALESCE(?14, secret_tag),
                 authorized_at = ?15,
                 updated_at = ?16
             WHERE id = ?17",
            params![
                input.display_name,
                input.external_account_label,
                input.api_base_url,
                scopes_json,
                input.status,
                input.last_error,
                mcp_url,
                env_blob.as_ref().map(|e| e.key_version),
                env_blob.as_ref().map(|e| e.wrapped_dek.as_str()),
                env_blob.as_ref().map(|e| e.dek_iv.as_str()),
                env_blob.as_ref().map(|e| e.dek_tag.as_str()),
                env_blob.as_ref().map(|e| e.secret_ciphertext.as_str()),
                env_blob.as_ref().map(|e| e.secret_iv.as_str()),
                env_blob.as_ref().map(|e| e.secret_tag.as_str()),
                authorized_at,
                input.now_ms,
                existing_id.as_str(),
            ],
        )?;
        let updated =
            query_connection_by_id(conn, environment_id, &existing_id)?.ok_or_else(|| {
                StoreError::Io(std::io::Error::other("Connection missing after update"))
            })?;
        return Ok((updated, true));
    }

    let id: ConnectionId = format!("conn_{}", short_hex_12())
        .parse()
        .map_err(std::io::Error::other)?;
    let env_blob = encrypt_secret_opt(
        vault,
        environment_id,
        &id,
        &input.connector_id,
        input.secret.as_ref(),
    )?;
    let authorized_at = (input.status == "active").then_some(input.now_ms);
    conn.execute(
        "INSERT INTO conn_connections (
            id, environment_id, connector_id, kind, display_name,
            external_account_id, external_account_label, api_base_url, scopes_json,
            status, last_error, mcp_server_url,
            key_version, wrapped_dek, dek_iv, dek_tag, secret_ciphertext, secret_iv, secret_tag,
            authorized_at, created_at, updated_at
         ) VALUES (
            ?1, ?2, ?3, ?4, ?5,
            ?6, ?7, ?8, ?9,
            ?10, ?11, ?12,
            ?13, ?14, ?15, ?16, ?17, ?18, ?19,
            ?20, ?21, ?22
         )",
        params![
            id.as_str(),
            environment_id.as_str(),
            input.connector_id.as_str(),
            input.kind,
            input.display_name,
            input.external_account_id.as_str(),
            input.external_account_label,
            input.api_base_url,
            scopes_json,
            input.status,
            input.last_error,
            input.mcp_server_url,
            env_blob.as_ref().map(|e| e.key_version),
            env_blob.as_ref().map(|e| e.wrapped_dek.as_str()),
            env_blob.as_ref().map(|e| e.dek_iv.as_str()),
            env_blob.as_ref().map(|e| e.dek_tag.as_str()),
            env_blob.as_ref().map(|e| e.secret_ciphertext.as_str()),
            env_blob.as_ref().map(|e| e.secret_iv.as_str()),
            env_blob.as_ref().map(|e| e.secret_tag.as_str()),
            authorized_at,
            input.now_ms,
            input.now_ms,
        ],
    )?;
    let created = query_connection_by_id(conn, environment_id, &id)?
        .ok_or_else(|| StoreError::Io(std::io::Error::other("Connection missing after insert")))?;
    Ok((created, false))
}

pub(super) fn upsert_grant_tx(conn: &Connection, input: &SetGrantInput) -> Result<(), StoreError> {
    conn.execute(
        "INSERT INTO conn_grants (bot_id, connection_id, level, own_write_auto, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (bot_id, connection_id) DO UPDATE SET
           level = excluded.level,
           own_write_auto = excluded.own_write_auto,
           updated_at = excluded.updated_at",
        params![
            input.bot_id.as_str(),
            input.connection_id.as_str(),
            input.level,
            i32::from(input.own_write_auto),
            input.now_ms,
        ],
    )?;
    Ok(())
}

pub(super) fn save_mcp_manifest_tx(
    conn: &Connection,
    manifest: &McpFrozenManifest,
    now_ms: i64,
) -> Result<(), StoreError> {
    let stored_tools: Vec<StoredMcpFrozenTool> = manifest
        .tools
        .iter()
        .map(StoredMcpFrozenTool::from)
        .collect();
    let tools_json = serde_json::to_string(&stored_tools)
        .map_err(|e| StoreError::Io(std::io::Error::other(e)))?;
    conn.execute(
        "INSERT INTO conn_mcp_manifests (
            connection_id, server_url, server_name, manifest_hash, tools_json,
            has_drift, approved_at, approved_by, last_checked_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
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

pub(super) fn query_connection_by_id(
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
                external_account_id, external_account_label, api_base_url,
                scopes_json, status, last_error, mcp_server_url,
                authorized_at, updated_at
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
    let authorized_at: Option<i64> = row.get(12)?;
    let mcp_manifest = manifests.get(&id).cloned();
    Ok(StoredConnection {
        id,
        environment_id: row_id(row, 1)?,
        connector_id: row_id(row, 2)?,
        kind: row.get(3)?,
        display_name: row.get(4)?,
        external_account_id: row_id(row, 5)?,
        external_account_label: row.get(6)?,
        api_base_url: row.get(7)?,
        scopes,
        status: row.get(9)?,
        last_error: row.get(10)?,
        mcp_server_url: row.get(11)?,
        has_authorized_at: authorized_at.is_some(),
        authorized_at: authorized_at.unwrap_or(0),
        updated_at: row.get(13)?,
        mcp_manifest,
    })
}

pub(super) fn map_grant_row(row: &Row<'_>) -> rusqlite::Result<StoredGrant> {
    let own_write_auto: i32 = row.get(3)?;
    Ok(StoredGrant {
        bot_id: row_id(row, 0)?,
        connection_id: row_id(row, 1)?,
        level: row.get(2)?,
        own_write_auto: own_write_auto == 1,
        updated_at: row.get(4)?,
    })
}

pub(super) fn short_hex_12() -> String {
    let mut buf = Uuid::encode_buffer();
    let hex = Uuid::new_v4().simple().encode_lower(&mut buf);
    hex[..12].to_owned()
}
