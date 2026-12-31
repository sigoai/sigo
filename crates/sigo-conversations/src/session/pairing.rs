//! Which report of a permission hook belongs to the dialog on the screen.
//!
//! The dialog and the report come at different moments, and the file keeps the report of the dialog
//! before. A card made of both would show a command that a `Yes` does not run, so a dialog is shown
//! only when its own report is there or when it has to do without one.

use std::time::Duration;

use tokio::time::Instant;

use crate::adapter::TerminalFacts;
use crate::constants::{CLAUDE_CHAT_LABEL, CODEX_CHAT_LABEL};
use crate::hooks::HookReport;
use crate::look::{List, Look, bare, same_words};
use crate::model::PermissionEntry;
use crate::phase;

/// How long a dialog waits for its report. Core also needs a moment to name the process of an agent
/// that just started, and without it nothing leads to the report.
const PAIRED_WITHIN: Duration = Duration::from_secs(3);
/// What was there for less may be a dialog that is still being drawn.
const DRAWN_WITHIN: Duration = Duration::from_millis(500);

/// What is known about the permission dialog on the screen.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Pairing {
    NoDialog,
    /// Its report can still come, so nothing about it is sure yet.
    Waiting,
    Reported(PermissionEntry),
    /// The screen alone tells what it asks.
    ScreenOnly,
}

struct Dialog {
    list: List,
    since: Instant,
    /// When core reported the state that it had while the dialog showed.
    state_ms: i64,
    /// The ID of the report that belongs to it.
    report: Option<String>,
    /// It was shown without a report, and stays the same request when one comes after all.
    screen_only: bool,
}

/// Follows the dialogs of one agent process.
#[derive(Default)]
pub(super) struct Pairs {
    dialog: Option<Dialog>,
    /// The report of the last dialog. No other dialog can have it.
    spent: Option<String>,
}

impl Pairs {
    pub(super) fn pair(
        &mut self,
        terminal: &TerminalFacts,
        look: &Look,
        report: Option<HookReport>,
    ) -> Pairing {
        let same_state = self
            .dialog
            .as_ref()
            .is_some_and(|dialog| terminal.blocked() && dialog.state_ms == terminal.state_ms);
        let Look::List(list) = look else {
            // An agent that draws its screen again has no dialog for a moment.
            if !same_state {
                self.end();
            }
            return Pairing::NoDialog;
        };
        if !phase::asks_permission(terminal, list) {
            self.end();
            return Pairing::NoDialog;
        }
        if !same_state
            && self
                .dialog
                .as_ref()
                .is_some_and(|dialog| !is_same_text(&dialog.list, list))
        {
            self.end();
        }
        let spent = self.spent.clone();
        let dialog = self.dialog.get_or_insert_with(|| Dialog {
            list: list.clone(),
            since: Instant::now(),
            state_ms: terminal.state_ms,
            report: None,
            screen_only: false,
        });
        dialog.list.clone_from(list);
        dialog.state_ms = terminal.state_ms;

        let report = report.filter(|it| spent.as_ref() != Some(&it.id) && !contradicts(list, it));
        if let Some(report) = report {
            dialog.report = Some(report.id);
            // A person who was shown the screen alone answers that. One who could not be shown
            // anything gets the report as soon as it is there.
            if let Some(entry) = report.entry
                && !(dialog.screen_only && phase::shows_all(list, None))
            {
                dialog.screen_only = false;
                return Pairing::Reported(entry);
            }
        }
        // Without a report the request is named after the moment core noticed it, so that has to be over.
        let is_sure = !has_hook(terminal) || (dialog.report.is_some() && terminal.blocked());
        if !dialog.screen_only && !is_sure && dialog.since.elapsed() < PAIRED_WITHIN {
            return Pairing::Waiting;
        }
        dialog.screen_only = true;
        Pairing::ScreenOnly
    }

