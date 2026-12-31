//! What a Task names for its agents (ADR-0124). A Task keeps ids and no bytes, so an Attachment that is
//! removed is removed for every Task too.

use rusqlite::{Connection, OptionalExtension, Transaction, params};
use sigo_attempts::{FileBytes, TaskFile, TaskFiles};
use sigo_store::{SqliteStore, StoreError, row_id};
use sigo_types::BoxFuture;
use sigo_types::id::{AttachmentId, BotId, ConversationId, TaskId, TurnId};
use thiserror::Error;

use super::storage::{RECORD, read_records};
use super::{Attachment, AttachmentBytes, AttachmentKind};
use crate::files::{AttachmentForm, BotFileStore};

/// As many as come with one message.
pub(crate) const MAX_TASK_ATTACHMENTS: usize = super::MAX_MESSAGE_ATTACHMENTS;

const MAX_EXTENSION: usize = 10;

/// What a Task names.
pub(crate) enum Named {
    Known {
        bot: BotId,
        /// Where it came in.
        conversation: ConversationId,
        attachment: Attachment,
    },
    /// Its conversation was deleted, and only the name is left.
    Forgotten { name: String },
}

/// Why a Task cannot name what it was asked to. The texts are for the model.
#[derive(Debug, Error)]
pub(crate) enum NotNamed {
    #[error(
        "There is no attachment {0} in this conversation. Give the ids from the lines in which Sigo \
         says what came with a message here."
    )]
    Unknown(AttachmentId),
    #[error("A Task takes at most {MAX_TASK_ATTACHMENTS} attachments.")]
    TooMany,
    #[error(
        "A Task takes at most {MAX_TASK_ATTACHMENTS} attachments, and this one already has {0}."
    )]
    Full(usize),
    #[error(transparent)]
    Store(#[from] StoreError),
}

impl From<rusqlite::Error> for NotNamed {
    fn from(error: rusqlite::Error) -> Self {
        Self::Store(error.into())
    }
}

/// The conversation in which `turn` works. See [`nameable`] for the Attachments that it can name.
pub(crate) fn conversation_of_turn(
    conn: &Connection,
    turn: &TurnId,
) -> Result<Option<ConversationId>, StoreError> {
    Ok(conn
        .query_row(
            "SELECT conversation_id FROM bot_turns WHERE id = ?1",
            [turn.as_str()],
            |row| row_id(row, 0),
        )
        .optional()?)
}

/// Where the owner asked for the Task that the conversation `c` is about: Main, unless it says otherwise.
const ASKED_IN: &str = "COALESCE(c.asked_in, (SELECT m.id FROM bot_conversations m
    WHERE m.bot_id = c.bot_id AND m.scope = 'main'))";

/// How many files of the conversation where the owner asked a Task turn is told of.
const TOLD_LATER: u32 = 10;

