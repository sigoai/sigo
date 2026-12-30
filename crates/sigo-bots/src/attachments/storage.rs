//! Where Attachments are: the bytes as files beside the documents of a Bot, the records in
//! `bots.sqlite`. The files are written first, so a record always has them.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use sigo_store::{SqliteStore, StoreError, row_id};
use sigo_types::id::{AttachmentId, BotId, ConversationId, ConversationItemId, OperationId};
use sigo_types::image::{ImageFormat, ImageHeader};
use tokio::sync::Mutex;

use super::{
    Attachment, AttachmentBytes, AttachmentError, AttachmentKind, MAX_ATTACHMENT_BYTES,
    MAX_OUTSIDE_STORED_BYTES, MAX_OWNER_STORED_BYTES, PictureFrom, PicturePort, PictureRefusal,
    RemovedReason, attachment_id, kept_name,
};
use crate::files::{AttachmentForm, BotFileStore};
use crate::records::BotConversationItem;
use crate::store::{item_columns, map_item_row};
use crate::turns::taint::sha256_hex;

/// How long an Attachment waits for the message it was uploaded for.
const STAGED_MS: i64 = 86_400_000;

/// Nothing opens a file by its type, and what its sender called it proves nothing.
const FILE_MEDIA_TYPE: &str = "application/octet-stream";

/// The record of an [`Attachment`] as one JSON object, from a row of `bot_attachments`.
pub(super) const RECORD: &str =
    "json_object('id', id, 'name', name, 'mediaType', media_type, 'size', size,
    'width', width, 'height', height, 'quoted', quoted, 'bytes', bytes,
    'environment', awaited_environment, 'computer', awaited_computer, 'reason', removed_reason)";

/// A row of `bot_attachments` as [`RECORD`] gives it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    id: String,
    name: String,
    media_type: String,
    size: u64,
    width: Option<u32>,
    height: Option<u32>,
    quoted: u8,
    bytes: String,
    environment: Option<String>,
    computer: Option<String>,
    reason: Option<RemovedReason>,
}

impl Row {
    fn attachment(self) -> Result<Attachment, StoreError> {
        let bytes = match (
            self.bytes.as_str(),
            self.environment,
            self.computer,
            self.reason,
        ) {
            ("kept", ..) => AttachmentBytes::Kept,
            ("awaited", Some(environment), Some(computer_name), _) => AttachmentBytes::Awaited {
                environment_id: environment.parse().map_err(std::io::Error::other)?,
                computer_name,
            },
            ("removed", _, _, Some(reason)) => AttachmentBytes::Removed { reason },
            _ => return Err(rusqlite::Error::InvalidQuery.into()),
        };
        Ok(Attachment {
            id: self.id.parse().map_err(std::io::Error::other)?,
            name: self.name,
            media_type: self.media_type,
            size: self.size,
            kind: match (self.width, self.height) {
                (Some(width), Some(height)) => AttachmentKind::Image { width, height },
                _ => AttachmentKind::File,
            },
            bytes,
            quoted: self.quoted != 0,
        })
    }
}

pub(super) fn read_records(json: &str) -> Result<Vec<Attachment>, StoreError> {
    let rows: Vec<Row> = serde_json::from_str(json).map_err(std::io::Error::other)?;
    rows.into_iter().map(Row::attachment).collect()
}

/// The Attachments of a conversation item, as the last column of a query over
/// `bot_conversation_items`. [`read_attachments_column`] reads it.
pub(crate) fn item_attachments_column() -> String {
    format!(
        "(SELECT json_group_array({RECORD}) FROM (
            SELECT * FROM bot_attachments
            WHERE conversation_id = bot_conversation_items.conversation_id
              AND item_id = bot_conversation_items.id
            ORDER BY position))"
    )
}

/// What a proposed Task names (`proposal.attachmentIds` of its card), as the last column of a query
/// over `bot_decision_cards`. The card keeps only the ids, because the state of the bytes changes.
pub(crate) fn card_attachments_column() -> String {
    format!(
        "(SELECT json_group_array({RECORD}) FROM (
            SELECT a.* FROM json_each(bot_decision_cards.payload_json, '$.proposal.attachmentIds') AS named
            JOIN bot_attachments AS a ON a.id = named.value
            WHERE a.conversation_id = bot_decision_cards.conversation_id
            ORDER BY named.key))"
    )
}

