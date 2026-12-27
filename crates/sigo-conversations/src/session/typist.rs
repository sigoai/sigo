//! Who types in a terminal, and where they may.

use sigo_types::id::CliSessionId;

use super::{Session, refuse};
use crate::chat::{ChatRefusal, ChatRefusalCode};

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

impl Session {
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
