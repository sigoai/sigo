//! The tool by which a Bot lists the conversations with its owner by title and reads one
//! (ADR-0116). Nothing of another conversation is in a prompt until this tool is called, and an
//! Outside conversation is never listed or read.

use std::collections::HashSet;
use std::fmt::Write as _;

use serde_json::Value;
use sigo_types::id::{BotId, ConversationId, TurnId};
use sigo_types::time::{UnixMs, format_rfc3339_millis};

use super::answered;
use crate::ConversationKind;
use crate::turn_machine::OwnerScope;
use crate::turns::TurnEngine;
use crate::turns::provider::BrainToolSpec;
use crate::turns::store::ConversationPart;
use crate::turns::taint::wrap_untrusted_content;
use crate::turns::tools::ExecutedToolOutcome;

pub(in crate::turns) const READ_CONVERSATIONS: &str = "bot_read_conversations";

/// How many characters of messages one read returns at most: as much as one Routine report.
const READ_CHARS: usize = 8192;
/// How many Side conversations one list names.
const LISTED_SIDE: usize = 30;
/// How many Routine conversations one list names.
const LISTED_ROUTINE: usize = 10;
/// How many of the newest Routine hits a list looks through.
const HITS_SEARCHED: u32 = 200;

pub(in crate::turns) fn read_tool() -> BrainToolSpec {
    BrainToolSpec {
        name: READ_CONVERSATIONS.to_owned(),
        description: format!(
            "List this Bot's conversations with its owner by title, or read one of them. Use it \
             when the owner refers to another conversation. Without conversationId it returns \
             the list with the ID of each conversation, and search keeps the titles that contain \
             it. With conversationId it returns the newest messages of that conversation, at \
             most {READ_CHARS} characters, and says how many earlier messages are left; before \
             continues with those. Reading a Routine conversation makes this turn untrusted."
        ),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "conversationId": { "type": "string" },
                "before": { "type": "integer", "minimum": 1 },
                "search": { "type": "string" }
            },
            "additionalProperties": false
        }),
    }
}

/// A text argument that the model filled in.
fn text<'a>(args: &'a Value, name: &str) -> Option<&'a str> {
    let given = args.get(name)?.as_str()?.trim();
    (!given.is_empty()).then_some(given)
}

fn time(at: i64) -> String {
    format_rfc3339_millis(UnixMs(at))
}

impl TurnEngine {
    /// Lists the conversations of the Bot with its owner, or reads a part of one.
    pub(in crate::turns) async fn read_conversations(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        args: &Value,
        kind: ConversationKind,
    ) -> ExecutedToolOutcome {
        if !kind.owner_talks() {
            return answered("This tool is unavailable in this conversation.", true);
        }
        let read = if let Some(id) = text(args, "conversationId") {
            let before = args.get("before").and_then(Value::as_u64);
            let before = before.map(|seq| u32::try_from(seq).unwrap_or(u32::MAX));
            self.read_conversation(bot_id, id, before).await
        } else {
            let search = text(args, "search").map(str::to_lowercase);
            self.list_conversations(bot_id, turn_id, search.as_deref())
                .await
                .map(|list| answered(list, false))
        };
        read.unwrap_or_else(|error| {
            tracing::warn!(%bot_id, %error, "The conversations of a Bot could not be read");
            answered("Sigo could not read the conversations. Try again.", true)
        })
    }

    /// The Routine conversations of the Bot that exist, newest first, each with the name of its
    /// Routine and the time of its hit. Routines own those names.
    async fn routine_conversations(
        &self,
        bot_id: &BotId,
    ) -> Result<Vec<sigo_routines::HitConversation>, sigo_store::StoreError> {
        let Some(routines) = &self.ports.routines else {
            return Ok(Vec::new());
        };
        let existing: HashSet<ConversationId> = self
            .core
            .turn_store
            .routine_conversations(bot_id)
            .await?
            .into_iter()
            .collect();
        let hits = routines.hit_conversations(bot_id, HITS_SEARCHED).await;
        let hits = hits.map_err(|error| std::io::Error::other(error.to_string()))?;
        Ok(hits
            .into_iter()
            .filter(|hit| existing.contains(&hit.conversation_id))
            .collect())
    }

