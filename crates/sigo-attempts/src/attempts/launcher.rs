//! Starts and stops **Bot terminals** in the local `herdr-core`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use herdr_client::error::CoreError;
use herdr_client::labels::{HERDR_SEEN_LABEL, SIGO_BOT_ATTEMPT_LABEL, SIGO_BOT_LABEL};
use herdr_client::session::CoreSession;
use herdr_client::types::{CoreErrorKind, Terminal, TerminalRunParams, TerminalState};
use rusqlite::params;
use sigo_tasks::TaskRequirements;
use sigo_types::BoxFuture;
use sigo_types::id::TaskId;
use sigo_types::report_command::{ReportCommand, shell_quote};
use tokio::time::Instant;

use super::bot_terminals::{Launch, Unknown, find_terminals, runs};
use super::chat_hook::prepare_chat_hook;
use super::cleanup::clean_up;
use super::earlier_work::{self, Place};
use super::files::{AttemptFiles, Handed, NotHanded};
use super::report::ReportToken;
use super::result_branch::keep_result;
use super::rows::json;
use super::worktree::DirectoryError;
use super::{AttemptExecutor, Attempts, AttemptsError, EffectOutcome, PendingEffect, requirements};
use crate::SupervisorProfile;
use crate::attempt_machine::{AttemptEffect, AttemptId, BotTerminal, SystemEvent, WorkDirectory};
use crate::core_sessions::{CORE_RPC_TIMEOUT, TerminalSessions};
use crate::evidence::{Baseline, snapshot};

/// How long an agent has to say that it runs. One that ends within this time never started; one
/// that is still there afterwards did.
const START_WATCH: Duration = Duration::from_secs(10);
const START_LOOK: Duration = Duration::from_millis(100);
/// A large repository takes a while. Work without a snapshot can still be done and reported.
const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(60);
/// How long a stopped terminal may take to end.
const STOP_WATCH: Duration = Duration::from_secs(10);
const COMMAND_NOT_FOUND: i32 = 127;
const MAX_TERMINAL_NAME_CHARS: usize = 100;

/// Carries out [`AttemptEffect::StartTerminal`], [`AttemptEffect::KeepResult`] and
/// [`AttemptEffect::StopTerminal`], and hands every other effect to `next`.
pub struct AttemptLauncher {
    pub attempts: Attempts,
    pub profiles: Arc<dyn SupervisorProfile>,
    pub cores: Arc<dyn TerminalSessions>,
    pub state_dir: PathBuf,
    /// The `sigo` that agents report with.
    pub sigo_program: PathBuf,
    pub files: AttemptFiles,
    pub next: Arc<dyn AttemptExecutor>,
}

impl AttemptExecutor for AttemptLauncher {
    fn carry_out<'a>(&'a self, effect: &'a PendingEffect) -> BoxFuture<'a, EffectOutcome> {
        match &effect.effect {
            AttemptEffect::StartTerminal {
                terminal,
                directory,
                dispatch,
            } => Box::pin(async move {
                let attempt = terminal.label().clone();
                match self.start(effect, &attempt, directory, dispatch).await {
                    Ok(()) => EffectOutcome::Saw(SystemEvent::Started { attempt }),
                    Err(NotStarted::Failed(reason)) => {
                        EffectOutcome::Saw(SystemEvent::StartFailed { attempt, reason })
                    }
                    Err(NotStarted::NoDirectory(reason)) => {
                        EffectOutcome::Saw(SystemEvent::NoDirectory { attempt, reason })
                    }
                    Err(NotStarted::NotYet(why)) => not_yet(effect, &why),
                }
            }),
            AttemptEffect::StopTerminal(terminal) => Box::pin(async move {
                if let Err(why) = self.stop(terminal).await {
                    return not_yet(effect, &why.to_string());
                }
                self.clean_up(&effect.task, Some(terminal)).await;
                EffectOutcome::Done
            }),
            AttemptEffect::KeepResult { .. } => Box::pin(async move {
                if let Err(error) = keep_result(&self.attempts, &self.state_dir, &effect.task).await
                {
                    return not_yet(effect, &error.to_string());
                }
                // Nothing else comes when the terminal of the result was gone before.
                self.clean_up(&effect.task, None).await;
                EffectOutcome::Done
            }),
            _ => self.next.carry_out(effect),
        }
    }

