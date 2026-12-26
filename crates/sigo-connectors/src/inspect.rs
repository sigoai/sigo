//! Read-only Connector credential degradation inspection for daemon health surfaces.
use sigo_store::row_id;
use sigo_types::id::{ConnectionId, ConnectorId, EnvironmentId};

use std::path::Path;
use std::time::Duration;

use crate::vault::{ConnectorVault, EncryptedSecretEnvelope, build_aad};

/// A single Connector whose stored credential cannot be read and needs re-authorization.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectorDegradation {
    pub connection_id: ConnectionId,
    pub connector_id: ConnectorId,
    pub display_name: String,
    pub message: String,
    pub recovery_action: String,
}

struct HealthRow {
    id: ConnectionId,
    environment_id: EnvironmentId,
    connector_id: ConnectorId,
    display_name: String,
    status: String,
    last_error: Option<String>,
    key_version: Option<i64>,
    wrapped_dek: Option<String>,
    dek_iv: Option<String>,
    dek_tag: Option<String>,
    secret_ciphertext: Option<String>,
    secret_iv: Option<String>,
    secret_tag: Option<String>,
}

pub(crate) fn inspect_connector_degradations(state_dir: &Path) -> Vec<ConnectorDegradation> {
    let db_path = state_dir.join("bots.sqlite");
    if !db_path.exists() {
        return Vec::new();
    }
    let Ok(conn) =
        sigo_store::open_query_only_existing(&db_path, -1024, Duration::from_millis(500))
    else {
        return Vec::new();
    };
    inspect(state_dir, &db_path, &conn)
}

pub(crate) async fn inspect_connector_degradations_async(
    state_dir: &Path,
) -> Vec<ConnectorDegradation> {
    let state_dir = state_dir.to_owned();
    let db_path = state_dir.join("bots.sqlite");
    sigo_store::store::read_existing_async(
        db_path.clone(),
        Duration::from_millis(500),
        move |conn| Ok::<_, sigo_store::StoreError>(inspect(&state_dir, &db_path, conn)),
    )
    .await
    .ok()
    .flatten()
    .unwrap_or_default()
}

fn inspect(
    state_dir: &Path,
    db_path: &Path,
    conn: &rusqlite::Connection,
) -> Vec<ConnectorDegradation> {
    let has_table = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conn_connections'",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    // The query below is only valid for a schema that this build knows.
    if !has_table
        || sigo_store::verify_migration_ledger(db_path, conn, &crate::schema_plan()).is_err()
    {
        return Vec::new();
    }
    let Ok(mut stmt) = conn.prepare(
        "SELECT id, environment_id, connector_id, display_name, status, last_error,
                key_version, wrapped_dek, dek_iv, dek_tag,
                secret_ciphertext, secret_iv, secret_tag
         FROM conn_connections
         ORDER BY id ASC",
    ) else {
        return Vec::new();
    };
    let rows: Vec<HealthRow> = match stmt.query_map([], |row| {
        Ok(HealthRow {
            id: row_id(row, 0)?,
            environment_id: row_id(row, 1)?,
            connector_id: row_id(row, 2)?,
            display_name: row.get(3)?,
            status: row.get(4)?,
            last_error: row.get(5)?,
            key_version: row.get(6)?,
            wrapped_dek: row.get(7)?,
            dek_iv: row.get(8)?,
            dek_tag: row.get(9)?,
            secret_ciphertext: row.get(10)?,
            secret_iv: row.get(11)?,
            secret_tag: row.get(12)?,
        })
    }) {
        Ok(iter) => iter.filter_map(Result::ok).collect(),
        Err(_) => return Vec::new(),
    };

    let vault = ConnectorVault::open_existing(state_dir).ok().flatten();
    let mut degraded = Vec::new();
    for row in rows {
        if row.status == "disconnected" {
            continue;
        }
        let recovery_action = format!(
            "Reconnect {} in Connected services (sigo open)",
            row.display_name
        );
        if row.status == "reauth_required" {
            let detail = row
                .last_error
                .as_deref()
                .filter(|s| !s.is_empty())
                .unwrap_or("Stored credential requires re-authorization.");
            degraded.push(ConnectorDegradation {
                connection_id: row.id,
                connector_id: row.connector_id.clone(),
                display_name: row.display_name.clone(),
                message: format!(
                    "Connector '{}' ({}) needs re-authorization: {detail}",
                    row.display_name, row.connector_id
                ),
                recovery_action,
            });
            continue;
        }
        let any_secret = row.key_version.is_some()
            || row.wrapped_dek.is_some()
            || row.dek_iv.is_some()
            || row.dek_tag.is_some()
            || row.secret_ciphertext.is_some()
            || row.secret_iv.is_some()
            || row.secret_tag.is_some();
        if !any_secret {
            continue;
        }
        let readable = match (
            vault.as_ref(),
            row.key_version,
            row.wrapped_dek.as_deref(),
            row.dek_iv.as_deref(),
            row.dek_tag.as_deref(),
            row.secret_ciphertext.as_deref(),
            row.secret_iv.as_deref(),
            row.secret_tag.as_deref(),
        ) {
            (
                Some(vault),
                Some(key_version),
                Some(wrapped_dek),
                Some(dek_iv),
                Some(dek_tag),
                Some(secret_ciphertext),
                Some(secret_iv),
                Some(secret_tag),
            ) => {
                let envelope = EncryptedSecretEnvelope {
                    key_version,
                    wrapped_dek: wrapped_dek.to_owned(),
                    dek_iv: dek_iv.to_owned(),
                    dek_tag: dek_tag.to_owned(),
                    secret_ciphertext: secret_ciphertext.to_owned(),
                    secret_iv: secret_iv.to_owned(),
                    secret_tag: secret_tag.to_owned(),
                };
                let aad = build_aad(&row.environment_id, &row.id, &row.connector_id);
                vault.decrypt(&envelope, &aad).is_ok()
            }
            _ => false,
        };
        if !readable {
            degraded.push(ConnectorDegradation {
                connection_id: row.id,
                connector_id: row.connector_id.clone(),
                display_name: row.display_name.clone(),
                message: format!(
                    "Connector '{}' ({}) credential could not be decrypted and needs re-authorization.",
                    row.display_name, row.connector_id
                ),
                recovery_action,
            });
        }
    }
    degraded
}
