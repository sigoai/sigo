//! The tool that reads a file of the conversation as text (ADR-0124). Being attached says nothing to
//! the model but the name. What is in a file is untrusted, so reading it taints the turn.

use std::num::NonZeroUsize;

use serde::Deserialize;
use serde_json::{Value, json};
use sigo_types::id::{AttachmentId, BotId, TurnId};
use thiserror::Error;

use super::{
    TurnEngine,
    provider::BrainToolSpec,
    store::ToolExecutionResult,
    taint::wrap_untrusted_content,
    tools::{ExecutedToolOutcome, MAX_TOOL_OUTPUT_BYTES, MAX_TOOL_OUTPUT_LINES},
};
use crate::attachments::{Attachment, AttachmentError, AttachmentKind};

pub(super) const READ_ATTACHMENT: &str = "bot_read_attachment";

pub(super) fn tool() -> BrainToolSpec {
    BrainToolSpec {
        name: READ_ATTACHMENT.to_owned(),
        description: format!(
            "Read a text file that came with a message of this conversation, such as a log. Returns at most {MAX_TOOL_OUTPUT_LINES} lines and {MAX_TOOL_OUTPUT_BYTES} bytes from the line you name, and says where to read on."
        ),
        parameters: json!({
            "type": "object", "additionalProperties": false,
            "properties": {
                "attachmentId": { "type": "string", "description": "The id that Sigo names with the file." },
                "fromLine": { "type": "integer", "minimum": 1, "description": "The first line to read. 1 when it is left out." }
            },
            "required": ["attachmentId"]
        }),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Read {
    attachment_id: AttachmentId,
    from_line: Option<NonZeroUsize>,
}

/// Why a call gets nothing of a file, in words for the model.
#[derive(Debug, PartialEq, Eq, Error)]
enum ReadRefusal {
    #[error(
        "Give the attachmentId that Sigo names with the file, and fromLine as a whole number from 1."
    )]
    Arguments,
    /// Also for one of another conversation: the two must not read differently.
    #[error("This attachment is not in this conversation.")]
    NotHere,
    #[error("This attachment is no longer on this computer.")]
    NotKept,
    #[error("Sigo could not read this file. Try again.")]
    Unreadable,
    #[error("\"{0}\" is an image. This tool reads text files only.")]
    Image(String),
    #[error(
        "You cannot open \"{0}\": it is not a text file. You can give it to an agent with a Task."
    )]
    NotText(String),
    #[error("\"{0}\" is empty.")]
    Empty(String),
    #[error("\"{name}\" has {total} lines. There is no line {from}.")]
    PastTheEnd {
        name: String,
        total: usize,
        from: usize,
    },
}

impl From<AttachmentError> for ReadRefusal {
    fn from(error: AttachmentError) -> Self {
        match error {
            AttachmentError::NotFound => Self::NotHere,
            AttachmentError::NotKept => Self::NotKept,
            error => {
                tracing::warn!(%error, "An attachment could not be read for a Bot");
                Self::Unreadable
            }
        }
    }
}

impl TurnEngine {
    pub(super) async fn read_attachment(
        &self,
        bot: &BotId,
        turn: &TurnId,
        args: &Value,
    ) -> ExecutedToolOutcome {
        let answer = self.text_of_attachment(bot, turn, args).await;
        // A refusal has nothing of the file in it.
        let tainted_output = answer.is_ok();
        let (text, is_error) = match answer {
            Ok(text) => (text, false),
            Err(why) => (why.to_string(), true),
        };
        ExecutedToolOutcome {
            result: ToolExecutionResult {
                text,
                is_error,
                details: None,
            },
            memory_receipt: None,
            documents_updated: false,
            tainted_output,
        }
    }

    async fn text_of_attachment(
        &self,
        bot: &BotId,
        turn: &TurnId,
        args: &Value,
    ) -> Result<String, ReadRefusal> {
        let read = Read::deserialize(args).map_err(|_| ReadRefusal::Arguments)?;
        let turn = self.core.turn_store.get_turn(turn).await;
        let turn = turn.map_err(AttachmentError::from)?;
        let turn = turn.filter(|turn| turn.bot_id == *bot);
        let conversation = turn.ok_or(AttachmentError::NotFound)?.conversation_id;
        let attachments = &self.core.attachments;
        let (attachment, bytes) = attachments
            .read_original(bot, &conversation, &read.attachment_id)
            .await?;
        let from = read.from_line.map_or(1, NonZeroUsize::get);
        read_lines(&attachment, &bytes, from)
    }
}

