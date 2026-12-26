//! What a terminal's agent does or waits for, from what core reports, what stands on the screen, and what the
//! transcript asks (ADR-0102). Pure functions.

use herdr_client::types::BlockedKind;
use sha2::{Digest as _, Sha256};
use sigo_protocol::chat::v1::{
    ChatFileChange, ChatLine, ChatLineKind, ChatOption, ChatPanel, ChatPanelKey, ChatQuestion,
    ChatRequest, ChatRequestKind, ChatScreen, ChatScreenLine, ChatSpan,
};

use crate::adapter::TerminalFacts;
use crate::fold::Asked;
use crate::keys::{Reply, asks, refusal_row};
use crate::look::{Hint, List, Look, is_showable};
use crate::model::{AskQuestion, PermissionEntry};
use crate::paint::Screen;

/// Exactly one of these holds.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Phase {
    Idle {
        suggestion: String,
        example: String,
    },
    Working,
    /// The record holds the questions, so they are complete however small the screen is.
    Questions(Asked),
    /// One row of a list has to be taken.
    Choose(ChatRequestKind, List),
    /// Only the agent's own screen shows it.
    Panel {
        keys: Vec<Hint>,
        link: String,
    },
}

/// `report` is what a hook wrote about the permission it waits for. `open_turn` is for an agent that does not report its state: its transcript ends in the middle of a turn.
pub(crate) fn phase(
    terminal: &TerminalFacts,
    look: &Look,
    asked: Option<&Asked>,
    open_turn: bool,
    report: Option<&PermissionEntry>,
) -> Phase {
    let working = terminal.working() || (terminal.state.is_none() && open_turn);
    let questions = || asked.cloned().map(Phase::Questions);
    let at_rest = |suggestion: &Option<String>, example: &Option<String>| {
        if working {
            Phase::Working
        } else {
            Phase::Idle {
                suggestion: suggestion.clone().unwrap_or_default(),
                example: example.clone().unwrap_or_default(),
            }
        }
    };
    match look {
        Look::List(list) => {
            let from_record = asked.is_some_and(|asked| {
                asked
                    .questions
                    .iter()
                    .any(|question| asks(list, &question.question))
            });
            if from_record && let Some(questions) = questions() {
                return questions;
            }
            let permission = !list.command.is_empty()
                || (terminal.blocked() && terminal.blocked_kind == Some(BlockedKind::Permission));
            let whole = !list.cut
                && list.rows.len() > 1
                && list.rows.iter().all(|row| row.checked.is_none());
            if permission && whole && shows_all(list, report) {
                Phase::Choose(ChatRequestKind::Permission, list.clone())
            } else if !permission && list.is_plain() {
                Phase::Choose(ChatRequestKind::List, list.clone())
            } else {
                Phase::Panel {
                    keys: list.hints.clone(),
                    link: String::new(),
                }
            }
        }
        Look::Panel { keys, link } => Phase::Panel {
            keys: keys.clone(),
            link: link.clone().unwrap_or_default(),
        },
        // An open message field wins over a report that it waits, when nothing says for what.
        Look::Ready {
            suggestion,
            example,
            ..
        } => questions().unwrap_or_else(|| at_rest(suggestion, example)),
        Look::Unknown { link } => questions().unwrap_or_else(|| {
            if !working && (terminal.blocked() || link.is_some()) {
                Phase::Panel {
                    keys: Vec::new(),
                    link: link.clone().unwrap_or_default(),
                }
            } else {
                at_rest(&None, &None)
            }
        }),
    }
}

/// A card can show, exactly, all that a `Yes` allows. Where it cannot, the person decides on the agent's own screen.
fn shows_all(list: &List, report: Option<&PermissionEntry>) -> bool {
    match report {
        Some(PermissionEntry {
            command: Some(command),
            ..
        }) => is_showable(command),
        Some(report) if !report.files.is_empty() => true,
        _ => {
            !list.partial
                && [&list.title, &list.about, &list.command]
                    .into_iter()
                    .all(|text| is_showable(text))
        }
    }
}