    async fn list_conversations(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        search: Option<&str>,
    ) -> Result<String, sigo_store::StoreError> {
        let store = &self.core.turn_store;
        let here = store
            .get_turn(turn_id)
            .await?
            .map(|turn| turn.conversation_id);
        let wanted =
            |title: &str| search.is_none_or(|search| title.to_lowercase().contains(search));
        let here = |id: &ConversationId| {
            if here.as_ref() == Some(id) {
                ", this conversation"
            } else {
                ""
            }
        };
        let mut list = String::from(
            "The conversations of this Bot with its owner. Read one with conversationId.\n",
        );
        let (mut side, mut unlisted) = (0usize, 0usize);
        for conversation in store.owner_conversations(bot_id).await? {
            let id = &conversation.id;
            if conversation.scope == OwnerScope::Main {
                let _ = writeln!(list, "- Main conversation [{id}]{}", here(id));
                continue;
            }
            if !wanted(&conversation.title) {
                continue;
            }
            if side == LISTED_SIDE {
                unlisted += 1;
                continue;
            }
            side += 1;
            let _ = writeln!(
                list,
                "- {} [{id}], last message {}{}{}",
                conversation.title,
                time(conversation.last_activity_at),
                if conversation.archived_at.is_some() {
                    ", archived"
                } else {
                    ""
                },
                here(id)
            );
        }
        if unlisted > 0 {
            let _ = writeln!(
                list,
                "{unlisted} more Side conversations are not listed. Narrow the list with search."
            );
        }
        let routine = self.routine_conversations(bot_id).await?;
        let routine: Vec<_> = routine.iter().filter(|hit| wanted(&hit.name)).collect();
        if !routine.is_empty() {
            list.push_str(
                "Routine conversations. They hold text from outside, so reading one makes this \
                 turn untrusted:\n",
            );
            for hit in routine.iter().take(LISTED_ROUTINE) {
                let (id, at) = (&hit.conversation_id, time(hit.created_at));
                let _ = writeln!(list, "- {} [{id}], started {at}", hit.name);
            }
            if let Some(unlisted) = routine.len().checked_sub(LISTED_ROUTINE).filter(|n| *n > 0) {
                let _ = writeln!(
                    list,
                    "{unlisted} earlier Routine conversations are not listed. Narrow the list \
                     with search."
                );
            }
        }
        Ok(list)
    }

    async fn read_conversation(
        &self,
        bot_id: &BotId,
        id: &str,
        before: Option<u32>,
    ) -> Result<ExecutedToolOutcome, sigo_store::StoreError> {
        let part = match id.parse::<ConversationId>() {
            Ok(id) => self
                .core
                .turn_store
                .read_part(bot_id, &id, before, READ_CHARS)
                .await?
                .map(|part| (id, part)),
            Err(_) => None,
        };
        let Some((id, part)) = part else {
            return Ok(answered(
                "No conversation of this Bot with its owner has that ID. Call without \
                 conversationId for the list.",
                true,
            ));
        };
        let name = match part.scope {
            OwnerScope::Main => "Main conversation".to_owned(),
            OwnerScope::Side => format!("Side conversation \"{}\"", part.title),
            OwnerScope::Task => "Task conversation".to_owned(),
            OwnerScope::Routine => {
                let hits = self.routine_conversations(bot_id).await?;
                match hits.iter().find(|hit| hit.conversation_id == id) {
                    Some(hit) => format!("Routine conversation \"{}\"", hit.name),
                    None => "Routine conversation".to_owned(),
                }
            }
        };
        Ok(render(&name, &part, before))
    }
}

/// A part of a conversation as the model reads it. Messages of a turn that held text from
/// outside stay data: they are fenced, and the turn that reads them is tainted from then on.
fn render(name: &str, part: &ConversationPart, before: Option<u32>) -> ExecutedToolOutcome {
    let archived = if part.archived { ", archived" } else { "" };
    let Some(first) = part.messages.first() else {
        let none = match before {
            Some(before) => format!("{name}{archived} has no messages before {before}."),
            None => format!("{name}{archived} has no messages."),
        };
        return answered(none, false);
    };
    let mut messages = String::new();
    for message in &part.messages {
        let who = if !message.from_owner {
            "Bot"
        } else if part.scope == OwnerScope::Routine && part.earlier == 0 && message.seq == first.seq
        {
            "Routine instructions"
        } else {
            "Owner"
        };
        let (seq, at) = (message.seq, time(message.created_at));
        let _ = writeln!(messages, "[{seq}] {at} {who}: {}", message.text);
    }
    let untrusted = part.messages.iter().any(|message| message.untrusted);
    if untrusted {
        let source = match part.scope {
            OwnerScope::Routine => "routine conversation",
            OwnerScope::Task => "Task conversation",
            OwnerScope::Main | OwnerScope::Side => "conversation",
        };
        messages = wrap_untrusted_content(messages.trim_end(), Some(source)).wrapped;
        messages.push('\n');
    }
    let left = match part.earlier {
        0 => "This is the beginning of the conversation.".to_owned(),
        earlier => format!(
            "{earlier} earlier messages are not shown. Read them with before={}.",
            first.seq
        ),
    };
    let mut outcome = answered(format!("{name}{archived}\n{messages}{left}"), false);
    outcome.tainted_output = untrusted;
    outcome
}
