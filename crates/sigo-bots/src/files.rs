//! On-disk storage for each Bot under `<state_dir>/bots/<botId>/`: its `SOUL.md` and `MEMORY.md`, and
//! the bytes of its Attachments under `attachments/`.
//!
//! Uses private directory (`0700`) and file (`0600`) permissions with atomic temp-file renames.
use sigo_types::id::{AttachmentId, BotId};

use std::collections::{HashMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::fs::{self, OpenOptions};
use tokio::io::AsyncWriteExt;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use sigo_store::permissions::ensure_private_dir_async;
use uuid::Uuid;

use crate::presets::document_file_name;

const ATTACHMENTS: &str = "attachments";

/// Each form of an Attachment is one file, named by its id and never by the name it came with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AttachmentForm {
    Original,
    /// Made from the original, and can be made again.
    Preview,
    /// The same, for a model that sees images.
    Model,
}

impl AttachmentForm {
    const ALL: [Self; 3] = [Self::Original, Self::Preview, Self::Model];

    fn file_name(self, id: &AttachmentId) -> String {
        match self {
            Self::Original => id.to_string(),
            Self::Preview => format!("{id}.preview"),
            Self::Model => format!("{id}.model"),
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct BotFileStore {
    root_dir: PathBuf,
    /// One lock per Bot for everything that writes its documents. A note is added to `MEMORY.md`
    /// by reading the file and writing it whole, so a write in between would be lost.
    writes: Arc<Mutex<HashMap<BotId, Arc<tokio::sync::Mutex<()>>>>>,
}

impl BotFileStore {
    pub(crate) fn new(root_dir: PathBuf) -> Self {
        Self {
            root_dir,
            writes: Arc::default(),
        }
    }

    fn bot_directory(&self, bot_id: &BotId) -> PathBuf {
        self.root_dir.join(bot_id.as_str())
    }

    pub(crate) fn document_path(&self, bot_id: &BotId, kind: &str) -> io::Result<PathBuf> {
        let file_name = document_file_name(kind).ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("Invalid bot document kind: {kind}"),
            )
        })?;
        Ok(self.bot_directory(bot_id).join(file_name))
    }

    /// The SQLite writer has reserved this Bot ID. Replace any files left by an interrupted creation.
    pub(crate) fn prepare_initial_documents(
        &self,
        bot_id: &BotId,
    ) -> Result<(), sigo_store::StoreError> {
        sigo_store::ensure_private_dir(&self.root_dir)?;
        sigo_store::ensure_private_dir(&self.bot_directory(bot_id))
    }

    pub(crate) fn write_initial_documents(
        &self,
        bot_id: &BotId,
        soul: &str,
        memory: &str,
    ) -> Result<(), sigo_store::StoreError> {
        sigo_platform::private_file::write_private_file(
            &self.document_path(bot_id, "soul")?,
            soul.as_bytes(),
        )?;
        sigo_platform::private_file::write_private_file(
            &self.document_path(bot_id, "memory")?,
            memory.as_bytes(),
        )?;
        Ok(())
    }

    pub(crate) fn discard_initial_documents(&self, bot_id: &BotId) {
        let dir = self.bot_directory(bot_id);
        if let Err(error) = std::fs::remove_dir_all(dir)
            && error.kind() != io::ErrorKind::NotFound
        {
            tracing::warn!(%bot_id, %error, "Could not remove the failed Bot's documents");
        }
    }

    pub(crate) async fn read_document(
        &self,
        bot_id: &BotId,
        kind: &str,
    ) -> io::Result<Option<String>> {
        let path = self.document_path(bot_id, kind)?;
        match fs::read_to_string(&path).await {
            Ok(content) => Ok(Some(content)),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(err) => Err(err),
        }
    }

    async fn lock_writes(&self, bot_id: &BotId) -> tokio::sync::OwnedMutexGuard<()> {
        let lock = Arc::clone(
            self.writes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .entry(bot_id.clone())
                .or_default(),
        );
        lock.lock_owned().await
    }

    pub(crate) async fn write_document(
        &self,
        bot_id: &BotId,
        kind: &str,
        content: &str,
    ) -> io::Result<()> {
        let _writing = self.lock_writes(bot_id).await;
        self.write_locked(bot_id, kind, content).await
    }

    /// The caller holds the lock of [`Self::lock_writes`].
    async fn write_locked(&self, bot_id: &BotId, kind: &str, content: &str) -> io::Result<()> {
        ensure_private_dir_async(&self.root_dir)
            .await
            .map_err(io::Error::other)?;
        let bot_dir = self.bot_directory(bot_id);
        ensure_private_dir_async(&bot_dir)
            .await
            .map_err(io::Error::other)?;
        let target = self.document_path(bot_id, kind)?;
        write_atomic_private_file(&target, content.as_bytes()).await
    }