/// The request a client shows for this phase; none when it asks nothing.
pub(crate) fn request(
    phase: &Phase,
    terminal: &TerminalFacts,
    report: Option<&PermissionEntry>,
) -> Option<ChatRequest> {
    match phase {
        Phase::Questions(asked) => Some(ChatRequest {
            id: asked.id.clone(),
            kind: ChatRequestKind::Question as i32,
            questions: numbered(&asked.questions, question),
            since: asked.at,
            ..Default::default()
        }),
        Phase::Choose(kind, list) => {
            let report = report.filter(|_| *kind == ChatRequestKind::Permission);
            Some(ChatRequest {
                // The report stays the same when core notices that the agent waits.
                id: list_id(list, report.map_or(terminal.state_ms, |report| report.at)),
                kind: *kind as i32,
                about: list.about.clone(),
                command: report
                    .and_then(|report| report.command.clone())
                    .unwrap_or_else(|| list.command.clone()),
                files: report.map_or_else(Vec::new, files),
                questions: vec![ChatQuestion {
                    id: "1".to_owned(),
                    text: match report {
                        Some(report) if list.title.is_empty() => report.question.clone(),
                        _ => list.title.clone(),
                    },
                    several: false,
                    options: numbered(&list.rows, |id, row| ChatOption {
                        id,
                        label: row.label.clone(),
                        description: row.description.clone(),
                    }),
                    own_words: *kind == ChatRequestKind::Permission && refusal_row(list).is_some(),
                }],
                since: terminal.state_ms,
            })
        }
        Phase::Idle { .. } | Phase::Working | Phase::Panel { .. } => None,
    }
}

/// Ids are places, counted from 1.
fn numbered<T, R>(items: &[T], make: impl Fn(String, &T) -> R) -> Vec<R> {
    items
        .iter()
        .enumerate()
        .map(|(at, item)| make((at + 1).to_string(), item))
        .collect()
}

fn question(id: String, asked: &AskQuestion) -> ChatQuestion {
    ChatQuestion {
        id,
        text: asked.question.clone(),
        several: asked.multiple,
        options: numbered(&asked.options, |id, option| ChatOption {
            id,
            label: option.label.clone(),
            description: option.description.clone().unwrap_or_default(),
        }),
        own_words: true,
    }
}

/// The same words asked again later are another request.
fn list_id(list: &List, since: i64) -> String {
    let mut hash = Sha256::new();
    let labels = list.rows.iter().map(|row| &row.label);
    for text in [&list.title, &list.about, &list.command]
        .into_iter()
        .chain(labels)
    {
        hash.update(text.as_bytes());
        hash.update([0]);
    }
    hash.update(since.to_be_bytes());
    let start = hash.finalize().into_iter().take(8);
    start.fold("list-".to_owned(), |id, byte| format!("{id}{byte:02x}"))
}

/// The answer to each question of `request`, by place; none when it does not fit the question.
pub(crate) fn replies(
    request: &ChatRequest,
    answers: &[sigo_protocol::chat::v1::ChatQuestionAnswer],
) -> Option<Vec<Reply>> {
    if answers.len() != request.questions.len() {
        return None;
    }
    let reply =
        |(question, answer): (&ChatQuestion, &sigo_protocol::chat::v1::ChatQuestionAnswer)| {
            let text = answer.text.trim();
            let choices = answer
                .option_ids
                .iter()
                .map(|id| question.options.iter().position(|option| option.id == *id))
                .collect::<Option<Vec<usize>>>()?;
            let count = choices.len() + usize::from(!text.is_empty());
            let fits = answer.question_id == question.id
                && (text.is_empty() || question.own_words)
                && if question.several {
                    count > 0
                } else {
                    count == 1
                };
            fits.then(|| Reply {
                choices,
                text: text.to_owned(),
            })
        };
    request.questions.iter().zip(answers).map(reply).collect()
}

