//! Starts and stops **Bot terminals** in the local `herdr-core`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use herdr_client::error::CoreError;
use herdr_client::labels::{HERDR_SEEN_LABEL, SIGO_BOT_ATTEMPT_LABEL, SIGO_BOT_LABEL};
use herdr_client::session::CoreSession;
use herdr_client::types::{
    CoreErrorKind, Terminal, TerminalListParams, TerminalRunParams, TerminalState,
};
use rusqlite::{OptionalExtension, params};
use sigo_tasks::TaskRequirements;
use sigo_types::id::TaskId;
use sigo_types::report_command::{ReportCommand, shell_quote};
use thiserror::Error;
use tokio::time::Instant;

use super::chat_hook::prepare_chat_hook;
use super::cleanup::clean_up;
use super::report::ReportToken;
use super::worktree::DirectoryError;
use super::{
    AttemptExecutor, Attempts, AttemptsError, EffectOutcome, PendingEffect, requirements, worktree,
};
use crate::attempt_machine::{AttemptEffect, AttemptId, BotTerminal, SystemEvent, WorkDirectory};
use crate::core_sessions::{CORE_RPC_TIMEOUT, CoreSessions};
use crate::evidence::{Baseline, snapshot};
use crate::store::BotStore;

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

/// Carries out [`AttemptEffect::StartTerminal`] and [`AttemptEffect::StopTerminal`], and hands
/// every other effect to `next`.
pub(crate) struct AttemptLauncher {
    pub(crate) attempts: Attempts,
    pub(crate) bots: BotStore,
    pub(crate) cores: CoreSessions,
    pub(crate) state_dir: PathBuf,
    /// The `sigo` that agents report with.
    pub(crate) sigo_program: PathBuf,
    pub(crate) next: Arc<dyn AttemptExecutor>,
}