    pub(crate) fn attachment_path(
        &self,
        bot: &BotId,
        id: &AttachmentId,
        form: AttachmentForm,
    ) -> PathBuf {
        self.bot_directory(bot)
            .join(ATTACHMENTS)
            .join(form.file_name(id))
    }

    pub(crate) async fn write_attachment(
        &self,
        bot: &BotId,
        id: &AttachmentId,
        form: AttachmentForm,
        bytes: &[u8],
    ) -> io::Result<()> {
        let bot_dir = self.bot_directory(bot);
        for dir in [&self.root_dir, &bot_dir, &bot_dir.join(ATTACHMENTS)] {
            ensure_private_dir_async(dir)
                .await
                .map_err(io::Error::other)?;
        }
        write_atomic_private_file(&self.attachment_path(bot, id, form), bytes).await
    }

    pub(crate) async fn read_attachment(
        &self,
        bot: &BotId,
        id: &AttachmentId,
        form: AttachmentForm,
    ) -> io::Result<Option<Vec<u8>>> {
        match fs::read(self.attachment_path(bot, id, form)).await {
            Ok(bytes) => Ok(Some(bytes)),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(err) => Err(err),
        }
    }

    pub(crate) async fn attachment_size(
        &self,
        bot: &BotId,
        id: &AttachmentId,
        form: AttachmentForm,
    ) -> io::Result<Option<u64>> {
        match fs::metadata(self.attachment_path(bot, id, form)).await {
            Ok(file) => Ok(Some(file.len())),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(err) => Err(err),
        }
    }

    /// Deletes every form of it. One that is gone already is fine.
    pub(crate) async fn delete_attachment(&self, bot: &BotId, id: &AttachmentId) -> io::Result<()> {
        for form in AttachmentForm::ALL {
            delete_file(&self.attachment_path(bot, id, form)).await?;
        }
        Ok(())
    }

    /// Deletes every file of an Attachment that is not in `kept`, which holds `<botId>/<id>`, with
    /// what a write that was cut off left.
    pub(crate) async fn delete_attachments_except(&self, kept: &HashSet<String>) -> io::Result<()> {
        let Some(mut bots) = read_dir(&self.root_dir).await? else {
            return Ok(());
        };
        while let Some(bot) = bots.next_entry().await? {
            let Some(mut files) = read_dir(&bot.path().join(ATTACHMENTS)).await? else {
                continue;
            };
            let bot = bot.file_name();
            while let Some(file) = files.next_entry().await? {
                let name = file.file_name();
                let (bot, name) = (bot.to_string_lossy(), name.to_string_lossy());
                let id = name.split_once('.').map_or(&*name, |(id, _)| id);
                if !kept.contains(&format!("{bot}/{id}")) {
                    delete_file(&file.path()).await?;
                }
            }
        }
        Ok(())
    }

    /// Appends a normalized bullet line to `MEMORY.md` atomically, returning `(content, added_line)`.
    pub(crate) async fn append_memory_entry(
        &self,
        bot_id: &BotId,
        entry: &str,
    ) -> io::Result<(String, String)> {
        let cleaned = entry.replace("\r\n", " ").replace('\n', " ");
        let trimmed = cleaned.trim();
        let added_line = if trimmed.starts_with("- ") {
            trimmed.to_owned()
        } else {
            format!("- {trimmed}")
        };
        let _writing = self.lock_writes(bot_id).await;
        let existing = self
            .read_document(bot_id, "memory")
            .await?
            .unwrap_or_else(|| "# Memory\n".to_owned());
        let mut lines: Vec<String> = existing
            .lines()
            .filter(|line| line.trim() != "No saved notes yet.")
            .map(ToOwned::to_owned)
            .collect();
        while lines.last().is_some_and(|line| line.trim().is_empty()) {
            lines.pop();
        }
        if lines.is_empty() {
            lines.push("# Memory".to_owned());
        }
        if let [heading] = lines.as_slice()
            && heading.starts_with('#')
        {
            lines.push(String::new());
        }
        lines.push(added_line.clone());
        let next_content = format!("{}\n", lines.join("\n"));
        self.write_locked(bot_id, "memory", &next_content).await?;
        Ok((next_content, added_line))
    }

    pub(crate) async fn delete_bot_files(&self, bot_id: &BotId) -> io::Result<()> {
        self.writes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(bot_id);
        let dir = self.bot_directory(bot_id);
        match fs::remove_dir_all(&dir).await {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err),
        }
    }
}

