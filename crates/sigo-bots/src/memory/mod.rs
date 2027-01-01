//! The memory of a Bot (ADR-0133). `MEMORY.md` is what counts: its owner reads and edits it, and the
//! model reads it. `bot_memory_changes` is the history of its notes: where each came from, what can
//! be undone, and what was forgotten. Of that history a model reads only what changed since its session
//! began (`held`).
//!
//! A change is written to the file first and then recorded as the difference between the two. What a
//! crash or an edit by hand left unrecorded is a difference too, and is taken in before the next
//! change. So a note that left the file counts as forgotten, whoever took it out.

mod held;
mod likeness;
mod log;
mod notes;
mod store;

use std::io;

use sigo_store::StoreError;
use sigo_types::id::{BotId, ConversationId, MemoryNoteId, TurnId};
use thiserror::Error;
use uuid::Uuid;

pub(crate) use self::held::{HeldMemory, MemoryNow, MemoryUpdate};
use self::log::{Log, asks_for, differs};
pub(crate) use self::log::{MemoryChange, UndoState};
use self::notes::Removed;
pub(crate) use self::store::{changes_of_turn, insert_changes, read_changes};
use crate::files::BotFileStore;
use crate::presets::{MAX_BOT_DOCUMENT_CHARS, count_memory_notes};
use crate::records::BotSummary;
use crate::store::BotStore;

const MAX_NOTE_CHARS: usize = 2000;
const NO_NOTES: &str = "# Memory\n";

/// What the Bot wants to change. It names a note by its words, as it reads them in `MEMORY.md`, so a
/// card that asks for approval shows them and a note that changed meanwhile is not touched.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Edit {
    Add { new: String },
    Replace { old: String, new: String },
    Forget { old: String },
}

impl Edit {
    pub(crate) fn of(old: Option<&str>, new: Option<&str>) -> Result<Self, MemoryError> {
        let given = |text: Option<&str>| text.map(ToOwned::to_owned);
        let blank = |text: &Option<String>| text.as_deref().is_some_and(|it| it.trim().is_empty());
        let (old, new) = (given(old), given(new));
        if blank(&old) || blank(&new) {
            return Err(MemoryError::NothingSaid);
        }
        if let Some(new) = &new
            && new.chars().count() > MAX_NOTE_CHARS
        {
            return Err(MemoryError::TooLong);
        }
        match (old, new.map(|new| notes::words(&new))) {
            (None, Some(new)) => Ok(Self::Add { new }),
            (Some(old), Some(new)) => Ok(Self::Replace { old, new }),
            (Some(old), None) => Ok(Self::Forget { old }),
            (None, None) => Err(MemoryError::NothingSaid),
        }
    }
}

/// Where the Bot is when it changes its memory.
#[derive(Debug, Clone)]
pub(crate) struct AtWork {
    pub conversation: ConversationId,
    pub turn: TurnId,
    /// The owner read these very words on a card and approved them.
    pub approved: bool,
}

#[derive(Debug, Error)]
pub(crate) enum MemoryError {
    #[error(
        "Say what to change: `entry` for a new note, `note` and `entry` to correct one, `note` \
         alone to forget one."
    )]
    NothingSaid,
    #[error("A note has at most {MAX_NOTE_CHARS} characters.")]
    TooLong,
    #[error(
        "No note says this. Read MEMORY.md with bot_read_materials and give `note` the words of \
         the note as they are there. Nothing changed."
    )]
    NoSuchNote,
    #[error(
        "Nothing was saved: this was taken out of MEMORY.md on purpose. Do not save it again by \
         yourself, in any words. When the owner wants it back, ask them to say what to remember, or \
         to write it in Memory."
    )]
    Forgotten,
    #[error("MEMORY.md is full. Forget or shorten a note first. Nothing changed.")]
    Full,
    #[error("This note was changed again, so there is nothing to undo.")]
    ChangedAgain,
    #[error("{0}")]
    File(#[from] io::Error),
    #[error("{0}")]
    Store(#[from] StoreError),
}

#[derive(Clone)]
pub(crate) struct BotMemory {
    files: BotFileStore,
    store: BotStore,
}

fn short_id(prefix: &str) -> String {
    let id = Uuid::new_v4().simple().to_string();
    format!("{prefix}_{}", &id[..16])
}

#[expect(
    clippy::expect_used,
    reason = "the fixed prefix and sixteen hexadecimal digits are a valid ID"
)]
fn new_note_id() -> MemoryNoteId {
    short_id("note").parse().expect("generated ID is valid")
}