/// The newest files that came where the owner asked for `task` and that it does not name: the ID and the
/// name. A turn about the Task reads nothing else that is said there.
pub(crate) fn unnamed_where_asked(
    conn: &Connection,
    task: &TaskId,
) -> Result<Vec<(AttachmentId, String)>, StoreError> {
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT a.id, a.name FROM bot_attachments a
         WHERE a.item_id IS NOT NULL AND a.bytes <> 'removed'
           AND a.conversation_id IN (SELECT {ASKED_IN} FROM bot_conversations c
               JOIN task_tasks t ON t.id = c.task_id AND t.assignee_bot = c.bot_id
               WHERE c.task_id = ?1)
           AND a.id NOT IN (SELECT attachment_id FROM bot_task_attachments WHERE task_id = ?1)
         ORDER BY a.created_at DESC, a.rowid DESC LIMIT ?2"
    ))?;
    let rows = stmt.query_map(params![task.as_str(), TOLD_LATER], |row| {
        Ok((row_id(row, 0)?, row.get(1)?))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// `ids` without repeats, when a Task can name them: each came with a message of `conversation`, or of the
/// one in which the owner asked for the Task that `conversation` is about.
pub(crate) fn nameable(
    conn: &Connection,
    conversation: &ConversationId,
    ids: &[AttachmentId],
) -> Result<Vec<AttachmentId>, NotNamed> {
    let mut named: Vec<AttachmentId> = Vec::new();
    for id in ids {
        if named.contains(id) {
            continue;
        }
        if named.len() == MAX_TASK_ATTACHMENTS {
            return Err(NotNamed::TooMany);
        }
        let came_here: bool = conn.query_row(
            &format!(
                "SELECT EXISTS (SELECT 1 FROM bot_attachments
             WHERE id = ?1 AND item_id IS NOT NULL AND conversation_id IN
                 (?2, (SELECT {ASKED_IN} FROM bot_conversations c
                       WHERE c.id = ?2 AND c.scope = 'task')))"
            ),
            [id.as_str(), conversation.as_str()],
            |row| row.get(0),
        )?;
        if !came_here {
            return Err(NotNamed::Unknown(id.clone()));
        }
        named.push(id.clone());
    }
    Ok(named)
}

/// Has `task` name exactly `ids`, in the transaction that creates or changes it. See [`nameable`].
pub(crate) fn name_for_task_tx(
    tx: &Transaction<'_>,
    task: &TaskId,
    conversation: &ConversationId,
    ids: &[AttachmentId],
) -> Result<(), NotNamed> {
    tx.execute(
        "DELETE FROM bot_task_attachments WHERE task_id = ?1",
        [task.as_str()],
    )?;
    also_name_for_task_tx(tx, task, conversation, ids)
}

/// Has `task` name `ids` after those that it names already. See [`nameable`].
pub(crate) fn also_name_for_task_tx(
    tx: &Transaction<'_>,
    task: &TaskId,
    conversation: &ConversationId,
    ids: &[AttachmentId],
) -> Result<(), NotNamed> {
    let mut new = nameable(tx, conversation, ids)?;
    let named: Vec<AttachmentId> = tx
        .prepare_cached("SELECT attachment_id FROM bot_task_attachments WHERE task_id = ?1")?
        .query_map([task.as_str()], |row| row_id(row, 0))?
        .collect::<Result<_, _>>()?;
    new.retain(|id| !named.contains(id));
    if named.len() + new.len() > MAX_TASK_ATTACHMENTS {
        return Err(NotNamed::Full(named.len()));
    }
    // They are never taken out one by one, so the count is the next position.
    for (position, id) in (0_u32..).skip(named.len()).zip(new) {
        tx.execute(
            "INSERT INTO bot_task_attachments (task_id, position, attachment_id, name)
             SELECT ?1, ?2, id, name FROM bot_attachments WHERE id = ?3",
            params![task.as_str(), position, id.as_str()],
        )?;
    }
    Ok(())
}

/// What `task` names, in order.
pub(crate) fn named_by_task(conn: &Connection, task: &TaskId) -> Result<Vec<Named>, StoreError> {
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT named.name, a.bot_id, a.conversation_id,
             (SELECT json_group_array({RECORD}) FROM bot_attachments WHERE id = named.attachment_id)
         FROM bot_task_attachments AS named LEFT JOIN bot_attachments AS a ON a.id = named.attachment_id
         WHERE named.task_id = ?1 ORDER BY named.position"
    ))?;
    let mut rows = stmt.query([task.as_str()])?;
    let mut named = Vec::new();
    while let Some(row) = rows.next()? {
        named.push(match read_records(&row.get::<_, String>(3)?)?.pop() {
            Some(attachment) => Named::Known {
                bot: row_id(row, 1)?,
                conversation: row_id(row, 2)?,
                attachment,
            },
            None => Named::Forgotten { name: row.get(0)? },
        });
    }
    Ok(named)
}

/// Shows the Attempts where the files of a Task are.
pub(crate) struct AttachedFiles {
    pub sqlite: SqliteStore,
    pub files: BotFileStore,
}

impl TaskFiles for AttachedFiles {
    fn of<'a>(&'a self, task: &'a TaskId) -> BoxFuture<'a, Result<Vec<TaskFile>, StoreError>> {
        let task = task.clone();
        Box::pin(async move {
            let named = self
                .sqlite
                .read_async(move |conn| named_by_task(conn, &task))
                .await?;
            Ok(named
                .into_iter()
                .map(|named| match named {
                    Named::Known {
                        bot, attachment, ..
                    } => TaskFile {
                        name: attachment.file_name(),
                        bytes: match attachment.bytes {
                            AttachmentBytes::Kept => FileBytes::Here(self.files.attachment_path(
                                &bot,
                                &attachment.id,
                                AttachmentForm::Original,
                            )),
                            AttachmentBytes::Awaited { .. } => FileBytes::Awaited,
                            AttachmentBytes::Removed { .. } => FileBytes::Gone,
                        },
                    },
                    Named::Forgotten { name } => TaskFile {
                        name: plain_name(&name),
                        bytes: FileBytes::Gone,
                    },
                })
                .collect())
        })
    }
}

/// A name that the sender chose, for an agent, which types it into a shell and reads it in a message,
/// where `@` names a file.
fn plain_name(given: &str) -> String {
    let mut name = String::new();
    for ch in super::spoken(given).chars() {
        let is_word_start = name.chars().next_back().is_none_or(char::is_whitespace);
        let is_more = r"$`\/'|&;!*?#~^%:".contains(ch) || (ch == '@' && is_word_start);
        name.push(if is_more { '_' } else { ch });
    }
    name
}