pub(crate) fn read_attachments_column(json: &str) -> rusqlite::Result<Vec<Attachment>> {
    read_records(json).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error))
    })
}

/// The named Attachments in the order of `ids`, a JSON array. One that is not in this conversation
/// is left out.
pub(crate) fn named_attachments(
    conn: &Connection,
    conversation: &ConversationId,
    ids: &str,
) -> Result<Vec<Attachment>, StoreError> {
    if ids == "[]" {
        return Ok(Vec::new());
    }
    let json: String = conn.query_row(
        &format!(
            "SELECT json_group_array({RECORD}) FROM (
                SELECT a.* FROM json_each(?2) AS named
                JOIN bot_attachments AS a ON a.id = named.value
                WHERE a.conversation_id = ?1 ORDER BY named.key)"
        ),
        params![conversation.as_str(), ids],
        |row| row.get(0),
    )?;
    read_records(&json)
}

/// Moves Attachments that were staged in `main` to the conversation of the message that takes them,
/// inside the transaction that adds it: the conversation did not exist, or nobody knew yet which one
/// it is, when the bytes arrived. Both are conversations of the owner. One that was sent stays where
/// it is.
pub(crate) fn take_along_tx(
    conn: &Connection,
    main: &ConversationId,
    conversation: &ConversationId,
    ids: &[AttachmentId],
) -> Result<(), StoreError> {
    if main == conversation {
        return Ok(());
    }
    for id in ids {
        conn.execute(
            "UPDATE bot_attachments SET conversation_id = ?3
             WHERE id = ?1 AND conversation_id = ?2 AND item_id IS NULL",
            [id.as_str(), main.as_str(), conversation.as_str()],
        )?;
    }
    Ok(())
}

