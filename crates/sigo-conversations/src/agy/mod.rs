//! Antigravity (`agy`) native TUI Chat adapter (ADR-0086, SIGO-1033, SIGO-1038).
//!
//! Submodule layout (split cleanly so SIGO-1035/1036/1037/1038 extend separate files):
//! - [`resolve`]: live presence-lock (`presence/<conversation>.lock`) discovery and version probing.
//! - [`transcript`]: `transcript_full.jsonl` parser (`USER_INPUT`, `PLANNER_RESPONSE`, `GENERIC`).
//! - [`screen`]: normal-input readiness check before sending (extended in SIGO-1035/1036/1037).
//! - [`settings`]: Decision 0114 agent settings reader, live tracker, and command builder (SIGO-1038).

pub(crate) mod resolve;
pub(crate) mod screen;
pub(crate) mod settings;
pub(crate) mod transcript;

use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::{METHOD_TERMINAL_SEND, SendResult, TerminalSendParams};
use sigo_protocol::conversations::v1::{ConfigFailureReason, ConfigOption, UnavailableReason};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::ANTIGRAVITY_APP;
use crate::adapter::{
    AdapterPaths, BoxFuture, CORE_INPUT_TIMEOUT, ChatAdapter, FeedEvent, OpenFeed, ReadFeedRequest,
    ResolvedConversation, ResolvedSession, ScreenState, StopAction, TerminalFacts, VersionRange,
};
use crate::agy::resolve::{agy_transcript_path, detect_agy_version, find_agy_lock_for_pid};
use crate::agy::screen::{detect_agy_screen, read_agy_input_draft};
use crate::agy::settings::{AgySettingsTracker, agy_setting_command, read_initial_agy_config};
use crate::agy::transcript::open_agy_transcript_reader_with_settings;
use crate::budget::{FRAME_ENTRIES_BUDGET, latest_within_budget};
use crate::raw_watch::{RawDirectoryWatcher, RawFsEvent};
use crate::tail::TranscriptReader;

/// Verified Antigravity CLI semver range `[1.5.32, 1.7.0)` (ADR-0086, SIGO-1033).
pub(crate) const AGY_VERSION_RANGE: VersionRange = VersionRange::new([1, 5, 32], [1, 7, 0]);

/// Fallback interval for checking whether the process switched to a pre-existing `.lock` file
/// (e.g. `/resume` on macOS where `open()`/`flock()` on an existing file does not fire FSEvents).
/// Transcript reads themselves are strictly driven by OS filesystem watcher events.
const LOCK_RECHECK_INTERVAL: Duration = Duration::from_millis(300);

#[derive(Debug, Clone)]
struct AgyResolved {
    pid: u32,
    agy_home: PathBuf,
    argv: Vec<String>,
    allow_live_probe: bool,
    conversation_id: String,
    transcript_path: PathBuf,
}

/// [`ChatAdapter`] implementation for native Antigravity (`agy`) terminals (ADR-0086, SIGO-1033).
#[derive(Debug, Default, Clone)]
pub struct AgyAdapter {
    home_override: Option<PathBuf>,
    version: AgyVersionSource,
}

/// Where [`AgyAdapter`] gets the `agy` version from.
#[derive(Debug, Default, Clone)]
enum AgyVersionSource {
    /// Ask the terminal's `agy` binary.
    #[default]
    Detect,
    /// A fixed version for tests (`None`: no version).
    Fixed(Option<String>),
}

impl AgyAdapter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Creates an isolated [`AgyAdapter`] for tests with explicit `agy_home` and version override
    /// (avoiding process-global env mutation or dependence on any host-installed `agy` binary).
    pub fn for_test(agy_home: PathBuf, version: Option<&str>) -> Self {
        Self {
            home_override: Some(agy_home),
            version: AgyVersionSource::Fixed(version.map(ToOwned::to_owned)),
        }
    }
}

impl ChatAdapter for AgyAdapter {
    fn app(&self) -> &str {
        ANTIGRAVITY_APP
    }

    fn version_range(&self) -> VersionRange {
        AGY_VERSION_RANGE
    }