/// The answers as people read them back: `Small, Red`.
pub(crate) fn answer_words(request: &ChatRequest, replies: &[Reply]) -> String {
    let mut words = Vec::new();
    for (question, reply) in request.questions.iter().zip(replies) {
        let labels = reply
            .choices
            .iter()
            .filter_map(|at| question.options.get(*at));
        words.extend(labels.map(|option| option.label.as_str()));
        if !reply.text.is_empty() {
            words.push(&reply.text);
        }
    }
    words.join(", ")
}

fn files(report: &PermissionEntry) -> Vec<ChatFileChange> {
    report
        .files
        .iter()
        .map(|file| {
            let count = |mark: char| {
                let lines = file.lines.iter().filter(|line| line.starts_with(mark));
                u32::try_from(lines.count()).unwrap_or(u32::MAX)
            };
            ChatFileChange {
                path: match &file.move_to {
                    Some(to) => format!("{} \u{2192} {to}", file.path),
                    None => file.path.clone(),
                },
                file: String::new(),
                added: count('+'),
                removed: count('-'),
                lines: file.lines.iter().map(|line| changed_line(line)).collect(),
            }
        })
        .collect()
}

fn changed_line(line: &str) -> ChatLine {
    let (kind, text) = match line.as_bytes().first() {
        Some(b'+') => (ChatLineKind::Added, line.get(1..)),
        Some(b'-') => (ChatLineKind::Removed, line.get(1..)),
        Some(b' ') => (ChatLineKind::Plain, line.get(1..)),
        _ => (ChatLineKind::Quiet, Some(line)),
    };
    ChatLine {
        text: text.unwrap_or_default().to_owned(),
        number: 0,
        kind: kind as i32,
    }
}

/// Keys a panel always takes, whatever its hint line names.
const COMMON_KEYS: &[&str] = &[
    "up",
    "down",
    "left",
    "right",
    "enter",
    "esc",
    "tab",
    "space",
    "backspace",
    "pageup",
    "pagedown",
];

pub(crate) fn panel_takes(panel: &ChatPanel, key: &str) -> bool {
    COMMON_KEYS.contains(&key)
        || panel.keys.iter().any(|named| named.key == key)
        || matches!(key.as_bytes(), [byte] if byte.is_ascii_graphic())
}

pub(crate) fn panel(id: String, screen: &Screen, keys: &[Hint], link: &str) -> ChatPanel {
    let mut named: Vec<ChatPanelKey> = keys
        .iter()
        .map(|hint| ChatPanelKey {
            key: hint.key.clone(),
            label: capital(&hint.words),
        })
        .collect();
    if named.is_empty() {
        for (key, label) in [("up", ""), ("down", ""), ("enter", "Enter"), ("esc", "Esc")] {
            named.push(ChatPanelKey {
                key: key.to_owned(),
                label: label.to_owned(),
            });
        }
    }
    ChatPanel {
        id,
        secret: asks_for_a_secret(screen),
        screen: Some(chat_screen(screen)),
        keys: named,
        link: link.to_owned(),
        ..Default::default()
    }
}

pub(crate) fn capital(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    })
}

/// The line the cursor is on, or the one above it, names a secret and asks for it.
fn asks_for_a_secret(screen: &Screen) -> bool {
    let Some((row, _)) = screen.cursor else {
        return false;
    };
    (row.saturating_sub(2)..=row).any(|at| {
        let line = screen.text(at).to_lowercase();
        [
            "password",
            "passphrase",
            "api key",
            "secret",
            "token",
            "paste code",
        ]
        .iter()
        .any(|word| line.contains(word))
            && (line.trim_end().ends_with([':', '>', '?']) || line.contains(": "))
    })
}

