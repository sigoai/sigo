//! The Bot Inbox of one `StreamBots` subscriber: what it already has, so that a frame carries only
//! what changed (ADR-0095).

use std::collections::{HashMap, HashSet};

use sigo_protocol::bots::v1::{BotInboxChange, LocalTaskInbox};

/// What waits on this computer.
#[derive(Debug, Clone, Default)]
pub(crate) struct InboxEntries {
    /// Task ID and the JSON form of its entry, in Inbox order.
    pub(crate) bot_tasks: Vec<(String, String)>,
    pub(crate) local_tasks: LocalTaskInbox,
}

/// Events after which the Inbox can be different.
pub(crate) fn changes_inbox(kind: &str) -> bool {
    matches!(
        kind,
        "bots_updated" | "task_updated" | "turn_finished" | "decision_card_updated" | "bot_deleted"
    )
}

/// What was sent on one stream: the entries of Bot tasks by task ID, and the Local Tasks.
#[derive(Debug, Default)]
pub(crate) struct SentInbox {
    bot_tasks: HashMap<String, String>,
    local_tasks: LocalTaskInbox,
}

impl SentInbox {
    /// Everything, for a snapshot.
    pub(crate) fn reset(&mut self, entries: InboxEntries) -> BotInboxChange {
        self.bot_tasks = entries.bot_tasks.iter().cloned().collect();
        self.local_tasks.clone_from(&entries.local_tasks);
        BotInboxChange {
            reset: true,
            entries_json: entries
                .bot_tasks
                .into_iter()
                .map(|(_, json)| json)
                .collect(),
            removed_task_ids: Vec::new(),
            local_tasks: Some(entries.local_tasks),
        }
    }

    /// What is different since the last call, or `None`.
    pub(crate) fn change(&mut self, entries: InboxEntries) -> Option<BotInboxChange> {
        let present: HashSet<&str> = entries.bot_tasks.iter().map(|(id, _)| &**id).collect();
        let mut removed_task_ids: Vec<String> = self
            .bot_tasks
            .keys()
            .filter(|id| !present.contains(id.as_str()))
            .cloned()
            .collect();
        removed_task_ids.sort_unstable();
        for id in &removed_task_ids {
            self.bot_tasks.remove(id);
        }
        let mut entries_json = Vec::new();
        for (id, json) in entries.bot_tasks {
            if self.bot_tasks.get(&id) != Some(&json) {
                entries_json.push(json.clone());
                self.bot_tasks.insert(id, json);
            }
        }
        let local_tasks = (self.local_tasks != entries.local_tasks).then(|| {
            self.local_tasks.clone_from(&entries.local_tasks);
            entries.local_tasks
        });
        let changed =
            !entries_json.is_empty() || !removed_task_ids.is_empty() || local_tasks.is_some();
        changed.then_some(BotInboxChange {
            reset: false,
            entries_json,
            removed_task_ids,
            local_tasks,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entries(items: &[(&str, &str)]) -> InboxEntries {
        InboxEntries {
            bot_tasks: items
                .iter()
                .map(|(id, json)| ((*id).to_owned(), (*json).to_owned()))
                .collect(),
            ..InboxEntries::default()
        }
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
        assert_eq!(change.removed_task_ids, ["one"]);
        assert_eq!(change.local_tasks, None);

        let same = entries(&[("four", "4"), ("two", "2b"), ("three", "3")]);
        assert_eq!(sent.change(same), None);
    }
}
