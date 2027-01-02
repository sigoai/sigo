//! The CLI sessions whose processes wait for the next turn of their conversation (ADR-0032).
//!
//! They are a cache. What a session holds is known by its cursor in `bots.sqlite` alone, so a process
//! can end at any time: the next turn then resumes the session, or builds a new one from the record.
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_platform::memory::{MemoryPressure, memory_pressure};
use sigo_types::id::{CliSessionId, ConversationId};
use sigo_types::sync::MutexExt;
use tokio::sync::Notify;
use tokio::time::{Instant, sleep};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use super::codex_server::CodexServers;
use super::session::CliSession;
use crate::cli_sessions::InUse;
use crate::config::{ActivityLease, ActivityPort};

/// How long the process of a CLI waits for the next turn of its conversation.
#[derive(Clone)]
pub struct KeepCliProcesses {
    pub idle: Duration,
    pub memory: Arc<dyn Fn() -> MemoryPressure + Send + Sync>,
}

impl Default for KeepCliProcesses {
    fn default() -> Self {
        Self {
            idle: Duration::from_mins(10),
            memory: Arc::new(memory_pressure),
        }
    }
}

struct Kept {
    session: CliSession,
    in_use: InUse,
    since: Instant,
    /// The Runtime ends when it has nothing to do for a while, and its processes with it.
    _lease: ActivityLease,
}

/// At most one for each conversation.
pub(crate) struct KeptSessions {
    /// `None` once the Runtime shuts down.
    sessions: Mutex<Option<HashMap<ConversationId, Kept>>>,
    /// The process that the sessions with Codex share.
    codex: Arc<CodexServers>,
    keep: KeepCliProcesses,
    activity: Arc<dyn ActivityPort>,
    /// Something began that ends when nobody uses it.
    added: Arc<Notify>,
    stop: CancellationToken,
}

impl KeptSessions {
    pub(crate) fn new(
        keep: KeepCliProcesses,
        activity: Arc<dyn ActivityPort>,
        codex: Arc<CodexServers>,
    ) -> Self {
        Self {
            sessions: Mutex::new(Some(HashMap::new())),
            added: Arc::clone(&codex.started),
            codex,
            keep,
            activity,
            stop: CancellationToken::new(),
        }
    }

    /// Ends the processes that waited too long, and all of them with [`Self::shutdown`] or once
    /// `runtime` is cancelled.
    pub(crate) fn tend(self: &Arc<Self>, tracker: &TaskTracker, runtime: CancellationToken) {
        let kept = Arc::downgrade(self);
        let (added, stop) = (Arc::clone(&self.added), self.stop.clone());
        // Every 10 seconds for a wait of 10 minutes.
        let every = self.keep.idle / 60;
        tracker.spawn(async move {
            let tending = async {
                while let Some(any) = kept.upgrade().map(|kept| kept.has_any()) {
                    if any {
                        sleep(every).await;
                    } else {
                        added.notified().await;
                    }
                    let gone = kept.upgrade().map(|kept| kept.let_go());
                    for kept in gone.into_iter().flatten() {
                        kept.session.close().await;
                    }
                }
            };
            tokio::select! {
                () = tending => {}
                () = stop.cancelled() => {}
                () = runtime.cancelled() => {}
            }
            if let Some(kept) = kept.upgrade() {
                kept.shutdown();
            }
        });
    }

    /// Whether the memory of this computer allows a process that nobody has asked for yet.
    pub(crate) fn has_room(&self) -> bool {
        (self.keep.memory)() == MemoryPressure::Normal
    }

    fn has_any(&self) -> bool {
        let sessions = self.sessions.lock_unpoisoned();
        sessions.as_ref().is_some_and(|all| !all.is_empty()) || self.codex.any_runs()
    }

    /// The session belongs to the caller until it is kept again.
    pub(crate) fn take(&self, conversation: &ConversationId) -> Option<(CliSession, InUse)> {
        let mut sessions = self.sessions.lock_unpoisoned();
        let kept = sessions.as_mut()?.remove(conversation)?;
        Some((kept.session, kept.in_use))
    }

    /// Ends the process that was started ahead for a turn that did not come.
    pub(crate) async fn close_ahead(&self) {
        let ahead: Vec<Kept> = {
            let mut sessions = self.sessions.lock_unpoisoned();
            let all = sessions.iter_mut();
            all.flat_map(|all| all.extract_if(|_, kept| kept.session.is_ahead()))
                .map(|(_, kept)| kept)
                .collect()
        };
        for kept in ahead {
            kept.session.close().await;
        }
    }

    pub(crate) fn keep(&self, conversation: ConversationId, session: CliSession, in_use: InUse) {
        let kept = Kept {
            session,
            in_use,
            since: Instant::now(),
            _lease: self.activity.acquire_lease(),
        };
        if let Some(sessions) = self.sessions.lock_unpoisoned().as_mut() {
            sessions.insert(conversation, kept);
        }
        self.added.notify_one();
    }

    /// The conversations whose process was started ahead and has no session yet.
    pub(crate) fn without_session(&self) -> Vec<ConversationId> {
        let sessions = self.sessions.lock_unpoisoned();
        let all = sessions.iter().flatten();
        all.filter(|(_, kept)| kept.in_use.is_empty())
            .map(|(conversation, _)| conversation.clone())
            .collect()
    }

    /// Ends the process that could still write to the file of `session`.
    pub(crate) async fn close(&self, session: &CliSessionId) {
        let found = {
            let mut sessions = self.sessions.lock_unpoisoned();
            sessions.as_mut().and_then(|all| {
                let (conversation, _) = all.iter().find(|(_, kept)| kept.in_use.has(session))?;
                let conversation = conversation.clone();
                all.remove(&conversation)
            })
        };
        if let Some(kept) = found {
            kept.session.close().await;
        }
    }

    /// Ends all of them, and every one that a last turn still wants to keep.
    pub(crate) fn shutdown(&self) {
        self.stop.cancel();
        let all = self.sessions.lock_unpoisoned().take();
        drop(all);
        self.codex.shutdown();
    }

    /// Those that ended by themselves, those that waited too long, and when memory is short one more:
    /// the one that was not used for the longest time. A person most likely goes on with the last one,
    /// so it stays until memory is critical.
    fn let_go(&self) -> Vec<Kept> {
        let pressure = (self.keep.memory)();
        let mut gone = Vec::new();
        {
            let mut sessions = self.sessions.lock_unpoisoned();
            let Some(all) = sessions.as_mut() else {
                return gone;
            };
            let waited_too_long = all.extract_if(|_, kept| {
                kept.since.elapsed() >= self.keep.idle || !kept.session.is_ready()
            });
            gone.extend(waited_too_long.map(|(_, kept)| kept));
            let spared = match pressure {
                MemoryPressure::Normal => usize::MAX,
                MemoryPressure::Short => 1,
                MemoryPressure::Critical => 0,
            };
            if all.len() > spared
                && let Some(oldest) = all.iter().min_by_key(|(_, kept)| kept.since)
            {
                let oldest = oldest.0.clone();
                gone.extend(all.remove(&oldest));
            }
        }
        // Another conversation may come soon, unless the memory is needed.
        self.codex.let_go(match pressure {
            MemoryPressure::Normal => self.keep.idle / 10,
            MemoryPressure::Short | MemoryPressure::Critical => Duration::ZERO,
        });
        gone
    }
}
