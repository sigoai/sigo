//! What people wrote in the threads that the Bot is in, and not to the Bot.
//!
//! It goes with the next turn of its thread. It is nobody's message to the Bot, so it stays in
//! memory: nothing here can be saved, printed or logged.

use std::{
    collections::{HashMap, VecDeque},
    sync::Mutex,
};

use sigo_types::sync::MutexExt;

use crate::ids::{MessageId, PersonId, ThreadId};

const LINES: usize = 20;
const LINE_CHARS: usize = 2_000;

/// A line in a thread that was not for the Bot.
pub struct Overheard {
    pub speaker: String,
    pub text: String,
}

/// The same as it came from the chat app.
pub(super) struct Line {
    pub id: MessageId,
    pub from: PersonId,
    pub speaker: Option<String>,
    pub text: String,
}

/// The last lines of each thread since its last turn, by group and thread.
#[derive(Default)]
pub(crate) struct Buffer(Mutex<HashMap<(String, ThreadId), Lines>>);

type Lines = VecDeque<Line>;

/// Lines that a turn takes along. They go back when it does not start.
pub(super) struct Taken {
    thread: Option<(String, ThreadId)>,
    lines: Lines,
}

impl Taken {
    pub(super) fn lines(&self) -> impl Iterator<Item = &Line> {
        self.lines.iter()
    }
}

fn keep_the_last(lines: &mut Lines) {
    let surplus = lines.len().saturating_sub(LINES);
    lines.drain(..surplus);
}

impl Buffer {
    pub(super) fn hear(&self, group: String, thread: ThreadId, line: Line) {
        let mut threads = self.0.lock_unpoisoned();
        let lines = threads.entry((group, thread)).or_default();
        // The chat app can send a message again, and nothing on the disk would know it.
        if lines.iter().any(|known| known.id == line.id) {
            return;
        }
        let text = line.text.chars().take(LINE_CHARS).collect();
        lines.push_back(Line { text, ..line });
        keep_the_last(lines);
    }

    pub(super) fn take(&self, group: &str, thread: Option<&ThreadId>) -> Taken {
        let thread = thread.map(|thread| (group.to_owned(), thread.clone()));
        let lines = thread
            .as_ref()
            .and_then(|thread| self.0.lock_unpoisoned().remove(thread))
            .unwrap_or_default();
        Taken { thread, lines }
    }

    pub(super) fn put_back(&self, taken: Taken) {
        let Taken { thread, mut lines } = taken;
        if let Some(thread) = thread
            && !lines.is_empty()
        {
            let mut threads = self.0.lock_unpoisoned();
            let newer = threads.entry(thread).or_default();
            lines.append(newer);
            keep_the_last(&mut lines);
            *newer = lines;
        }
    }

    pub(crate) fn forget_group(&self, group: &str) {
        self.0.lock_unpoisoned().retain(|(of, _), _| of != group);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hear(buffer: &Buffer, ids: std::ops::Range<u32>) {
        for id in ids {
            buffer.hear(
                "group".to_owned(),
                ThreadId::new("5"),
                Line {
                    id: MessageId::new(id.to_string()),
                    from: PersonId::new("8"),
                    speaker: Some("Bob".to_owned()),
                    text: id.to_string(),
                },
            );
        }
    }

    fn texts(taken: &Taken) -> Vec<String> {
        taken.lines().map(|line| line.text.clone()).collect()
    }

    #[test]
    fn lines_that_no_turn_took_go_before_the_newer_ones() {
        let buffer = Buffer::default();
        hear(&buffer, 0..15);
        let taken = buffer.take("group", Some(&ThreadId::new("5")));
        assert_eq!(texts(&taken).len(), 15);
        hear(&buffer, 15..22);
        buffer.put_back(taken);
        hear(&buffer, 21..22);
        let kept = buffer.take("group", Some(&ThreadId::new("5")));
        let expected: Vec<_> = (2..22).map(|id| id.to_string()).collect();
        assert_eq!(texts(&kept), expected);
        let empty = buffer.take("group", Some(&ThreadId::new("5")));
        assert_eq!(texts(&empty), Vec::<String>::new());
    }
}
