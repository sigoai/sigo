//! `OpenCode` keeps its sessions in one `SQLite` database, and changes a record while the step it is about goes on.
//!
//! Sigo opens it read-only and reads the tables of sessions. The tables with accounts and credentials are never read.

use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, OptionalExtension as _, Row, params};
use serde_json::Value;
use sigo_types::id::CliSessionId;

use super::transcript::entries;
use crate::log::{Page, Table};

/// The database is in WAL mode, where a reader waits only while the last writer cleans up.
const WAITS: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Session {
    pub id: String,
    /// The session whose agent started this one.
    pub parent: Option<String>,
    pub title: Option<String>,
    pub directory: String,
}

/// One message with its parts, which older rows keep in the message itself.
#[derive(Debug, Clone, Default)]
pub(super) struct Record {
    pub id: String,
    pub kind: String,
    pub at: i64,
    pub data: Value,
    pub parts: Vec<Value>,
}

/// Read-only, unlike `sigo_store::open_query_only_existing`: closing that one may move `OpenCode`'s log into its file.
fn open(path: &Path) -> rusqlite::Result<Connection> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let database = Connection::open_with_flags(path, flags)?;
    database.busy_timeout(WAITS)?;
    Ok(database)
}

/// Whether the database has another form than the one Sigo knows.
pub(super) fn is_unknown_form(error: &rusqlite::Error) -> bool {
    // No such table, no such column.
    matches!(error, rusqlite::Error::SqliteFailure(failure, _) if failure.extended_code.get() == rusqlite::ffi::SQLITE_ERROR)
        || matches!(error, rusqlite::Error::SqlInputError { .. })
}

pub(super) fn sessions(path: &Path) -> rusqlite::Result<Vec<Session>> {
    let database = open(path)?;
    let mut query = database.prepare(
        "SELECT id, parent_id, title, directory FROM session_v2 WHERE time_archived IS NULL",
    )?;
    let session = |row: &Row<'_>| {
        Ok(Session {
            id: row.get(0)?,
            parent: row.get(1)?,
            title: row.get(2)?,
            directory: row.get(3)?,
        })
    };
    query.query_map([], session)?.collect()
}

fn json(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or_default()
}

fn parts(database: &Connection, message: &str) -> rusqlite::Result<Vec<(usize, Value)>> {
    let mut query = database
        .prepare_cached("SELECT data FROM session_part WHERE message_id = ?1 ORDER BY ordinal")?;
    let part = |row: &Row<'_>| row.get(0).map(|text: String| (text.len(), json(&text)));
    query.query_map([message], part)?.collect()
}

/// The calls of the newest answer that have not ended: they run, or wait for the person. With the session's folder.
pub(super) fn open_calls(
    path: &Path,
    session: &CliSessionId,
) -> rusqlite::Result<(String, Vec<Value>)> {
    let database = open(path)?;
    let directory = directory(&database, session)?;
    let newest: Option<String> = database
        .query_row(
            "SELECT id FROM session_message WHERE session_id = ?1 AND type = 'assistant' ORDER BY seq DESC LIMIT 1",
            [session.as_str()],
            |row| row.get(0),
        )
        .optional()?;
    let mut calls = match newest {
        Some(newest) => parts(&database, &newest)?,
        None => Vec::new(),
    };
    calls.retain(|(_, part)| part.pointer("/state/status") == Some(&Value::from("running")));
    Ok((directory, calls.into_iter().map(|(_, part)| part).collect()))
}

fn directory(database: &Connection, session: &CliSessionId) -> rusqlite::Result<String> {
    database.query_row(
        "SELECT directory FROM session_v2 WHERE id = ?1",
        [session.as_str()],
        |row| row.get(0),
    )
}

/// The records of one session.
pub(super) struct Records {
    path: PathBuf,
    session: CliSessionId,
    database: Option<Connection>,
    /// The window and the state of the database it was read for, and its first record.
    read: Option<(u64, i64)>,
    from: i64,
}

impl Records {
    pub(super) fn new(path: PathBuf, session: CliSessionId) -> Self {
        Self {
            path,
            session,
            database: None,
            read: None,
            from: 0,
        }
    }

