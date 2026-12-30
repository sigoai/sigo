//! Starts what carries the work on Attempts on in the background.

use std::sync::Arc;

use sigo_host_state::lasting_executable;
use sigo_store::StoreError;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use crate::attachments::AttachedFiles;
use crate::attempts::{
    AttemptExecutor, AttemptFiles, AttemptLauncher, EffectRunner, TerminalGuard,
};
use crate::config::Config;
use crate::core::BotCore;
use crate::core_sessions::CoreSessions;
use crate::foreman::{
    AnswerSender, BotPolicy, Lender, Messenger, RequestIntake, SupervisorWaker, TerminalWatcher,
};
use crate::local_tasks::LocalTaskWork;
use crate::turns::TurnEngine;

/// Returns what carries out the effects of Attempts. Everything ends with `attempts_token`.
pub(super) fn start(
    config: &Config,
    core: &Arc<BotCore>,
    turns: &TurnEngine,
    work: &LocalTaskWork,
) -> Result<Arc<dyn AttemptExecutor>, StoreError> {
    let sigo_program = match &config.sigo_program {
        Some(program) => program.clone(),
        None => lasting_executable(&sigo_platform::process::current_executable()?),
    };
    let report = (
        sigo_program.to_string_lossy().into_owned(),
        config.state_dir.to_string_lossy().into_owned(),
    );
    let stop = &config.attempts_token;
    let attached = AttachedFiles {
        sqlite: core.store.sqlite().clone(),
        files: core.files.clone(),
    };
    let files = AttemptFiles::new(work.attempts.clone(), Arc::new(attached));
    config.tracker.spawn(files.clone().run(stop.clone()));
    let executor = if let Some(executor) = &config.attempt_executor {
        Arc::clone(executor)
    } else {
        let cores: Arc<dyn sigo_attempts::core_sessions::TerminalSessions> =
            Arc::new(CoreSessions::new(Arc::clone(&config.saved_core)));
        let guard = TerminalGuard {
            attempts: work.attempts.clone(),
            cores: Arc::clone(&cores),
        };
        config.tracker.spawn(guard.run(stop.clone()));
        let profiles: Arc<dyn sigo_attempts::SupervisorProfile> = Arc::new(core.bot_store.clone());
        let lender = Lender {
            attempts: work.attempts.clone(),
            profiles: Arc::clone(&profiles),
            terminals: config.attempt_terminals.clone(),
            state_dir: config.state_dir.clone(),
            sigo_program: sigo_program.clone(),
            files: files.clone(),
            next: Arc::new(SupervisorWaker {
                work: work.clone(),
                turns: turns.clone(),
                terminals: config.attempt_terminals.clone(),
            }),
        };
        let messenger = Messenger {
            attempts: work.attempts.clone(),
            profiles: Arc::clone(&profiles),
            terminals: config.attempt_terminals.clone(),
            state_dir: config.state_dir.clone(),
            sigo_program: sigo_program.clone(),
            files: files.clone(),
            next: Arc::new(lender),
        };
        let answers = AnswerSender {
            attempts: work.attempts.clone(),
            profiles: Arc::clone(&profiles),
            terminals: config.attempt_terminals.clone(),
            next: Arc::new(messenger),
        };
        Arc::new(AttemptLauncher {
            attempts: work.attempts.clone(),
            profiles,
            cores,
            state_dir: config.state_dir.clone(),
            sigo_program,
            files,
            next: Arc::new(answers),
        })
    };
    let runner = EffectRunner {
        attempts: work.attempts.clone(),
        executor: Arc::clone(&executor),
        activity: Arc::clone(&config.activity),
    };
    config.tracker.spawn(runner.run(stop.clone()));
    if let Some(terminals) = &config.attempt_terminals {
        let watcher = TerminalWatcher {
            attempts: work.attempts.clone(),
            terminals: Arc::clone(terminals),
            patience: config.patience,
            state_dir: config.state_dir.clone(),
            requests: RequestIntake {
                attempts: work.attempts.clone(),
                policy: Arc::new(BotPolicy {
                    bots: core.bot_store.clone(),
                    turns: turns.clone(),
                }),
                report,
            },
        };
        config.tracker.spawn(watcher.run(stop.clone()));
    }
    config.tracker.spawn(announce_changes(
        work.attempts.watch_stored(),
        Arc::clone(core),
        stop.clone(),
    ));
    Ok(executor)
}

/// Tells every client that Local Tasks changed. Clients read the Tasks again when the Bots change,
/// since a Bot's counts come from them.
async fn announce_changes(
    mut stored: watch::Receiver<()>,
    core: Arc<BotCore>,
    stop: CancellationToken,
) {
    loop {
        tokio::select! {
            biased;
            () = stop.cancelled() => return,
            changed = stored.changed() => {
                if changed.is_err() {
                    return;
                }
                core.emit_bots_updated().await;
            }
        }
    }
}
