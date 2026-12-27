//! Schema-aware row reads for legacy and current Environment stores.

use rusqlite::{Connection, params};
use sigo_types::secret::SecretBytes;

use super::{AccountLinkRecord, EnvironmentStoreError};

pub(super) fn table_exists(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1",
        params![table],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

fn has_column(conn: &Connection, table: &str, column: &str) -> bool {
    let pragma = format!("PRAGMA table_info({table})");
    if let Ok(mut stmt) = conn.prepare(&pragma)
        && let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(1))
    {
        for col in rows.flatten() {
            if col == column {
                return true;
            }
        }
    }
    false
}

pub(super) fn ensure_account_name_column(conn: &Connection) -> Result<(), EnvironmentStoreError> {
    if table_exists(conn, "account_link") && !has_column(conn, "account_link", "account_name") {
        conn.execute_batch("ALTER TABLE account_link ADD COLUMN account_name TEXT;")?;
    }
    Ok(())
}

/// Columns of `account_link` for [`AccountLinkRecord::from_row`]. A read-only open does not migrate,
/// so a database from an older version can lack the later columns.
pub(super) fn account_link_columns(conn: &Connection) -> String {
    let optional = |column, missing| {
        if has_column(conn, "account_link", column) {
            column
        } else {
            missing
        }
    };
    format!(
        "service, account_id, linked_at, unlinked_at, {}, {}",
        optional("account_name", "NULL"),
        optional("superseded", "0")
    )
}

pub(super) fn read_account_link_from_conn(
    conn: &Connection,
) -> Result<Option<AccountLinkRecord>, EnvironmentStoreError> {
    if !table_exists(conn, "account_link") {
        return Ok(None);
    }
    let sql = format!(
        "SELECT {} FROM account_link WHERE singleton = 1",
        account_link_columns(conn)
    );
    match conn.query_row(&sql, [], AccountLinkRecord::from_row) {
        Ok(row) => Ok(Some(row)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(err) => Err(EnvironmentStoreError::from(err)),
    }
}

pub(super) fn read_top_two_channel_keys(
    conn: &Connection,
    pin: &str,
    now: i64,
) -> Result<Vec<(i64, SecretBytes, String)>, EnvironmentStoreError> {
    let mut stmt = conn.prepare(
        "SELECT not_after, secret, certificate FROM relay_channel_keys
         WHERE identity_pin = ?1 AND not_after > ?2
         ORDER BY not_after DESC LIMIT 2",
    )?;
    let rows = stmt.query_map(params![pin, now], |row| {
        Ok((row.get(0)?, SecretBytes::new(row.get(1)?), row.get(2)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}