impl Attachment {
    /// The name of a copy for an agent. An image gets the extension of what it is, because an agent
    /// goes by that.
    fn file_name(&self) -> String {
        let mut name = plain_name(&self.name);
        let extension = |name: &str| {
            let (_, last) = name.rsplit_once('.')?;
            let is_one = (1..=MAX_EXTENSION).contains(&last.len())
                && last.bytes().all(|byte| byte.is_ascii_alphanumeric());
            is_one.then(|| last.to_ascii_lowercase())
        };
        let has = extension(&name);
        // A long name was cut.
        let wanted = match (self.kind, self.media_type.as_str()) {
            (AttachmentKind::Image { .. }, "image/jpeg") if has.as_deref() == Some("jpeg") => {
                has.clone()
            }
            (AttachmentKind::Image { .. }, "image/jpeg") => Some("jpg".to_owned()),
            (AttachmentKind::Image { .. }, media_type) => {
                media_type.strip_prefix("image/").map(ToOwned::to_owned)
            }
            (AttachmentKind::File, _) => extension(&self.name),
        };
        if name.is_empty() {
            name.push_str("file");
        }
        if let Some(wanted) = wanted.filter(|wanted| Some(wanted) != has.as_ref()) {
            name.push('.');
            name.push_str(&wanted);
        }
        name
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_task_keeps_what_it_names_and_takes_10_in_all() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE bot_attachments (id, conversation_id, item_id, name);
             CREATE TABLE bot_task_attachments (task_id, position, attachment_id, name);
             CREATE TABLE bot_conversations (id, bot_id, scope, asked_in);
             INSERT INTO bot_conversations VALUES ('d', 'b', 'main', NULL), ('t', 'b', 'task', NULL),
                 ('t2', 'b', 'task', 'c');
             WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 12)
             INSERT INTO bot_attachments SELECT 'att_' || i, 'c', 'item', i || '.png' FROM n;
             INSERT INTO bot_attachments VALUES ('att_other', 'd', 'item', 'other.png');",
        )
        .unwrap();
        let task = TaskId::from_static("task_1");
        let conversation = ConversationId::from_static("c");
        let ids = |range: std::ops::RangeInclusive<u32>| -> Vec<AttachmentId> {
            let ids = range.map(|n| format!("att_{n}").parse().unwrap());
            ids.collect()
        };
        let tx = conn.transaction().unwrap();
        let named = || -> Vec<String> {
            let mut stmt = tx
                .prepare("SELECT attachment_id FROM bot_task_attachments ORDER BY position")
                .unwrap();
            let rows = stmt.query_map([], |row| row.get(0)).unwrap();
            rows.collect::<Result<_, _>>().unwrap()
        };
        name_for_task_tx(&tx, &task, &conversation, &ids(2..=3)).unwrap();
        also_name_for_task_tx(&tx, &task, &conversation, &ids(1..=3)).unwrap();
        assert_eq!(named(), ["att_2", "att_3", "att_1"]);

        let full = also_name_for_task_tx(&tx, &task, &conversation, &ids(4..=11)).unwrap_err();
        assert_eq!(
            full.to_string(),
            "A Task takes at most 10 attachments, and this one already has 3."
        );
        let elsewhere = [AttachmentId::from_static("att_other")];
        let unknown = also_name_for_task_tx(&tx, &task, &conversation, &elsewhere);
        assert!(matches!(unknown, Err(NotNamed::Unknown(_))));
        // A turn about a Task can also name what came where the owner asked for it, or to Main.
        let about = |id: &str| nameable(&tx, &id.parse().unwrap(), &elsewhere);
        assert_eq!(about("t").unwrap(), elsewhere);
        assert!(matches!(about("t2"), Err(NotNamed::Unknown(_))));
        assert_eq!(named().len(), 3);
        also_name_for_task_tx(&tx, &task, &conversation, &ids(4..=10)).unwrap();
        assert_eq!(named().len(), 10);
    }

    #[test]
    fn a_copy_has_a_name_that_only_names_a_file() {
        let name = |name: &str, media_type: &str, kind| {
            let attachment = Attachment {
                id: AttachmentId::from_static("att_1"),
                name: name.to_owned(),
                media_type: media_type.to_owned(),
                size: 1,
                kind,
                bytes: AttachmentBytes::Kept,
                quoted: false,
            };
            attachment.file_name()
        };
        let image = AttachmentKind::Image {
            width: 1,
            height: 1,
        };
        let png = |given: &str| name(given, "image/png", image);
        let file = |given: &str| name(given, "application/octet-stream", AttachmentKind::File);

        assert_eq!(png("Screenshot 1@2x.PNG"), "Screenshot 1@2x.PNG");
        assert_eq!(png("photo"), "photo.png");
        assert_eq!(png("really.jpg"), "really.jpg.png");
        assert_eq!(name("a.jpeg", "image/jpeg", image), "a.jpeg");
        assert_eq!(name("a", "image/jpeg", image), "a.jpg");

        assert_eq!(file("report.pdf"), "report.pdf");
        assert_eq!(
            file("a.pdf\"; $(rm -rf ~) `x` '.sh"),
            "a.pdf_ _rm -rf _ _x_ _.sh"
        );
        assert_eq!(file("look @.env\n@b"), "look _.env@b");
        assert_eq!(file("()"), "file");
        let long = file(&format!("{}.pdf", "x".repeat(240)));
        assert!(long.len() < 220 && long.ends_with("x.pdf"));
        assert_eq!(file("\u{4fee}\u{6b63}.txt"), "\u{4fee}\u{6b63}.txt");
    }
}
