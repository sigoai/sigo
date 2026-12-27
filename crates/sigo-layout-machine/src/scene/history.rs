//! Reopen Closed history, close notices and the terminal-ending queue.
use super::{ClosedEntry, MAX_CLOSED_HISTORY, UndoToastState, WorkbenchSceneMachine};
use alloc::borrow::ToOwned;
use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;
use sigo_types::id::TerminalId;

fn hidden_terminals(entries: &[ClosedEntry]) -> Vec<TerminalId> {
    let mut terminals: Vec<TerminalId> = Vec::new();
    for id in entries.iter().flat_map(ClosedEntry::hidden_terminals) {
        if !terminals.contains(&id) {
            terminals.push(id);
        }
    }
    terminals
}

impl WorkbenchSceneMachine {
    /// Pushes a closed pane or tab onto the Reopen Closed undo stack (`DP-060`) and updates the
    /// `MainUndoClose` toast state.
    pub fn record_closed(&mut self, entry: ClosedEntry) {
        let in_streak = self
            .undo_toast
            .as_ref()
            .is_some_and(|t| t.variant == "offer" || t.variant == "several");
        self.closed_history.push(entry);
        self.unsettled += 1;
        self.undo_streak = if in_streak { self.undo_streak + 1 } else { 1 };
        self.trim_closed_history(MAX_CLOSED_HISTORY);
        self.show_streak_toast();
    }

    /// Adds to the close notice that the Space went away with its last tab.
    pub fn note_space_closed(&mut self, space_name: &str) {
        if let Some(toast) = self.undo_toast.as_mut() {
            toast.detail = Some(format!("It was the last tab, so {space_name} closed too."));
        }
    }

    /// Records the tabs of a Space that was closed as a whole, in the order they closed, under one
    /// notice. `agents` of its terminals are agents. [`Self::closed_space_len`] says how many
    /// entries bring the Space back.
    pub fn record_closed_space(
        &mut self,
        entries: Vec<ClosedEntry>,
        space_name: &str,
        agents: impl Fn(&TerminalId) -> bool,
    ) {
        let terminals = hidden_terminals(&entries);
        self.undo_streak = entries.len();
        self.unsettled += entries.len();
        self.closed_history.extend(entries);
        // A Space with more tabs than the history keeps still comes back whole.
        self.trim_closed_history(MAX_CLOSED_HISTORY.max(self.undo_streak));

        let (count, what) = match terminals.iter().filter(|id| agents(id)).count() {
            0 => (terminals.len(), "terminal"),
            count => (count, "agent"),
        };
        let text = match count {
            0 => format!("Closed {space_name}"),
            1 => format!("Closed {space_name} and its {what}"),
            count => format!("Closed {space_name} and its {count} {what}s"),
        };
        self.set_undo_toast("space", text, None, true);
    }

    /// Drops the oldest entries over `keep`. One that nobody could undo any more is settled.
    pub(super) fn trim_closed_history(&mut self, keep: usize) {
        let extra = self.closed_history.len().saturating_sub(keep);
        let settled = self.closed_history.len() - self.unsettled;
        let dropped: Vec<ClosedEntry> = self.closed_history.drain(..extra).collect();
        self.unsettled = self.unsettled.min(self.closed_history.len());
        let unsettled = dropped.get(settled..).unwrap_or_default();
        self.to_end.extend(hidden_terminals(unsettled));
    }

    /// Settles the closes nobody undid: their programs are to end, and an ended program cannot
    /// come back, so they leave the history. A close that ended nothing, like that of a File
    /// pane, stays in it.
    pub(super) fn settle_closes(&mut self) {
        let first = self.closed_history.len() - self.unsettled;
        self.unsettled = 0;
        for entry in self.closed_history.split_off(first) {
            let terminals = entry.hidden_terminals();
            if terminals.is_empty() {
                self.closed_history.push(entry);
            }
            for id in terminals {
                // Shown again in the meantime, from the sidebar or on another device.
                let shown = self.document.model.locate_terminal(&id).is_some()
                    || self
                        .peek
                        .as_ref()
                        .is_some_and(|peek| peek.terminal_id == id);
                if !shown {
                    self.to_end.push(id);
                }
            }
        }
    }

    /// Terminals of closes, from the close on. No list shows them any more.
    #[must_use]
    pub fn closing_terminals(&self) -> Vec<TerminalId> {
        let first = self.closed_history.len() - self.unsettled;
        let mut terminals = hidden_terminals(self.closed_history.get(first..).unwrap_or_default());
        terminals.extend(self.to_end.iter().chain(&self.ending).cloned());
        terminals
    }

    /// Hands over the terminals to end. Call [`Self::ending_failed`] for those that did not.
    pub fn start_ending(&mut self) -> Vec<TerminalId> {
        let terminals = core::mem::take(&mut self.to_end);
        self.ending.extend(terminals.iter().cloned());
        terminals
    }

    /// Puts `terminals` back on the lists, because ending them did not work.
    pub fn ending_failed(&mut self, terminals: &[TerminalId]) {
        self.ending.retain(|id| !terminals.contains(id));
        // The notice of a newer close can still be undone, so it stays.
        if terminals.is_empty() || self.undo_toast.is_some() {
            return;
        }
        let (text, detail) = match terminals.len() {
            1 => (String::from("Could not end 1 program"), "It may still run."),
            count => (
                format!("Could not end {count} programs"),
                "They may still run.",
            ),
        };
        self.set_undo_toast("stuck", text, Some(detail.to_owned()), false);
    }

