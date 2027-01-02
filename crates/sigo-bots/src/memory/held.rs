//! What a session of a CLI was told of the memory, and what to tell it when the memory changed since
//! (ADR-0133). A session keeps the prompt that it began with, so that it stays warm; each later change
//! reaches it once, with the next message.

use std::collections::HashSet;
use std::fmt::Write;

use sigo_types::id::{ConversationId, MemoryNoteId};

use super::MemoryChange;
use super::log::gone_and_said;
use super::notes;

/// A longer update says so much that a new session is better.
const MAX_UPDATE_CHARS: usize = 8000;

/// What one session knows. It is kept with the cursor of the session.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct HeldMemory {
    /// `MEMORY.md` in the system prompt of the session.
    pub begun_with: String,
    /// `MEMORY.md` as the session knows it after all updates.
    pub known: String,
    /// The last change that the session knows. `None` before the first one.
    pub told_through: Option<String>,
}

/// `MEMORY.md` and its history at one moment. The default is no memory at all.
#[derive(Debug, Clone, Default)]
pub(crate) struct MemoryNow {
    /// `None` when there is no file.
    pub(super) text: Option<String>,
    pub(super) changes: Vec<MemoryChange>,
}

/// How a session that began earlier gets to know the memory as it is now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum MemoryUpdate {
    Nothing,
    Tell(String),
    /// Only a new session can know it.
    Rebuild,
}

impl MemoryNow {
    pub(crate) fn text(&self) -> &str {
        self.text.as_deref().unwrap_or_default()
    }

    /// What a session knows that begins now.
    pub(crate) fn held(&self) -> HeldMemory {
        HeldMemory {
            begun_with: self.text().to_owned(),
            known: self.text().to_owned(),
            // Without a file nothing is told, so all of it is told once the file is back.
            told_through: self
                .text
                .as_ref()
                .and(self.changes.last().map(|change| change.id.clone())),
        }
    }

    /// What a model has to hear that reads `texts` of a conversation again, with the memory as it is now: a
    /// recap or an old message can still say what was taken out.
    pub(crate) fn no_longer_holds<'a>(
        &'a self,
        texts: impl Iterator<Item = &'a str>,
    ) -> Option<String> {
        let gone = gone_and_said(&self.changes, self.text(), texts);
        if gone.is_empty() {
            return None;
        }
        let mut told = "<memory_update>\nThese notes were taken out of MEMORY.md and no longer hold. \
             Do not use them as true, wherever in this conversation or its recap they stand, unless the \
             owner said so again later. The owner knows of it, so do not bring it up.\n"
            .to_owned();
        for words in gone {
            let _ = writeln!(told, "- {words}");
        }
        told.push_str("</memory_update>");
        Some(told)
    }

    /// What a session of `conversation` that knows `held` has to hear.
    pub(crate) fn since(&self, held: &HeldMemory, conversation: &ConversationId) -> MemoryUpdate {
        let Some(text) = &self.text else {
            return if *held == HeldMemory::default() {
                MemoryUpdate::Nothing
            } else {
                MemoryUpdate::Rebuild
            };
        };
        let told = match &held.told_through {
            None => 0,
            Some(id) => match self.changes.iter().position(|change| change.id == *id) {
                Some(at) => at + 1,
                None => return MemoryUpdate::Rebuild,
            },
        };
        let now = notes::placed(text);
        if changed_place(&notes::placed(&held.known), &now) {
            return MemoryUpdate::Rebuild;
        }
        let new = self.changes.get(told..).unwrap_or_default();
        match render(new, &now, conversation) {
            None => MemoryUpdate::Nothing,
            Some(update) if update.chars().count() > MAX_UPDATE_CHARS => MemoryUpdate::Rebuild,
            Some(update) => MemoryUpdate::Tell(update),
        }
    }
}

type Placed = (Option<String>, String);

