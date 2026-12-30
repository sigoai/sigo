//! The session files that Claude Code and Codex keep of the turns of a Bot (ADR-0124).
//!
//! They hold every picture and every file that a turn has read. Sigo remembers which sessions its
//! turns began, and deletes the files of exactly those when the owner removes what may be in them or
//! deletes the conversation. A session of the owner's own is never in this list.

use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use rusqlite::{Connection, params};
use sigo_store::{SqliteStore, StoreError, row_id};
use sigo_types::id::{AttachmentId, CliSessionId, ConversationId};
use sigo_types::sync::MutexExt;
use sigo_types::time::Clock;
use tokio::fs;

use crate::attachments::PicturesSeen;
use crate::turns::adapters::agent_display_name;

const CLAUDE_CODE: &str = "claude-agent-sdk";
const CODEX: &str = "codex-app-server";

/// Where the two CLIs keep their sessions. Nothing is looked for in a folder that is not known.
#[derive(Debug, Clone, Default)]
pub struct CliSessionFolders {
    /// A folder for each directory it was started in, and in it `<id>.jsonl`.
    pub claude_code: Option<PathBuf>,
    /// `<year>/<month>/<day>/rollout-<time>-<id>.jsonl`
    pub codex: Option<PathBuf>,
}

impl CliSessionFolders {
    /// Those of the user of this computer, as the CLIs find them with the environment that a turn
    /// gives them.
    pub fn of_user() -> Self {
        let home = std::env::var_os("HOME").filter(|home| !home.is_empty());
        Self {
            claude_code: crate::turns::adapters::claude::config_dir()
                .map(|dir| dir.join("projects")),
            codex: home.map(|home| Path::new(&home).join(".codex").join("sessions")),
        }
    }

    /// Deletes the files of the session `id`. Whether there was one, and all of them are gone.
    async fn delete(&self, adapter: &str, id: &CliSessionId) -> io::Result<bool> {
        // Both name a session with a UUID. Anything else could be a path or fit another file.
        let id = id.as_str();
        if id.len() != 36 || uuid::Uuid::try_parse(id).is_err() {
            return Ok(false);
        }
        let files = match (adapter, &self.claude_code, &self.codex) {
            (CLAUDE_CODE, Some(root), _) => {
                files_below(root, 1, |name| name == format!("{id}.jsonl")).await
            }
            (CODEX, _, Some(root)) => {
                let end = format!("-{id}.jsonl");
                files_below(root, 3, |name| {
                    name.starts_with("rollout-") && name.ends_with(&end)
                })
                .await
            }
            _ => Vec::new(),
        };
        for file in &files {
            fs::remove_file(file).await?;
        }
        Ok(!files.is_empty())
    }
}

/// The regular files exactly `depth` folders below `root` whose names fit. It follows no link, also
/// when `root` is one, and passes over what it may not read.
async fn files_below(root: &Path, depth: usize, fits: impl Fn(&str) -> bool) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut folders = vec![(root.to_owned(), depth)];
    while let Some((folder, depth)) = folders.pop() {
        let is_folder = fs::symlink_metadata(&folder).await;
        if !is_folder.is_ok_and(|folder| folder.is_dir()) {
            continue;
        }
        let Ok(mut entries) = fs::read_dir(&folder).await else {
            continue;
        };
        while let Ok(Some(entry)) = entries.next_entry().await {
            if depth > 0 {
                folders.push((entry.path(), depth - 1));
            } else if entry.file_type().await.is_ok_and(|kind| kind.is_file())
                && entry.file_name().to_str().is_some_and(&fits)
            {
                found.push(entry.path());
            }
        }
    }
    found
}

/// Which sessions the turns began.
pub(crate) struct CliSessions {
    sqlite: SqliteStore,
    folders: CliSessionFolders,
    clock: Arc<dyn Clock>,
    /// A CLI still writes to their files.
    in_use: Mutex<HashSet<CliSessionId>>,
    sweeping: tokio::sync::Mutex<()>,
}

/// A session whose files may still be there.
pub(crate) struct Left {
    pub conversation: ConversationId,
    /// Of the CLI that has them.
    pub agent: &'static str,
}