    fn takes<'a>(&'a self, effect: &'a PendingEffect) -> BoxFuture<'a, bool> {
        match effect.effect {
            // It takes no place from an agent that can start.
            AttemptEffect::StartTerminal { .. } => {
                Box::pin(async { !self.files.is_waiting(&effect.task).await })
            }
            AttemptEffect::KeepResult { .. } | AttemptEffect::StopTerminal(_) => {
                Box::pin(async { true })
            }
            _ => self.next.takes(effect),
        }
    }
}

fn not_yet(effect: &PendingEffect, why: &str) -> EffectOutcome {
    tracing::warn!(task = %effect.task, effect = effect.id, why, "An Attempt effect has to wait");
    EffectOutcome::NotYet
}

enum NotStarted {
    /// There is no place to work. The text tells the owner why and what to do.
    NoDirectory(String),
    /// It cannot start. The text tells the owner why and what to do.
    Failed(String),
    /// Nothing is decided. Look again later.
    NotYet(String),
}

fn wait_for(error: impl std::fmt::Display) -> NotStarted {
    NotStarted::NotYet(error.to_string())
}

impl From<NotHanded> for NotStarted {
    fn from(error: NotHanded) -> Self {
        match error {
            NotHanded::NotCopied(_) => {
                Self::Failed(format!("{error}. Fix this, then start the Task again."))
            }
            NotHanded::NotUtf8(path) => Self::Failed(DirectoryError::NotUtf8(path).to_string()),
            _ => wait_for(error),
        }
    }
}

impl AttemptLauncher {
    async fn clean_up(&self, task: &TaskId, stopped: Option<&BotTerminal>) {
        if let Err(error) = clean_up(&self.attempts, &self.state_dir, task, stopped).await {
            tracing::warn!(%task, %error, "Worktrees were not cleaned up");
        }
    }

    async fn start(
        &self,
        effect: &PendingEffect,
        attempt: &AttemptId,
        directory: &WorkDirectory,
        dispatch: &crate::DispatchSource,
    ) -> Result<(), NotStarted> {
        let earlier = self.attempts.launch_of(attempt).await.map_err(wait_for)?;
        let core = match &earlier {
            Some(launch) => self.cores.with_id(&launch.core_id).await,
            None => self.cores.first().await,
        };
        self.attempts.note_core(attempt, core.is_some());
        let core = core.ok_or_else(|| wait_for(Unknown::NoCore))?;
        if earlier.is_some()
            && let Some(found) = find_terminals(&core, attempt)
                .await
                .map_err(wait_for)?
                .pop()
        {
            self.store_terminal(attempt, &found.address)
                .await
                .map_err(wait_for)?;
            return watch_start(&core, &found.address).await;
        }

        let (task, feedback) = self.asked_of(effect, attempt).await.map_err(wait_for)?;
        let (bot_id, driver) = match dispatch {
            crate::DispatchSource::Original { bot, agent_driver } => (bot, agent_driver.clone()),
            crate::DispatchSource::Assignee => {
                let id = effect.bot().map_err(wait_for)?;
                let profile = self
                    .profiles
                    .profile(id)
                    .await
                    .map_err(wait_for)?
                    .ok_or_else(|| wait_for(AttemptsError::NotFound))?;
                (id, profile.agent_driver)
            }
        };
        let agent = Agent::of_driver(&driver).ok_or_else(|| {
            NotStarted::Failed(
                "Sigo can start only Claude Code or Codex for a Task. Choose one of them as the \
                 coding agent of this Bot, then start the Task again."
                    .to_owned(),
            )
        })?;
        let is_still_there = match &earlier {
            Some(launch) => tokio::fs::metadata(&launch.directory)
                .await
                .is_ok_and(|place| place.is_dir()),
            None => false,
        };
        let Place {
            directory,
            earlier: earlier_work,
            baseline,
        } = match earlier.filter(|_| is_still_there) {
            Some(launch) => Place {
                directory: launch.directory,
                earlier: launch.earlier,
                baseline: None,
            },
            None => earlier_work::prepare(
                &self.attempts,
                &self.state_dir,
                &effect.task,
                attempt,
                directory,
            )
            .await
            .map_err(wait_for)?
            .map_err(|why| NotStarted::NoDirectory(why.to_string()))?,
        };
        let baseline = match baseline {
            Some(known) => known,
            None => self
                .baseline(&effect.task, attempt, &directory)
                .await
                .map_err(wait_for)?,
        };
        let token = ReportToken::new();
        let report = ReportCommand {
            program: utf8(&self.sigo_program)?,
            state_dir: utf8(&self.state_dir)?,
            token: token.as_str().to_owned(),
        };
        let cwd = utf8(&directory)?;
        let files = self.files.hand(&effect.task, attempt).await?;
        let words = requirements::text(&task, &files, earlier_work.as_ref(), &feedback, &report);
        let command = agent.command(&self.state_dir, &words, &files).await;
        let core_id = core.core_id().clone();
        let launch = Launch {
            core_id,
            directory,
            earlier: earlier_work,
        };
        self.store_launch(attempt, launch, baseline, token)
            .await
            .map_err(wait_for)?;

        let mut labels = BTreeMap::from([
            (SIGO_BOT_LABEL.to_owned(), bot_id.to_string()),
            (
                SIGO_BOT_ATTEMPT_LABEL.to_owned(),
                attempt.as_str().to_owned(),
            ),
            ("sigo.bot_hidden".to_owned(), "1".to_owned()),
            (HERDR_SEEN_LABEL.to_owned(), "0".to_owned()),
            (
                "sigo.name".to_owned(),
                task.title
                    .as_str()
                    .chars()
                    .take(MAX_TERMINAL_NAME_CHARS)
                    .collect(),
            ),
        ]);
        labels.extend(command.label);
        let run = core.terminal_run(TerminalRunParams {
            argv: Some(vec![
                login_shell(),
                "-l".to_owned(),
                "-c".to_owned(),
                command.line,
            ]),
            cwd: Some(cwd),
            // Core refuses a second live terminal with this name.
            name: Some(terminal_name(attempt)),
            labels: Some(labels),
            // A kept terminal comes back as an empty shell when its agent is lost, which hides the loss.
            keep: Some(false),
            no_parent: Some(true),
            no_notify: Some(true),
            ..Default::default()
        });
        match tokio::time::timeout(CORE_RPC_TIMEOUT, run).await {
            Ok(Ok(started)) => {
                self.store_terminal(attempt, &started.address)
                    .await
                    .map_err(wait_for)?;
                watch_start(&core, &started.address).await
            }
            // Core answered, so there is no terminal.
            Ok(Err(CoreError::Rpc(error))) if error.kind != CoreErrorKind::NameTaken => {
                Err(NotStarted::Failed(format!(
                    "The terminal for the agent could not be started: {}. Fix this, then start the \
                     Task again.",
                    error.message.trim_end_matches('.')
                )))
            }
            Ok(Err(error)) => Err(wait_for(error)),
            Err(_) => Err(wait_for(Unknown::NoAnswer)),
        }
    }

