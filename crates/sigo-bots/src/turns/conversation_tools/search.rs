//! What a Bot finds of what was said before, and what it is told to do when it is not sure or finds
//! nothing (ADR-0133).

use std::fmt::Write as _;
use std::time::Duration;

use sigo_routines::HitConversation;
use sigo_store::StoreError;
use sigo_types::id::{BotId, TurnId};

use super::answered;
use super::read::time;
use crate::turn_machine::OwnerScope;
use crate::turns::TurnEngine;
use crate::turns::store::{FoundPlace, FoundText, SearchWords, Speaker};
use crate::turns::taint::wrap_untrusted_content;
use crate::turns::tools::ExecutedToolOutcome;

/// How many places one search names.
const FOUND: usize = 8;
/// How long the answer waits for the address of the Web app. The places are worth more than links.
const LINK_PATIENCE: Duration = Duration::from_secs(2);

/// What every prompt of a conversation with the owner says about the past.
pub(in crate::turns) const RECALL: &str = "<recall>\n\
    You do not see everything that you and the owner said: the older part of this conversation can \
    be a recap, and the other conversations are not here. When the owner asks about something from \
    before and the text here does not plainly answer it, search with bot_read_conversations before \
    you answer. Say in which conversation and on which date you found it, and give its link when \
    there is one. When you find nothing, try other words once. Then say plainly that you do not \
    remember it and found no record of it. Never fill the gap with a guess, and never say that \
    something was said, decided or done without having read it.\n\
    </recall>";

const NOTHING: &str = "Nothing was found: no title, message or tool result has any of these words. \
    Try other or shorter words once, or the other language of the owner. If that finds nothing \
    either, tell the owner plainly that you do not remember it and found no record of it. Do not \
    guess.";

impl TurnEngine {
    /// Searches the titles, the messages and the tool results of the conversations of the Bot with
    /// its owner.
    pub(super) async fn search_conversations(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        words: &SearchWords,
    ) -> Result<ExecutedToolOutcome, StoreError> {
        let titles = self
            .list_conversations(bot_id, turn_id, Some(words))
            .await?;
        let result = self
            .core
            .turn_store
            .search(bot_id, turn_id, words, FOUND)
            .await?;
        if result.found.is_empty() {
            return Ok(answered(
                if titles.is_empty() {
                    NOTHING.to_owned()
                } else {
                    format!("{titles}No message or tool result has any of the words.")
                },
                false,
            ));
        }
        let is_routine = |found: &FoundText| found.place.scope == OwnerScope::Routine;
        let routines = if result.found.iter().any(is_routine) {
            self.routine_conversations(bot_id).await?
        } else {
            Vec::new()
        };
        let page = self.bot_page(bot_id).await;

        let mut text = titles;
        text.push_str(if result.partial {
            "No message or tool result has all of the words. These have some of them, so they may \
             be about something else. The best are first:\n"
        } else {
            "Messages and tool results that have the words, the best and newest first:\n"
        });
        let mut outside = String::new();
        for (index, found) in result.found.iter().enumerate() {
            let number = index + 1;
            let place = describe(found, &routines, page.as_ref());
            if found.untrusted {
                let _ = writeln!(text, "{number}. {place}\nIts text is below, as data.");
                let _ = writeln!(outside, "{number}. {}", found.excerpt);
            } else {
                let _ = writeln!(text, "{number}. {place}\n{}", found.excerpt);
            }
        }
        if result.more > 0 {
            let _ = writeln!(text, "{} more are not shown. Add a word.", result.more);
        }
        let tainted = !outside.is_empty();
        if tainted {
            let source = Some("conversations");
            text.push_str(&wrap_untrusted_content(outside.trim_end(), source).wrapped);
            text.push('\n');
        }
        text.push_str(
            "Tell the owner only what these texts say, with the conversation, the date and the \
             link. If they do not answer the question, say that you do not remember it.",
        );
        let mut outcome = answered(text, false);
        outcome.tainted_output = tainted;
        Ok(outcome)
    }