impl AttemptExecutor for AttemptLauncher {
    fn carry_out<'a>(
        &'a self,
        effect: &'a PendingEffect,
    ) -> Pin<Box<dyn Future<Output = EffectOutcome> + Send + 'a>> {
        match &effect.effect {
            AttemptEffect::StartTerminal {
                terminal,
                directory,
            } => Box::pin(async move {
                let attempt = terminal.label().clone();
                match self.start(effect, &attempt, directory).await {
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
                let cleaned =
                    clean_up(&self.attempts, &self.state_dir, &effect.task, terminal).await;
                if let Err(error) = cleaned {
                    tracing::warn!(task = %effect.task, %error, "Worktrees were not cleaned up");
                }
                EffectOutcome::Done
            }),
            _ => self.next.carry_out(effect),
        }
    }

    fn takes(&self, effect: &PendingEffect) -> bool {
        matches!(
            effect.effect,
            AttemptEffect::StartTerminal { .. } | AttemptEffect::StopTerminal(_)
        ) || self.next.takes(effect)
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

/// Where a Bot terminal was started. Stored before core is asked, so that a second hand-out of the
/// effect looks for the terminal in the right place.
struct Launch {
    core_id: String,
    directory: PathBuf,
}

/// Why it is not known what became of a terminal. Another look can tell.
#[derive(Debug, Error)]
enum Unknown {
    #[error("the core of the terminal cannot be reached")]
    NoCore,
    #[error("herdr-core did not answer")]
    NoAnswer,
    #[error("the terminal does not end")]
    StillRuns,
    #[error(transparent)]
    Core(#[from] CoreError),
    #[error(transparent)]
    Store(#[from] AttemptsError),
}

impl AttemptLauncher {
    async fn start(
        &self,
        effect: &PendingEffect,
        attempt: &AttemptId,
        directory: &WorkDirectory,
    ) -> Result<(), NotStarted> {
        let earlier = self.launch_of(attempt).await.map_err(wait_for)?;
        let core = match &earlier {
            Some(launch) => self.cores.with_id(&launch.core_id).await,
            None => self.cores.first().await,
        }
        .ok_or_else(|| wait_for(Unknown::NoCore))?;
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

        let (task, feedback, driver) = self.asked_of(effect, attempt).await.map_err(wait_for)?;
        let agent = Agent::of_driver(&driver).ok_or_else(|| {
            NotStarted::Failed(
                "Sigo can start only Claude Code or Codex for a Task. Choose one of them as the \
                 coding agent of this Bot, then start the Task again."
                    .to_owned(),
            )
        })?;
        let directory = match earlier
            .map(|launch| launch.directory)
            .filter(|it| it.is_dir())
        {
            Some(directory) => directory,
            None => worktree::prepare(&self.state_dir, attempt, directory)
                .await
                .map_err(|why| NotStarted::NoDirectory(why.to_string()))?,
        };
        let baseline = self
            .baseline(&effect.task, attempt, &directory)
            .await
            .map_err(wait_for)?;
        let token = ReportToken::new();
        let report = ReportCommand {
            program: utf8(&self.sigo_program)?,
            state_dir: utf8(&self.state_dir)?,
            token: token.as_str().to_owned(),
        };
        let cwd = utf8(&directory)?;
        let command = agent.command(
            &self.state_dir,
            &requirements::text(&task, &feedback, &report),
        );
        let core_id = core.core_id().to_owned();
        self.store_launch(attempt, Launch { core_id, directory }, baseline, token)
            .await
            .map_err(wait_for)?;

        let mut labels = BTreeMap::from([
            (SIGO_BOT_LABEL.to_owned(), effect.bot.to_string()),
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
            keep: Some(true),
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
        let launch = self.launch_of(attempt).await?;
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
            live.retain(|terminal| terminal.state != TerminalState::Finished);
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
        let (attempts, task, place) = (self.attempts.clone(), task.clone(), directory.to_owned());
        let id = attempt.clone();
        let earlier = tokio::task::spawn_blocking(move || {
            attempts.snapshot(|conn| match Attempts::baseline_in(conn, &id)? {
                Some(own) => Ok(Some(own)),
                None => Attempts::first_baseline_in(conn, &task, &place),
            })
        })
        .await??;
        if let Some(earlier) = earlier {
            return Ok(earlier);
        }
        let name = format!("attempts/{}/start", attempt.as_str());
        Ok(snapshot(&self.state_dir, directory, &name, SNAPSHOT_TIMEOUT).await)
    }

    /// What the Attempt asks for, what earlier agents were asked to change, and the coding agent of
    /// its Bot.
    async fn asked_of(
        &self,
        effect: &PendingEffect,
        attempt: &AttemptId,
    ) -> Result<(TaskRequirements, Vec<String>, String), AttemptsError> {
        let (attempts, bots) = (self.attempts.clone(), self.bots.clone());
        let (task, bot, attempt) = (effect.task.clone(), effect.bot.clone(), attempt.clone());
        tokio::task::spawn_blocking(move || {
            let requirements = attempts.requirements_of(&task, &attempt)?;
            let bot = bots.get_bot(bot.as_str())?.ok_or(AttemptsError::NotFound)?;
            let feedback = attempts.snapshot(|conn| {
                let (work, _) = attempts.read_in(conn, &task)?;
                let earlier = work
                    .attempts
                    .iter()
                    .map(|it| Attempts::feedback_in(conn, &it.id));
                earlier.collect::<Result<Vec<_>, _>>()
            })?;
            let feedback = feedback.into_iter().flatten().collect();
            Ok((requirements, feedback, bot.agent_driver))
        })
        .await?
    }

    async fn launch_of(&self, attempt: &AttemptId) -> Result<Option<Launch>, AttemptsError> {
        let (attempts, attempt) = (self.attempts.clone(), attempt.clone());
        tokio::task::spawn_blocking(move || {
            attempts.snapshot(|conn| {
                Ok(conn
                    .query_row(
                        "SELECT core_id, directory FROM bot_attempt_launches WHERE attempt_id = ?1",
                        [attempt.as_str()],
                        |row| {
                            Ok(Launch {
                                core_id: row.get(0)?,
                                directory: row.get::<_, String>(1)?.into(),
                            })
                        },
                    )
                    .optional()?)
            })
        })
        .await?
    }

    async fn store_terminal(
        &self,
        attempt: &AttemptId,
        address: &str,
    ) -> Result<(), AttemptsError> {
        let (attempts, attempt) = (self.attempts.clone(), attempt.clone());
        let address = address.to_owned();
        tokio::task::spawn_blocking(move || {
            attempts.store(move |_, tx, _| {
                tx.execute(
                    "UPDATE bot_attempt_launches SET terminal_id = ?2 WHERE attempt_id = ?1",
                    params![attempt.as_str(), address],
                )?;
                Ok(())
            })
        })
        .await?
    }

    async fn store_launch(
        &self,
        attempt: &AttemptId,
        launch: Launch,
        baseline: Baseline,
        token: ReportToken,
    ) -> Result<(), AttemptsError> {
        let (attempts, attempt) = (self.attempts.clone(), attempt.clone());
        tokio::task::spawn_blocking(move || {
            attempts.store(move |_, tx, _| {
                tx.execute(
                    "INSERT INTO bot_attempt_launches (attempt_id, core_id, directory)
                     VALUES (?1, ?2, ?3)
                     ON CONFLICT (attempt_id) DO UPDATE
                        SET core_id = excluded.core_id, directory = excluded.directory",
                    params![
                        attempt.as_str(),
                        launch.core_id,
                        launch.directory.to_string_lossy()
                    ],
                )?;
                Attempts::set_baseline(tx, &attempt, &baseline)?;
                token.give_to(tx, &attempt)?;
                Ok(())
            })
        })
        .await?
    }
}

fn utf8(path: &Path) -> Result<String, NotStarted> {
    path.to_str()
        .map(ToOwned::to_owned)
        .ok_or_else(|| NotStarted::Failed(DirectoryError::NotUtf8(path.to_owned()).to_string()))
}

/// The terminals started for `attempt`, also finished ones.
async fn find_terminals(core: &CoreSession, attempt: &AttemptId) -> Result<Vec<Terminal>, Unknown> {
    let label = (
        SIGO_BOT_ATTEMPT_LABEL.to_owned(),
        attempt.as_str().to_owned(),
    );
    let list = core.terminal_list(TerminalListParams {
        all: Some(true),
        labels: Some(BTreeMap::from([label])),
    });
    match tokio::time::timeout(CORE_RPC_TIMEOUT, list).await {
        Ok(Ok(found)) => Ok(found.terminals),
        Ok(Err(error)) => Err(error.into()),
        Err(_) => Err(Unknown::NoAnswer),
    }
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
    let mut name = sigo_host_core::sha256_hex(attempt.as_str().as_bytes());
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
    fn command(self, state_dir: &Path, prompt: &str) -> AgentCommand {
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
        let hook = prepare_chat_hook(driver, state_dir);
        let (hook_args, label) = match hook {
            Some(hook) => (
                hook.args,
                Some((hook.label_key.to_owned(), hook.label_value)),
            ),
            None => (Vec::new(), None),
        };
        let mut line = words.join(" ");
        for argument in hook_args.iter().map(String::as_str).chain([prompt]) {
            line.push(' ');
            line.push_str(&shell_quote(argument));
        }
        AgentCommand { line, label }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agents_ask_before_they_act() {
        let state = Path::new("/state");
        let claude = Agent::ClaudeCode.command(state, "It's this").line;
        assert!(claude.starts_with("claude --permission-mode=default "));
        assert!(claude.ends_with(r" 'It'\''s this'"));
        let codex = Agent::Codex.command(state, "Do it").line;
        assert!(codex.starts_with(
            "codex --no-daemon --ask-for-approval=on-request --sandbox=workspace-write "
        ));
        assert_eq!(Agent::of_driver("opencode"), None);
    }

    #[test]
    fn a_terminal_name_fits_the_rules_of_core() {
        let name = terminal_name(&AttemptId::new("6ff4c1de-4a0e-4b8c-9a53-0d9d4f1b2a11"));
        assert_eq!(name.len(), 29);
        assert!(
            name.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        );
    }
}