async fn delete_file(path: &Path) -> io::Result<()> {
    match fs::remove_file(path).await {
        Err(err) if err.kind() != io::ErrorKind::NotFound => Err(err),
        _ => Ok(()),
    }
}

/// `None` when there is no such directory.
async fn read_dir(path: &Path) -> io::Result<Option<fs::ReadDir>> {
    match fs::read_dir(path).await {
        Ok(entries) => Ok(Some(entries)),
        Err(err)
            if matches!(
                err.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(None)
        }
        Err(err) => Err(err),
    }
}

async fn write_atomic_private_file(target: &Path, content: &[u8]) -> io::Result<()> {
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("doc.md");
    let staged = target.with_file_name(format!(".{file_name}.{}.tmp", Uuid::new_v4()));

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);

    let write_res = async {
        let mut file = opts.open(&staged).await?;
        #[cfg(unix)]
        file.set_permissions(std::fs::Permissions::from_mode(0o600))
            .await?;
        file.write_all(content).await?;
        file.sync_all().await?;
        drop(file);
        fs::rename(&staged, target).await?;
        Ok(())
    }
    .await;

    if write_res.is_err() {
        let _ = fs::remove_file(&staged).await;
    }
    write_res
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[tokio::test]
    async fn writes_reads_and_deletes_private_bot_documents() {
        let root = std::env::temp_dir().join(format!("sigo-bot-files-{}", Uuid::new_v4()));
        let store = BotFileStore::new(root.clone());
        let bot_id: BotId = "bot_abc123".parse().unwrap();

        assert_eq!(store.read_document(&bot_id, "soul").await.unwrap(), None);
        store
            .write_document(&bot_id, "soul", "# Soul\n")
            .await
            .unwrap();
        assert_eq!(
            store.read_document(&bot_id, "soul").await.unwrap(),
            Some("# Soul\n".to_owned())
        );

        #[cfg(unix)]
        {
            let path = store.document_path(&bot_id, "soul").unwrap();
            let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        assert!("../bad".parse::<BotId>().is_err());

        store.delete_bot_files(&bot_id).await.unwrap();
        assert_eq!(store.read_document(&bot_id, "soul").await.unwrap(), None);

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_note_of_the_bot_never_undoes_what_the_owner_saves_at_the_same_time() {
        let root = std::env::temp_dir().join(format!("sigo-bot-files-{}", Uuid::new_v4()));
        let store = BotFileStore::new(root.clone());
        let bot_id: BotId = "bot_abc123".parse().unwrap();
        for round in 0..50 {
            let saved = format!("# Memory\n\n- The owner saved {round}\n");
            let (append, save) = tokio::join!(
                tokio::spawn({
                    let (store, bot_id) = (store.clone(), bot_id.clone());
                    async move { store.append_memory_entry(&bot_id, "A note").await }
                }),
                tokio::spawn({
                    let (store, bot_id, saved) = (store.clone(), bot_id.clone(), saved.clone());
                    async move { store.write_document(&bot_id, "memory", &saved).await }
                }),
            );
            append.unwrap().unwrap();
            save.unwrap().unwrap();
            let memory = store.read_document(&bot_id, "memory").await.unwrap();
            let memory = memory.unwrap();
            assert!(memory.starts_with(saved.trim_end()), "{round}: {memory}");
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn two_conversations_that_write_memory_at_once_both_keep_their_notes() {
        let root = std::env::temp_dir().join(format!("sigo-bot-files-{}", Uuid::new_v4()));
        let store = BotFileStore::new(root.clone());
        let bot_id: BotId = "bot_abc123".parse().unwrap();
        let writers = ["main", "side"].map(|conversation| {
            let (store, bot_id) = (store.clone(), bot_id.clone());
            tokio::spawn(async move {
                for note in 0..25 {
                    store
                        .append_memory_entry(&bot_id, &format!("{conversation} note {note}"))
                        .await
                        .unwrap();
                }
            })
        });
        for writer in writers {
            writer.await.unwrap();
        }
        let memory = store
            .read_document(&bot_id, "memory")
            .await
            .unwrap()
            .unwrap();
        let notes: Vec<&str> = memory
            .lines()
            .filter(|line| line.starts_with("- "))
            .collect();
        assert_eq!(notes.len(), 50, "{memory}");
        for conversation in ["main", "side"] {
            // Each conversation finds its own notes in the order in which it wrote them.
            let own: Vec<&str> = notes
                .iter()
                .copied()
                .filter(|line| line.starts_with(&format!("- {conversation} ")))
                .collect();
            let expected: Vec<String> = (0..25)
                .map(|note| format!("- {conversation} note {note}"))
                .collect();
            assert_eq!(own, expected);
        }
        let _ = fs::remove_dir_all(&root);
    }
}
