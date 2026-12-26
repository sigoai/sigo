//! Connector grant export/import helpers for Bot migration bundles.
use sigo_store::row_id;
use sigo_types::id::{BotId, ConnectionId, ConnectorId, EnvironmentId, ExternalAccountId};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sigo_store::StoreError;
use sigo_types::time::UnixMs;
use uuid::Uuid;

/// Serialized connector grant record inside a Bot migration bundle.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorMigrationGrant {
    pub connection_id: ConnectionId,
    pub connector_id: ConnectorId,
    pub kind: String,
    pub external_account_id: ExternalAccountId,
    pub external_account_label: String,
    pub level: String,
    pub own_write_auto: bool,
}

fn table_exists(conn: &Connection, table_name: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1",
        params![table_name],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

fn short_hex_12() -> String {
    let mut buf = Uuid::encode_buffer();
    let hex = Uuid::new_v4().simple().encode_lower(&mut buf);
    hex[..12].to_owned()
}

pub(crate) fn export_bot_grants(
    conn: &Connection,
    bot_id: &BotId,
) -> Result<Vec<ConnectorMigrationGrant>, StoreError> {
    if !table_exists(conn, "conn_grants") || !table_exists(conn, "conn_connections") {
        return Ok(Vec::new());
    }
    let mut stmt = conn.prepare(
        "SELECT g.connection_id, c.connector_id, c.kind, c.external_account_id,
                c.external_account_label, g.level, g.own_write_auto
         FROM conn_grants g
         INNER JOIN conn_connections c ON c.id = g.connection_id
         WHERE g.bot_id = ?1
         ORDER BY g.connection_id ASC",
    )?;
    let rows = stmt.query_map(params![bot_id.as_str()], |row| {
        Ok(ConnectorMigrationGrant {
            connection_id: row_id(row, 0)?,
            connector_id: row_id(row, 1)?,
            kind: row.get(2)?,
            external_account_id: row_id(row, 3)?,
            external_account_label: row.get(4)?,
            level: row.get(5)?,
            own_write_auto: row.get::<_, i64>(6)? != 0,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub(crate) fn import_bot_grants(
    conn: &Connection,
    env_id: &EnvironmentId,
    bot_id: &BotId,
    grants: &[ConnectorMigrationGrant],
    timestamp: UnixMs,
) -> Result<(), StoreError> {
    if grants.is_empty()
        || !table_exists(conn, "conn_grants")
        || !table_exists(conn, "conn_connections")
    {
        return Ok(());
    }
    let timestamp = timestamp.0;
    for record in grants {
        let existing: Option<(ConnectionId, String, String)> = conn
            .query_row(
                "SELECT id, kind, status FROM conn_connections
                 WHERE environment_id = ?1 AND connector_id = ?2 AND external_account_id = ?3
                 LIMIT 1",
                params![
                    env_id.as_str(),
                    record.connector_id.as_str(),
                    record.external_account_id.as_str()
                ],
                |r| Ok((row_id(r, 0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;

        if let Some((conn_id, kind, status)) = existing
            && kind == record.kind
            && status == "active"
        {
            conn.execute(
                "INSERT INTO conn_grants (bot_id, connection_id, level, own_write_auto, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT (bot_id, connection_id) DO UPDATE SET
                    level = excluded.level,
                    own_write_auto = excluded.own_write_auto,
                    updated_at = excluded.updated_at",
                params![
                    bot_id.as_str(),
                    conn_id.as_str(),
                    record.level,
                    i32::from(record.own_write_auto),
                    timestamp
                ],
            )?;
            continue;
        }

        // Never migrate tokens/credentials across environments: create/reuse a reauth_required
        // placeholder and bind level='off' until owner re-authorizes on this computer.
        let placeholder_id = if let Some(id) = conn
            .query_row(
                "SELECT id FROM conn_connections
                 WHERE environment_id = ?1 AND connector_id = ?2 AND external_account_id = ?3 AND kind = ?4
                 LIMIT 1",
                params![
                    env_id.as_str(),
                    record.connector_id.as_str(),
                    record.external_account_id.as_str(),
                    record.kind
                ],
                |r| row_id::<ConnectionId>(r, 0),
            )
            .optional()? { id } else {
            let id: ConnectionId = format!("conn_{}", short_hex_12()).parse().expect("generated connection ID");
            let api_base_url = if record.kind == "mcp" {
                record.external_account_id.as_str()
            } else {
                "https://api.invalid"
            };
            let mcp_url = (record.kind == "mcp").then_some(record.external_account_id.as_str());
            let display_name = if record.external_account_label.is_empty() {
                record.connector_id.to_string()
            } else {
                record.external_account_label.clone()
            };
            conn.execute(
                "INSERT INTO conn_connections (
                    id, environment_id, connector_id, kind, display_name,
                    external_account_id, external_account_label, api_base_url,
                    scopes_json, status, last_error, mcp_server_url,
                    authorized_at, created_at, updated_at
                 ) VALUES (
                    ?1, ?2, ?3, ?4, ?5,
                    ?6, ?7, ?8,
                    '[]', 'reauth_required',
                    'Re-authorize this service on this computer to resume access.',
                    ?9, NULL, ?10, ?10
                 )",
                params![
                    id.as_str(),
                    env_id.as_str(),
                    record.connector_id.as_str(),
                    record.kind,
                    display_name,
                    record.external_account_id.as_str(),
                    record.external_account_label,
                    api_base_url,
                    mcp_url,
                    timestamp,
                ],
            )?;
            id
        };

        conn.execute(
            "INSERT INTO conn_grants (bot_id, connection_id, level, own_write_auto, updated_at)
             VALUES (?1, ?2, 'off', ?3, ?4)
             ON CONFLICT (bot_id, connection_id) DO UPDATE SET
                level = excluded.level,
                own_write_auto = excluded.own_write_auto,
                updated_at = excluded.updated_at",
            params![
                bot_id.as_str(),
                placeholder_id.as_str(),
                i32::from(record.own_write_auto),
                timestamp
            ],
        )?;
    }
    Ok(())
}