    fn resolve<'a>(
        &'a self,
        terminal: &'a TerminalFacts,
        paths: &'a AdapterPaths,
    ) -> BoxFuture<'a, ResolvedConversation> {
        let Some(pid) = terminal.pid else {
            return Box::pin(async {
                ResolvedConversation::Unavailable(UnavailableReason::NoForegroundProcess)
            });
        };
        let agy_home = self
            .home_override
            .clone()
            .unwrap_or_else(|| paths.agy_home.clone());
        let allow_live_probe =
            self.home_override.is_none() && matches!(self.version, AgyVersionSource::Detect);
        let version_source = self.version.clone();
        let argv = terminal.argv.clone();
        let range = self.version_range();

        Box::pin(async move {
            let res = tokio::task::spawn_blocking(move || {
                let version = match version_source {
                    AgyVersionSource::Fixed(v) => v,
                    AgyVersionSource::Detect => detect_agy_version(&argv),
                };
                if let Err(reason) = range.check_required(version.as_deref()) {
                    return ResolvedConversation::Unavailable(reason);
                }
                match find_agy_lock_for_pid(pid, &agy_home) {
                    Ok(Some(conversation_id)) => {
                        let transcript_path = agy_transcript_path(&agy_home, &conversation_id);
                        let resolved = AgyResolved {
                            pid,
                            agy_home,
                            argv,
                            allow_live_probe,
                            conversation_id: conversation_id.clone(),
                            transcript_path: transcript_path.clone(),
                        };
                        ResolvedConversation::Open(
                            ResolvedSession::new(conversation_id)
                                .with_version(version)
                                .with_transcript_path(Some(transcript_path))
                                .with_metadata(resolved),
                        )
                    }
                    Ok(None) => ResolvedConversation::NotStarted,
                    Err(_) => {
                        ResolvedConversation::Unavailable(UnavailableReason::NoForegroundProcess)
                    }
                }
            })
            .await;

            res.unwrap_or(ResolvedConversation::Unavailable(
                UnavailableReason::NoForegroundProcess,
            ))
        })
    }

    fn read(&self, request: ReadFeedRequest) -> BoxFuture<'_, Result<OpenFeed, UnavailableReason>> {
        Box::pin(async move {
            let Ok(resolved) = request.resolved.metadata.downcast::<AgyResolved>() else {
                return Err(UnavailableReason::UnreadableTranscript);
            };
            start_agy_feed(*resolved, request.latest_count, request.event_tx)
                .await
                .map_err(|_| UnavailableReason::UnreadableTranscript)
        })
    }

    fn checks_screen_before_send(&self) -> bool {
        true
    }

    fn screen_only_permissions(&self) -> bool {
        true
    }

    fn detect_screen(&self, screen_text: &str) -> ScreenState {
        detect_agy_screen(screen_text)
    }

    fn read_input_draft(&self, screen_text: &str) -> Option<String> {
        read_agy_input_draft(screen_text)
    }

    fn stop_action(&self) -> StopAction {
        StopAction::Keys(vec!["esc".to_owned()])
    }

    fn supports_config(&self) -> bool {
        true
    }

    fn initial_config<'a>(
        &'a self,
        terminal: &'a TerminalFacts,
        paths: &'a AdapterPaths,
    ) -> BoxFuture<'a, Vec<ConfigOption>> {
        let agy_home = self
            .home_override
            .clone()
            .unwrap_or_else(|| paths.agy_home.clone());
        let allow_live_probe =
            self.home_override.is_none() && matches!(self.version, AgyVersionSource::Detect);
        let pid = terminal.pid;
        let argv = terminal.argv.clone();
        Box::pin(async move {
            tokio::task::spawn_blocking(move || {
                read_initial_agy_config(pid, &agy_home, &argv, allow_live_probe)
            })
            .await
            .unwrap_or_default()
        })
    }

    fn set_config<'a>(
        &'a self,
        session: &'a CoreSession,
        terminal_address: &'a str,
        config_id: &'a str,
        value: &'a str,
    ) -> BoxFuture<'a, Result<(), ConfigFailureReason>> {
        let command = agy_setting_command(config_id, value);
        Box::pin(async move {
            let Some(command) = command else {
                return Err(ConfigFailureReason::Failed);
            };
            let opts = CoreRpcCallOptions {
                timeout: Some(CORE_INPUT_TIMEOUT),
                write: true,
            };
            match session
                .call_typed::<_, SendResult>(
                    METHOD_TERMINAL_SEND,
                    &TerminalSendParams {
                        caller: None,
                        condition: None,
                        force: Some(false),
                        text: command,
                        terminal: terminal_address.to_owned(),
                        timeout: None,
                        wait: Some(false),
                    },
                    opts,
                )
                .await
            {
                Ok(_) => Ok(()),
                Err(err) if err.is_write_outcome_unknown() => Err(ConfigFailureReason::Unknown),
                Err(_) => Err(ConfigFailureReason::Failed),
            }
        })
    }
}

