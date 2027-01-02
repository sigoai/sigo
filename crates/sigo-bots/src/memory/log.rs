//! What happened to the notes of one Bot, in order, and what follows from it: where each note came
//! from, what can be undone and what the owner had forgotten.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use sigo_types::id::{ConversationId, MemoryNoteId, TurnId};

use super::likeness::{Words, holds, words};
use super::notes::{self, Removed};

/// So much of a forgotten note makes a text say it again.
const SAYS_AGAIN: usize = 7;
/// So much of a note makes the words of the owner ask for it.
const ASKED_FOR: usize = 5;
/// The changes that a client can still show with `Undo` or `Undone:`. Older ones keep their line.
const TOLD_CHANGES: usize = 200;
/// How many notes that left the memory are looked for in a conversation, the last ones.
const LOOKED_FOR: usize = 100;

/// One change of one note. Without `before` the note is new, and without `after` it is gone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryChange {
    pub id: String,
    pub note_id: MemoryNoteId,
    pub before: Option<String>,
    pub after: Option<String>,
    /// The lines of the file that `before` stood in, and the line above them.
    pub removed_lines: Option<String>,
    pub below_line: Option<String>,
    /// Where the Bot made the change. Both are `None` for a change of the owner.
    pub conversation_id: Option<ConversationId>,
    pub turn_id: Option<TurnId>,
    /// The change that this one undoes.
    pub undoes: Option<String>,
    pub created_at: i64,
}

impl MemoryChange {
    pub(super) fn removed(&self) -> Option<Removed> {
        Some(Removed {
            lines: self.removed_lines.clone()?,
            below: self.below_line.clone(),
        })
    }
}

/// A note that is in the file.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Kept {
    id: MemoryNoteId,
    words: String,
    last_change: String,
}

/// A note that left the file, by any way.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Forgotten {
    words: String,
    /// What a correction put in its place.
    instead: Option<String>,
    change: String,
    at: i64,
}

impl Forgotten {
    fn is_said_in(&self, text: &str) -> bool {
        if self.words == text {
            return true;
        }
        Wording::of(&self.words, self.instead.as_ref()).is_in(&words(text))
    }
}

/// The words by which a note that left the file is known.
struct Wording {
    mine: Words,
    telling: Words,
}

impl Wording {
    fn of(note: &str, instead: Option<&String>) -> Self {
        let mine = words(note);
        // After `Fridays` became `Thursdays`, only `Fridays` tells the old note from the new one.
        let telling = match instead {
            Some(instead) => mine.difference(&words(instead)).cloned().collect(),
            None => mine.clone(),
        };
        Self { mine, telling }
    }

    fn is_in(&self, said: &Words) -> bool {
        holds(said, &self.mine, SAYS_AGAIN) && holds(said, &self.telling, SAYS_AGAIN)
    }
}

/// The notes that left the memory and that a sentence of `texts` still says, in the order in which they
/// left it. One that the file says again is none of them.
pub(super) fn gone_and_said<'a>(
    changes: &'a [MemoryChange],
    memory: &str,
    texts: impl Iterator<Item = &'a str>,
) -> Vec<&'a str> {
    let mut gone: Vec<(&str, Wording)> = Vec::new();
    for change in changes.iter().rev() {
        let Some(before) = &change.before else {
            continue;
        };
        if gone.iter().any(|(note, _)| note == before) {
            continue;
        }
        gone.push((before, Wording::of(before, change.after.as_ref())));
        if gone.len() == LOOKED_FOR {
            break;
        }
    }
    if gone.is_empty() {
        return Vec::new();
    }
    let notes = there(memory);
    let now: Vec<Words> = notes.iter().map(|note| words(note)).collect();
    gone.retain(|(note, wording)| {
        !notes.contains(*note) && !now.iter().any(|now| wording.is_in(now))
    });
    let ends = |c: char| {
        matches!(
            c,
            '\n' | '.' | '!' | '?' | ';' | '\u{3002}' | '\u{ff01}' | '\u{ff1f}' | '\u{ff1b}'
        )
    };
    let said: Vec<Words> = texts.flat_map(|text| text.split(ends)).map(words).collect();
    gone.retain(|(_, wording)| said.iter().any(|said| wording.is_in(said)));
    gone.into_iter().rev().map(|(note, _)| note).collect()
}

/// What a client shows of the changes that the Bot made.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct UndoState {
    pub undoable: Vec<String>,
    pub undone: Vec<String>,
}

#[derive(Debug, Default)]
pub(super) struct Log {
    changes: Vec<MemoryChange>,
    kept: Vec<Kept>,
    forgotten: Vec<Forgotten>,
}

impl Log {
    pub(super) fn new(changes: Vec<MemoryChange>) -> Self {
        let mut log = Self::default();
        for change in changes {
            log.push(change);
        }
        log
    }

