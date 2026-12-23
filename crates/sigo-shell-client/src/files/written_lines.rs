//! The lines an agent just wrote into an open file, tinted while it writes (decision 0081).
//!
//! Host marks a path for a few seconds after an agent wrote it, and the new text comes from a read
//! of its own, so either can arrive first.

use std::time::Duration;

use imara_diff::{Algorithm, Diff, InternedInput};
use serde::{Deserialize, Serialize};
use tokio::time::Instant;

/// How long after a change the mark that explains it can still arrive.
const LATE_MARK: Duration = Duration::from_secs(2);

/// Lines `start` to `end` of a file, from 1 and both included.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileLineRange {
    pub start: u32,
    pub end: u32,
}

/// The older texts that say which lines are new.
#[derive(Default)]
pub(super) struct WrittenLines {
    /// The text before the agent began to write, while it writes.
    baseline: Option<String>,
    /// The text that the last change without a mark replaced, and when.
    unexplained: Option<(String, Instant)>,
}

impl WrittenLines {
    /// The text `previous` was replaced by `text`.
    pub(super) fn changed(
        &mut self,
        previous: String,
        text: &str,
        writing: bool,
    ) -> Vec<FileLineRange> {
        if writing {
            let baseline = self.baseline.get_or_insert(previous);
            return new_lines(baseline, text);
        }
        self.unexplained = Some((previous, Instant::now()));
        Vec::new()
    }

    /// The mark of `text` was set.
    pub(super) fn started(&mut self, text: &str) -> Vec<FileLineRange> {
        let late = self
            .unexplained
            .take()
            .filter(|(_, at)| at.elapsed() <= LATE_MARK)
            .map(|(previous, _)| previous);
        let baseline = self
            .baseline
            .insert(late.unwrap_or_else(|| text.to_owned()));
        new_lines(baseline, text)
    }
}

/// The lines of `text` that `previous` does not have. Line endings do not count.
fn new_lines(previous: &str, text: &str) -> Vec<FileLineRange> {
    let mut input = InternedInput::default();
    input.update_before(previous.lines());
    input.update_after(text.lines());
    let mut diff = Diff::compute(Algorithm::Histogram, &input);
    diff.postprocess_lines(&input);
    diff.hunks()
        .filter(|hunk| !hunk.after.is_empty())
        .map(|hunk| FileLineRange {
            start: hunk.after.start.saturating_add(1),
            end: hunk.after.end,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(previous: &str, text: &str) -> Vec<(u32, u32)> {
        new_lines(previous, text)
            .iter()
            .map(|range| (range.start, range.end))
            .collect()
    }

    #[test]
    fn new_lines_are_the_added_and_replaced_ones() {
        assert_eq!(lines("a\nb\n", "a\nb\n"), []);
        assert_eq!(lines("a\nb\nc\n", "a\nc\n"), []);
        assert_eq!(lines("", "a\nb"), [(1, 2)]);
        assert_eq!(
            lines("a\nb\nc\nd\n", "a\nB\nc\nx\ny\nd\n"),
            [(2, 2), (4, 5)]
        );
        assert_eq!(
            lines("第一行\n第三行\n", "第一行\n第二行\n第三行\n"),
            [(2, 2)]
        );
    }

    #[test]
    fn line_endings_do_not_make_a_line_new() {
        assert_eq!(lines("a\r\nb\r\n", "a\nb\n"), []);
        assert_eq!(lines("a\nb", "a\nb\nc\n"), [(3, 3)]);
    }
}