    async fn stop(&self, terminal: &BotTerminal) -> Result<(), Unknown> {
        let attempt = terminal.label();
        let launch = self.attempts.launch_of(attempt).await?;
        let Some(launch) = launch else {
            return Ok(());
        };
        let core = self
            .cores
            .with_id(&launch.core_id)
            .await
            .ok_or(Unknown::NoCore)?;
        let deadline = Instant::now() + STOP_WATCH;
        // Core answers a kill before the agent has ended, and until then it can still write.
        loop {
            let mut live = find_terminals(&core, attempt).await?;
            live.retain(runs);
            if live.is_empty() {
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err(Unknown::StillRuns);
            }
            for terminal in live {
                match core.terminal_kill(&terminal.address).await {
                    Ok(_) => {}
                    Err(CoreError::Rpc(error))
                        if matches!(
                            error.kind,
                            CoreErrorKind::NotFound | CoreErrorKind::Finished
                        ) => {}
                    Err(error) => return Err(error.into()),
                }
            }
            tokio::time::sleep(START_LOOK).await;
        }
    }

    /// What `directory` holds before the agent starts. One that is known already counts: from before
    /// a crash, from the first agent on this Task in the same directory, or from the Task that left
    /// its Worktree to this one.
    async fn baseline(
        &self,
        task: &TaskId,
        attempt: &AttemptId,
        directory: &Path,
    ) -> Result<Baseline, AttemptsError> {
        let (id, task, place) = (attempt.clone(), task.clone(), directory.to_owned());
        let earlier = self
            .attempts
            .snapshot(move |_, conn| match Attempts::baseline_in(conn, &id)? {
                Some(own) => Ok(Some(own)),
                None => Attempts::first_baseline_in(conn, &task, &place),
            })
            .await?;
        if let Some(earlier) = earlier {
            return Ok(earlier);
        }
        let name = format!("attempts/{}/start", attempt.as_str());
        Ok(snapshot(&self.state_dir, directory, &name, SNAPSHOT_TIMEOUT).await)
    }