    fn push(&mut self, change: MemoryChange) {
        self.kept
            .retain(|note| note.id != change.note_id && Some(&note.words) != change.after.as_ref());
        if let Some(after) = &change.after {
            self.forgotten.retain(|gone| !gone.is_said_in(after));
            self.kept.push(Kept {
                id: change.note_id.clone(),
                words: after.clone(),
                last_change: change.id.clone(),
            });
        }
        if let Some(before) = &change.before {
            self.forgotten.push(Forgotten {
                words: before.clone(),
                instead: change.after.clone(),
                change: change.id.clone(),
                at: change.created_at,
            });
        }
        self.changes.push(change);
    }

    /// The time from which the owner has to ask again before the Bot may write `text`, or `None` when
    /// nothing that it says was forgotten.
    pub(super) fn forgotten_at(&self, text: &str) -> Option<i64> {
        self.forgotten
            .iter()
            .filter(|gone| gone.is_said_in(text))
            .map(|gone| gone.at)
            .max()
    }

    /// How the file differs from what is known, as changes without a source. Notes are told apart by
    /// their words, so one that says the same twice is one note.
    pub(super) fn differences(&self, text: &str) -> Vec<Difference> {
        let there = there(text);
        let known: HashSet<&String> = self.kept.iter().map(|kept| &kept.words).collect();
        let mut new: Vec<String> = Vec::new();
        for note in notes::notes(text) {
            if !known.contains(&note.words) && !new.contains(&note.words) {
                new.push(note.words);
            }
        }
        let mut gone: Vec<&Kept> = self
            .kept
            .iter()
            .filter(|kept| !there.contains(&kept.words))
            .collect();
        let mut found = Vec::new();
        // A note that only changed some of its words is still the same note.
        new.retain(|after| {
            let said = words(after);
            let same = gone.iter().position(|kept| {
                let before = words(&kept.words);
                holds(&said, &before, ASKED_FOR) && holds(&before, &said, ASKED_FOR)
            });
            let Some(same) = same else { return true };
            found.push(Difference::of(Some(gone.remove(same)), Some(after)));
            false
        });
        if let ([before], [after]) = (gone.as_slice(), new.as_slice()) {
            found.push(Difference::of(Some(before), Some(after)));
            return found;
        }
        found.extend(gone.iter().map(|kept| Difference::of(Some(kept), None)));
        found.extend(new.iter().map(|after| Difference::of(None, Some(after))));
        found
    }

    /// The change `id` when undoing it still puts back what it changed, and nothing newer.
    pub(super) fn undoable(&self, id: &str, text: &str) -> Option<&MemoryChange> {
        let change = self.changes.iter().find(|change| change.id == id)?;
        self.can_undo(change, &there(text)).then_some(change)
    }

    fn can_undo(&self, change: &MemoryChange, there: &HashSet<String>) -> bool {
        // Only what the Bot did has a line in a conversation.
        if change.undoes.is_some() || change.conversation_id.is_none() {
            return false;
        }
        let untouched = match &change.after {
            Some(after) => {
                there.contains(after) && self.kept.iter().any(|note| note.last_change == change.id)
            }
            None => self.forgotten.iter().any(|gone| gone.change == change.id),
        };
        untouched
            && change
                .before
                .as_ref()
                .is_none_or(|before| change.removed_lines.is_some() && !there.contains(before))
    }

    pub(super) fn undo_state(&self, text: &str) -> UndoState {
        let there = there(text);
        let latest = |changes: Vec<&String>| {
            let skip = changes.len().saturating_sub(TOLD_CHANGES);
            changes.into_iter().skip(skip).cloned().collect()
        };
        let undoable = self.changes.iter().filter(|it| self.can_undo(it, &there));
        UndoState {
            undoable: latest(undoable.map(|change| &change.id).collect()),
            undone: latest(
                self.changes
                    .iter()
                    .filter_map(|change| change.undoes.as_ref())
                    .collect(),
            ),
        }
    }
}

/// Whether [`Log::differences`] finds any. A turn asks this, and a [`Log`] of a long history takes
/// too long to build for it.
pub(super) fn differs(changes: &[MemoryChange], text: &str) -> bool {
    let mut kept: Vec<(&MemoryNoteId, &String)> = Vec::new();
    for change in changes {
        kept.retain(|(id, words)| **id != change.note_id && Some(*words) != change.after.as_ref());
        kept.extend(change.after.as_ref().map(|after| (&change.note_id, after)));
    }
    let kept: HashSet<&String> = kept.into_iter().map(|(_, words)| words).collect();
    there(text).iter().collect::<HashSet<_>>() != kept
}