    /// The dialog is over, and its report with it.
    fn end(&mut self) {
        if let Some(dialog) = self.dialog.take()
            && dialog.since.elapsed() >= DRAWN_WITHIN
        {
            self.spent = dialog.report.or_else(|| self.spent.take());
        }
    }
}

/// Whether Sigo started the agent with a hook that reports what it asks.
fn has_hook(terminal: &TerminalFacts) -> bool {
    [CLAUDE_CHAT_LABEL, CODEX_CHAT_LABEL]
        .into_iter()
        .any(|label| terminal.label(label).is_some())
}

/// The cursor may move, and everything else is what the agent asks.
fn is_same_text(one: &List, other: &List) -> bool {
    let labels =
        |list: &List| -> Vec<String> { list.rows.iter().map(|row| row.label.clone()).collect() };
    one.title == other.title
        && one.about == other.about
        && one.command == other.command
        && labels(one) == labels(other)
}

/// The screen shows another command than the report. It says nothing when it shows none, as for a change
/// of files.
fn contradicts(list: &List, report: &HookReport) -> bool {
    let Some(command) = report.entry.as_ref().and_then(|it| it.command.as_ref()) else {
        return false;
    };
    let is_part = || list.partial && bare(command).contains(&bare(&list.command));
    !list.command.is_empty() && !same_words(&list.command, command) && !is_part()
}

#[cfg(test)]
mod tests {
    use herdr_client::types::{AgentStatusState, BlockedKind};

    use super::*;
    use crate::look::Row;

    fn terminal(state: AgentStatusState, state_ms: i64) -> TerminalFacts {
        TerminalFacts {
            blocked_kind: (state == AgentStatusState::Blocked).then_some(BlockedKind::Permission),
            state: Some(state),
            state_ms,
            labels: [(CLAUDE_CHAT_LABEL.to_owned(), "token".to_owned())].into(),
            ..Default::default()
        }
    }

    fn blocked(state_ms: i64) -> TerminalFacts {
        terminal(AgentStatusState::Blocked, state_ms)
    }

    fn dialog(about: &str, command: &str) -> Look {
        let row = |label: &str| Row {
            label: label.to_owned(),
            ..Default::default()
        };
        Look::List(List {
            title: "Do you want to proceed?".to_owned(),
            about: about.to_owned(),
            command: command.to_owned(),
            rows: vec![row("Yes"), row("No")],
            ..Default::default()
        })
    }

    fn report(at: i64, command: Option<&str>) -> HookReport {
        let entry = PermissionEntry {
            command: command.map(str::to_owned),
            at,
            ..Default::default()
        };
        HookReport {
            id: at.to_string(),
            entry: Some(entry),
        }
    }

    fn reported(pairing: &Pairing) -> Option<i64> {
        match pairing {
            Pairing::Reported(entry) => Some(entry.at),
            _ => None,
        }
    }

    async fn pass(ms: u64) {
        tokio::time::advance(Duration::from_millis(ms)).await;
    }

    #[tokio::test(start_paused = true)]
    async fn the_report_of_the_dialog_before_is_never_taken() {
        let mut pairs = Pairs::default();
        let first = pairs.pair(
            &blocked(1),
            &dialog("a", "ls"),
            Some(report(10, Some("ls"))),
        );
        assert_eq!(reported(&first), Some(10));
        pass(1000).await;
        // The next dialog follows so fast that no look saw the agent work.
        let next = dialog("b", "pwd");
        assert_eq!(
            pairs.pair(&blocked(2), &next, Some(report(10, Some("ls")))),
            Pairing::Waiting
        );
        let own = pairs.pair(&blocked(2), &next, Some(report(20, Some("pwd"))));
        assert_eq!(reported(&own), Some(20));
    }