/// Marks the sessions that may hold an Attachment of `conversation`, inside the transaction that
/// removes it. One that was used last before it came cannot.
pub(crate) fn discard_tx(
    conn: &Connection,
    conversation: &ConversationId,
    removed: &AttachmentId,
) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE bot_cli_sessions SET discarded = 1 WHERE conversation_id = ?1
           AND used_at >= (SELECT created_at FROM bot_attachments WHERE id = ?2)",
        [conversation.as_str(), removed.as_str()],
    )?;
    Ok(())
}

impl CliSessions {
    pub(crate) fn new(
        sqlite: SqliteStore,
        folders: CliSessionFolders,
        clock: Arc<dyn Clock>,
    ) -> Self {
        Self {
            sqlite,
            folders,
            clock,
            in_use: Mutex::default(),
            sweeping: tokio::sync::Mutex::default(),
        }
    }

    /// Holds off every other deletion, so that what one of them finds is not lost to its caller.
    pub(crate) async fn sweeper(&self) -> Sweeper<'_> {
        Sweeper {
            sessions: self,
            _one: self.sweeping.lock().await,
        }
    }

    /// Deletes the files of the sessions that nothing needs any more.
    pub(crate) async fn sweep(&self) {
        if let Err(error) = self.sweeper().await.sweep().await {
            tracing::warn!(%error, "Session files of a CLI could not be deleted");
        }
    }

    async fn remember(
        &self,
        adapter: &str,
        session: &CliSessionId,
        turn: &SessionsOfTurn,
    ) -> Result<(), StoreError> {
        let (adapter, session) = (adapter.to_owned(), session.clone());
        let (conversation, pictures) = (turn.conversation.clone(), turn.pictures.clone());
        let now_ms = self.clock.now().0;
        self.sqlite
            .write_async(move |conn| {
                conn.execute(
                    "INSERT INTO bot_cli_sessions
                         (adapter, cli_session_id, conversation_id, used_at, discarded)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT (adapter, cli_session_id) DO UPDATE SET
                         used_at = excluded.used_at,
                         discarded = MAX(discarded, excluded.discarded)",
                    params![
                        adapter,
                        session.as_str(),
                        conversation.as_str(),
                        now_ms,
                        !pictures.still_there(),
                    ],
                )?;
                Ok(())
            })
            .await
    }
}

pub(crate) struct Sweeper<'a> {
    sessions: &'a CliSessions,
    _one: tokio::sync::MutexGuard<'a, ()>,
}

impl Sweeper<'_> {
    /// What it returns was not found or could not be deleted. The first is forgotten, and the second
    /// is tried again with the next one.
    pub(crate) async fn sweep(self) -> Result<Vec<Left>, StoreError> {
        let unneeded: Vec<(String, CliSessionId, ConversationId)> = self
            .sessions
            .sqlite
            .read_async(|conn| {
                let mut stmt = conn.prepare_cached(
                    "SELECT adapter, cli_session_id, conversation_id FROM bot_cli_sessions
                     WHERE discarded = 1
                        OR conversation_id NOT IN (SELECT id FROM bot_conversations)",
                )?;
                let rows = stmt.query_map([], |row| {
                    Ok((row.get(0)?, row_id(row, 1)?, row_id(row, 2)?))
                })?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })
            .await?;
        let mut left = Vec::new();
        for (adapter, session, conversation) in unneeded {
            if self.sessions.in_use.lock_unpoisoned().contains(&session) {
                continue;
            }
            let deleted = self.sessions.folders.delete(&adapter, &session).await;
            if !matches!(deleted, Ok(true)) {
                left.push(Left {
                    conversation,
                    agent: agent_display_name(&adapter),
                });
            }
            if let Err(error) = deleted {
                tracing::warn!(%error, adapter, "A session file could not be deleted");
                continue;
            }
            self.sessions
                .sqlite
                .write_async(move |conn| {
                    conn.execute(
                        "DELETE FROM bot_cli_sessions WHERE adapter = ?1 AND cli_session_id = ?2",
                        [adapter.as_str(), session.as_str()],
                    )?;
                    Ok(())
                })
                .await?;
        }
        Ok(left)
    }
}