impl BotMemory {
    pub(crate) fn new(files: BotFileStore, store: BotStore) -> Self {
        Self { files, store }
    }

    /// Takes in what the file says and nobody recorded: every note the first time, later what was
    /// edited by hand.
    pub(crate) async fn take_in(&self, bot: &BotId, now_ms: i64) -> Result<(), MemoryError> {
        let _writing = self.files.lock_writes(bot).await;
        self.read_current(bot, now_ms).await.map(|_| ())
    }

    /// The memory as a turn reads it, with what was edited by hand until now.
    pub(crate) async fn now(&self, bot: &BotId, now_ms: i64) -> Result<MemoryNow, MemoryError> {
        let _writing = self.files.lock_writes(bot).await;
        let text = self.files.read_document(bot, "memory").await?;
        let mut changes = self.store.memory_changes(bot).await?;
        if text.as_ref().is_some_and(|text| differs(&changes, text)) {
            self.read_current(bot, now_ms).await?;
            changes = self.store.memory_changes(bot).await?;
        }
        Ok(MemoryNow { text, changes })
    }

    /// The caller holds the lock. Returns the text of the file with the history up to it.
    async fn read_current(&self, bot: &BotId, now_ms: i64) -> Result<(String, Log), MemoryError> {
        let text = self.files.read_document(bot, "memory").await?;
        let log = Log::new(self.store.memory_changes(bot).await?);
        // A file that is gone says nothing about what its owner wanted.
        let Some(text) = text else {
            return Ok((NO_NOTES.to_owned(), log));
        };
        let unknown = log.differences(&text);
        if unknown.is_empty() {
            return Ok((text, log));
        }
        let written = self.files.document_written_at(bot, "memory").await?;
        let at = written.map_or(now_ms, |written| written.min(now_ms));
        let changes: Vec<MemoryChange> = unknown
            .into_iter()
            .map(|difference| difference.by_owner(at))
            .collect();
        self.store.record_memory(bot, changes, None).await?;
        let log = Log::new(self.store.memory_changes(bot).await?);
        Ok((text, log))
    }

    /// The owner saves the whole file. `None` when the Bot is gone.
    pub(crate) async fn save(
        &self,
        bot: &BotId,
        text: &str,
        now_ms: i64,
    ) -> Result<Option<BotSummary>, MemoryError> {
        let _writing = self.files.lock_writes(bot).await;
        let (before, log) = self.read_current(bot, now_ms).await?;
        let changes = log.differences(text);
        let changes = changes.into_iter().map(|it| it.by_owner(now_ms)).collect();
        self.write(bot, &before, text, changes, "user", now_ms)
            .await
    }

    /// The Bot changes one note. Returns what is different in the file after it, which is nothing
    /// when the file says so already.
    pub(crate) async fn edit(
        &self,
        bot: &BotId,
        edit: &Edit,
        at: &AtWork,
        now_ms: i64,
    ) -> Result<Vec<MemoryChange>, MemoryError> {
        let _writing = self.files.lock_writes(bot).await;
        let (before, log) = self.read_current(bot, now_ms).await?;
        if let Edit::Add { new } | Edit::Replace { new, .. } = edit {
            self.allow(&log, new, &before, at).await?;
        }
        let (after, removed) = match edit {
            Edit::Add { new } if notes::find(&before, new).is_some() => (before.clone(), None),
            Edit::Add { new } => (notes::add(&before, new), None),
            Edit::Replace { old, new } => {
                let old = notes::find(&before, old).ok_or(MemoryError::NoSuchNote)?;
                let (after, removed) =
                    notes::replace(&before, &old, new).ok_or(MemoryError::NoSuchNote)?;
                (after, Some(removed))
            }
            Edit::Forget { old } => {
                let old = notes::find(&before, old).ok_or(MemoryError::NoSuchNote)?;
                let (after, removed) =
                    notes::remove(&before, &old).ok_or(MemoryError::NoSuchNote)?;
                (after, Some(removed))
            }
        };
        if after.chars().count() > MAX_BOT_DOCUMENT_CHARS {
            return Err(MemoryError::Full);
        }
        let changes: Vec<MemoryChange> = log
            .differences(&after)
            .into_iter()
            .map(|difference| difference.by_bot(at, removed.as_ref(), now_ms))
            .collect();
        if !changes.is_empty() {
            self.write(bot, &before, &after, changes.clone(), "bot", now_ms)
                .await?;
        }
        Ok(changes)
    }