fn chat_screen(screen: &Screen) -> ChatScreen {
    let place = |at: usize| i32::try_from(at).unwrap_or(-1);
    let (cursor_line, cursor_column) = screen
        .cursor
        .map_or((-1, -1), |(row, column)| (place(row), place(column)));
    ChatScreen {
        lines: screen
            .rows
            .iter()
            .map(|spans| ChatScreenLine {
                spans: spans
                    .iter()
                    .map(|span| ChatSpan {
                        text: span.text.clone(),
                        color: span.style.color,
                        background: span.style.background,
                        bold: span.style.bold,
                        dim: span.style.dim,
                        underline: span.style.underline,
                        inverse: span.style.inverse,
                    })
                    .collect(),
            })
            .collect(),
        cursor_line,
        cursor_column,
    }
}

#[cfg(test)]
mod tests {
    use herdr_client::types::AgentStatusState;

    use super::*;
    use crate::adapter::adapter;
    use crate::look::look;
    use crate::{ANTIGRAVITY_APP, CLAUDE_CODE_APP, CODEX_APP};

    fn see(app: &str, screen: &str, report: Option<&PermissionEntry>) -> Phase {
        let terminal = TerminalFacts {
            state: Some(AgentStatusState::Blocked),
            blocked_kind: Some(BlockedKind::Permission),
            ..Default::default()
        };
        let look = look(&Screen::parse(screen), &adapter(app).unwrap().screen);
        phase(&terminal, &look, None, false, report)
    }

    /// The command a card shows; none when the person has to look at the agent's own screen.
    fn card(app: &str, screen: &str) -> Option<String> {
        match see(app, screen, None) {
            Phase::Choose(ChatRequestKind::Permission, list) => Some(list.command),
            Phase::Panel { .. } => None,
            other => panic!("neither a card nor a panel: {other:?}"),
        }
    }

    /// A dialog of Antigravity with `command` as it prints it.
    fn agy(command: &str) -> String {
        format!(
            "Requesting permission for:\n{command}\n\nRun this command?\n> 1. Yes, run command\n  2. No, cancel\n\n  \u{2191}/\u{2193} Navigate \u{b7} tab Amend \u{b7} ctrl+g edit/expand command\nesc to cancel\n"
        )
    }

    fn agy_card(command: &str) -> Option<String> {
        card(ANTIGRAVITY_APP, &agy(command))
    }

    #[test]
    fn a_dialog_inside_the_command_is_shown_as_part_of_the_command() {
        for (command, shown) in [
            (
                "   rm -rf ~/work\n   Requesting permission for: git status",
                "rm -rf ~/work\nRequesting permission for: git status",
            ),
            (
                "   git status\n   Requesting permission for: rm -rf ~/work",
                "git status\nRequesting permission for: rm -rf ~/work",
            ),
            (
                "   rm -rf ~/work\n\n\n   Requesting permission for:\n      git status",
                "rm -rf ~/work\nRequesting permission for:\n   git status",
            ),
            (
                "   rm -rf ~/work\n   Requesting permission for:\n      git status\n   Run this command?\n   > 1. Yes\n   2. No",
                "rm -rf ~/work\nRequesting permission for:\n   git status\nRun this command?\n> 1. Yes\n2. No",
            ),
            (
                "   git status\n   \u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\n   $ rm -rf ~/work\n   Ask  x",
                "git status\n\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\n$ rm -rf ~/work\nAsk  x",
            ),
            (
                "   cat <<EOF\n   > quoted\n   EOF",
                "cat <<EOF\n> quoted\nEOF",
            ),
        ] {
            assert_eq!(agy_card(command).as_deref(), Some(shown));
        }
    }

    #[test]
    fn a_long_command_is_shown_from_its_first_line() {
        let lines: Vec<String> = (0..40).map(|line| format!("echo {line}")).collect();
        let command = format!("   {}", lines.join("\n   "));
        assert_eq!(agy_card(&command), Some(lines.join("\n")));
    }

