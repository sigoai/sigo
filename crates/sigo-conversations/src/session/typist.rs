//! Who types in a terminal, and where they may.

use std::time::Duration;

use sigo_types::id::CliSessionId;
use tokio::time::{Instant, sleep};

use super::{DRAWN_WITHIN, Session, refuse, waits};
use crate::chat::{ChatRefusal, ChatRefusalCode};
use crate::keys::{OwnWords, Seat, asks, is_empty_own_words};
use crate::look::Look;
use crate::model::AskQuestion;

/// How long a field has to look empty. An agent that draws itself again, as in another size, can show
/// the field before the text in it.
const STAYS_EMPTY_FOR: Duration = Duration::from_millis(150);
const LOOK_EVERY: Duration = Duration::from_millis(15);

/// Why a Bot reads and types nothing in a terminal whose agent it was lent.
pub(crate) const ANOTHER_CONVERSATION: &str =
    "The conversation that was lent is not open in this terminal";

/// Who a message or an answer comes from.
#[derive(Debug, Clone, Copy)]
pub(crate) enum Typist<'a> {
    Person {
        replace_draft: bool,
    },
    /// It never replaces what a person has typed. With `only` it types in that conversation and in no
    /// other.
    Bot {
        only: Option<&'a CliSessionId>,
    },
}

impl Typist<'_> {
    pub(super) const fn replaces_draft(self) -> bool {
        matches!(
            self,
            Self::Person {
                replace_draft: true
            }
        )
    }
}

pub(super) fn unsent(draft: String, text: &str) -> ChatRefusal {
    ChatRefusal {
        draft,
        ..refuse(ChatRefusalCode::Draft, text)
    }
}

fn not_readable() -> ChatRefusal {
    refuse(
        ChatRefusalCode::FieldNotReadable,
        "Sigo cannot see whether the terminal has text that was not sent.",
    )
}

/// Succeeds when a Bot may type a message now: the last look showed the whole screen, with an empty
/// message field. Nothing may wait between this and the paste. Whatever cannot be seen counts as text
/// of a person.
pub(super) async fn sees_empty_field(seat: &Seat<'_>) -> Result<(), ChatRefusal> {
    let end = Instant::now() + DRAWN_WITHIN;
    let mut empty_since = None;
    loop {
        match seat.look().await {
            Ok(Look::Ready { draft: None, .. }) => {
                if empty_since.get_or_insert_with(Instant::now).elapsed() >= STAYS_EMPTY_FOR {
                    return Ok(());
                }
            }
            Ok(Look::Ready {
                draft: Some(draft), ..
            }) => return Err(unsent(draft, "The terminal has text that was not sent.")),
            Ok(Look::List(_) | Look::Panel { .. }) => return Err(waits()),
            Ok(Look::Unknown { .. }) | Err(_) => empty_since = None,
        }
        if Instant::now() >= end {
            return Err(not_readable());
        }
        sleep(LOOK_EVERY).await;
    }
}

/// Succeeds when nobody has begun an answer of their own to one of `questions`, as far as a Bot can
/// see now.
pub(super) async fn sees_no_own_words(
    seat: &Seat<'_>,
    questions: &[AskQuestion],
) -> Result<(), ChatRefusal> {
    const TYPES: &str = "Somebody types an answer in the terminal.";
    let keys = &seat.adapter.keys;
    let list = match seat.look().await {
        Ok(Look::List(list)) => list,
        // The keys go to the message field, and the first one brings them to the question.
        Ok(Look::Ready { draft: None, .. }) if keys.focus.is_some() => return Ok(()),
        Ok(Look::Ready {
            draft: Some(draft), ..
        }) => return Err(unsent(draft, TYPES)),
        _ => return Err(not_readable()),
    };
    let question = questions
        .iter()
        .find(|ask| asks(&list, &ask.question))
        .ok_or_else(not_readable)?;
    // The other agents take own words in a field that opens when somebody chooses it.
    if keys.own_words != OwnWords::AfterChoices {
        return Ok(());
    }
    let place = u32::try_from(question.options.len() + 1).ok();
    let row = list.rows.into_iter().find(|row| row.number == place);
    let words = row.ok_or_else(not_readable)?.label;
    if is_empty_own_words(&words) {
        Ok(())
    } else {
        Err(unsent(words, TYPES))
    }
}

impl Session {
    /// Refuses a Bot after a look that got no whole screen: what is known then is from before.
    pub(super) fn sees_a_screen(&self, by: Typist<'_>) -> Result<(), ChatRefusal> {
        match by {
            Typist::Bot { .. } if self.missed => Err(not_readable()),
            _ => Ok(()),
        }
    }

    /// Refuses a Bot whose conversation is not the one in the terminal. Look at the terminal first.
    pub(super) fn may_type_here(&self, by: Typist<'_>) -> Result<(), ChatRefusal> {
        let Typist::Bot { only: Some(only) } = by else {
            return Ok(());
        };
        if self.is_open(only) {
            return Ok(());
        }
        Err(refuse(ChatRefusalCode::Stale, ANOTHER_CONVERSATION))
    }
}