    /// What left the memory comes back only when the owner asks for it: on a card, or in their own
    /// words in this turn and after it was forgotten.
    async fn allow(
        &self,
        log: &Log,
        new: &str,
        text: &str,
        at: &AtWork,
    ) -> Result<(), MemoryError> {
        let Some(forgotten_at) = log.forgotten_at(new) else {
            return Ok(());
        };
        if at.approved || notes::find(text, new).is_some() {
            return Ok(());
        }
        let wrote = self.store.owner_wrote_since(&at.turn, forgotten_at).await?;
        if asks_for(&wrote, new) {
            Ok(())
        } else {
            Err(MemoryError::Forgotten)
        }
    }

    /// Takes back one change of the Bot, when nothing changed that note since.
    pub(crate) async fn undo(
        &self,
        bot: &BotId,
        change: &str,
        now_ms: i64,
    ) -> Result<Option<BotSummary>, MemoryError> {
        let _writing = self.files.lock_writes(bot).await;
        let (before, log) = self.read_current(bot, now_ms).await?;
        let undone = log
            .undoable(change, &before)
            .ok_or(MemoryError::ChangedAgain)?;
        let (after, removed) = match (&undone.after, undone.removed()) {
            (Some(new), Some(old)) => {
                let (without, removed) =
                    notes::restore(&before, new, &old).ok_or(MemoryError::ChangedAgain)?;
                (without, Some(removed))
            }
            (Some(new), None) => {
                let (without, removed) =
                    notes::remove(&before, new).ok_or(MemoryError::ChangedAgain)?;
                (without, Some(removed))
            }
            (None, Some(old)) => (notes::put_back(&before, &old), None),
            (None, None) => return Err(MemoryError::ChangedAgain),
        };
        let back = MemoryChange {
            id: short_id("mem"),
            note_id: undone.note_id.clone(),
            before: undone.after.clone(),
            after: undone.before.clone(),
            removed_lines: removed.as_ref().map(|it| it.lines.clone()),
            below_line: removed.and_then(|it| it.below),
            conversation_id: None,
            turn_id: None,
            undoes: Some(undone.id.clone()),
            created_at: now_ms,
        };
        self.write(bot, &before, &after, vec![back], "user", now_ms)
            .await
    }

    /// What of `text`, the file as it is now, a client can offer to undo.
    pub(crate) async fn undo_state(
        &self,
        bot: &BotId,
        text: &str,
    ) -> Result<UndoState, StoreError> {
        Ok(Log::new(self.store.memory_changes(bot).await?).undo_state(text))
    }

    /// Writes the file and then its history. The caller holds the lock.
    async fn write(
        &self,
        bot: &BotId,
        before: &str,
        after: &str,
        changes: Vec<MemoryChange>,
        by: &'static str,
        now_ms: i64,
    ) -> Result<Option<BotSummary>, MemoryError> {
        self.files.write_locked(bot, "memory", after).await?;
        let saved = Saved {
            by,
            note_count: count_memory_notes(after),
            at: now_ms,
        };
        let recorded = self.store.record_memory(bot, changes, Some(saved)).await;
        if recorded.is_err() {
            // The caller hears that nothing was saved, so nothing may stay in the file.
            self.files.write_locked(bot, "memory", before).await?;
        }
        Ok(recorded?)
    }
}

/// What the row of the Bot says about its memory after a change.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Saved {
    by: &'static str,
    note_count: u32,
    at: i64,
}

impl log::Difference {
    fn change(self, created_at: i64) -> MemoryChange {
        MemoryChange {
            id: short_id("mem"),
            note_id: self.note_id.unwrap_or_else(new_note_id),
            before: self.before,
            after: self.after,
            removed_lines: None,
            below_line: None,
            conversation_id: None,
            turn_id: None,
            undoes: None,
            created_at,
        }
    }

    fn by_owner(self, at: i64) -> MemoryChange {
        self.change(at)
    }