/// Where a turn notes the sessions it uses.
#[derive(Clone)]
pub(crate) struct SessionsOfTurn {
    sessions: Arc<CliSessions>,
    conversation: ConversationId,
    /// Taken before the messages of the turn were read.
    pictures: PicturesSeen,
}

impl SessionsOfTurn {
    pub(crate) fn new(
        sessions: &Arc<CliSessions>,
        conversation: &ConversationId,
        pictures: &PicturesSeen,
    ) -> Self {
        Self {
            sessions: Arc::clone(sessions),
            conversation: conversation.clone(),
            pictures: pictures.clone(),
        }
    }
}

/// The sessions that one run of a CLI writes to.
pub(crate) struct UsedSessions<'a> {
    turn: Option<&'a SessionsOfTurn>,
    adapter: &'a str,
    used: Vec<CliSessionId>,
}

impl<'a> UsedSessions<'a> {
    /// Without `turn` for a run whose CLI keeps no session.
    pub(crate) fn new(turn: Option<&'a SessionsOfTurn>, adapter: &'a str) -> Self {
        Self {
            turn: turn.filter(|_| matches!(adapter, CLAUDE_CODE | CODEX)),
            adapter,
            used: Vec::new(),
        }
    }

    pub(crate) async fn note(&mut self, session: Option<&CliSessionId>) {
        let (Some(turn), Some(session)) = (self.turn, session) else {
            return;
        };
        if self.used.contains(session) {
            return;
        }
        turn.sessions
            .in_use
            .lock_unpoisoned()
            .insert(session.clone());
        self.used.push(session.clone());
        let noted = turn.sessions.remember(self.adapter, session, turn).await;
        if let Err(error) = noted {
            tracing::warn!(%error, "A session of a CLI is not remembered");
        }
    }

    /// The CLI has ended. What was removed meanwhile goes now.
    pub(crate) async fn end(self) {
        let turn = self.turn;
        drop(self);
        if let Some(turn) = turn {
            turn.sessions.sweep().await;
        }
    }
}

