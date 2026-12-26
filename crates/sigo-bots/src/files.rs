//! On-disk storage for per-Bot `SOUL.md` and `MEMORY.md` materials under `<state_dir>/bots/<botId>/`.
//!
//! Uses private directory (`0700`) and file (`0600`) permissions with atomic temp-file renames.

use std::io;
use std::path::{Path, PathBuf};
use tokio::fs::{self, OpenOptions};
use tokio::io::AsyncWriteExt;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use sigo_store::permissions::ensure_private_dir_async;
use uuid::Uuid;

use crate::presets::{document_file_name, is_valid_bot_id};

#[derive(Debug, Clone)]
pub(crate) struct BotFileStore {
    root_dir: PathBuf,
}

impl BotFileStore {
    pub(crate) fn new(root_dir: PathBuf) -> Self {
        Self { root_dir }
    }

    fn bot_directory(&self, bot_id: &str) -> io::Result<PathBuf> {
        if !is_valid_bot_id(bot_id) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("Invalid bot identifier: {bot_id}"),
            ));
        }
        Ok(self.root_dir.join(bot_id))
    }

    pub(crate) fn document_path(&self, bot_id: &str, kind: &str) -> io::Result<PathBuf> {
        let file_name = document_file_name(kind).ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("Invalid bot document kind: {kind}"),
            )
        })?;
        Ok(self.bot_directory(bot_id)?.join(file_name))
    }

    pub(crate) async fn read_document(
        &self,
        bot_id: &str,
        kind: &str,
    ) -> io::Result<Option<String>> {
        let path = self.document_path(bot_id, kind)?;
        match fs::read_to_string(&path).await {
            Ok(content) => Ok(Some(content)),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(err) => Err(err),
        }
    }

    pub(crate) async fn write_document(
        &self,
        bot_id: &str,
        kind: &str,
        content: &str,
    ) -> io::Result<()> {
        ensure_private_dir_async(&self.root_dir)
            .await
            .map_err(io::Error::other)?;
        let bot_dir = self.bot_directory(bot_id)?;
        ensure_private_dir_async(&bot_dir)
            .await
            .map_err(io::Error::other)?;
        let target = self.document_path(bot_id, kind)?;
        write_atomic_private_file(&target, content).await
    }

    /// Appends a normalized bullet line to `MEMORY.md` atomically, returning `(content, added_line)`.
    pub(crate) async fn append_memory_entry(
        &self,
        bot_id: &str,
        entry: &str,
    ) -> io::Result<(String, String)> {
        let cleaned = entry.replace("\r\n", " ").replace('\n', " ");
        let trimmed = cleaned.trim();
        let added_line = if trimmed.starts_with("- ") {
            trimmed.to_owned()
        } else {
            format!("- {trimmed}")
        };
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
        self.write_document(bot_id, "memory", &next_content).await?;
        Ok((next_content, added_line))
    }

    pub(crate) async fn delete_bot_files(&self, bot_id: &str) -> io::Result<()> {
        let dir = self.bot_directory(bot_id)?;
        match fs::remove_dir_all(&dir).await {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err),
        }
    }
}

async fn write_atomic_private_file(target: &Path, content: &str) -> io::Result<()> {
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
        file.write_all(content.as_bytes()).await?;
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

        assert_eq!(
            store.read_document("bot_abc123", "soul").await.unwrap(),
            None
        );
        store
            .write_document("bot_abc123", "soul", "# Soul\n")
            .await
            .unwrap();
        assert_eq!(
            store.read_document("bot_abc123", "soul").await.unwrap(),
            Some("# Soul\n".to_owned())
        );

        #[cfg(unix)]
        {
            let path = store.document_path("bot_abc123", "soul").unwrap();
            let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        assert!(
            store
                .write_document("../bad", "soul", "nope")
                .await
                .is_err()
        );

        store.delete_bot_files("bot_abc123").await.unwrap();
        assert_eq!(
            store.read_document("bot_abc123", "soul").await.unwrap(),
            None
        );

        let _ = fs::remove_dir_all(&root);
    }
}
