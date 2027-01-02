//! The session files that Claude Code and Codex keep of the turns of a Bot (ADR-0124).
//!
//! They hold every picture and every file that a turn has read. Sigo remembers which sessions its
//! turns began, and deletes the files of exactly those when the owner removes what may be in them or
//! deletes the conversation. A session of the owner's own is never in this list.
//!
//! A process that waits for the next turn of its conversation still writes to the file of its session,
//! so it ends before that file is deleted.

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
use crate::turns::adapters::kept::KeptSessions;
use crate::turns::adapters::launch::is_private_directory;
use crate::turns::adapters::session::{CliSession, Launch};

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
            if adapter == CLAUDE_CODE
                && let Some(folder) = file.parent()
            {
                delete_claude_folder(folder);
            }
        }
        Ok(!files.is_empty())
    }
}

/// Deletes what Claude Code keeps for a directory that it was started in, when that is a
/// [private one](crate::turns::adapters::launch::PrivateDirectory) of Sigo and nothing is left in it. Claude Code puts
/// an empty `memory` there. Only an empty folder can be deleted this way, and never one that a link leads to.
pub(crate) fn delete_claude_folder(folder: &Path) {
    let name = folder.file_name().and_then(|name| name.to_str());
    if name.is_some_and(is_private_directory) {
        let _ = std::fs::remove_dir(folder.join("memory"));
        let _ = std::fs::remove_dir(folder);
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
    in_use: Arc<Mutex<HashSet<CliSessionId>>>,
    kept: Arc<KeptSessions>,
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
        kept: Arc<KeptSessions>,
    ) -> Self {
        Self {
            sqlite,
            folders,
            clock,
            in_use: Arc::default(),
            kept,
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
    /// Ends the processes that wait for the first turn of a conversation that is gone. No session names
    /// them.
    async fn end_started_ahead(&self) -> Result<(), StoreError> {
        for conversation in self.sessions.kept.without_session() {
            let id = conversation.clone();
            let is_there: bool = self
                .sessions
                .sqlite
                .read_async(move |conn| {
                    Ok(conn.query_row(
                        "SELECT EXISTS (SELECT 1 FROM bot_conversations WHERE id = ?1)",
                        [id.as_str()],
                        |row| row.get(0),
                    )?)
                })
                .await?;
            if !is_there && let Some((session, _in_use)) = self.sessions.kept.take(&conversation) {
                session.close().await;
            }
        }
        Ok(())
    }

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
        self.end_started_ahead().await?;
        let mut left = Vec::new();
        for (adapter, session, conversation) in unneeded {
            self.sessions.kept.close(&session).await;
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
    /// Whether the next turn of the conversation goes on in the same session.
    goes_on: bool,
}

impl SessionsOfTurn {
    pub(crate) fn new(
        sessions: &Arc<CliSessions>,
        conversation: &ConversationId,
        pictures: &PicturesSeen,
        goes_on: bool,
    ) -> Self {
        Self {
            sessions: Arc::clone(sessions),
            conversation: conversation.clone(),
            pictures: pictures.clone(),
            goes_on,
        }
    }

    /// Ends the process that was started ahead for another conversation.
    pub(crate) async fn close_ahead(&self) {
        self.sessions.kept.close_ahead().await;
    }
}

/// Holds off the deletion of the files of sessions that a CLI writes to.
pub(crate) struct InUse {
    all: Arc<Mutex<HashSet<CliSessionId>>>,
    mine: Vec<CliSessionId>,
}

impl InUse {
    pub(crate) fn has(&self, session: &CliSessionId) -> bool {
        self.mine.contains(session)
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.mine.is_empty()
    }

    fn add(&mut self, session: &CliSessionId) {
        if !self.has(session) {
            self.all.lock_unpoisoned().insert(session.clone());
            self.mine.push(session.clone());
        }
    }
}

impl Drop for InUse {
    fn drop(&mut self) {
        let mut all = self.all.lock_unpoisoned();
        for session in &self.mine {
            all.remove(session);
        }
    }
}

/// The sessions that one turn of a CLI writes to.
pub(crate) struct UsedSessions {
    /// Without it the CLI keeps no session.
    turn: Option<(SessionsOfTurn, InUse)>,
    adapter: String,
    noted: Vec<CliSessionId>,
}

impl UsedSessions {
    /// Also gives the session that the conversation kept, when its process can go on with `resume`.
    /// Another one that it kept is closed, because two processes must not write to one session.
    pub(crate) async fn begin(
        turn: Option<&SessionsOfTurn>,
        launch: &Launch,
        resume: Option<&CliSessionId>,
    ) -> (Self, Option<CliSession>) {
        let mut used = Self {
            turn: None,
            adapter: launch.adapter.clone(),
            noted: Vec::new(),
        };
        let mut kept = None;
        if let Some(turn) = turn {
            let mut in_use = InUse {
                all: Arc::clone(&turn.sessions.in_use),
                mine: Vec::new(),
            };
            if turn.goes_on
                && let Some((mut session, its_use)) = turn.sessions.kept.take(&turn.conversation)
            {
                if session.goes_on(launch, resume) {
                    (kept, in_use) = (Some(session), its_use);
                } else {
                    session.close().await;
                }
            }
            used.turn = Some((turn.clone(), in_use));
        }
        used.note(resume).await;
        (used, kept)
    }

    pub(crate) async fn note(&mut self, session: Option<&CliSessionId>) {
        let (Some((turn, in_use)), Some(session)) = (&mut self.turn, session) else {
            return;
        };
        if !matches!(self.adapter.as_str(), CLAUDE_CODE | CODEX) || self.noted.contains(session) {
            return;
        }
        in_use.add(session);
        self.noted.push(session.clone());
        // In each turn, because what was removed is looked for by the time of the last one.
        let noted = turn.sessions.remember(&self.adapter, session, turn).await;
        if let Err(error) = noted {
            tracing::warn!(%error, "A session of a CLI is not remembered");
        }
    }

    /// The turn is over. Keeps the process for the next one when it can go on, and ends it otherwise.
    /// What was removed meanwhile goes now, also with a process that was just kept.
    pub(crate) async fn end(self, mut session: CliSession) {
        let Some((turn, in_use)) = self.turn else {
            session.close().await;
            return;
        };
        if turn.goes_on && session.is_ready() {
            let conversation = turn.conversation.clone();
            turn.sessions.kept.keep(conversation, session, in_use);
        } else {
            session.close().await;
            drop(in_use);
        }
        turn.sessions.sweep().await;
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt, symlink};

    use super::*;
    use crate::KeepCliProcesses;
    use crate::turns::adapters::codex_server::CodexServers;
    use crate::turns::adapters::prepare_session;

    struct NoLease;

    impl crate::config::ActivityPort for NoLease {
        fn acquire_lease(&self) -> crate::config::ActivityLease {
            Box::new(())
        }
    }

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

        async fn bench(&self) -> Bench {
            let state = self.dir.join("state");
            let store = crate::BotsStore::open_in_state_dir(&state).await.unwrap();
            let sqlite = store.sqlite().clone();
            let codex = Arc::new(CodexServers::new());
            let keep = KeepCliProcesses::default();
            let kept = KeptSessions::new(keep, Arc::new(NoLease), Arc::clone(&codex));
            let sessions = CliSessions::new(
                sqlite.clone(),
                self.folders.clone(),
                Arc::new(sigo_types::time::SystemClock),
                Arc::new(kept),
            );
            Bench {
                state,
                sqlite,
                codex,
                sessions: Arc::new(sessions),
            }
        }
    }

    struct Bench {
        state: PathBuf,
        sqlite: SqliteStore,
        codex: Arc<CodexServers>,
        sessions: Arc<CliSessions>,
    }

    impl Bench {
        fn launch(&self, adapter: &str, program: &Path) -> Launch {
            Launch {
                adapter: adapter.to_owned(),
                executable_path: program.to_string_lossy().into_owned(),
                model_id: "default".parse().unwrap(),
                effort: None,
                system_prompt: String::new(),
                tools: Vec::new(),
                persists: true,
                state_dir: self.state.clone(),
            }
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
    async fn an_empty_folder_of_a_private_directory_goes_with_its_session() {
        let home = Home::new();
        let private = format!("-tmp-sigo-brain-0123456789abcdef-{OWNERS}");
        let of_others = [
            "-tmp-one".to_owned(),
            "-tmp-sigo-brain-notes".to_owned(),
            format!("-tmp-sigo-brain-0123-{OWNERS}"),
        ];
        for folder in of_others.iter().chain([&private]) {
            home.write(&format!("projects/{folder}/{MINE}.jsonl"));
            fs::create_dir(home.dir.join(format!("projects/{folder}/memory"))).unwrap();
        }
        let in_use = format!("projects/-tmp-sigo-brain-0123456789abcdef-{MINE}");
        home.write(&format!("{in_use}/{MINE}.jsonl"));
        let note = home.write(&format!("{in_use}/memory/note.md"));
        assert!(home.delete(CLAUDE_CODE, MINE).await);
        let exists = |folder: &String| home.dir.join("projects").join(folder).exists();
        assert!(!exists(&private) && of_others.iter().all(exists));
        assert!(note.exists());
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
        let bench = home.bench().await;
        let file = home.write(&format!("projects/-tmp-one/{MINE}.jsonl"));
        // Its conversation is gone already, as when the Bot is deleted during a turn.
        let gone = ConversationId::from_static("gone");
        let turn = SessionsOfTurn::new(&bench.sessions, &gone, &PicturesSeen::default(), true);
        let launch = bench.launch(CLAUDE_CODE, Path::new("claude"));
        let resume = MINE.parse().unwrap();
        let (used, kept) = UsedSessions::begin(Some(&turn), &launch, Some(&resume)).await;
        assert!(kept.is_none());
        assert!(
            bench
                .sessions
                .sweeper()
                .await
                .sweep()
                .await
                .unwrap()
                .is_empty()
        );
        assert!(file.exists());
        Box::pin(used.end(CliSession::new(launch, &bench.codex))).await;
        assert!(!file.exists());
        let rows = bench.sqlite.read_async(|conn| {
            let count = "SELECT count(*) FROM bot_cli_sessions";
            Ok(conn.query_row(count, [], |row| row.get::<_, i64>(0))?)
        });
        assert_eq!(rows.await.unwrap(), 0);
    }

    /// No turn has told of the thread that is opened ahead, so the opening has to.
    #[tokio::test]
    async fn a_thread_that_was_opened_ahead_goes_with_its_conversation() {
        let home = Home::new();
        let bench = home.bench().await;
        let folder = home.dir.join("sessions");
        fs::create_dir(&folder).unwrap();
        let program = home.write("codex");
        fs::write(
            &program,
            include_str!("../tests/test_bench/codex_app_server.py"),
        )
        .unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        let gone = ConversationId::from_static("gone");
        let turn = SessionsOfTurn::new(&bench.sessions, &gone, &PicturesSeen::default(), true);
        let launch = bench.launch(CODEX, &program);
        Box::pin(prepare_session(launch, None, &turn, &bench.codex)).await;
        assert!(bench.sessions.kept.take(&gone).is_none());
        // The fake wrote a file there when it opened the thread.
        assert!(fs::read_dir(&folder).unwrap().next().is_some());
        assert_eq!(
            files_below(&folder, 3, |_| true).await,
            Vec::<PathBuf>::new()
        );
    }
}
