//! What a person has to know before they lend the terminal of an agent to a Bot (ADR-0104).

use std::fs::File;
use std::io::{Read as _, Seek as _, SeekFrom};
use std::path::Path;

use sigo_types::id::CliSessionId;
use tokio_util::sync::CancellationToken;

use crate::adapter::{AdapterPaths, Found, TerminalFacts, Unreadable, adapter};

/// The newest turn is near the end. A turn with long output can be some way up.
const TAILS: [u64; 2] = [1024 * 1024, 32 * 1024 * 1024];

/// How much an agent does without asking.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PermissionMode {
    Asks,
    MayActWithoutAsking,
    DoesNotAsk,
    Unknown,
}

/// What about the terminal itself speaks against a loan.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NotLendable {
    RemoteMachine,
    NoAgent,
    /// The agent has said nothing yet.
    NoConversation,
    ConversationUnknown,
    AgentTooNew,
}

/// What is known of one terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Examined {
    /// "Claude Code". Empty when no agent is known.
    pub agent_name: &'static str,
    /// Why no Bot can look after it. `None` when nothing about the terminal speaks against it.
    pub reason: Option<NotLendable>,
    pub mode: PermissionMode,
    /// The conversation that a loan is about. Known when there is no `reason`.
    pub conversation: Option<CliSessionId>,
}

/// Looks at the conversation of a terminal. The mode is read again each time: an agent can change it
/// in the middle of a conversation, and the flags it was started with do not say so.
pub(crate) async fn examine(facts: TerminalFacts, paths: AdapterPaths) -> Examined {
    let stops = CancellationToken::new();
    let read = crate::worker::run(&stops, move |stops| examine_now(&facts, &paths, stops));
    read.await.unwrap_or(Examined {
        agent_name: "",
        reason: Some(NotLendable::ConversationUnknown),
        mode: PermissionMode::Unknown,
        conversation: None,
    })
}

fn examine_now(facts: &TerminalFacts, paths: &AdapterPaths, stops: &CancellationToken) -> Examined {
    let known = facts.app.as_deref().and_then(adapter);
    let cannot = |reason| Examined {
        agent_name: known.map_or("", |known| known.name),
        reason: Some(reason),
        mode: PermissionMode::Unknown,
        conversation: None,
    };
    if !facts.live {
        return cannot(NotLendable::NoAgent);
    }
    if facts.remote_machine {
        return cannot(NotLendable::RemoteMachine);
    }
    if facts.app.is_none() {
        return cannot(NotLendable::NoAgent);
    }
    let Some(agent) = known else {
        return cannot(NotLendable::ConversationUnknown);
    };
    match (agent.find)(facts, paths, stops) {
        Found::NotStarted => cannot(NotLendable::NoConversation),
        Found::Unreadable(Unreadable::NewerThanKnown) => cannot(NotLendable::AgentTooNew),
        Found::Unreadable(Unreadable::Because(_)) => cannot(NotLendable::ConversationUnknown),
        Found::Open(conversation) => Examined {
            agent_name: agent.name,
            reason: None,
            mode: newest_mode(&conversation.source.path, agent.permission_mode)
                .unwrap_or(PermissionMode::Unknown),
            conversation: Some(conversation.id),
        },
    }
}