    fn by_bot(self, at: &AtWork, removed: Option<&Removed>, now_ms: i64) -> MemoryChange {
        let removed = removed.filter(|_| self.before.is_some());
        MemoryChange {
            removed_lines: removed.map(|it| it.lines.clone()),
            below_line: removed.and_then(|it| it.below.clone()),
            conversation_id: Some(at.conversation.clone()),
            turn_id: Some(at.turn.clone()),
            ..self.change(now_ms)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::InsertBotRecord;

    struct Place {
        dir: std::path::PathBuf,
        memory: BotMemory,
        bot: BotId,
    }

    impl Drop for Place {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    impl Place {
        async fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("sigo-bot-memory-{}", Uuid::new_v4()));
            sigo_store::ensure_private_dir(&dir).unwrap();
            let store = BotStore::open_in_state_dir(&dir).await.unwrap();
            let bot: BotId = "bot_memory".parse().unwrap();
            store
                .insert_bot_with_opening(InsertBotRecord {
                    id: bot.clone(),
                    environment_id: "env_test".parse().unwrap(),
                    name: "Iris".to_owned(),
                    preset: "blank".to_owned(),
                    avatar_seed: 1,
                    avatar_tone: 1,
                    responsibility: String::new(),
                    runtime: "local".to_owned(),
                    agent_driver: "claude-code".to_owned(),
                    now_ms: 1,
                    memory_note_count: 0,
                    notice_item_id: "item_notice".parse().unwrap(),
                    created_notice_text: "Created".to_owned(),
                    greeting_item_id: "item_greeting".parse().unwrap(),
                    opening_turn_id: "turn_opening".parse().unwrap(),
                    opening_text: "Hello!".to_owned(),
                    opening_preview: "Hello!".to_owned(),
                })
                .await
                .unwrap();
            let memory = BotMemory::new(BotFileStore::new(dir.join("bots")), store);
            Self { dir, memory, bot }
        }

        async fn text(&self) -> String {
            let text = self.memory.files.read_document(&self.bot, "memory").await;
            text.unwrap().unwrap()
        }

        async fn edit(
            &self,
            note: Option<&str>,
            entry: Option<&str>,
        ) -> Result<Vec<MemoryChange>, MemoryError> {
            let at = AtWork {
                conversation: ConversationId::owner(&self.bot),
                turn: "turn_1".parse().unwrap(),
                approved: false,
            };
            let edit = Edit::of(note, entry)?;
            self.memory.edit(&self.bot, &edit, &at, 10).await
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn notes_and_a_save_of_the_owner_at_the_same_time_lose_nothing() {
        let place = std::sync::Arc::new(Place::new().await);
        place
            .memory
            .save(&place.bot, "# Memory\n", 1)
            .await
            .unwrap();
        let writers = ["tabs", "pnpm", "vitest", "rust"].map(|topic| {
            let place = std::sync::Arc::clone(&place);
            tokio::spawn(async move {
                for n in 0..10 {
                    let note = format!("{topic} fact{n}{topic}");
                    place.edit(None, Some(&note)).await.unwrap();
                }
            })
        });
        for writer in writers {
            writer.await.unwrap();
        }
        assert_eq!(notes::notes(&place.text().await).len(), 40);

        for round in 0..20 {
            let saved = format!("# Memory\n\n- The owner saved {round}\n");
            let note = format!("note{round} by{round} bot{round}");
            let (added, kept) = tokio::join!(
                place.edit(None, Some(&note)),
                place.memory.save(&place.bot, &saved, 20)
            );
            added.unwrap();
            kept.unwrap();
            assert!(place.text().await.starts_with(saved.trim_end()));
        }
    }

    /// The process died between the file and its history.
    #[tokio::test]
    async fn a_change_that_a_crash_left_unrecorded_still_counts() {
        let place = Place::new().await;
        let text = "# Memory\n\n- Ken is away\n- Use tabs\n";
        place.memory.save(&place.bot, text, 1).await.unwrap();
        let files = &place.memory.files;
        let cut_off = "# Memory\n\n- Use tabs\n- Use pnpm\n- Ship daily\n";
        files
            .write_document(&place.bot, "memory", cut_off)
            .await
            .unwrap();

        let again = place.edit(None, Some("Ken is away")).await;
        assert!(matches!(again, Err(MemoryError::Forgotten)), "{again:?}");
        assert_eq!(place.text().await, cut_off);
        let changes = place.memory.store.memory_changes(&place.bot).await.unwrap();
        assert_eq!(changes.len(), 5);
    }

    #[tokio::test]
    async fn a_change_that_cannot_be_recorded_leaves_the_file_as_it_was() {
        let place = Place::new().await;
        let text = "# Memory\n\n- Use tabs\n";
        place.memory.save(&place.bot, text, 1).await.unwrap();
        let db = rusqlite::Connection::open(place.dir.join("bots.sqlite")).unwrap();
        db.execute_batch(
            "CREATE TRIGGER full BEFORE INSERT ON bot_memory_changes
             BEGIN SELECT RAISE(ABORT, 'disk is full'); END;",
        )
        .unwrap();
        assert!(place.edit(Some("Use tabs"), None).await.is_err());
        assert_eq!(place.text().await, text);
    }
}
