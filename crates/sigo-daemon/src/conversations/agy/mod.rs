//! Antigravity (`agy`) native TUI Chat adapter (ADR-0086, SIGO-1033).
//!
//! Submodule layout (split cleanly so SIGO-1035/1036/1037/1038 extend separate files):
//! - [`resolve`]: live presence-lock (`presence/<conversation>.lock`) discovery and version probing.
//! - [`transcript`]: `transcript_full.jsonl` parser (`USER_INPUT`, `PLANNER_RESPONSE`, `GENERIC`).
//! - [`screen`]: normal-input readiness check before sending (extended in SIGO-1035/1036/1037).
//! - [`settings`]: agent settings stub (implemented in SIGO-1038).

pub mod resolve;
pub mod screen;
pub mod settings;
pub mod transcript;

use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use sigo_protocol::conversations::v1::UnavailableReason;
use tokio::sync::{mpsc, watch};

use crate::conversations::ANTIGRAVITY_APP;
use crate::conversations::adapter::{
    AdapterPaths, BoxFuture, ChatAdapter, FeedEvent, OpenFeed, ReadFeedRequest,
    ResolvedConversation, ResolvedSession, ScreenState, StopAction, TerminalFacts, VersionRange,
};
use crate::conversations::agy::resolve::{
    agy_transcript_path, detect_agy_version, find_agy_lock_for_pid,
};
use crate::conversations::agy::screen::{detect_agy_screen, read_agy_input_draft};
use crate::conversations::agy::transcript::open_agy_transcript_reader;
use crate::conversations::budget::{FRAME_ENTRIES_BUDGET, latest_within_budget};
use crate::conversations::tail::TranscriptReader;
use crate::files::watch::{RawDirectoryWatcher, RawFsEvent};

/// Verified Antigravity CLI semver range `[1.5.32, 1.6.0)` (ADR-0086, SIGO-1033).
pub const AGY_VERSION_RANGE: VersionRange = VersionRange::new([1, 5, 32], [1, 6, 0]);

/// Fallback interval for checking whether the process switched to a pre-existing `.lock` file
/// (e.g. `/resume` on macOS where `open()`/`flock()` on an existing file does not fire FSEvents).
/// Transcript reads themselves are strictly driven by OS filesystem watcher events.
const LOCK_RECHECK_INTERVAL: Duration = Duration::from_millis(300);

#[derive(Debug, Clone)]
struct AgyResolved {
    pid: u32,
    agy_home: PathBuf,
    conversation_id: String,
    transcript_path: PathBuf,
}

/// [`ChatAdapter`] implementation for native Antigravity (`agy`) terminals (ADR-0086, SIGO-1033).
#[derive(Debug, Default, Clone)]
pub struct AgyAdapter {
    home_override: Option<PathBuf>,
    version_override: Option<Option<String>>,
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
            version_override: Some(version.map(ToOwned::to_owned)),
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
        let version_override = self.version_override.clone();
        let argv = terminal.argv.clone();
        let range = self.version_range();

        Box::pin(async move {
            let res = tokio::task::spawn_blocking(move || {
                let version = match version_override {
                    Some(v) => v,
                    None => detect_agy_version(&argv),
                };
                if let Err(reason) = range.check_optional(version.as_deref()) {
                    return ResolvedConversation::Unavailable(reason);
                }
                match find_agy_lock_for_pid(pid, &agy_home) {
                    Ok(Some(conversation_id)) => {
                        let transcript_path = agy_transcript_path(&agy_home, &conversation_id);
                        let resolved = AgyResolved {
                            pid,
                            agy_home,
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

    fn read<'a>(
        &'a self,
        request: ReadFeedRequest,
    ) -> BoxFuture<'a, Result<OpenFeed, UnavailableReason>> {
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
    let (reader, history, unreadable) =
        tokio::task::spawn_blocking(move || open_agy_transcript_reader(&initial_path))
            .await
            .map_err(io::Error::other)??;

    let initial_entries = latest_within_budget(&history, latest_count, FRAME_ENTRIES_BUDGET);
    let from = history.len().saturating_sub(initial_entries.len());

    let (stop_tx, stop_rx) = watch::channel(false);
    let mut handles = Vec::new();

    if !unreadable {
        let watcher_handle = tokio::spawn(run_agy_watcher(
            resolved.pid,
            resolved.agy_home,
            resolved.conversation_id.clone(),
            reader,
            latest_count,
            watcher_res.ok(),
            event_tx,
            stop_rx,
        ));
        handles.push(watcher_handle);
    }

    Ok(OpenFeed {
        conversation_id: resolved.conversation_id,
        initial_entries,
        initial_more: from > 0,
        unreadable,
        history,
        from,
        stop_tx,
        handles,
        tails: Arc::new(StdMutex::new(Vec::new())),
    })
}

#[allow(clippy::too_many_arguments)]
async fn run_agy_watcher(
    pid: u32,
    agy_home: PathBuf,
    initial_conversation_id: String,
    initial_reader: TranscriptReader,
    latest_count: usize,
    watcher: Option<(RawDirectoryWatcher, mpsc::UnboundedReceiver<RawFsEvent>)>,
    event_tx: mpsc::UnboundedSender<FeedEvent>,
    mut stop_rx: watch::Receiver<bool>,
) {
    // Keep `_os_watcher` alive for the lifetime of this task; dropping it tears down FSEvents/inotify.
    let (_os_watcher, mut fs_rx) = match watcher {
        Some((w, rx)) => (Some(w), Some(rx)),
        None => (None, None),
    };

    let mut current_conversation_id = initial_conversation_id;
    let mut reader = initial_reader;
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
            _ = async { let _ = stop_rx.wait_for(|&v| v).await; } => break,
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

        if *stop_rx.borrow() {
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

        if *stop_rx.borrow() {
            break;
        }

        if let Some(new_conv_id) = next_lock
            && new_conv_id != current_conversation_id
        {
            let new_path = agy_transcript_path(&agy_home, &new_conv_id);
            let reopened =
                tokio::task::spawn_blocking(move || open_agy_transcript_reader(&new_path))
                    .await
                    .ok()
                    .and_then(Result::ok);
            if let Some((next_reader, next_history, next_unreadable)) = reopened {
                current_conversation_id = new_conv_id.clone();
                reader = next_reader;
                if next_unreadable {
                    let _ = event_tx.send(FeedEvent::Unreadable);
                    break;
                }
                let _ = event_tx.send(FeedEvent::Reopened {
                    conversation_id: new_conv_id,
                    history: next_history,
                    latest_count,
                });
            }
            continue;
        }

        // Read incremental transcript delta when triggered by OS filesystem events (or fallback
        // when OS watcher is unavailable on unsupported platforms).
        if !is_fs_event && fs_rx.is_some() {
            continue;
        }

        let step = tokio::task::spawn_blocking(move || {
            let res = reader.read_delta();
            (reader, res)
        })
        .await;
        let Ok((next_reader, delta_res)) = step else {
            break;
        };
        reader = next_reader;

        let Ok(delta) = delta_res else {
            // File may not exist yet right after `/clear` before the first prompt.
            continue;
        };
        if delta.became_unreadable {
            let _ = event_tx.send(FeedEvent::Unreadable);
            break;
        }
        if !delta.entries.is_empty() {
            let _ = event_tx.send(FeedEvent::Entries(delta.entries));
        }
    }
}
