//! Connector grant export/import helpers for Bot migration bundles.

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sigo_store::{StoreError, row_id};
use sigo_types::id::{BotId, ConnectionId, ConnectorId, EnvironmentId, ExternalAccountId};
use sigo_types::time::UnixMs;

use crate::policy::GrantLevel;
use crate::store::{SetGrantInput, new_connection_id, row_account_id, upsert_grant_tx};

/// Where a connection's server comes from. The aliases are the names in bundles written before
/// version 3.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionKind {
    #[serde(alias = "first_party")]
    Catalog,
    #[serde(alias = "mcp")]
    OwnerAdded,
}

impl ConnectionKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Catalog => "catalog",
            Self::OwnerAdded => "owner_added",
        }
    }

    /// The level a Bot moved from another computer gets. Bundles written before every tool of an
    /// added server asked each time can hold `read` for one, which would leave nothing to use.
    fn level(self, moved: GrantLevel) -> GrantLevel {
        match (self, moved) {
            (Self::OwnerAdded, GrantLevel::Read) => GrantLevel::Write,
            _ => moved,
        }
    }
}

/// Services of older bundles that are connectors no more (ADR-0110).
const RETIRED_CONNECTORS: &[&str] = &["slack"];

/// Serialized connector grant record inside a Bot migration bundle.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorMigrationGrant {
    pub connection_id: ConnectionId,
    pub connector_id: ConnectorId,
    pub kind: ConnectionKind,
    /// Written as an empty string while nobody knows whose account it is.
    #[serde(with = "account_or_empty")]
    pub external_account_id: Option<ExternalAccountId>,
    pub external_account_label: String,
    pub level: String,
}

mod account_or_empty {
    use serde::{Deserialize, Deserializer, Serializer, de::Error};
    use sigo_types::id::ExternalAccountId;

    #[expect(clippy::ref_option, reason = "the signature that serde calls")]
    pub(super) fn serialize<S: Serializer>(
        id: &Option<ExternalAccountId>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(id.as_ref().map_or("", ExternalAccountId::as_str))
    }

    pub(super) fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Option<ExternalAccountId>, D::Error> {
        let raw = String::deserialize(deserializer)?;
        if raw.is_empty() {
            return Ok(None);
        }
        raw.parse().map(Some).map_err(D::Error::custom)
    }
}

pub(crate) fn table_exists(conn: &Connection, table_name: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1",
        params![table_name],
        |_| Ok(true),
    )
    .unwrap_or(false)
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
                c.external_account_label, g.level
         FROM conn_grants g
         INNER JOIN conn_connections c ON c.id = g.connection_id
         WHERE g.bot_id = ?1
         ORDER BY g.connection_id ASC",
    )?;
    let rows = stmt.query_map(params![bot_id.as_str()], |row| {
        Ok(ConnectorMigrationGrant {
            connection_id: row_id(row, 0)?,
            connector_id: row_id(row, 1)?,
            kind: if row.get_ref(2)?.as_str()? == ConnectionKind::Catalog.as_str() {
                ConnectionKind::Catalog
            } else {
                ConnectionKind::OwnerAdded
            },
            external_account_id: row_account_id(row, 3)?,
            external_account_label: row.get(4)?,
            level: row.get(5)?,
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
        if RETIRED_CONNECTORS.contains(&record.connector_id.as_str()) {
            continue;
        }
        let level = GrantLevel::parse(&record.level).ok_or_else(|| {
            StoreError::Io(std::io::Error::other(
                "The bundle has an unknown grant level.",
            ))
        })?;
        // Two sign-ins whose account nobody knows are not known to be the same one.
        let account_id = record
            .external_account_id
            .as_ref()
            .map(ExternalAccountId::as_str);
        let existing: Option<ConnectionId> = conn
            .query_row(
                "SELECT id FROM conn_connections
                 WHERE environment_id = ?1 AND connector_id = ?2 AND kind = ?3
                   AND external_account_id = ?4 AND external_account_id != ''
                 ORDER BY status = 'active' DESC, updated_at DESC
                 LIMIT 1",
                params![
                    env_id.as_str(),
                    record.connector_id.as_str(),
                    record.kind.as_str(),
                    account_id
                ],
                |r| row_id(r, 0),
            )
            .optional()?;

        // Tokens never move between computers. A connection that has none here waits in
        // `Sign-in expired`, and what the Bot may do there waits with it.
        let connection_id = match existing {
            Some(id) => id,
            None => insert_placeholder(conn, env_id, record, timestamp)?,
        };
        upsert_grant_tx(
            conn,
            SetGrantInput {
                bot_id: bot_id.to_owned(),
                connection_id,
                level: record.kind.level(level),
                now_ms: timestamp,
            },
        )?;
    }
    Ok(())
}

fn insert_placeholder(
    conn: &Connection,
    env_id: &EnvironmentId,
    record: &ConnectorMigrationGrant,
    timestamp: i64,
) -> Result<ConnectionId, StoreError> {
    let id = new_connection_id()?;
    let account_id = record
        .external_account_id
        .as_ref()
        .map(ExternalAccountId::as_str)
        .unwrap_or_default();
    let display_name = if record.external_account_label.is_empty() {
        record.connector_id.as_str()
    } else {
        &record.external_account_label
    };
    // The account of a server that the owner added is its address.
    let server_url = (record.kind == ConnectionKind::OwnerAdded).then_some(account_id);
    conn.execute(
        "INSERT INTO conn_connections (
            id, environment_id, connector_id, kind, display_name,
            external_account_id, external_account_label, server_url,
            scopes_json, status, last_error, created_at, updated_at
         ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, '[]', 'reauth_required',
            'Re-authorize this service on this computer to resume access.', ?9, ?9
         )",
        params![
            id.as_str(),
            env_id.as_str(),
            record.connector_id.as_str(),
            record.kind.as_str(),
            display_name,
            account_id,
            record.external_account_label,
            server_url,
            timestamp,
        ],
    )?;
    Ok(id)
}
