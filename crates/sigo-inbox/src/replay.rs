//! Bounded Inbox replay cursor rings and snapshot diffing.

use std::collections::{HashMap, VecDeque};

use crate::display::InboxDisplaySnapshot;
use crate::proto::display::display_to_proto;
use prost::Message;
use uuid::Uuid;

use crate::inbox::{InboxEntry, TerminalInbox, TerminalReference};
use crate::proto::inbox_to_proto;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct InboxCursor {
    pub id: String,
    pub seq: u64,
}

pub(crate) const CHECKPOINT_COUNT: usize = 64;
const CHECKPOINT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone)]
pub(crate) struct Checkpoint {
    seq: u64,
    inbox: TerminalInbox,
    bytes: usize,
}

/// Bounded checkpoint ring shared by subscribers to one authorized Inbox projection
/// (mirrors `apps/host-daemon/src/inbox-replay.ts`).
pub(crate) struct InboxReplay {
    id: String,
    pub(crate) checkpoints: VecDeque<Checkpoint>,
    bytes: usize,
    seq: u64,
}

impl InboxReplay {
    pub(crate) fn new() -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            checkpoints: VecDeque::with_capacity(CHECKPOINT_COUNT),
            bytes: 0,
            seq: 0,
        }
    }

    pub(crate) fn find(&self, cursor: &InboxCursor) -> Option<TerminalInbox> {
        if cursor.id != self.id || cursor.seq == 0 {
            return None;
        }
        self.checkpoints
            .iter()
            .find(|c| c.seq == cursor.seq)
            .map(|c| c.inbox.clone())
    }

    pub(crate) fn checkpoint(&mut self, inbox: &TerminalInbox) -> InboxCursor {
        if let Some(last) = self.checkpoints.back()
            && last.seq == self.seq
            && last.inbox == *inbox
        {
            return InboxCursor {
                id: self.id.clone(),
                seq: last.seq,
            };
        }
        let estimated_bytes = inbox_to_proto(inbox).encoded_len();
        self.seq = self.seq.saturating_add(1);
        let cursor = InboxCursor {
            id: self.id.clone(),
            seq: self.seq,
        };
        if estimated_bytes > CHECKPOINT_BYTES {
            return cursor;
        }
        self.checkpoints.push_back(Checkpoint {
            seq: self.seq,
            inbox: inbox.clone(),
            bytes: estimated_bytes,
        });
        self.bytes = self.bytes.saturating_add(estimated_bytes);
        while self.bytes > CHECKPOINT_BYTES || self.checkpoints.len() > CHECKPOINT_COUNT {
            if let Some(evicted) = self.checkpoints.pop_front() {
                self.bytes = self.bytes.saturating_sub(evicted.bytes);
            } else {
                break;
            }
        }
        cursor
    }
}

/// Delta computed between two `TerminalInbox` snapshots (mirrors `contexts/terminals/src/inbox.ts:diffInbox`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum InboxDiff {
    Snapshot(TerminalInbox),
    Entry(Box<InboxEntry>),
    Removed(TerminalReference),
}

pub(crate) fn diff_inbox(previous: &TerminalInbox, next: &TerminalInbox) -> Vec<InboxDiff> {
    if previous.handoff != next.handoff || previous.approvals != next.approvals {
        return vec![InboxDiff::Snapshot(next.clone())];
    }
    if previous.fallback.is_some() || next.fallback.is_some() {
        return if previous == next {
            Vec::new()
        } else {
            vec![InboxDiff::Snapshot(next.clone())]
        };
    }

    let mut before: HashMap<String, &InboxEntry> = previous
        .entries
        .iter()
        .map(|entry| (entry.reference.key(), entry))
        .collect();
    let mut events = Vec::new();
    for entry in &next.entries {
        let key = entry.reference.key();
        match before.remove(&key) {
            Some(old) if old == entry => {}
            _ => events.push(InboxDiff::Entry(Box::new(entry.clone()))),
        }
    }
    // Emit removals in deterministic order matching `previous.entries`.
    for entry in &previous.entries {
        let key = entry.reference.key();
        if before.contains_key(&key) {
            events.push(InboxDiff::Removed(entry.reference.clone()));
        }
    }
    events
}

#[derive(Debug, Clone)]
struct DisplayCheckpoint {
    seq: u64,
    snapshot: InboxDisplaySnapshot,
    bytes: usize,
}

/// Bounded checkpoint ring for the display-only Inbox topic (`StreamInboxDisplay`).
pub(crate) struct InboxDisplayReplay {
    id: String,
    checkpoints: VecDeque<DisplayCheckpoint>,
    bytes: usize,
    seq: u64,
}

impl InboxDisplayReplay {
    pub(crate) fn new() -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            checkpoints: VecDeque::with_capacity(CHECKPOINT_COUNT),
            bytes: 0,
            seq: 0,
        }
    }

    pub(crate) fn find(&self, cursor: &InboxCursor) -> Option<InboxDisplaySnapshot> {
        if cursor.id != self.id || cursor.seq == 0 {
            return None;
        }
        self.checkpoints
            .iter()
            .find(|c| c.seq == cursor.seq)
            .map(|c| c.snapshot.clone())
    }

    pub(crate) fn checkpoint(&mut self, snapshot: &InboxDisplaySnapshot) -> InboxCursor {
        if let Some(last) = self.checkpoints.back()
            && last.seq == self.seq
            && last.snapshot == *snapshot
        {
            return InboxCursor {
                id: self.id.clone(),
                seq: last.seq,
            };
        }
        let estimated_bytes = display_to_proto(snapshot).encoded_len();
        self.seq = self.seq.saturating_add(1);
        let cursor = InboxCursor {
            id: self.id.clone(),
            seq: self.seq,
        };
        if estimated_bytes > CHECKPOINT_BYTES {
            return cursor;
        }
        self.checkpoints.push_back(DisplayCheckpoint {
            seq: self.seq,
            snapshot: snapshot.clone(),
            bytes: estimated_bytes,
        });
        self.bytes = self.bytes.saturating_add(estimated_bytes);
        while self.bytes > CHECKPOINT_BYTES || self.checkpoints.len() > CHECKPOINT_COUNT {
            if let Some(evicted) = self.checkpoints.pop_front() {
                self.bytes = self.bytes.saturating_sub(evicted.bytes);
            } else {
                break;
            }
        }
        cursor
    }
}
