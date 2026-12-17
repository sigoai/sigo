//! Shared live feed state for Claude, Codex, and Chat bridge conversations.

use std::sync::{Arc, Mutex as StdMutex};

use sigo_protocol::conversations::v1::{ConfigOption, ConversationEntry};
use sigo_types::sync::MutexExt;
use tokio::sync::watch;
use tokio_util::task::TaskTracker;

use crate::bridge::BridgeFeedHandle;
use crate::budget::{FRAME_ENTRIES_BUDGET, latest_within_budget};
use crate::tail::ActiveTail;

/// Live events emitted by an open Claude, Codex, or Chat bridge feed.
pub enum FeedEvent {
    Entries(Vec<ConversationEntry>),
    Config(Vec<ConfigOption>),
    Unreadable,
}

/// Shared feed state implemented by Claude, Codex, and Chat bridge conversations.
pub struct OpenFeed {
    pub conversation_id: String,
    pub initial_entries: Vec<ConversationEntry>,
    pub initial_more: bool,
    pub unreadable: bool,
    pub refuses_images: bool,
    pub bridge: Option<BridgeFeedHandle>,
    pub(crate) history: Vec<ConversationEntry>,
    pub(crate) from: usize,
    pub(crate) stop_tx: watch::Sender<bool>,
    pub(crate) tracker: TaskTracker,
    pub(crate) tails: Arc<StdMutex<Vec<ActiveTail>>>,
}

impl OpenFeed {
    pub fn older(&mut self, count: usize) -> (Vec<ConversationEntry>, bool) {
        let page = latest_within_budget(&self.history[..self.from], count, FRAME_ENTRIES_BUDGET);
        self.from = self.from.saturating_sub(page.len());
        (page, self.from > 0)
    }

    pub fn stop(&mut self) {
        let _ = self.stop_tx.send(true);
        self.tracker.close();
        for mut tail in self.tails.lock_unpoisoned().drain(..) {
            tail.stop();
        }
    }
}

impl Drop for OpenFeed {
    fn drop(&mut self) {
        self.stop();
    }
}