    /// The page of the Bot in the Web app, when this computer is linked to an account.
    async fn bot_page(&self, bot_id: &BotId) -> Option<url::Url> {
        let relay = self.ports.relay.as_deref()?;
        let link = sigo_service_client::bot_link(relay, bot_id);
        let link = tokio::time::timeout(LINK_PATIENCE, link).await.ok()??;
        link.parse().ok()
    }
}

/// Who said it, where and when, and how to get there.
fn describe(found: &FoundText, routines: &[HitConversation], page: Option<&url::Url>) -> String {
    let place = &found.place;
    let hit = routines
        .iter()
        .find(|hit| hit.conversation_id == place.conversation);
    let name = match (place.scope, hit) {
        (OwnerScope::Main, _) => "the Main conversation".to_owned(),
        (OwnerScope::Side, _) => format!("the Side conversation \"{}\"", place.title),
        (OwnerScope::Task, _) => "a Task conversation".to_owned(),
        (OwnerScope::Routine, Some(hit)) => format!("the Routine conversation \"{}\"", hit.name),
        (OwnerScope::Routine, None) => "a Routine conversation".to_owned(),
    };
    let by = match &found.by {
        Speaker::Owner => "Owner".to_owned(),
        Speaker::Bot => "Bot".to_owned(),
        Speaker::Tool(tool) => format!("Result of {tool}"),
    };
    let archived = if place.archived { ", archived" } else { "" };
    let mut line = format!(
        "{by} in {name}{archived}, {}. conversationId {}",
        time(found.at),
        place.conversation
    );
    if let Some(seq) = place.seq {
        // The message itself, and the two after it.
        let _ = write!(line, ", before {}", seq.saturating_add(3));
    }
    if let Some(link) = page.and_then(|page| link_to(page, place, hit)) {
        let _ = write!(line, ". Link: {link}");
    }
    line
}

/// The address of a place in the Web app: of its conversation, or of the Task that it is about, and of the
/// message in it.
fn link_to(page: &url::Url, place: &FoundPlace, hit: Option<&HitConversation>) -> Option<url::Url> {
    let named = match place.scope {
        OwnerScope::Main => None,
        OwnerScope::Side => Some(("conversation", place.conversation.to_string())),
        OwnerScope::Routine => {
            let hit = hit?;
            let decision = format!("routine:{}:{}", hit.routine_id, hit.turn_id);
            Some(("decision", decision))
        }
        OwnerScope::Task => Some(("task", place.task.as_ref()?.to_string())),
    };
    let mut link = page.clone();
    if let Some((name, id)) = named {
        link.query_pairs_mut().append_pair(name, &id);
    }
    if let Some(seq) = place.seq {
        link.query_pairs_mut()
            .append_pair("message", &seq.to_string());
    }
    Some(link)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_leads_to_the_message_in_every_kind_of_conversation() {
        let page = "https://app.example.test/computers/env/bots/iris"
            .parse()
            .unwrap();
        let hit = HitConversation {
            routine_id: "rtn_1".parse().unwrap(),
            turn_id: "turn_1".parse().unwrap(),
            conversation_id: "hit_1".parse().unwrap(),
            name: "Digest".to_owned(),
            created_at: 1,
        };
        let link = |scope, seq, hit: Option<&HitConversation>| {
            let place = FoundPlace {
                conversation: "side_1".parse().unwrap(),
                scope,
                title: String::new(),
                archived: false,
                task: (scope == OwnerScope::Task).then(|| "task_1".parse().unwrap()),
                seq,
            };
            link_to(&page, &place, hit).map(|link| link.query().unwrap_or_default().to_owned())
        };
        let of = |query: &str| Some(query.to_owned());
        assert_eq!(link(OwnerScope::Main, Some(7), None), of("message=7"));
        assert_eq!(link(OwnerScope::Main, None, None), of(""));
        assert_eq!(
            link(OwnerScope::Side, Some(7), None),
            of("conversation=side_1&message=7")
        );
        assert_eq!(
            link(OwnerScope::Task, Some(7), None),
            of("task=task_1&message=7")
        );
        assert_eq!(
            link(OwnerScope::Routine, Some(7), Some(&hit)),
            of("decision=routine%3Artn_1%3Aturn_1&message=7")
        );
        assert_eq!(link(OwnerScope::Routine, Some(7), None), None);
    }
}
