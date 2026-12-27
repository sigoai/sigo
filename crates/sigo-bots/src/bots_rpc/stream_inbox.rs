//! The Inbox of one `StreamBots` subscriber: what it already has, so that a frame carries it only
//! when it changed (ADR-0095).

use sigo_protocol::bots::v1::{BotInboxChange, LocalTaskInbox};

/// Events after which the Inbox can be different.
pub(crate) fn changes_inbox(kind: &str) -> bool {
    matches!(
        kind,
        "bots_updated" | "turn_finished" | "decision_card_updated" | "bot_deleted"
    )
}

/// What was sent on one stream.
#[derive(Debug, Default)]
pub(crate) struct SentInbox(LocalTaskInbox);

impl SentInbox {
    /// Everything, for a snapshot.
    pub(crate) fn reset(&mut self, inbox: LocalTaskInbox) -> BotInboxChange {
        self.0.clone_from(&inbox);
        BotInboxChange {
            reset: true,
            local_tasks: Some(inbox),
        }
    }

    /// The Inbox when it is different since the last call.
    pub(crate) fn change(&mut self, inbox: LocalTaskInbox) -> Option<BotInboxChange> {
        (self.0 != inbox).then(|| BotInboxChange {
            reset: false,
            ..self.reset(inbox)
        })
    }
}

#[cfg(test)]
mod tests {
    use sigo_protocol::bots::v1::LocalTaskInboxEntry;

    use super::*;

    fn inbox(tasks: &[&str]) -> LocalTaskInbox {
        let entry = |id: &&str| LocalTaskInboxEntry {
            task_id: (*id).to_owned(),
            ..LocalTaskInboxEntry::default()
        };
        LocalTaskInbox {
            entries: tasks.iter().map(entry).collect(),
        }
    }

    #[test]
    fn a_frame_carries_the_inbox_only_when_it_changed() {
        let mut sent = SentInbox::default();
        let first = sent.reset(inbox(&["one", "two"]));
        assert!(first.reset);
        assert_eq!(first.local_tasks, Some(inbox(&["one", "two"])));

        assert_eq!(sent.change(inbox(&["one", "two"])), None);
        let change = sent.change(inbox(&["two"])).expect("the Inbox changed");
        assert!(!change.reset);
        assert_eq!(change.local_tasks, Some(inbox(&["two"])));
        assert_eq!(sent.change(inbox(&["two"])), None);
    }
}