    /// What the Attempt asks for and what earlier agents were asked to change.
    async fn asked_of(
        &self,
        effect: &PendingEffect,
        attempt: &AttemptId,
    ) -> Result<(TaskRequirements, Vec<String>), AttemptsError> {
        let requirements = self.attempts.requirements_of(&effect.task, attempt).await?;
        let task = effect.task.clone();
        let feedback = self
            .attempts
            .snapshot(move |this, conn| {
                let (work, _) = this.read_in(conn, &task)?;
                Attempts::feedback_of(conn, &work.attempts)
            })
            .await?;
        Ok((requirements, feedback))
    }

    async fn store_terminal(
        &self,
        attempt: &AttemptId,
        address: &str,
    ) -> Result<(), AttemptsError> {
        let (attempt, address) = (attempt.clone(), address.to_owned());
        self.attempts
            .store(move |_, tx, _| {
                tx.execute(
                    "UPDATE attempt_launches SET terminal_id = ?2 WHERE attempt_id = ?1",
                    params![attempt.as_str(), address],
                )?;
                Ok(())
            })
            .await
    }

    async fn store_launch(
        &self,
        attempt: &AttemptId,
        launch: Launch,
        baseline: Baseline,
        token: ReportToken,
    ) -> Result<(), AttemptsError> {
        let attempt = attempt.clone();
        self.attempts
            .store(move |_, tx, _| {
                tx.execute(
                    "INSERT INTO attempt_launches (attempt_id, core_id, directory, earlier_work)
                     VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT (attempt_id) DO UPDATE
                        SET core_id = excluded.core_id, directory = excluded.directory,
                            earlier_work = excluded.earlier_work",
                    params![
                        attempt.as_str(),
                        launch.core_id.as_str(),
                        launch.directory.to_string_lossy(),
                        launch.earlier.as_ref().map(json).transpose()?
                    ],
                )?;
                Attempts::set_baseline(tx, &attempt, &baseline)?;
                token.give_to(tx, &attempt)?;
                Ok(())
            })
            .await
    }
}

fn utf8(path: &Path) -> Result<String, NotStarted> {
    path.to_str()
        .map(ToOwned::to_owned)
        .ok_or_else(|| NotStarted::Failed(DirectoryError::NotUtf8(path.to_owned()).to_string()))
}

/// Tells an agent that runs from one that never got there. What happens to it later is not a start.
async fn watch_start(core: &CoreSession, address: &str) -> Result<(), NotStarted> {
    let deadline = Instant::now() + START_WATCH;
    loop {
        let look = tokio::time::timeout(CORE_RPC_TIMEOUT, core.terminal_get(address)).await;
        let terminal = match look {
            Ok(Ok(terminal)) => terminal,
            Ok(Err(CoreError::Rpc(error))) if error.kind == CoreErrorKind::NotFound => {
                return Err(NotStarted::Failed(
                    "The terminal was closed before the agent started. Start the Task again."
                        .to_owned(),
                ));
            }
            Ok(Err(error)) => return Err(wait_for(error)),
            Err(_) => return Err(wait_for(Unknown::NoAnswer)),
        };
        if terminal.reported {
            return Ok(());
        }
        if terminal.state == TerminalState::Finished {
            return Err(NotStarted::Failed(ended_early(&terminal)));
        }
        if Instant::now() >= deadline {
            return Ok(());
        }
        tokio::time::sleep(START_LOOK).await;
    }
}

fn ended_early(terminal: &Terminal) -> String {
    let line = terminal.argv.last().map_or("", String::as_str);
    let program = line.split(' ').next().unwrap_or_default();
    match terminal.exit_code {
        Some(COMMAND_NOT_FOUND) => format!(
            "`{program}` was not found in your login shell. Install it or add it to the PATH of \
             your shell profile, then start the Task again."
        ),
        code => format!(
            "The agent ended before it started to work{}. Run `{program}` in a terminal of your \
             own, fix what it shows, then start the Task again.",
            code.map(|code| format!(" (exit code {code})"))
                .unwrap_or_default()
        ),
    }
}