    /// Entries that `Reopen Closed` restores together, while the notice of a closed Space shows.
    #[must_use]
    pub fn closed_space_len(&self) -> Option<usize> {
        self.undo_toast
            .as_ref()
            .is_some_and(|toast| toast.variant == "space")
            .then_some(self.undo_streak)
    }

    /// Shows the close notice for the current streak, or hides it when the streak is empty.
    pub(super) fn show_streak_toast(&mut self) {
        if self.undo_streak == 0 {
            // Closes from before the ones that were undone can still be undone too.
            self.undo_streak = self.unsettled;
        }
        self.undo_streak = self.undo_streak.min(self.closed_history.len());
        let first = self.closed_history.len() - self.undo_streak;
        let streak = self.closed_history.get(first..).unwrap_or_default();
        let (variant, text) = match streak {
            [] => {
                self.undo_toast = None;
                return;
            }
            [only] if only.terminal_count() == 1 => ("offer", format!("Closed {}", only.label)),
            _ => {
                let count: usize = streak.iter().map(ClosedEntry::terminal_count).sum();
                ("several", format!("Closed {count} terminals"))
            }
        };
        self.set_undo_toast(variant, text, None, true);
    }

    pub(super) fn set_undo_toast(
        &mut self,
        variant: &str,
        text: String,
        detail: Option<String>,
        can_undo: bool,
    ) {
        self.undo_toast_seq += 1;
        self.undo_toast = Some(UndoToastState {
            seq: self.undo_toast_seq,
            variant: variant.to_owned(),
            text,
            detail,
            can_undo,
        });
    }

    /// Replaces the closed-history stack (used when hydrating persisted history across restart).
    pub fn load_closed_history(&mut self, entries: Vec<ClosedEntry>) {
        self.closed_history = entries;
        self.undo_streak = 0;
        // What an earlier run closed runs on until it is opened again.
        self.unsettled = 0;
        if self.closed_history.len() > MAX_CLOSED_HISTORY {
            let drain = self.closed_history.len() - MAX_CLOSED_HISTORY;
            self.closed_history.drain(..drain);
        }
    }

    /// Pops the most recently closed entry for Reopen Closed (`⇧⌘T`).
    pub fn pop_closed(&mut self) -> Option<ClosedEntry> {
        let entry = self.closed_history.pop()?;
        self.undo_streak = self.undo_streak.saturating_sub(1);
        self.unsettled = self.unsettled.saturating_sub(1);
        Some(entry)
    }

    /// Records the user-facing toast result after attempting a Reopen Closed restore (`MainUndoClose`).
    pub fn record_restore_outcome(
        &mut self,
        entry: &ClosedEntry,
        restored: bool,
        moved: bool,
        exited: u32,
    ) {
        if restored && !moved && exited == 0 {
            // A full restore says nothing: the pane coming back is the feedback. The close
            // notice counts what is left of its streak, or goes away.
            self.show_streak_toast();
            return;
        }
        // Any other outcome replaces the close notice with a result notice and ends the streak.
        self.undo_streak = 0;
        if !restored {
            let can_undo = !self.closed_history.is_empty();
            self.set_undo_toast(
                "failed",
                format!("{} could not be opened again", entry.label),
                Some(String::from("It has ended in the meantime.")),
                can_undo,
            );
        } else if moved {
            self.set_undo_toast(
                "fallback",
                format!("{} is open again, on its own", entry.label),
                Some(String::from("The split it was in is gone.")),
                false,
            );
        } else {
            self.set_undo_toast(
                "partial",
                match entry
                    .terminal_count()
                    .saturating_sub(usize::try_from(exited).unwrap_or(usize::MAX))
                {
                    1 => String::from("1 terminal is open again"),
                    count => format!("{count} terminals are open again"),
                },
                Some(if exited == 1 {
                    String::from("One had ended.")
                } else {
                    format!("{exited} had ended.")
                }),
                false,
            );
        }
    }

    /// Records the result of opening a closed Space again: `open` of its terminals show again and
    /// `ended` had ended.
    pub fn record_space_restore_outcome(&mut self, open: usize, ended: usize) {
        self.undo_streak = 0;
        self.undo_toast = None;
        let had_ended = match ended {
            0 => {
                self.show_streak_toast();
                return;
            }
            1 => String::from("One had ended."),
            count => format!("{count} had ended."),
        };
        let (variant, text, detail) = match open {
            0 => (
                "failed",
                String::from("The Space could not be opened again"),
                String::from("Its terminals ended in the meantime."),
            ),
            1 => (
                "partial",
                String::from("1 terminal is open again"),
                had_ended,
            ),
            count => (
                "partial",
                format!("{count} terminals are open again"),
                had_ended,
            ),
        };
        let can_undo = open == 0 && !self.closed_history.is_empty();
        self.set_undo_toast(variant, text, Some(detail), can_undo);
    }

    /// Hides the notice, which settles every close that was not undone. With `Some(seq)` (a shell
    /// timer expiring), only the notice with that `seq` is hidden, so a timer started for an
    /// older notice never hides a newer one.
    pub fn dismiss_undo_toast(&mut self, seq: Option<u64>) {
        if let (Some(seq), Some(current)) = (seq, self.undo_toast.as_ref())
            && current.seq != seq
        {
            return;
        }
        self.undo_toast = None;
        self.undo_streak = 0;
        self.settle_closes();
    }
}