/// What the model gets of a file, or why it gets nothing.
fn read_lines(attachment: &Attachment, bytes: &[u8], from: usize) -> Result<String, ReadRefusal> {
    let name = attachment.spoken_name();
    if matches!(attachment.kind, AttachmentKind::Image { .. }) {
        return Err(ReadRefusal::Image(name));
    }
    let Some(text) = as_text(bytes) else {
        return Err(ReadRefusal::NotText(name));
    };
    let lines: Vec<&str> = text.split_inclusive('\n').collect();
    let total = lines.len();
    if total == 0 {
        return Err(ReadRefusal::Empty(name));
    }
    let Some(rest) = lines.get(from - 1..).filter(|rest| !rest.is_empty()) else {
        return Err(ReadRefusal::PastTheEnd { name, total, from });
    };

    let mut size = 0;
    let fitting = rest.iter().take(MAX_TOOL_OUTPUT_LINES).take_while(|line| {
        size += line.len();
        size <= MAX_TOOL_OUTPUT_BYTES
    });
    let count = fitting.count();
    let (part, last, cut) = if count == 0 {
        let line = rest.first().copied().unwrap_or_default();
        let end = line.floor_char_boundary(MAX_TOOL_OUTPUT_BYTES);
        let part = line.get(..end).unwrap_or_default().to_owned();
        let cut = " This line is longer than you can read, and only its beginning is here.";
        (part, from, cut)
    } else {
        let part = rest.iter().take(count).copied().collect();
        (part, from + count - 1, "")
    };
    let next = if last < total {
        format!("Read on from line {}.", last + 1)
    } else {
        "This is the end of the file.".to_owned()
    };
    let source = format!("attachment:{}", attachment.id);
    let wrapped = wrap_untrusted_content(&part, Some(&source)).wrapped;
    Ok(format!(
        "Lines {from} to {last} of {total} of \"{name}\".{cut} {next}\n{wrapped}"
    ))
}

/// Valid UTF-8 that is meant to be read. A PDF or an archive can be valid UTF-8 too, and nothing in it
/// is looked at beyond that.
fn as_text(bytes: &[u8]) -> Option<&str> {
    if bytes.starts_with(b"%PDF-") || bytes.contains(&0) {
        return None;
    }
    let text = std::str::from_utf8(bytes).ok()?;
    Some(text.strip_prefix('\u{feff}').unwrap_or(text))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::attachments::AttachmentBytes;

    fn read(bytes: &[u8], from: usize) -> Result<String, ReadRefusal> {
        let file = Attachment {
            id: AttachmentId::from_static("att_1"),
            name: "app\".log".to_owned(),
            media_type: "application/octet-stream".to_owned(),
            size: bytes.len() as u64,
            kind: AttachmentKind::File,
            bytes: AttachmentBytes::Kept,
            quoted: false,
        };
        read_lines(&file, bytes, from)
    }

    /// The first line of an answer, and what stands inside the fence.
    fn parts(answer: &str) -> (&str, &str) {
        let (head, rest) = answer.split_once('\n').unwrap();
        let (_, rest) = rest.split_once("source=\"attachment:att_1\">\n").unwrap();
        (head, rest.rsplit_once("\n</untrusted_content").unwrap().0)
    }

    #[test]
    fn a_part_ends_at_a_whole_line_within_both_limits() {
        // 100 bytes for each line, so 327 of them fit.
        let line = format!("{}\n", "x".repeat(99));
        let answer = read(line.repeat(400).as_bytes(), 1).unwrap();
        let (head, text) = parts(&answer);
        assert_eq!(
            head,
            "Lines 1 to 327 of 400 of \"app.log\". Read on from line 328."
        );
        assert_eq!(text.len(), 32_700);
        let answer = read(line.repeat(400).as_bytes(), 328).unwrap();
        let (head, text) = parts(&answer);
        assert_eq!(
            head,
            "Lines 328 to 400 of 400 of \"app.log\". This is the end of the file."
        );
        assert_eq!(text.len(), 7_300);
    }

    #[test]
    fn a_line_that_is_too_long_is_cut_at_a_character_and_does_not_hide_the_next_one() {
        let long = format!("{}\nshort", "\u{4f60}".repeat(20_000));
        let answer = read(long.as_bytes(), 1).unwrap();
        let (head, text) = parts(&answer);
        assert_eq!(
            head,
            "Lines 1 to 1 of 2 of \"app.log\". This line is longer than you can read, and only its \
             beginning is here. Read on from line 2."
        );
        assert_eq!(text, "\u{4f60}".repeat(10_922));
        assert_eq!(parts(&read(long.as_bytes(), 2).unwrap()).1, "short");
    }

    #[test]
    fn what_is_no_text_is_not_opened() {
        let cannot = "You cannot open \"app.log\": it is not a text file. You can give it to an agent \
                      with a Task.";
        // The first and the third are valid UTF-8.
        for bytes in [&b"%PDF-1.7\n1 0 obj"[..], b"caf\xe9", b"PK\x03\x04\x00\x00"] {
            assert_eq!(read(bytes, 1).unwrap_err().to_string(), cannot);
        }
        assert_eq!(
            read(b"", 1).unwrap_err().to_string(),
            "\"app.log\" is empty."
        );
        assert_eq!(
            read(b"a\nb\n", 3).unwrap_err().to_string(),
            "\"app.log\" has 2 lines. There is no line 3."
        );
        assert_eq!(parts(&read("\u{feff}a".as_bytes(), 1).unwrap()).1, "a");
    }
}