async fn start_agy_feed(
    resolved: AgyResolved,
    latest_count: usize,
    event_tx: mpsc::UnboundedSender<FeedEvent>,
) -> io::Result<OpenFeed> {
    // Start the OS filesystem watcher BEFORE reading the initial snapshot so appends occurring
    // during startup are never missed.
    let watcher_res = RawDirectoryWatcher::start(&resolved.agy_home);

    let initial_path = resolved.transcript_path.clone();
    let agy_home_for_init = resolved.agy_home.clone();
    let argv_for_init = resolved.argv.clone();
    let pid_for_init = resolved.pid;
    let allow_live_probe = resolved.allow_live_probe;
    let (reader, history, unreadable, settings_tracker) = tokio::task::spawn_blocking(move || {
        let opened = open_agy_transcript_reader_with_settings(&initial_path)?;
        let tracker = AgySettingsTracker::new(
            pid_for_init,
            agy_home_for_init,
            argv_for_init,
            allow_live_probe,
            opened.settings,
        );
        Ok::<_, io::Error>((opened.reader, opened.entries, opened.unreadable, tracker))
    })
    .await
    .map_err(io::Error::other)??;

    let initial_entries = latest_within_budget(&history, latest_count, FRAME_ENTRIES_BUDGET);
    let from = history.len().saturating_sub(initial_entries.len());
    let initial_config = settings_tracker.current_options();

    let cancel = CancellationToken::new();
    let tasks = TaskTracker::new();

    if !unreadable {
        let watcher_cancel = cancel.clone();
        tasks.spawn(run_agy_watcher(
            resolved.pid,
            resolved.agy_home,
            resolved.conversation_id.clone(),
            reader,
            settings_tracker,
            latest_count,
            watcher_res.ok(),
            event_tx,
            watcher_cancel,
        ));
    }

    Ok(OpenFeed {
        conversation_id: resolved.conversation_id,
        initial_entries,
        initial_more: from > 0,
        initial_config,
        unreadable,
        history,
        from,
        cancel,
        tasks,
        tails: Arc::new(StdMutex::new(Vec::new())),
    })
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
async fn run_agy_watcher(
    pid: u32,
    agy_home: PathBuf,
    initial_conversation_id: String,
    initial_reader: TranscriptReader,
    initial_settings: AgySettingsTracker,
    latest_count: usize,
    watcher: Option<(RawDirectoryWatcher, mpsc::UnboundedReceiver<RawFsEvent>)>,
    event_tx: mpsc::UnboundedSender<FeedEvent>,
    cancel: CancellationToken,
) {
    // Keep `_os_watcher` alive for the lifetime of this task; dropping it tears down FSEvents/inotify.
    let (_os_watcher, mut fs_rx) = match watcher {
        Some((w, rx)) => (Some(w), Some(rx)),
        None => (None, None),
    };

    let mut current_conversation_id = initial_conversation_id;
    let mut reader = initial_reader;
    let mut settings_tracker = initial_settings;
    let mut lock_ticker = tokio::time::interval(LOCK_RECHECK_INTERVAL);
    lock_ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    lock_ticker.tick().await;

    loop {
        let fs_event = async {
            if let Some(ref mut rx) = fs_rx {
                rx.recv().await
            } else {
                std::future::pending::<Option<RawFsEvent>>().await
            }
        };

        let is_fs_event = tokio::select! {
            () = cancel.cancelled() => break,
            ev = fs_event => {
                if ev.is_none() {
                    // OS watcher channel closed unexpectedly; fall back cleanly.
                    fs_rx = None;
                    false
                } else {
                    if let Some(ref mut rx) = fs_rx {
                        while rx.try_recv().is_ok() {}
                    }
                    true
                }
            }
            _ = lock_ticker.tick() => false,
        };

        if cancel.is_cancelled() {
            break;
        }

        // Check whether the process switched to a different presence lock (`/clear` or `/resume`).
        let home_for_lock = agy_home.clone();
        let next_lock = tokio::task::spawn_blocking(move || {
            find_agy_lock_for_pid(pid, &home_for_lock).ok().flatten()
        })
        .await
        .ok()
        .flatten();

        if cancel.is_cancelled() {
            break;
        }

        if let Some(new_conv_id) = next_lock
            && new_conv_id != current_conversation_id
        {
            let new_path = agy_transcript_path(&agy_home, &new_conv_id);
            let step = tokio::task::spawn_blocking(move || {
                let reopened = open_agy_transcript_reader_with_settings(&new_path).ok();
                let next_config = reopened
                    .as_ref()
                    .map(|opened| settings_tracker.switch_transcript(Arc::clone(&opened.settings)));
                (settings_tracker, reopened, next_config)
            })
            .await;
            let Ok((next_tracker, reopened, next_config)) = step else {
                break;
            };
            settings_tracker = next_tracker;
            if let Some(opened) = reopened {
                current_conversation_id = new_conv_id.clone();
                reader = opened.reader;
                if opened.unreadable {
                    let _ = event_tx.send(FeedEvent::Unreadable);
                    break;
                }
                let _ = event_tx.send(FeedEvent::Reopened {
                    conversation_id: new_conv_id,
                    history: opened.entries,
                    latest_count,
                    initial_config: next_config.unwrap_or_default(),
                });
            }
            continue;
        }

        // Read incremental transcript delta and check settings sources when triggered by OS
        // filesystem events (or fallback when OS watcher is unavailable on unsupported platforms).
        if !is_fs_event && fs_rx.is_some() {
            continue;
        }

        let step = tokio::task::spawn_blocking(move || {
            let res = reader.read_delta();
            let config_update = settings_tracker.poll_update();
            (reader, settings_tracker, res, config_update)
        })
        .await;
        let Ok((next_reader, next_tracker, delta_res, config_update)) = step else {
            break;
        };
        reader = next_reader;
        settings_tracker = next_tracker;

        if let Ok(delta) = delta_res {
            if delta.became_unreadable {
                let _ = event_tx.send(FeedEvent::Unreadable);
                break;
            }
            if !delta.entries.is_empty() {
                let _ = event_tx.send(FeedEvent::Entries(delta.entries));
            }
        }
        if let Some(options) = config_update {
            let _ = event_tx.send(FeedEvent::Config(options));
        }
    }
}