/// Unique among live terminals, and within the letters and the length core allows.
fn terminal_name(attempt: &AttemptId) -> String {
    let mut name = sigo_platform::digest::sha256_hex(attempt.as_str().as_bytes());
    name.truncate(24);
    format!("sigo-{name}")
}

fn login_shell() -> String {
    std::env::var("SHELL")
        .ok()
        .filter(|shell| !shell.trim().is_empty())
        .unwrap_or_else(|| "/bin/sh".to_owned())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Agent {
    ClaudeCode,
    Codex,
}

struct AgentCommand {
    line: String,
    /// Where the agent's hook writes the requests it raises.
    label: Option<(String, String)>,
}

impl Agent {
    fn of_driver(driver: &str) -> Option<Self> {
        match driver {
            "claude-code" => Some(Self::ClaudeCode),
            "codex" => Some(Self::Codex),
            _ => None,
        }
    }

    /// The interactive agent with `prompt` as its first message. It asks before it acts, whatever
    /// the owner's own settings skip: guardrails see only what an agent asks.
    async fn command(self, state_dir: &Path, prompt: &str, files: &Handed) -> AgentCommand {
        let (driver, words): (_, &[&str]) = match self {
            Self::ClaudeCode => ("claude-code", &["claude", "--permission-mode=default"]),
            Self::Codex => (
                "codex",
                &[
                    "codex",
                    "--no-daemon",
                    "--ask-for-approval=on-request",
                    "--sandbox=workspace-write",
                ],
            ),
        };
        let hook = prepare_chat_hook(driver, state_dir).await;
        let (hook_args, label) = match hook {
            Some(hook) => (
                hook.args,
                Some((hook.label_key.to_owned(), hook.label_value)),
            ),
            None => (Vec::new(), None),
        };
        let mut line = words.join(" ");
        let may_read = match self {
            Self::ClaudeCode => files.readable.as_deref().and_then(may_read),
            // This sandbox lets it read everything.
            Self::Codex => None,
        };
        let arguments = hook_args.iter().chain(&may_read).map(String::as_str);
        for argument in arguments.chain([prompt]) {
            line.push(' ');
            line.push_str(&shell_quote(argument));
        }
        AgentCommand { line, label }
    }
}

/// Has Claude Code read what is in `folder` without asking, and nothing more. `None` when the rule
/// could mean another place: then it asks, as for any other file.
fn may_read(folder: &Path) -> Option<String> {
    let path = folder.to_str()?;
    let is_plain = !path.contains(|ch: char| ch.is_control() || r"()[]{}*?!\,".contains(ch));
    // Two slashes begin a path from the root. With one it is a path in the settings folder.
    is_plain.then(|| format!("--allowedTools=Read(/{path}/**)"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn agents_ask_before_they_act() {
        let state = Path::new("/state");
        let none = Handed::default();
        let some = Handed {
            readable: Some("/state/files".into()),
            ..Handed::default()
        };
        let claude = Agent::ClaudeCode
            .command(state, "It's this", &none)
            .await
            .line;
        assert!(claude.starts_with("claude --permission-mode=default "));
        assert!(claude.ends_with(r" 'It'\''s this'"));
        let codex = Agent::Codex.command(state, "Do it", &some).await.line;
        assert!(codex.starts_with(
            "codex --no-daemon --ask-for-approval=on-request --sandbox=workspace-write "
        ));
        assert!(!codex.contains("/state/files"));
        assert_eq!(Agent::of_driver("opencode"), None);
    }

    #[tokio::test]
    async fn claude_may_read_its_files_and_nothing_more() {
        let command = async |folder: &str| {
            let files = Handed {
                readable: Some(folder.into()),
                ..Handed::default()
            };
            let state = Path::new("/state");
            Agent::ClaudeCode.command(state, "Do it", &files).await.line
        };
        let line = command("/state/my files").await;
        assert!(line.ends_with(" '--allowedTools=Read(//state/my files/**)' 'Do it'"));
        // A rule that would mean another place is left out, and the agent asks.
        for odd in ["/a*b", "/a),Bash(b", "/{a,b}"] {
            assert!(!command(odd).await.contains("--allowedTools"));
        }
    }

    #[test]
    fn a_terminal_name_fits_the_rules_of_core() {
        let name = terminal_name(&AttemptId::from_static(
            "6ff4c1de-4a0e-4b8c-9a53-0d9d4f1b2a11",
        ));
        assert_eq!(name.len(), 29);
        assert!(
            name.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        );
    }
}