/// The last line of a transcript that states how much its agent asks.
fn newest_mode(
    transcript: &Path,
    read: fn(&str) -> Option<PermissionMode>,
) -> Option<PermissionMode> {
    let mut file = File::open(transcript).ok()?;
    let length = file.metadata().ok()?.len();
    for tail in TAILS {
        let start = length.saturating_sub(tail);
        file.seek(SeekFrom::Start(start)).ok()?;
        let mut bytes = Vec::new();
        (&mut file).take(tail).read_to_end(&mut bytes).ok()?;
        let text = String::from_utf8_lossy(&bytes);
        // The first line may have lost its start. Then it is no JSON, and nothing is read from it.
        if let Some(mode) = text.lines().rev().find_map(read) {
            return Some(mode);
        }
        if start == 0 {
            return None;
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use super::*;
    use crate::log::tests::TestDir;

    const ID: &str = "f0fe98ac-0000-4000-8000-000000000003";

    fn claude(
        home: &TestDir,
        version: &str,
        transcript: Option<&str>,
    ) -> (TerminalFacts, AdapterPaths) {
        fs::create_dir_all(home.join("sessions")).unwrap();
        fs::create_dir_all(home.join("projects/-repo")).unwrap();
        fs::write(
            home.join("sessions/7.json"),
            format!(r#"{{"sessionId":"{ID}","version":"{version}","startedAt":5}}"#),
        )
        .unwrap();
        if let Some(text) = transcript {
            fs::write(home.join(format!("projects/-repo/{ID}.jsonl")), text).unwrap();
        }
        let paths = AdapterPaths {
            claude_home: home.to_path_buf(),
            codex_home: PathBuf::new(),
            agy_home: PathBuf::new(),
            opencode_data: PathBuf::new(),
            opencode_config: PathBuf::new(),
            reports: home.join("reports"),
        };
        let facts = TerminalFacts {
            live: true,
            app: Some("claude-code".to_owned()),
            pid: Some(7),
            ..Default::default()
        };
        (facts, paths)
    }

    #[test]
    fn a_terminal_without_a_readable_conversation_says_why() {
        let home = TestDir::new();
        let (facts, paths) = claude(&home, "2.1.358", None);
        let reason =
            |facts: &TerminalFacts| examine_now(facts, &paths, &CancellationToken::new()).reason;
        assert_eq!(reason(&facts), Some(NotLendable::NoConversation));
        let ended = TerminalFacts {
            live: false,
            ..facts.clone()
        };
        assert_eq!(reason(&ended), Some(NotLendable::NoAgent));
        let shell = TerminalFacts {
            app: None,
            ..facts.clone()
        };
        assert_eq!(reason(&shell), Some(NotLendable::NoAgent));
        let remote = TerminalFacts::remote(Some("claude-code".to_owned()));
        assert_eq!(reason(&remote), Some(NotLendable::RemoteMachine));
        let other = TerminalFacts {
            app: Some("some-agent".to_owned()),
            ..facts.clone()
        };
        assert_eq!(reason(&other), Some(NotLendable::ConversationUnknown));
        claude(&home, "9.0.0", Some("{}"));
        assert_eq!(reason(&facts), Some(NotLendable::AgentTooNew));
    }

    #[test]
    fn the_newest_turn_says_how_much_the_agent_asks() {
        let home = TestDir::new();
        let turn = |mode: &str| format!(r#"{{"type":"user","permissionMode":"{mode}"}}"#);
        let last = r#"{"type":"assistant"}"#;
        for (modes, expected) in [
            (vec!["bypassPermissions", "default"], PermissionMode::Asks),
            (
                vec!["default", "bypassPermissions"],
                PermissionMode::DoesNotAsk,
            ),
            (vec!["plan"], PermissionMode::Asks),
            (vec!["acceptEdits"], PermissionMode::MayActWithoutAsking),
            (vec!["auto"], PermissionMode::MayActWithoutAsking),
            (vec!["something new"], PermissionMode::Unknown),
            (vec![], PermissionMode::Unknown),
        ] {
            let mut lines: Vec<String> = modes.iter().map(|mode| turn(mode)).collect();
            lines.push(last.to_owned());
            let (facts, paths) = claude(&home, "2.1.358", Some(&lines.join("\n")));
            let examined = examine_now(&facts, &paths, &CancellationToken::new());
            assert_eq!(
                (examined.reason, examined.mode),
                (None, expected),
                "{modes:?}"
            );
            assert_eq!(examined.agent_name, "Claude Code");
            assert_eq!(examined.conversation, Some(ID.parse().unwrap()));
        }
    }
}