    fn page(&mut self, window: u64) -> rusqlite::Result<Option<Page>> {
        let database = match &mut self.database {
            Some(database) => database,
            none => none.insert(open(&self.path)?),
        };
        // Another number after another program wrote.
        let state = database.query_row("PRAGMA data_version", [], |row| row.get(0))?;
        if self.read == Some((window, state)) {
            return Ok(None);
        }
        let database = database.transaction()?;
        if self.read.is_none_or(|(before, _)| before != window) {
            self.from = first_in(&database, &self.session, window)?;
        }
        // shortcut: all of the window again (2 MiB: 84 ms in a debug build), ask for `time_updated` when that is felt.
        let (mut records, more, mut bytes) = read(&database, &self.session, self.from)?;
        for record in &mut records {
            if record.kind != "assistant" {
                continue;
            }
            match record.data.get_mut("content").map(Value::take) {
                Some(Value::Array(inline)) if !inline.is_empty() => record.parts = inline,
                _ => {
                    for (size, part) in parts(&database, &record.id)? {
                        bytes += size;
                        record.parts.push(part);
                    }
                }
            }
        }
        let directory = directory(&database, &self.session)?;
        self.read = Some((window, state));
        Ok(Some(Page {
            entries: entries(&records, &directory),
            bytes: bytes.try_into().unwrap_or(u64::MAX),
            more,
        }))
    }
}

impl Table for Records {
    fn read(&mut self, window: u64) -> io::Result<Option<Page>> {
        self.page(window).map_err(io::Error::other)
    }
}

/// The first of the newest records that fill `window` bytes.
fn first_in(database: &Connection, session: &CliSessionId, window: u64) -> rusqlite::Result<i64> {
    let mut query = database.prepare(
        "SELECT seq, octet_length(data) + coalesce((SELECT sum(octet_length(part.data)) FROM session_part AS part \
         WHERE part.message_id = message.id), 0) \
         FROM session_message AS message WHERE session_id = ?1 ORDER BY seq DESC",
    )?;
    let mut rows = query.query([session.as_str()])?;
    let (mut from, mut filled) = (0, 0);
    while let Some(row) = rows.next()? {
        from = row.get(0)?;
        filled += row.get::<_, i64>(1)?;
        if u64::try_from(filled).is_ok_and(|filled| filled >= window) {
            return Ok(from);
        }
    }
    Ok(from)
}

/// The records from `from` on, whether there are older ones, and their size. After an undo the messages that it took
/// back stay in the database until the next one is sent.
fn read(
    database: &Connection,
    session: &CliSessionId,
    from: i64,
) -> rusqlite::Result<(Vec<Record>, bool, usize)> {
    let undone: Option<String> = database.query_row(
        "SELECT revert FROM session_v2 WHERE id = ?1",
        [session.as_str()],
        |row| row.get(0),
    )?;
    let undone = undone.map(|undone| json(&undone));
    let undone = undone
        .as_ref()
        .and_then(|undone| undone.get("messageID")?.as_str());
    let mut query = database.prepare(
        "SELECT id, type, time_created, data FROM session_message WHERE session_id = ?1 AND seq >= ?2 \
         AND seq < coalesce((SELECT seq FROM session_message WHERE id = ?3), 9223372036854775807) ORDER BY seq",
    )?;
    let mut size = 0;
    let record = |row: &Row<'_>| {
        let data: String = row.get(3)?;
        size += data.len();
        Ok(Record {
            id: row.get(0)?,
            kind: row.get(1)?,
            at: row.get(2)?,
            data: json(&data),
            parts: Vec::new(),
        })
    };
    let records = query
        .query_map(params![session.as_str(), from, undone], record)?
        .collect::<rusqlite::Result<_>>()?;
    let more = database.query_row(
        "SELECT EXISTS (SELECT 1 FROM session_message WHERE session_id = ?1 AND seq < ?2)",
        params![session.as_str(), from],
        |row| row.get(0),
    )?;
    Ok((records, more, size))
}
