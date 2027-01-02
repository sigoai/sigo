//! The search through everything that a Bot and its owner said to each other, and through what the
//! tools of the Bot gave back in those conversations (ADR-0133).
//!
//! It reads the messages themselves and keeps no index. An FTS5 index finds no Chinese word of one
//! or two characters, and it is several times larger than the messages.

use std::cmp::Reverse;

use rusqlite::{Connection, params};
use sigo_store::{StoreError, row_id, row_optional_id};
use sigo_types::id::{BotId, ConversationId, TaskId, ToolCallId, TurnId};

use super::reading::{UNTRUSTED_ITEM, column, said};
use crate::turn_machine::OwnerScope;
use crate::turns::{attachment_text, connector_calls, conversation_tools, memory_tool};

/// How many words of one search count.
const MAX_WORDS: usize = 8;
/// How many characters of a message or a tool result one place shows.
const EXCERPT_CHARS: usize = 600;
/// How many of them come before the first word that was found.
const EXCERPT_LEAD: usize = 150;
/// How much of a tool result is kept: its beginning, and its end where errors stand. The table
/// checks the sum of the three.
const SUMMARY_CHARS: usize = 2000;
const SUMMARY_HEAD: usize = 1500;
const SUMMARY_TAIL: usize = 490;

/// Tools whose results are not kept to be searched. They repeat what has a place of its own, where
/// its owner can change it, and the text of an Attachment belongs to one conversation (ADR-0124).
/// A note that was forgotten must not be found in the result of the call that wrote it. The
/// migrations `tool_summaries` and `memory_changes` name the same ones.
const NOT_KEPT: [&str; 8] = [
    conversation_tools::READ_CONVERSATIONS,
    "routine_read_reports",
    attachment_text::READ_ATTACHMENT,
    "bot_read_materials",
    memory_tool::UPDATE_MEMORY,
    "read_skill",
    connector_calls::SEARCH_TOOLS,
    conversation_tools::NAME_CONVERSATION,
];

/// What to look for. Upper and lower case are the same. A word is found anywhere in a text, because
/// Chinese has no space between words.
#[derive(Debug, Clone)]
pub(crate) struct SearchWords(Vec<String>);

/// How well a text answers a search. The better one is the greater one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Score {
    words: usize,
    /// How many of them begin a word of the text: `port` in `ports`, and not in `report`.
    begins: usize,
}

impl SearchWords {
    /// `None` when nothing is left to look for.
    pub(crate) fn parse(query: &str) -> Option<Self> {
        let query = query.to_lowercase();
        let mut words: Vec<String> = Vec::new();
        let split = |c: char| c.is_whitespace() || matches!(c, ',' | '\u{ff0c}' | '\u{3001}');
        for word in query.split(split) {
            let word = word.trim_matches(|c| matches!(c, '"' | '\'' | '\u{201c}' | '\u{201d}'));
            if !word.is_empty() && !words.iter().any(|known| known == word) {
                words.push(word.to_owned());
            }
        }
        words.truncate(MAX_WORDS);
        (!words.is_empty()).then_some(Self(words))
    }

    pub(crate) fn all_in(&self, text: &str) -> bool {
        let text = text.to_lowercase();
        self.0.iter().all(|word| text.contains(word))
    }

    fn score(&self, text: &str) -> Option<Score> {
        let text = text.to_lowercase();
        let mut score = Score {
            words: 0,
            begins: 0,
        };
        for word in &self.0 {
            let mut found = text.match_indices(word.as_str()).peekable();
            if found.peek().is_none() {
                continue;
            }
            score.words += 1;
            let is_inner = |c: char| c.is_alphabetic() && !is_cjk(c);
            if !word.starts_with(is_inner) || found.any(|(at, _)| !text[..at].ends_with(is_inner)) {
                score.begins += 1;
            }
        }
        (score.words > 0).then_some(score)
    }

    /// The part of `text` around the first word that it has.
    fn excerpt(&self, text: &str) -> String {
        let lower = text.to_lowercase();
        let first = self.0.iter().filter_map(|word| lower.find(word.as_str()));
        let before = first.min().map_or(0, |at| lower[..at].chars().count());
        let length = text.chars().count();
        let latest = length.saturating_sub(EXCERPT_CHARS);
        let start = before.saturating_sub(EXCERPT_LEAD).min(latest);
        let part: String = text.chars().skip(start).take(EXCERPT_CHARS).collect();
        let open = if start > 0 { "[...] " } else { "" };
        let end = start + EXCERPT_CHARS < length;
        format!("{open}{}{}", part.trim(), if end { " [...]" } else { "" })
    }
}