    #[tokio::test(start_paused = true)]
    async fn the_same_command_again_waits_for_a_report_of_its_own() {
        let mut pairs = Pairs::default();
        let look = dialog("a", "ls");
        pairs.pair(&blocked(1), &look, Some(report(10, Some("ls"))));
        pass(1000).await;
        let works = terminal(AgentStatusState::Working, 2);
        let idle = Look::Unknown { link: None };
        assert_eq!(
            pairs.pair(&works, &idle, Some(report(10, Some("ls")))),
            Pairing::NoDialog
        );
        assert_eq!(
            pairs.pair(&blocked(3), &look, Some(report(10, Some("ls")))),
            Pairing::Waiting
        );
        let own = pairs.pair(&blocked(3), &look, Some(report(20, Some("ls"))));
        assert_eq!(reported(&own), Some(20));
    }

    /// The screen shows no command here, so only the time tells the two reports apart.
    #[tokio::test(start_paused = true)]
    async fn a_second_change_of_the_same_file_waits_for_a_report_of_its_own() {
        let mut pairs = Pairs::default();
        pairs.pair(&blocked(1), &dialog("a.rs +1", ""), Some(report(10, None)));
        pass(1000).await;
        let next = dialog("a.rs +2", "");
        assert_eq!(
            pairs.pair(&blocked(2), &next, Some(report(10, None))),
            Pairing::Waiting
        );
        assert_eq!(
            reported(&pairs.pair(&blocked(2), &next, Some(report(20, None)))),
            Some(20)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_dialog_without_a_report_shows_after_a_while_and_stays_the_same_request() {
        let mut pairs = Pairs::default();
        let look = dialog("a", "ls");
        assert_eq!(pairs.pair(&blocked(1), &look, None), Pairing::Waiting);
        pass(3000).await;
        assert_eq!(pairs.pair(&blocked(1), &look, None), Pairing::ScreenOnly);
        let late = Some(report(10, Some("ls")));
        assert_eq!(
            pairs.pair(&blocked(1), &look, late.clone()),
            Pairing::ScreenOnly
        );
        // It is spent all the same.
        assert_eq!(
            pairs.pair(&blocked(2), &dialog("b", "ls"), late),
            Pairing::Waiting
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_dialog_that_the_screen_shows_in_part_takes_a_late_report() {
        let mut pairs = Pairs::default();
        let Look::List(mut list) = dialog("a", "echo end") else {
            unreachable!()
        };
        list.partial = true;
        let look = Look::List(list);
        pairs.pair(&blocked(1), &look, None);
        pass(3000).await;
        assert_eq!(pairs.pair(&blocked(1), &look, None), Pairing::ScreenOnly);
        let late = pairs.pair(
            &blocked(1),
            &look,
            Some(report(10, Some("echo start; echo end"))),
        );
        assert_eq!(reported(&late), Some(10));
    }

    #[tokio::test(start_paused = true)]
    async fn a_dialog_keeps_its_report_while_it_is_drawn_and_core_notices_it() {
        let mut pairs = Pairs::default();
        let works = terminal(AgentStatusState::Working, 1);
        let half = pairs.pair(&works, &dialog("", "ls"), Some(report(10, Some("ls"))));
        assert_eq!(reported(&half), Some(10));
        pass(100).await;
        let look = dialog("a", "ls");
        let whole = pairs.pair(&blocked(2), &look, Some(report(10, Some("ls"))));
        assert_eq!(reported(&whole), Some(10));
        pass(1000).await;
        let gone = Look::Unknown { link: None };
        pairs.pair(&blocked(2), &gone, Some(report(10, Some("ls"))));
        let again = pairs.pair(&blocked(2), &look, Some(report(10, Some("ls"))));
        assert_eq!(reported(&again), Some(10));
    }

    #[tokio::test(start_paused = true)]
    async fn an_agent_without_a_hook_does_not_wait() {
        let bare = TerminalFacts {
            labels: std::collections::BTreeMap::new(),
            ..blocked(1)
        };
        assert_eq!(
            Pairs::default().pair(&bare, &dialog("a", "ls"), None),
            Pairing::ScreenOnly
        );
    }
}
