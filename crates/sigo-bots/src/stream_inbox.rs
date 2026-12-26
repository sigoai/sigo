//! The Bot Inbox of one `StreamBots` subscriber: what it already has, so that a frame carries only
//! what changed (ADR-0095).

use sigo_types::id::TaskId;
use std::collections::{HashMap, HashSet};

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct InboxChange {
    pub reset: bool,
    pub entries_json: Vec<String>,
    pub removed_task_ids: Vec<TaskId>,
}

/// Task ID and the JSON form of its entry, in Inbox order.
pub(crate) type InboxEntries = Vec<(TaskId, String)>;

/// Events after which the Inbox can be different.
pub(crate) fn changes_inbox(kind: &str) -> bool {
    matches!(
        kind,
        "bots_updated" | "task_updated" | "turn_finished" | "decision_card_updated" | "bot_deleted"
    )
}

/// Entries that were sent on one stream, by task ID.
#[derive(Debug, Default)]
pub(crate) struct SentInbox(HashMap<TaskId, String>);

impl SentInbox {
    /// Everything, for a snapshot.
    pub(crate) fn reset(&mut self, entries: InboxEntries) -> InboxChange {
        self.0 = entries.iter().cloned().collect();
        InboxChange {
            reset: true,
            entries_json: entries.into_iter().map(|(_, json)| json).collect(),
            removed_task_ids: Vec::new(),
        }
    }

    /// What is different since the last call, or `None`.
    pub(crate) fn change(&mut self, entries: InboxEntries) -> Option<InboxChange> {
        let present: HashSet<&TaskId> = entries.iter().map(|(id, _)| id).collect();
        let mut removed_task_ids: Vec<TaskId> = self
            .0
            .keys()
            .filter(|id| !present.contains(id))
            .cloned()
            .collect();
        removed_task_ids.sort_unstable();
        for id in &removed_task_ids {
            self.0.remove(id);
        }
        let mut entries_json = Vec::new();
        for (id, json) in entries {
            if self.0.get(&id) != Some(&json) {
                entries_json.push(json.clone());
                self.0.insert(id, json);
            }
        }
        (!entries_json.is_empty() || !removed_task_ids.is_empty()).then_some(InboxChange {
            reset: false,
            entries_json,
            removed_task_ids,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entries(items: &[(&str, &str)]) -> InboxEntries {
        items
            .iter()
            .map(|(id, json)| (id.parse().unwrap(), (*json).to_owned()))
            .collect()
    }

    #[test]
    fn a_change_carries_only_what_is_new_different_or_gone() {
        let mut sent = SentInbox::default();
        let first = sent.reset(entries(&[("one", "1"), ("two", "2"), ("three", "3")]));
        assert!(first.reset);
        assert_eq!(first.entries_json, ["1", "2", "3"]);

        let change = sent
            .change(entries(&[("two", "2b"), ("three", "3"), ("four", "4")]))
            .expect("the Inbox changed");
        assert!(!change.reset);
        assert_eq!(change.entries_json, ["2b", "4"]);
        assert_eq!(change.removed_task_ids, [TaskId::from_static("one")]);

        let same = entries(&[("four", "4"), ("two", "2b"), ("three", "3")]);
        assert_eq!(sent.change(same), None);
    }
}