/// What the notes of the file say.
fn there(text: &str) -> HashSet<String> {
    notes::notes(text).into_iter().map(|it| it.words).collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Difference {
    /// `None` for a note that is new.
    pub note_id: Option<MemoryNoteId>,
    pub before: Option<String>,
    pub after: Option<String>,
}

impl Difference {
    fn of(before: Option<&Kept>, after: Option<&String>) -> Self {
        Self {
            note_id: before.map(|kept| kept.id.clone()),
            before: before.map(|kept| kept.words.clone()),
            after: after.cloned(),
        }
    }
}

/// Whether the owner asks for `note` in what they wrote.
pub(super) fn asks_for(owner_wrote: &str, note: &str) -> bool {
    holds(&words(owner_wrote), &words(note), ASKED_FOR)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn change(n: i64, note: &str, before: Option<&str>, after: Option<&str>) -> MemoryChange {
        MemoryChange {
            id: format!("mem_{n}"),
            note_id: note.parse().unwrap(),
            before: before.map(ToOwned::to_owned),
            after: after.map(ToOwned::to_owned),
            removed_lines: before.map(|words| format!("- {words}")),
            below_line: None,
            conversation_id: Some("bot_1".parse().unwrap()),
            turn_id: None,
            undoes: None,
            created_at: n,
        }
    }

    #[test]
    fn a_forgotten_note_is_known_in_other_words_and_a_new_fact_is_not_taken_for_it() {
        let log = Log::new(vec![
            change(1, "a", None, Some("Ken is away until January 12")),
            change(2, "a", Some("Ken is away until January 12"), None),
            change(
                3,
                "b",
                Some("\u{53d1}\u{5e03}\u{5728}\u{5468}\u{4e94}\u{4e0b}\u{5348}"),
                None,
            ),
        ]);
        for again in [
            "Ken is away until January 12",
            "Until January 12 Ken will be away",
            "Ken is on vacation till January 12",
            "The team knows that Ken is away until January 12 and Ada covers for him",
        ] {
            assert_eq!(log.forgotten_at(again), Some(2), "{again}");
        }
        assert_eq!(log.forgotten_at("Ken likes tea"), None);
        assert_eq!(
            log.forgotten_at("\u{6bcf}\u{5468}\u{4e94}\u{4e0b}\u{5348}\u{53d1}\u{5e03}"),
            None,
            "pairs in another order stay under the limit"
        );
        assert_eq!(
            log.forgotten_at(
                "\u{56e2}\u{961f}\u{53d1}\u{5e03}\u{5728}\u{5468}\u{4e94}\u{4e0b}\u{5348}"
            ),
            Some(3)
        );
    }

    #[test]
    fn after_a_correction_only_the_wrong_part_stays_out() {
        let log = Log::new(vec![change(
            1,
            "a",
            Some("Release on Fridays"),
            Some("Release on Thursdays"),
        )]);
        assert_eq!(log.forgotten_at("We release on Fridays"), Some(1));
        assert_eq!(log.forgotten_at("Release on Thursdays at 10"), None);
    }

    #[test]
    fn a_note_that_left_is_found_where_a_sentence_still_says_it() {
        let changes = [
            change(1, "a", None, Some("Ken is away until January 12")),
            change(
                2,
                "b",
                Some("Release on Fridays"),
                Some("Release on Thursdays"),
            ),
            change(3, "a", Some("Ken is away until January 12"), None),
            change(4, "c", Some("Use tabs"), None),
            change(5, "d", Some("Ada reviews"), None),
        ];
        let memory = "- Release on Thursdays\n- Always use tabs\n";
        let said = |text| gone_and_said(&changes, memory, [text].into_iter());
        assert_eq!(
            said(
                "They use tabs. Ken will be away until January 12, and they release on Thursdays."
            ),
            ["Ken is away until January 12"]
        );
        assert_eq!(
            said("The owner said: release on Fridays"),
            ["Release on Fridays"]
        );
        assert_eq!(said("Ken likes tea until late. January is away").len(), 0);
    }

    #[test]
    fn what_comes_back_is_no_longer_forgotten() {
        let mut log = Log::new(vec![change(1, "a", Some("Use pnpm"), None)]);
        assert_eq!(log.forgotten_at("Use pnpm"), Some(1));
        log.push(change(2, "b", None, Some("Always use pnpm")));
        assert_eq!(log.forgotten_at("Use pnpm"), None);
    }

    #[test]
    fn a_note_that_changed_some_words_is_the_same_note() {
        let log = Log::new(vec![
            change(1, "a", None, Some("Release on Fridays")),
            change(2, "b", None, Some("Use tabs")),
        ]);
        let text = "- Release on Fridays at noon\n- Ada reviews\n- Ken ships\n";
        let of = |id: Option<&str>, before: Option<&str>, after: Option<&str>| Difference {
            note_id: id.map(|id| id.parse().unwrap()),
            before: before.map(ToOwned::to_owned),
            after: after.map(ToOwned::to_owned),
        };
        assert_eq!(
            log.differences(text),
            [
                of(
                    Some("a"),
                    Some("Release on Fridays"),
                    Some("Release on Fridays at noon")
                ),
                of(Some("b"), Some("Use tabs"), None),
                of(None, None, Some("Ada reviews")),
                of(None, None, Some("Ken ships")),
            ]
        );
        let same = "- Use tabs\n\nRelease on Fridays\n";
        assert_eq!(log.differences(same), []);
        assert!(!differs(&log.changes, same) && differs(&log.changes, text));
    }
}