/// Scripts that are written without spaces between words.
fn is_cjk(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}'
        | '\u{20000}'..='\u{3ffff}')
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Speaker {
    Owner,
    Bot,
    /// A tool gave it back to the Bot.
    Tool(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FoundPlace {
    pub conversation: ConversationId,
    pub scope: OwnerScope,
    /// Empty unless it is a Side conversation.
    pub title: String,
    pub archived: bool,
    /// The Task that a Task conversation is about.
    pub task: Option<TaskId>,
    /// The message, or the first one of the turn whose tool gave the text back.
    pub seq: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FoundText {
    pub place: FoundPlace,
    pub by: Speaker,
    pub at: i64,
    pub excerpt: String,
    /// See [`super::reading::ReadMessage::untrusted`].
    pub untrusted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SearchResult {
    /// The best ones first, and the newest of equally good ones.
    pub found: Vec<FoundText>,
    /// No text has all the words; `found` has some of them.
    pub partial: bool,
    /// How many more there are.
    pub more: usize,
}

#[derive(Clone, Copy)]
enum Row {
    Item(i64),
    Summary(i64),
}

/// Searches the conversations of `bot` with its owner. `except` is the turn that asks: its own
/// message holds the words that it looks for. Both queries start from `kind = 'owner'`, so nothing
/// of an Outside conversation or of another Bot is read.
pub(crate) fn search_conn(
    conn: &Connection,
    bot: &BotId,
    except: &TurnId,
    words: &SearchWords,
    limit: usize,
) -> Result<SearchResult, StoreError> {
    let mut hits: Vec<(Score, i64, Row)> = Vec::new();
    let mut items = conn.prepare(
        "SELECT i.rowid, i.kind, i.payload_json, i.created_at
         FROM bot_conversations c JOIN bot_conversation_items i ON i.conversation_id = c.id
         WHERE c.bot_id = ?1 AND c.kind = 'owner'
           AND i.kind IN ('user_message', 'assistant_message') AND i.turn_id IS NOT ?2",
    )?;
    let mut rows = items.query([bot.as_str(), except.as_str()])?;
    while let Some(row) = rows.next()? {
        let text = said(column(row, 1)?, column(row, 2)?).text;
        if let Some(score) = words.score(&text) {
            hits.push((score, row.get(3)?, Row::Item(row.get(0)?)));
        }
    }
    let mut summaries = conn.prepare(
        "SELECT s.rowid, s.summary, s.created_at
         FROM bot_conversations c JOIN bot_tool_summaries s ON s.conversation_id = c.id
         WHERE c.bot_id = ?1 AND c.kind = 'owner' AND s.turn_id <> ?2",
    )?;
    let mut rows = summaries.query([bot.as_str(), except.as_str()])?;
    while let Some(row) = rows.next()? {
        if let Some(score) = words.score(column(row, 1)?) {
            hits.push((score, row.get(2)?, Row::Summary(row.get(0)?)));
        }
    }
    hits.sort_by_key(|(score, at, _)| Reverse((*score, *at)));
    let best = hits.first().map_or(0, |(score, ..)| score.words);
    let partial = best > 0 && best < words.0.len();
    // A text with fewer words says less than one that has them all.
    hits.retain(|(score, ..)| score.words == best);
    let more = hits.len().saturating_sub(limit);
    hits.truncate(limit);
    let found = hits
        .into_iter()
        .map(|(_, _, row)| found_text(conn, row, words))
        .collect::<Result<_, _>>()?;
    Ok(SearchResult {
        found,
        partial,
        more,
    })
}

fn found_text(conn: &Connection, row: Row, words: &SearchWords) -> Result<FoundText, StoreError> {
    let (sql, id) = match row {
        Row::Item(id) => (
            format!(
                "SELECT c.id, c.scope, COALESCE(c.title, ''), c.archived_at IS NOT NULL, i.seq,
                    i.created_at, {UNTRUSTED_ITEM}, i.kind, i.payload_json, c.task_id
                 FROM bot_conversation_items i JOIN bot_conversations c ON c.id = i.conversation_id
                 WHERE i.rowid = ?1 AND c.kind = 'owner'"
            ),
            id,
        ),
        Row::Summary(id) => (
            "SELECT c.id, c.scope, COALESCE(c.title, ''), c.archived_at IS NOT NULL,
                (SELECT MIN(i.seq) FROM bot_conversation_items i
                 WHERE i.conversation_id = c.id AND i.turn_id = s.turn_id
                   AND i.kind IN ('user_message', 'assistant_message')),
                s.created_at,
                c.scope IN ('routine', 'task')
                    OR COALESCE((SELECT t.tainted FROM bot_turns t WHERE t.id = s.turn_id), 1),
                s.tool_name, s.summary, c.task_id
             FROM bot_tool_summaries s JOIN bot_conversations c ON c.id = s.conversation_id
             WHERE s.rowid = ?1 AND c.kind = 'owner'"
                .to_owned(),
            id,
        ),
    };
    Ok(conn.query_row(&sql, [id], |found| {
        let (kind, stored): (String, String) = (found.get(7)?, found.get(8)?);
        let mut untrusted = found.get(6)?;
        let (by, text) = match row {
            Row::Item(_) => {
                let said = said(&kind, &stored);
                untrusted |= said.foreign;
                let by = if said.from_owner {
                    Speaker::Owner
                } else {
                    Speaker::Bot
                };
                (by, said.text)
            }
            Row::Summary(_) => (Speaker::Tool(kind), without_fences(&stored)),
        };
        Ok(FoundText {
            place: FoundPlace {
                conversation: row_id(found, 0)?,
                scope: OwnerScope::parse(&found.get::<_, String>(1)?)
                    .ok_or(rusqlite::Error::InvalidQuery)?,
                title: found.get(2)?,
                archived: found.get(3)?,
                task: row_optional_id(found, 9)?,
                seq: found.get(4)?,
            },
            by,
            at: found.get(5)?,
            excerpt: words.excerpt(&text),
            untrusted,
        })
    })?)
}

/// A kept result without the lines that fenced it for the turn that got it. What is found gets a
/// fence of its own.
fn without_fences(summary: &str) -> String {
    let is_fence = |line: &&str| {
        let line = line.trim_start();
        line.starts_with(crate::turns::taint::UNTRUSTED_NOTICE)
            || line.starts_with("<untrusted_content nonce=")
            || line.starts_with("</untrusted_content nonce=")
    };
    let kept: Vec<&str> = summary.lines().filter(|line| !is_fence(line)).collect();
    kept.join("\n")
}

/// Keeps a short form of what a tool gave back, in the transaction that commits the result. A turn
/// of an Outside conversation keeps none.
pub(super) fn save_summary_tx(
    conn: &Connection,
    turn: &TurnId,
    call: &ToolCallId,
    tool: &str,
    result: &str,
    now_ms: i64,
) -> Result<(), StoreError> {
    if NOT_KEPT.contains(&tool) || result.trim().is_empty() {
        return Ok(());
    }
    let length = result.chars().count();
    let summary = if length <= SUMMARY_CHARS {
        result.to_owned()
    } else {
        let head: String = result.chars().take(SUMMARY_HEAD).collect();
        let tail: String = result.chars().skip(length - SUMMARY_TAIL).collect();
        format!("{head}\n[...]\n{tail}")
    };
    conn.execute(
        "INSERT OR REPLACE INTO bot_tool_summaries
            (bot_id, conversation_id, call_id, turn_id, tool_name, summary, created_at)
         SELECT c.bot_id, c.id, ?2, t.id, ?3, ?4, ?5
         FROM bot_turns t JOIN bot_conversations c ON c.id = t.conversation_id
         WHERE t.id = ?1 AND c.kind = 'owner'",
        params![turn.as_str(), call.as_str(), tool, summary, now_ms],
    )?;
    Ok(())
}

impl super::TurnStore {
    /// See [`search_conn`].
    pub(crate) async fn search(
        &self,
        bot: &BotId,
        except: &TurnId,
        words: &SearchWords,
        limit: usize,
    ) -> Result<SearchResult, StoreError> {
        let (bot, except, words) = (bot.clone(), except.clone(), words.clone());
        self.sqlite
            .read_async(move |conn| {
                // One view of the store for the search and for what it then reads of each place.
                let tx = conn.unchecked_transaction()?;
                search_conn(&tx, &bot, &except, &words, limit)
            })
            .await
    }
}

#[cfg(test)]
#[path = "searching_tests.rs"]
mod tests;
