//! Gives a Claude Code session that Claude Code has not named the first thing the user asked in it,
//! as the `sigo.prompt` label of its terminal, so every client shows the same name for it.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::time::Duration;

use herdr_client::labels::SIGO_PROMPT_LABEL;
use herdr_client::tab_label::{is_unnamed_session, shown_title};
use sigo_conversations::{CLAUDE_CODE_APP, TerminalFacts, claude_first_prompt};
use sigo_inbox::{AgentProjectionManager, TerminalReference};
use tokio::sync::watch;
use tokio_util::task::TaskTracker;

use crate::streams::TerminalStreamManager;

/// The transcript gets the prompt a moment after the agent says that it works.
const SETTLE: Duration = Duration::from_secs(1);

pub(crate) fn spawn(
    tasks: &TaskTracker,
    agents: AgentProjectionManager,
    streams: TerminalStreamManager,
    claude_home: PathBuf,
    mut shutdown: watch::Receiver<bool>,
) {
    tasks.spawn(async move {
        tokio::select! {
            _ = shutdown.wait_for(|stop| *stop) => {}
            () = keep_prompts(&agents, &streams, &claude_home) => {}
        }
    });
}

async fn keep_prompts(
    agents: &AgentProjectionManager,
    streams: &TerminalStreamManager,
    claude_home: &Path,
) {
    let mut versions = agents.subscribe_version();
    let mut looked = HashMap::new();
    while versions.changed().await.is_ok() {
        tokio::time::sleep(SETTLE).await;
        versions.mark_unchanged();
        let Some(projected) = agents.current() else {
            continue;
        };
        let mut now = HashMap::new();
        for entry in projected.inbox.entries {
            if entry.agent.as_deref() != Some(CLAUDE_CODE_APP) {
                continue;
            }
            // A prompt always comes with one of these.
            let at = (entry.created_at, entry.turn, entry.state);
            if looked.get(&entry.reference) != Some(&at) {
                keep_prompt(streams, claude_home, &entry.reference).await;
            }
            now.insert(entry.reference, at);
        }
        looked = now;
    }
}

async fn keep_prompt(
    streams: &TerminalStreamManager,
    claude_home: &Path,
    reference: &TerminalReference,
) {
    // Only this computer's own sessions: the files of another machine are not here.
    let Some((_, session)) = streams.find_core_session(reference.core_id.as_str()).await else {
        return;
    };
    let address = reference.address.as_str();
    let Ok(terminal) = session.terminal_get(address).await else {
        return;
    };
    if !is_unnamed_session(&shown_title(&terminal.title)) {
        return;
    }
    let pid = TerminalFacts::from_local_terminal(&terminal, false).pid;
    let home = claude_home.to_path_buf();
    let prompt = tokio::task::spawn_blocking(move || claude_first_prompt(&home, pid))
        .await
        .ok()
        .flatten()
        .unwrap_or_default();
    let current = terminal
        .labels
        .get(SIGO_PROMPT_LABEL)
        .map_or("", String::as_str);
    if prompt == current {
        return;
    }
    // An empty value removes the label.
    let patch = BTreeMap::from([(SIGO_PROMPT_LABEL.to_owned(), prompt)]);
    if let Err(err) = session.terminal_label(address, patch).await {
        tracing::debug!(%err, "could not label a session with its first prompt");
    }
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    use sigo_host_core::ensure_private_socket_dir;
    use sigo_protocol::environment::v1::CoreSourceKind;

    use super::*;
    use crate::core_probe::CoreConfig;

    /// Stands in for Claude Code in a session that it has not named.
    const AGENT: &str = r#"
import os, sys, time
home, session = sys.argv[1], 'f0fe98ac-0000-4000-8000-000000000001'
os.makedirs(home + '/sessions')
os.makedirs(home + '/projects/-repo')
with open('%s/sessions/%d.json' % (home, os.getpid()), 'w') as file:
    file.write('{"sessionId":"%s"}' % session)
with open('%s/projects/-repo/%s.jsonl' % (home, session), 'w') as file:
    file.write('{"type":"user","uuid":"u1","message":{"role":"user","content":"What changed?"}}')
print('\x1b]0;\u2733 Claude Code\x07\x1b]7501;state=working:app=claude-code\x1b\\', end='', flush=True)
time.sleep(600)
"#;

    #[tokio::test(flavor = "multi_thread")]
    async fn an_unnamed_session_goes_by_its_first_prompt_in_a_real_core() {
        let hc = std::env::var("SIGO_TEST_HC")
            .ok()
            .filter(|path| !path.is_empty())
            .unwrap_or_else(|| "hc".to_owned());
        if Command::new(&hc).arg("--version").output().is_err() {
            eprintln!("skipping real-hc test: `hc` not found in PATH or SIGO_TEST_HC");
            return;
        }
        let root = PathBuf::from("/tmp").join(format!("sigo-prompt-{}", uuid::Uuid::new_v4()));
        ensure_private_socket_dir(&root).unwrap();
        ensure_private_socket_dir(&root.join("state")).unwrap();
        let socket = root.join("hc.sock");
        let run = |args: &[&str]| {
            let mut command = Command::new(&hc);
            command
                .args(args)
                .current_dir(&root)
                .env("HC_SOCKET", &socket);
            for home in [
                "HOME",
                "XDG_RUNTIME_DIR",
                "XDG_CONFIG_HOME",
                "XDG_STATE_HOME",
                "XDG_DATA_HOME",
                "XDG_CACHE_HOME",
            ] {
                command.env(home, &root);
            }
            assert!(command.output().unwrap().status.success(), "hc {args:?}");
        };
        run(&["server", "start"]);
        let agent = root.join("agent.py");
        std::fs::write(&agent, AGENT).unwrap();
        let claude_home = root.join("claude");
        run(&[
            "run",
            "--bg",
            "--no-parent",
            "--no-notify",
            "python3",
            "-u",
            agent.to_str().unwrap(),
            claude_home.to_str().unwrap(),
        ]);

        let streams = TerminalStreamManager::new(
            root.join("state"),
            CoreConfig {
                source: CoreSourceKind::Explicit,
                sockets: vec![socket.clone()],
            },
        );
        let tasks = TaskTracker::new();
        let (stop, shutdown) = watch::channel(false);
        let agents = crate::inbox_wiring::wire_inbox_default(
            streams.local_environment_id(),
            &root.join("state"),
            &streams,
            sigo_host_core::SupervisionRegistry::new(),
            sigo_inbox::DEFAULT_SNOOZE_MS,
            crate::access_ports::daemon_access(root.join("state")),
            shutdown.clone(),
            tasks.clone(),
        )
        .agents;
        agents.spawn(shutdown.clone());
        spawn(&tasks, agents.clone(), streams, claude_home, shutdown);
        agents.ensure_started();

        let mut title = String::new();
        for _ in 0..100 {
            if let Some(entry) = agents
                .current()
                .and_then(|p| p.inbox.entries.into_iter().next())
            {
                title = entry.title;
            }
            if title == "What changed?" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        stop.send_replace(true);
        run(&["server", "stop"]);
        let _ = std::fs::remove_dir_all(&root);
        assert_eq!(title, "What changed?");
    }
}