impl Drop for UsedSessions<'_> {
    fn drop(&mut self) {
        if let Some(turn) = self.turn {
            let mut in_use = turn.sessions.in_use.lock_unpoisoned();
            for session in &self.used {
                in_use.remove(session);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt, symlink};

    use super::*;

    const MINE: &str = "0199f3a0-1111-7000-8000-000000000001";
    const OWNERS: &str = "0199f3a0-1111-7000-8000-000000000002";

    struct Home {
        dir: PathBuf,
        folders: CliSessionFolders,
    }

    impl Home {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("sigo-sessions-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&dir).unwrap();
            let folders = CliSessionFolders {
                claude_code: Some(dir.join("projects")),
                codex: Some(dir.join("sessions")),
            };
            Self { dir, folders }
        }

        fn write(&self, path: &str) -> PathBuf {
            let path = self.dir.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, "session").unwrap();
            path
        }

        async fn delete(&self, adapter: &str, id: &str) -> bool {
            let id = id.parse().unwrap();
            self.folders.delete(adapter, &id).await.unwrap()
        }
    }

    impl Drop for Home {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    #[tokio::test]
    async fn only_the_files_of_the_session_are_deleted() {
        let home = Home::new();
        // A session that went on in another directory has a file for each.
        let gone = [
            home.write(&format!("projects/-tmp-one/{MINE}.jsonl")),
            home.write(&format!("projects/-tmp-two/{MINE}.jsonl")),
            home.write(&format!(
                "sessions/2026/12/30/rollout-2026-12-30T01-02-03-{MINE}.jsonl"
            )),
        ];
        let stay = [
            home.write(&format!("projects/-tmp-one/{OWNERS}.jsonl")),
            home.write(&format!("projects/-tmp-one/{MINE}.jsonl.bak")),
            home.write(&format!("projects/-tmp-one/{MINE}/subagents/a.jsonl")),
            home.write(&format!("projects/{MINE}.jsonl")),
            home.write(&format!("projects/-tmp-one/deeper/{MINE}.jsonl")),
            home.write(&format!(
                "sessions/2026/12/30/rollout-2026-12-30T01-02-03-{OWNERS}.jsonl"
            )),
            home.write(&format!("sessions/2026/12/30/{MINE}.jsonl")),
            home.write(&format!("sessions/2026/rollout-1-{MINE}.jsonl")),
            home.write("history.jsonl"),
        ];
        // The one of the other CLI is not touched.
        assert!(home.delete(CLAUDE_CODE, MINE).await);
        assert!(!gone[0].exists() && !gone[1].exists() && gone[2].exists());
        assert!(home.delete(CODEX, MINE).await);
        assert!(!gone[2].exists());
        assert!(stay.iter().all(|path| path.exists()));

        assert!(!home.delete(CLAUDE_CODE, MINE).await);
        for id in ["", "s", "../../history", "*", &MINE[1..]] {
            if let Ok(id) = id.parse() {
                assert!(!home.folders.delete(CLAUDE_CODE, &id).await.unwrap());
                assert!(!home.folders.delete(CODEX, &id).await.unwrap());
            }
        }
        assert!(!home.delete("antigravity-acp", OWNERS).await);
        assert!(stay.iter().all(|path| path.exists()));
    }

    #[tokio::test]
    async fn no_link_is_followed() {
        let home = Home::new();
        let elsewhere = home.write(&format!("elsewhere/{MINE}.jsonl"));
        let folder = elsewhere.parent().unwrap();
        fs::create_dir_all(home.dir.join("projects/-tmp-one")).unwrap();
        symlink(folder, home.dir.join("projects/link")).unwrap();
        let link = home.dir.join(format!("projects/-tmp-one/{MINE}.jsonl"));
        symlink(&elsewhere, &link).unwrap();
        assert!(!home.delete(CLAUDE_CODE, MINE).await);
        assert!(elsewhere.exists() && link.is_symlink());

        // Nor when the folder of all sessions is one.
        let folders = CliSessionFolders {
            claude_code: Some(home.dir.join("link")),
            codex: None,
        };
        symlink(&home.dir, home.dir.join("link")).unwrap();
        assert!(
            !folders
                .delete(CLAUDE_CODE, &MINE.parse().unwrap())
                .await
                .unwrap()
        );
        assert!(elsewhere.exists());
    }

    #[tokio::test]
    async fn a_file_that_cannot_be_deleted_is_an_error() {
        let home = Home::new();
        let file = home.write(&format!("projects/-tmp-one/{MINE}.jsonl"));
        let folder = file.parent().unwrap();
        fs::set_permissions(folder, fs::Permissions::from_mode(0o500)).unwrap();
        let deleted = home
            .folders
            .delete(CLAUDE_CODE, &MINE.parse().unwrap())
            .await;
        fs::set_permissions(folder, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(deleted.is_err() && file.exists());
    }

    /// A CLI writes to the file until it ends, and would make it again.
    #[tokio::test]
    async fn a_session_in_use_goes_when_its_turn_is_over() {
        let home = Home::new();
        let state = home.dir.join("state");
        let store = crate::BotsStore::open_in_state_dir(&state).await.unwrap();
        let sqlite = store.sqlite().clone();
        let clock = Arc::new(sigo_types::time::SystemClock);
        let sessions = Arc::new(CliSessions::new(
            sqlite.clone(),
            home.folders.clone(),
            clock,
        ));
        let file = home.write(&format!("projects/-tmp-one/{MINE}.jsonl"));
        // Its conversation is gone already, as when the Bot is deleted during a turn.
        let gone = ConversationId::from_static("gone");
        let turn = SessionsOfTurn::new(&sessions, &gone, &PicturesSeen::default());
        let mut used = UsedSessions::new(Some(&turn), CLAUDE_CODE);
        used.note(Some(&MINE.parse().unwrap())).await;
        assert!(sessions.sweeper().await.sweep().await.unwrap().is_empty());
        assert!(file.exists());
        used.end().await;
        assert!(!file.exists());
        let rows = sqlite.read_async(|conn| {
            let count = "SELECT count(*) FROM bot_cli_sessions";
            Ok(conn.query_row(count, [], |row| row.get::<_, i64>(0))?)
        });
        assert_eq!(rows.await.unwrap(), 0);
    }
}