/// Gives staged Attachments to the message `item`, inside the transaction that adds it. `false` when
/// one of them is not a staged one of this conversation: then nothing of the message may commit.
pub(crate) fn attach_tx(
    conn: &Connection,
    conversation: &ConversationId,
    item: &ConversationItemId,
    ids: &[AttachmentId],
) -> Result<bool, StoreError> {
    for (position, id) in (0_u32..).zip(ids) {
        let changed = conn.execute(
            "UPDATE bot_attachments SET item_id = ?3, position = ?4
             WHERE id = ?1 AND conversation_id = ?2 AND item_id IS NULL",
            params![id.as_str(), conversation.as_str(), item.as_str(), position],
        )?;
        if changed != 1 {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Takes the bytes of a sent Attachment out of its record, and returns its message. One that is
/// removed already keeps its first reason.
fn let_go_tx(
    conn: &Connection,
    conversation: &ConversationId,
    id: &AttachmentId,
    reason: RemovedReason,
) -> Result<BotConversationItem, StoreError> {
    conn.execute(
        "UPDATE bot_attachments SET bytes = 'removed', removed_reason = ?2, stored_size = 0,
             awaited_environment = NULL, awaited_computer = NULL
         WHERE id = ?1 AND bytes <> 'removed'",
        [id.as_str(), reason.as_str()],
    )?;
    // What the owner starts is what they saw, so an open proposal that names it is another version.
    conn.execute(
        "UPDATE bot_decision_cards SET version = version + 1
         WHERE conversation_id = ?1 AND status = 'pending' AND EXISTS (
             SELECT 1 FROM json_each(payload_json, '$.proposal.attachmentIds') WHERE value = ?2)",
        [conversation.as_str(), id.as_str()],
    )?;
    // The session of a CLI still holds the picture, so the next turn starts a new one.
    conn.execute(
        "DELETE FROM bot_cli_cursors WHERE conversation_id = ?1",
        [conversation.as_str()],
    )?;
    Ok(conn.query_row(
        &format!(
            "SELECT {} FROM bot_conversation_items WHERE conversation_id = ?1
               AND id = (SELECT item_id FROM bot_attachments WHERE id = ?2)",
            item_columns()
        ),
        [conversation.as_str(), id.as_str()],
        map_item_row,
    )?)
}

/// What had to go for a new one: which files to delete, and the messages as they are now.
#[derive(Default)]
struct MadeRoom {
    ids: Vec<AttachmentId>,
    messages: HashMap<ConversationItemId, BotConversationItem>,
}

/// Lets go of the oldest until the Bot is within the bound that `conversation` counts for. What is
/// not sent yet stays, and what a Task names that is open here or that an agent works on. Whether a
/// Workspace Task is finished is not known here.
fn make_room_tx(
    conn: &Connection,
    bot: &BotId,
    conversation: &ConversationId,
) -> Result<MadeRoom, StoreError> {
    let (kind, stored): (String, i64) = conn.query_row(
        "SELECT mine.kind, (
             SELECT COALESCE(SUM(a.stored_size), 0) FROM bot_attachments AS a
             JOIN bot_conversations AS c ON c.id = a.conversation_id
             WHERE a.bot_id = ?1 AND a.bytes = 'kept' AND c.kind = mine.kind)
         FROM bot_conversations AS mine WHERE mine.id = ?2 AND mine.bot_id = ?1",
        [bot.as_str(), conversation.as_str()],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let bound = if kind == "outside" {
        MAX_OUTSIDE_STORED_BYTES
    } else {
        MAX_OWNER_STORED_BYTES
    };
    let mut over = stored - bound;
    let mut made = MadeRoom::default();
    if over <= 0 {
        return Ok(made);
    }
    let mut stmt = conn.prepare(
        "SELECT a.id, a.conversation_id, a.stored_size FROM bot_attachments AS a
         JOIN bot_conversations AS c ON c.id = a.conversation_id
         WHERE a.bot_id = ?1 AND a.bytes = 'kept' AND a.item_id IS NOT NULL AND c.kind = ?2
           AND NOT EXISTS (
               SELECT 1 FROM bot_task_attachments AS named WHERE named.attachment_id = a.id AND (
                   EXISTS (SELECT 1 FROM task_tasks AS task
                           WHERE task.id = named.task_id AND task.outcome = 'open')
                   OR EXISTS (SELECT 1 FROM attempt_history AS attempt
                              WHERE attempt.task_id = named.task_id AND attempt.ended_at IS NULL)))
         ORDER BY a.created_at, a.rowid",
    )?;
    let mut rows = stmt.query([bot.as_str(), &kind])?;
    let mut oldest: Vec<(AttachmentId, ConversationId)> = Vec::new();
    while over > 0
        && let Some(row) = rows.next()?
    {
        oldest.push((row_id(row, 0)?, row_id(row, 1)?));
        over -= row.get::<_, i64>(2)?;
    }
    for (id, conversation) in oldest {
        let message = let_go_tx(conn, &conversation, &id, RemovedReason::NoRoom)?;
        made.messages.insert(message.id.clone(), message);
        made.ids.push(id);
    }
    Ok(made)
}

pub(super) struct NewRecord<'a> {
    pub conversation: &'a ConversationId,
    /// The message and the place in it. `None` while it is staged.
    pub message: Option<(&'a ConversationItemId, u32)>,
    /// Its bytes are here or removed: those on another computer are not recorded yet (SIGO-1512).
    pub attachment: &'a Attachment,
    pub sha256: &'a str,
    pub stored_size: i64,
    pub created_at: i64,
}

pub(super) fn insert_record_tx(
    conn: &Connection,
    bot: &BotId,
    new: &NewRecord<'_>,
) -> Result<(), StoreError> {
    let NewRecord { attachment, .. } = new;
    let (width, height) = match attachment.kind {
        AttachmentKind::Image { width, height } => (Some(width), Some(height)),
        AttachmentKind::File => (None, None),
    };
    let removed = match &attachment.bytes {
        AttachmentBytes::Kept => None,
        AttachmentBytes::Removed { reason } => Some(reason.as_str()),
        AttachmentBytes::Awaited { .. } => return Err(rusqlite::Error::InvalidQuery.into()),
    };
    conn.execute(
        "INSERT INTO bot_attachments (id, bot_id, conversation_id, item_id, position, name,
             media_type, size, sha256, width, height, quoted, bytes, removed_reason, stored_size,
             created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        params![
            attachment.id.as_str(),
            bot.as_str(),
            new.conversation.as_str(),
            new.message.map(|(item, _)| item.as_str()),
            new.message.map(|(_, position)| position),
            attachment.name,
            attachment.media_type,
            i64::try_from(attachment.size).map_err(std::io::Error::other)?,
            new.sha256,
            width,
            height,
            attachment.quoted,
            if removed.is_some() { "removed" } else { "kept" },
            removed,
            new.stored_size,
            new.created_at,
        ],
    )?;
    Ok(())
}

/// Bytes that arrived for a message that is not there yet.
pub struct StageAttachment<'a> {
    /// The operation and the position make the id, so a repeat finds what it stored.
    pub operation: &'a OperationId,
    pub position: u32,
    /// Can be empty.
    pub name: &'a str,
    pub bytes: Vec<u8>,
    /// See [`Attachment::quoted`].
    pub quoted: bool,
}

/// An image as a model gets it.
pub(crate) struct ModelPicture {
    pub id: AttachmentId,
    pub format: ImageFormat,
    pub bytes: Vec<u8>,
}

/// Whether bytes were removed since a turn read its messages. The session of a CLI holds the pictures
/// that it was sent, so one from before a removal must not be resumed.
#[derive(Debug, Clone, Default)]
pub(crate) struct PicturesSeen {
    removals: Arc<AtomicU64>,
    before: u64,
}

impl PicturesSeen {
    /// Ask inside the write that saves the session. Writes run one after the other, and a removal is
    /// counted at the end of its own: it is either seen here, or finds the saved session and deletes
    /// it.
    pub(crate) fn still_there(&self) -> bool {
        self.removals.load(Ordering::Acquire) == self.before
    }
}

/// What is left of an Attachment that was removed.
enum Left {
    /// It was not sent yet, so nothing names it.
    Nothing,
    /// The message that it came with, as it is now.
    Message(Box<BotConversationItem>),
}

fn picture_from(row: &rusqlite::Row<'_>) -> rusqlite::Result<PictureFrom> {
    Ok(match row.get::<_, String>(0)?.as_str() {
        "owner" => PictureFrom::Owner,
        _ => PictureFrom::Outside,
    })
}

struct Known {
    attachment: Attachment,
    sha256: String,
}

pub(crate) struct Attachments {
    sqlite: SqliteStore,
    files: BotFileStore,
    pictures: Arc<dyn PicturePort>,
    /// Held from the first file to the record, so that two of the same operation do not mix.
    storing: Mutex<()>,
    removals: Arc<AtomicU64>,
}

impl Attachments {
    pub(crate) fn new(
        sqlite: SqliteStore,
        files: BotFileStore,
        pictures: Arc<dyn PicturePort>,
    ) -> Self {
        Self {
            sqlite,
            files,
            pictures,
            storing: Mutex::new(()),
            removals: Arc::default(),
        }
    }

    /// Take it before the messages of a turn are read.
    pub(crate) fn pictures_seen(&self) -> PicturesSeen {
        PicturesSeen {
            removals: Arc::clone(&self.removals),
            before: self.removals.load(Ordering::Acquire),
        }
    }

    /// Stores the bytes and waits for the message that names them. Doing it again with the same
    /// operation and position returns the same Attachment. The messages are those that lost an older
    /// one to make room.
    pub(crate) async fn stage(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        new: StageAttachment<'_>,
        now_ms: i64,
    ) -> Result<(Attachment, Vec<BotConversationItem>), AttachmentError> {
        if new.bytes.len() > MAX_ATTACHMENT_BYTES {
            return Err(AttachmentError::TooLarge);
        }
        let id = attachment_id(conversation, new.operation, new.position)?;
        let sha256 = sha256_hex(&new.bytes);
        if let Some(known) = self.stored_before(conversation, &id, &sha256).await? {
            return Ok((known, Vec::new()));
        }
        let from = self.conversation(bot, conversation).await?;
        let from = from.ok_or(AttachmentError::NotFound)?;
        // What is no picture that Sigo can open is a file, whatever it was called.
        let picture = self.pictures.read(&new.bytes, from).await;
        let picture = picture.map_err(AttachmentError::NotSaved)?.ok();

        let _storing = self.storing.lock().await;
        self.forget_unsent(now_ms).await?;
        if let Some(known) = self.stored_before(conversation, &id, &sha256).await? {
            return Ok((known, Vec::new()));
        }
        let mut forms = vec![(AttachmentForm::Original, new.bytes.as_slice())];
        if let Some(picture) = &picture {
            forms.push((AttachmentForm::Preview, &picture.preview.0));
            forms.push((AttachmentForm::Model, &picture.for_model.0));
        }
        for &(form, bytes) in &forms {
            if let Err(error) = self.files.write_attachment(bot, &id, form, bytes).await {
                // A full disk must not keep half of it until the next start.
                self.delete_files(bot, &id).await;
                return Err(AttachmentError::from_write(error));
            }
        }
        let (unnamed, media_type, kind) = match &picture {
            Some(picture) => (
                format!("image.{}", picture.format.extension()),
                picture.format.media_type(),
                AttachmentKind::Image {
                    width: picture.width,
                    height: picture.height,
                },
            ),
            None => ("file".to_owned(), FILE_MEDIA_TYPE, AttachmentKind::File),
        };
        let attachment = Attachment {
            id,
            name: kept_name(new.name, unnamed),
            media_type: media_type.to_owned(),
            size: new.bytes.len() as u64,
            kind,
            bytes: AttachmentBytes::Kept,
            quoted: new.quoted,
        };
        let stored_size: usize = forms.iter().map(|(_, bytes)| bytes.len()).sum();
        let stored_size = i64::try_from(stored_size)
            .map_err(|error| StoreError::Io(std::io::Error::other(error)))?;
        let made = self
            .insert_staged(bot, conversation, &attachment, sha256, stored_size, now_ms)
            .await?;
        for id in &made.ids {
            self.delete_files(bot, id).await;
        }
        Ok((attachment, made.messages.into_values().collect()))
    }

    async fn stored_before(
        &self,
        conversation: &ConversationId,
        id: &AttachmentId,
        sha256: &str,
    ) -> Result<Option<Attachment>, AttachmentError> {
        match self.known(conversation, id).await? {
            Some(known) if known.sha256 == sha256 => Ok(Some(known.attachment)),
            Some(_) => Err(AttachmentError::OperationReused),
            None => Ok(None),
        }
    }

    async fn known(
        &self,
        conversation: &ConversationId,
        id: &AttachmentId,
    ) -> Result<Option<Known>, StoreError> {
        let (conversation, id) = (conversation.clone(), id.clone());
        self.sqlite
            .read_async(move |conn| {
                let row: Option<(String, String)> = conn
                    .query_row(
                        &format!(
                            "SELECT json_array(json({RECORD})), sha256 FROM bot_attachments
                             WHERE id = ?1 AND conversation_id = ?2"
                        ),
                        params![id.as_str(), conversation.as_str()],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()?;
                let Some((json, sha256)) = row else {
                    return Ok(None);
                };
                Ok(read_records(&json)?
                    .pop()
                    .map(|attachment| Known { attachment, sha256 }))
            })
            .await
    }

    /// Whose it is, when the Bot has it.
    async fn conversation(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
    ) -> Result<Option<PictureFrom>, StoreError> {
        let (bot, conversation) = (bot.clone(), conversation.clone());
        self.sqlite
            .read_async(move |conn| {
                let kind = "SELECT kind FROM bot_conversations WHERE id = ?1 AND bot_id = ?2";
                let key = [conversation.as_str(), bot.as_str()];
                Ok(conn.query_row(kind, key, picture_from).optional()?)
            })
            .await
    }

    /// Whose conversation an Attachment came to.
    async fn origin(
        &self,
        bot: &BotId,
        id: &AttachmentId,
    ) -> Result<Option<PictureFrom>, StoreError> {
        let (bot, id) = (bot.clone(), id.clone());
        self.sqlite
            .read_async(move |conn| {
                let kind = "SELECT c.kind FROM bot_attachments AS a
                    JOIN bot_conversations AS c ON c.id = a.conversation_id
                    WHERE a.id = ?1 AND a.bot_id = ?2";
                let key = [id.as_str(), bot.as_str()];
                Ok(conn.query_row(kind, key, picture_from).optional()?)
            })
            .await
    }

    async fn insert_staged(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        attachment: &Attachment,
        sha256: String,
        stored_size: i64,
        now_ms: i64,
    ) -> Result<MadeRoom, StoreError> {
        let (bot, conversation) = (bot.clone(), conversation.clone());
        let attachment = attachment.clone();
        let removals = Arc::clone(&self.removals);
        self.sqlite
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                insert_record_tx(
                    &tx,
                    &bot,
                    &NewRecord {
                        conversation: &conversation,
                        message: None,
                        attachment: &attachment,
                        sha256: &sha256,
                        stored_size,
                        created_at: now_ms,
                    },
                )?;
                let made = make_room_tx(&tx, &bot, &conversation)?;
                tx.commit()?;
                removals.fetch_add(made.ids.len() as u64, Ordering::AcqRel);
                Ok(made)
            })
            .await
    }

    /// The bytes of an Attachment of this conversation, and their media type.
    pub(crate) async fn read(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        id: &AttachmentId,
        form: AttachmentForm,
    ) -> Result<(Vec<u8>, String), AttachmentError> {
        let attachment = self.kept(bot, conversation, id).await?;
        if form != AttachmentForm::Original && attachment.kind == AttachmentKind::File {
            return Err(AttachmentError::NoPreview);
        }
        let bytes = self.bytes_of(bot, id, form).await?;
        let media_type = match form {
            AttachmentForm::Original => attachment.media_type,
            AttachmentForm::Preview | AttachmentForm::Model => ImageHeader::read(&bytes)
                .ok_or(PictureRefusal::CannotOpen)?
                .format
                .media_type()
                .to_owned(),
        };
        Ok((bytes, media_type))
    }

    /// The record of an Attachment of this conversation and its bytes as they came.
    pub(crate) async fn read_original(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        id: &AttachmentId,
    ) -> Result<(Attachment, Vec<u8>), AttachmentError> {
        let attachment = self.kept(bot, conversation, id).await?;
        let bytes = self.bytes_of(bot, id, AttachmentForm::Original).await?;
        Ok((attachment, bytes))
    }

    async fn kept(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        id: &AttachmentId,
    ) -> Result<Attachment, AttachmentError> {
        // An id says nothing about the Bot, and the files are found by it.
        if self.conversation(bot, conversation).await?.is_none() {
            return Err(AttachmentError::NotFound);
        }
        let known = self.known(conversation, id).await?;
        let Known { attachment, .. } = known.ok_or(AttachmentError::NotFound)?;
        if attachment.bytes != AttachmentBytes::Kept {
            return Err(AttachmentError::NotKept);
        }
        Ok(attachment)
    }

    async fn bytes_of(
        &self,
        bot: &BotId,
        id: &AttachmentId,
        form: AttachmentForm,
    ) -> Result<Vec<u8>, AttachmentError> {
        let bytes = self.files.read_attachment(bot, id, form).await;
        bytes
            .map_err(StoreError::Io)?
            .ok_or(AttachmentError::NotKept)
    }

    /// How many bytes [`Self::load_for_model`] would load.
    pub(crate) async fn size_for_model(
        &self,
        bot: &BotId,
        attachment: &Attachment,
    ) -> Result<Option<u64>, AttachmentError> {
        if !attachment.is_kept_image() {
            return Ok(None);
        }
        let stored = self
            .files
            .attachment_size(bot, &attachment.id, AttachmentForm::Model)
            .await
            .map_err(StoreError::Io)?;
        if stored.is_some() {
            return Ok(stored);
        }
        let made = self.load_for_model(bot, attachment).await?;
        Ok(made.map(|picture| picture.bytes.len() as u64))
    }

    /// The only way a picture gets to a model. `None` when there is none to look at.
    pub(crate) async fn load_for_model(
        &self,
        bot: &BotId,
        attachment: &Attachment,
    ) -> Result<Option<ModelPicture>, AttachmentError> {
        if !attachment.is_kept_image() {
            return Ok(None);
        }
        let (files, id) = (&self.files, &attachment.id);
        let stored = files.read_attachment(bot, id, AttachmentForm::Model).await;
        let bytes = if let Some(bytes) = stored.map_err(StoreError::Io)? {
            bytes
        } else {
            // One that is removed meanwhile must not get a file again.
            let _storing = self.storing.lock().await;
            let original = files
                .read_attachment(bot, id, AttachmentForm::Original)
                .await;
            let Some(original) = original.map_err(StoreError::Io)? else {
                return Ok(None);
            };
            let Some(from) = self.origin(bot, id).await? else {
                return Ok(None);
            };
            let picture = self.pictures.read(&original, from).await;
            let bytes = picture.map_err(AttachmentError::NotSaved)??.for_model.0;
            files
                .write_attachment(bot, id, AttachmentForm::Model, &bytes)
                .await
                .map_err(AttachmentError::NotSaved)?;
            bytes
        };
        let format = ImageHeader::read(&bytes)
            .ok_or(PictureRefusal::CannotOpen)?
            .format;
        Ok(Some(ModelPicture {
            id: id.clone(),
            format,
            bytes,
        }))
    }

    /// The owner removes one. A staged one is deleted, and nothing is returned. One of a message
    /// loses its bytes and keeps its record, and its message is returned as it is now. Doing it
    /// again deletes the files again, when they could not be deleted before.
    pub(crate) async fn remove(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        id: &AttachmentId,
    ) -> Result<Option<BotConversationItem>, AttachmentError> {
        let _storing = self.storing.lock().await;
        let left = {
            let (bot, conversation, id) = (bot.clone(), conversation.clone(), id.clone());
            let removals = Arc::clone(&self.removals);
            self.sqlite
                .write_async(move |conn| {
                    let tx = conn.transaction()?;
                    let staged: Option<bool> = tx
                        .query_row(
                            "SELECT item_id IS NULL FROM bot_attachments
                             WHERE id = ?1 AND conversation_id = ?2 AND bot_id = ?3",
                            [id.as_str(), conversation.as_str(), bot.as_str()],
                            |row| row.get(0),
                        )
                        .optional()?;
                    let left = match staged {
                        None => return Ok(None),
                        Some(true) => {
                            tx.execute("DELETE FROM bot_attachments WHERE id = ?1", [id.as_str()])?;
                            Left::Nothing
                        }
                        Some(false) => {
                            crate::cli_sessions::discard_tx(&tx, &conversation, &id)?;
                            let by_owner = RemovedReason::ByOwner;
                            Left::Message(Box::new(let_go_tx(&tx, &conversation, &id, by_owner)?))
                        }
                    };
                    tx.commit()?;
                    removals.fetch_add(1, Ordering::AcqRel);
                    Ok(Some(left))
                })
                .await?
        };
        let left = left.ok_or(AttachmentError::NotFound)?;
        // After the record, so that a kept one always has its files. The next start deletes what a
        // crash leaves here.
        self.files
            .delete_attachment(bot, id)
            .await
            .map_err(AttachmentError::NotDeleted)?;
        Ok(match left {
            Left::Nothing => None,
            Left::Message(item) => Some(*item),
        })
    }

    /// Deletes what was uploaded a day ago and never sent.
    async fn forget_unsent(&self, now_ms: i64) -> Result<(), StoreError> {
        let before = now_ms.saturating_sub(STAGED_MS);
        let forgotten: Vec<(BotId, AttachmentId)> = self
            .sqlite
            .write_async(move |conn| {
                let mut stmt = conn.prepare(
                    "DELETE FROM bot_attachments WHERE item_id IS NULL AND created_at <= ?1
                     RETURNING bot_id, id",
                )?;
                let rows =
                    stmt.query_map([before], |row| Ok((row_id(row, 0)?, row_id(row, 1)?)))?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })
            .await?;
        for (bot, id) in forgotten {
            self.delete_files(&bot, &id).await;
        }
        Ok(())
    }

    /// For one that nobody waits for. A file that stays goes with the next start.
    async fn delete_files(&self, bot: &BotId, id: &AttachmentId) {
        if let Err(error) = self.files.delete_attachment(bot, id).await {
            tracing::warn!(%error, %id, "The files of an attachment could not be deleted");
        }
    }

    /// Before anything is served: what a crash left behind has no record, and goes.
    pub(crate) async fn clean_up(&self, now_ms: i64) -> Result<(), StoreError> {
        self.forget_unsent(now_ms).await?;
        self.delete_unrecorded().await
    }

    /// Deletes every file without a record, also after another copy of a Bot took its place.
    pub(crate) async fn delete_unrecorded(&self) -> Result<(), StoreError> {
        let _storing = self.storing.lock().await;
        let kept: HashSet<String> = self
            .sqlite
            .read_async(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT bot_id || '/' || id FROM bot_attachments WHERE bytes = 'kept'",
                )?;
                let rows = stmt.query_map([], |row| row.get(0))?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })
            .await?;
        self.files
            .delete_attachments_except(&kept)
            .await
            .map_err(StoreError::Io)
    }
}