/// Whether a note stands under another heading than before. The words are the same, so no change
/// tells of it, and a heading such as `On leave` can turn what they mean around.
fn changed_place(before: &[Placed], now: &[Placed]) -> bool {
    let under = |notes: &[Placed], words: &String| -> HashSet<Option<String>> {
        let same = notes.iter().filter(|(_, other)| other == words);
        same.map(|(heading, _)| heading.clone()).collect()
    };
    before.iter().any(|(_, words)| {
        let now = under(now, words);
        !now.is_empty() && now != under(before, words)
    })
}

/// `None` when the session knows all of it.
fn render(new: &[MemoryChange], now: &[Placed], conversation: &ConversationId) -> Option<String> {
    let stands = |words: &String| now.iter().find(|(_, note)| note == words);
    let mut ids: Vec<&MemoryNoteId> = Vec::new();
    for change in new {
        if !ids.contains(&&change.note_id) {
            ids.push(&change.note_id);
        }
    }
    let (mut gone, mut says) = (Vec::new(), Vec::new());
    for id in ids {
        let of_note: Vec<&MemoryChange> = new.iter().filter(|it| it.note_id == *id).collect();
        let known = of_note.first().and_then(|first| first.before.as_ref());
        // The session can also know what this conversation itself wrote in between. What another one
        // wrote and took back is not told: it was forgotten.
        let own = of_note
            .iter()
            .filter(|it| it.conversation_id.as_ref() == Some(conversation))
            .filter_map(|it| it.after.as_ref());
        for words in known.into_iter().chain(own) {
            if stands(words).is_none() && !gone.contains(&words) {
                gone.push(words);
            }
        }
        let last = of_note.last().and_then(|last| last.after.as_ref());
        if let Some(note) = last.filter(|last| Some(*last) != known).and_then(stands)
            && !says.contains(&note)
        {
            says.push(note);
        }
    }
    if gone.is_empty() && says.is_empty() {
        return None;
    }
    let mut update =
        "<memory_update>\nMEMORY.md changed since you read it. What stands here counts, \
         not what you read before. The owner knows of it, so do not bring it up.\n"
            .to_owned();
    if !gone.is_empty() {
        update.push_str(
            "These notes were taken out and no longer hold. Do not use them as true, wherever in \
             this conversation they stand:\n",
        );
        for words in gone {
            let _ = writeln!(update, "- {words}");
        }
    }
    if !says.is_empty() {
        update.push_str("These notes are new or corrected and hold from now on:\n");
        for (heading, words) in says {
            // The title of the file says nothing about a note.
            let heading = heading.as_deref().filter(|it| it.starts_with("##"));
            let under = heading.map_or_else(String::new, |it| format!(" (under \"{it}\")"));
            let _ = writeln!(update, "- {words}{under}");
        }
    }
    update.push_str("All other notes of MEMORY.md are unchanged.\n</memory_update>");
    Some(update)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn here() -> ConversationId {
        "side_here".parse().unwrap()
    }

    fn change(n: i64, note: &str, before: Option<&str>, after: Option<&str>) -> MemoryChange {
        MemoryChange {
            id: format!("mem_{n}"),
            note_id: note.parse().unwrap(),
            before: before.map(ToOwned::to_owned),
            after: after.map(ToOwned::to_owned),
            removed_lines: None,
            below_line: None,
            conversation_id: Some("side_other".parse().unwrap()),
            turn_id: None,
            undoes: None,
            created_at: n,
        }
    }

    fn now(text: &str, changes: Vec<MemoryChange>) -> MemoryNow {
        MemoryNow {
            text: Some(text.to_owned()),
            changes,
        }
    }

    fn held(begun_with: &str, told_through: Option<&str>) -> HeldMemory {
        HeldMemory {
            begun_with: begun_with.to_owned(),
            known: begun_with.to_owned(),
            told_through: told_through.map(ToOwned::to_owned),
        }
    }

    fn told(update: MemoryUpdate) -> String {
        match update {
            MemoryUpdate::Tell(text) => text,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn several_changes_of_a_note_are_told_as_one() {
        let changes = vec![
            change(1, "a", None, Some("Release on Fridays")),
            change(
                2,
                "a",
                Some("Release on Fridays"),
                Some("Release on Mondays"),
            ),
            change(
                3,
                "a",
                Some("Release on Mondays"),
                Some("Release on Thursdays"),
            ),
        ];
        let now = now("# Memory\n\n- Release on Thursdays\n", changes);
        let text = told(now.since(
            &held("# Memory\n\n- Release on Fridays\n", Some("mem_1")),
            &here(),
        ));
        let (gone, says) = text.split_once("new or corrected").unwrap();
        assert!(gone.contains("- Release on Fridays\n"), "{text}");
        assert!(says.contains("- Release on Thursdays\n"), "{text}");
        assert!(!text.contains("Mondays"), "{text}");
        assert_eq!(now.since(&now.held(), &here()), MemoryUpdate::Nothing);
    }

    #[test]
    fn what_came_and_went_is_told_only_where_it_was_said() {
        let mut changes = vec![
            change(1, "a", None, Some("Ken is away")),
            change(2, "a", Some("Ken is away"), None),
        ];
        let since = |changes: &[MemoryChange]| {
            now("# Memory\n", changes.to_vec()).since(&held("# Memory\n", None), &here())
        };
        assert_eq!(since(&changes), MemoryUpdate::Nothing);
        changes[0].conversation_id = Some(here());
        assert!(told(since(&changes)).contains("no longer hold"));
    }

    #[test]
    fn a_note_that_is_back_is_not_told_as_gone() {
        let changes = vec![
            change(1, "a", None, Some("Use pnpm")),
            change(2, "a", Some("Use pnpm"), None),
            change(3, "b", None, Some("Use pnpm")),
        ];
        let text =
            told(now("- Use pnpm\n", changes).since(&held("- Use pnpm\n", Some("mem_1")), &here()));
        assert!(!text.contains("no longer hold"), "{text}");
    }

    #[test]
    fn a_new_note_is_told_with_its_heading() {
        let changes = vec![change(1, "a", None, Some("Ken"))];
        let now = now("# Memory\n\n## On leave\n\n- Ken\n", changes);
        let text = told(now.since(&held("# Memory\n", None), &here()));
        assert!(text.contains("- Ken (under \"## On leave\")"), "{text}");
    }

    #[test]
    fn what_no_change_tells_of_needs_a_new_session() {
        let begun = held("## On leave\n- Ken\n", Some("mem_1"));
        let changes = vec![change(1, "a", None, Some("Ken"))];
        let another_heading = now("## Back from leave\n- Ken\n", changes.clone());
        assert_eq!(
            another_heading.since(&begun, &here()),
            MemoryUpdate::Rebuild
        );
        let mut no_file = now("", changes.clone());
        no_file.text = None;
        assert_eq!(no_file.since(&begun, &here()), MemoryUpdate::Rebuild);
        assert_eq!(
            no_file.since(&no_file.held(), &here()),
            MemoryUpdate::Nothing
        );
        let unknown = held("## On leave\n- Ken\n", Some("mem_9"));
        let same = now("## On leave\n- Ken\n", changes);
        assert_eq!(same.since(&unknown, &here()), MemoryUpdate::Rebuild);
        assert_eq!(same.since(&begun, &here()), MemoryUpdate::Nothing);

        // The same for a note that it learned from an update.
        let learned = HeldMemory {
            begun_with: "# Memory\n".to_owned(),
            ..begun
        };
        assert_eq!(same.since(&learned, &here()), MemoryUpdate::Nothing);
        assert_eq!(
            another_heading.since(&learned, &here()),
            MemoryUpdate::Rebuild
        );
    }

    #[test]
    fn an_update_that_is_too_long_needs_a_new_session() {
        let long = "word ".repeat(1601).trim_end().to_owned();
        let now = now(
            &format!("- {long}\n"),
            vec![change(1, "a", None, Some(&long))],
        );
        assert_eq!(now.since(&held("", None), &here()), MemoryUpdate::Rebuild);
    }
}