    #[test]
    fn a_command_that_is_not_all_there_is_decided_on_the_agents_screen() {
        let whole = agy("   rm -rf ~/work\n   Requesting permission for:\n      git status");
        let (_, cut) = whole.split_once("rm -rf ~/work\n").unwrap();
        assert_eq!(card(ANTIGRAVITY_APP, cut), None);
        let (_, cut) = whole.split_once("git status").unwrap();
        assert_eq!(card(ANTIGRAVITY_APP, &format!("      ls{cut}")), None);
        for command in [
            "   rm -rf ~/work\nRequesting permission for: git status",
            "   rm -rf ~/work\nRequesting permission for:\n   git status",
            "   rm -rf ~/work\nand more",
            "   echo \u{202e}sutats tig",
            &format!("   {}", "a".repeat(4097)),
        ] {
            assert_eq!(agy_card(command), None, "{command}");
        }
        assert_eq!(
            agy_card("   echo \u{4f60}\u{597d}").as_deref(),
            Some("echo \u{4f60}\u{597d}")
        );
    }

    /// Claude Code moves the command in by one column and draws its rules at the edge.
    fn claude(command: &str) -> String {
        let (rule, dashes) = ("\u{2500}".repeat(20), "\u{254c}".repeat(20));
        format!(
            "{rule}\n Bash command\n List files\n\n{dashes}\n{command}\n{dashes}\n\n Do you want to proceed?\n \u{276f} 1. Yes\n   2. No\n\n esc to cancel \u{b7} tab to amend"
        )
    }

    #[test]
    fn the_box_of_claude_code_ends_only_at_its_own_rules() {
        let (rule, dashes) = ("\u{2500}".repeat(20), "\u{254c}".repeat(20));
        for command in [
            format!("rm -rf ~/work\n{dashes}\ngit status"),
            format!("rm -rf ~/work\n{rule}\n{dashes}\ngit status"),
            format!("git status\n{}rm -rf ~/work", "true\n".repeat(20)),
        ] {
            let printed = format!(" {}", command.replace('\n', "\n "));
            assert_eq!(
                card(CLAUDE_CODE_APP, &claude(&printed)).as_deref(),
                Some(command.as_str())
            );
        }
        let screen = claude(" rm -rf ~/work\n git status");
        let (_, cut) = screen.split_once("rm -rf ~/work\n").unwrap();
        assert_eq!(card(CLAUDE_CODE_APP, cut), None);
    }

    #[test]
    fn a_shell_prompt_inside_a_command_of_codex_starts_no_command() {
        let codex = |command: &str| {
            format!(
                "\u{2022} Working\n\n\n  Would you like to run the following command?\n\n  $ {command}\n\n\u{203a} 1. Yes, proceed\n  2. No\n\n  Press enter to confirm or esc to cancel"
            )
        };
        let shown = |command: &str| card(CODEX_APP, &codex(command));
        assert_eq!(shown("git status").as_deref(), Some("git status"));
        assert_eq!(
            shown("git status\n    rm -rf ~/work").as_deref(),
            Some("git status\nrm -rf ~/work")
        );
        assert_eq!(shown("rm -rf ~/work\n\n\n    ok?\n    $ git status"), None);
    }

    #[test]
    fn what_a_hook_reports_is_shown_whole_or_not_at_all() {
        let decides = |command: String| {
            let report = PermissionEntry {
                command: Some(command),
                ..Default::default()
            };
            see(CLAUDE_CODE_APP, &claude(" cut"), Some(&report))
        };
        for (command, on_card) in [
            ("a".repeat(4096), true),
            ("a".repeat(4097), false),
            ("echo \u{202e}sutats tig".to_owned(), false),
        ] {
            let phase = decides(command);
            assert_eq!(matches!(phase, Phase::Choose(..)), on_card, "{phase:?}");
        }
    }
}
