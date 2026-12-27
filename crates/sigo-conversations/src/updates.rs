//! What one client has to be told so that it shows the Chat state of now (ADR-0102).

use std::collections::HashMap;
use std::sync::Arc;

use crate::chat::{
    ChatChanged, ChatFull, ChatRow, ChatStatus, ChatUnavailable, ChatUnavailableReason, StatusPhase,
};
use crate::session::ANOTHER_CONVERSATION;
use sigo_types::id::{ChatRowId, CliSessionId};

#[derive(Debug, PartialEq)]
pub(crate) enum Update {
    Full(ChatFull),
    Changed(ChatChanged),
}

/// Fewer rows go out at once when they are long, because a phone reads them over the relay.
pub(crate) const LARGEST_UPDATE: usize = 1024 * 1024;

/// The Chat state of one terminal, the same for every client.
#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct Snapshot {
    pub agent: String,
    pub agent_name: String,
    pub conversation: Option<CliSessionId>,
    /// Rows went away since another epoch.
    pub epoch: u64,
    pub rows: Arc<Vec<ChatRow>>,
    pub older: bool,
    pub status: ChatStatus,
}

impl Snapshot {
    /// The status for a Bot. With `only`, another conversation in the terminal is no agent of its own.
    pub(crate) fn status_in(&self, only: Option<&CliSessionId>) -> ChatStatus {
        let is_other = only.is_some() && self.conversation.as_ref() != only;
        // What cannot be read at all proves nothing about who is there.
        if !is_other || matches!(self.status.phase, StatusPhase::Unavailable(_)) {
            return self.status.clone();
        }
        ChatStatus {
            phase: StatusPhase::Unavailable(ChatUnavailable {
                reason: ChatUnavailableReason::NoAgent,
                text: ANOTHER_CONVERSATION.to_owned(),
                panel: None,
            }),
            ..ChatStatus::default()
        }
    }
}

/// What a client has. Updates that a slow connection cannot take become one.
pub(crate) struct Follower {
    /// How many of the newest rows it wants; none, and it only follows the status.
    rows: usize,
    seen: Option<(Arc<Snapshot>, bool)>,
    /// The first row it was given.
    first: Option<ChatRowId>,
}

impl Follower {
    pub(crate) fn new(rows: u32) -> Self {
        Self {
            rows: usize::try_from(rows).unwrap_or(usize::MAX),
            seen: None,
            first: None,
        }
    }

    pub(crate) fn next(&mut self, now: &Arc<Snapshot>, may_type: bool) -> Option<Update> {
        let update = match &self.seen {
            Some((seen, may)) if *may == may_type => match self.changes(seen, now) {
                Some(changed) if changed == ChatChanged::default() => None,
                Some(changed) => Some(Update::Changed(changed)),
                None => Some(self.full(now, may_type)),
            },
            _ => Some(self.full(now, may_type)),
        };
        if self.first.is_none() && self.rows > 0 {
            self.first = now.rows.first().map(|row| row.id.clone());
        }
        self.seen = Some((Arc::clone(now), may_type));
        update
    }

    fn full(&mut self, now: &Snapshot, may_type: bool) -> Update {
        let mut size = 0;
        let fit = now
            .rows
            .iter()
            .rev()
            .take(self.rows)
            .take_while(|row| {
                size += crate::proto::row_bytes(row);
                size <= LARGEST_UPDATE
            })
            .count();
        // One row alone may be larger.
        let from = now.rows.len() - fit.max(self.rows.min(now.rows.len()).min(1));
        let rows = now.rows.get(from..).unwrap_or_default().to_vec();
        self.first = rows.first().map(|row| row.id.clone());
        Update::Full(ChatFull {
            agent: now.agent.clone(),
            agent_name: now.agent_name.clone(),
            conversation: now.conversation.clone(),
            older: now.older || from > 0,
            rows,
            status: now.status.clone(),
            may_type,
        })
    }

    /// None when rows it has went away or moved: it has to start over.
    fn changes(&self, seen: &Snapshot, now: &Snapshot) -> Option<ChatChanged> {
        if (&seen.agent, &seen.conversation, seen.epoch)
            != (&now.agent, &now.conversation, now.epoch)
        {
            return None;
        }
        let mut changed = ChatChanged {
            status: (seen.status != now.status).then(|| now.status.clone()),
            ..Default::default()
        };
        if self.rows == 0 {
            // It has to know when there are rows, because `older` says so.
            return (seen.rows.is_empty() == now.rows.is_empty()).then_some(changed);
        }
        let Some(first) = &self.first else {
            changed.added.clone_from(&now.rows);
            return (now.rows.len() <= self.rows).then_some(changed);
        };
        let from = |rows: &[ChatRow]| rows.iter().position(|row| row.id == *first);
        let had = seen.rows.get(from(&seen.rows)?..)?;
        let have = now.rows.get(from(&now.rows)?..)?;
        let same_order = had.len() <= have.len() && had.iter().zip(have).all(|(a, b)| a.id == b.id);
        if !same_order {
            return None;
        }
        changed.added = have.get(had.len()..)?.to_vec();
        // It may have loaded older rows, so those count too.
        let before: HashMap<&str, &ChatRow> =
            seen.rows.iter().map(|row| (row.id.as_str(), row)).collect();
        changed.replaced = now
            .rows
            .iter()
            .filter(|row| before.get(row.id.as_str()).is_some_and(|had| *had != *row))
            .cloned()
            .collect();
        Some(changed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::{ChatReply, Kind};

    fn snapshot(rows: &[(&str, &str)]) -> Arc<Snapshot> {
        Arc::new(Snapshot {
            conversation: Some("c1".parse().unwrap()),
            rows: Arc::new(
                rows.iter()
                    .map(|(id, text)| ChatRow {
                        id: id.parse().unwrap(),
                        kind: Kind::Reply(ChatReply {
                            text: (*text).to_owned(),
                        }),
                        at: 0,
                        end: None,
                        opens: false,
                    })
                    .collect(),
            ),
            ..Default::default()
        })
    }

    fn ids(rows: &[ChatRow]) -> Vec<&str> {
        rows.iter().map(|row| row.id.as_str()).collect()
    }

    #[test]
    fn tells_only_what_is_new_or_different() {
        let mut client = Follower::new(2);
        let Some(Update::Full(full)) =
            client.next(&snapshot(&[("1", "a"), ("2", "b"), ("3", "c")]), true)
        else {
            panic!("the first update is everything");
        };
        assert_eq!((ids(&full.rows), full.older), (vec!["2", "3"], true));
        assert_eq!(
            client.next(&snapshot(&[("1", "a"), ("2", "b"), ("3", "c")]), true),
            None
        );
        let Some(Update::Changed(changed)) = client.next(
            &snapshot(&[("0", "z"), ("1", "a"), ("2", "b"), ("3", "C"), ("4", "d")]),
            true,
        ) else {
            panic!("nothing went away");
        };
        assert_eq!(ids(&changed.added), ["4"]);
        assert_eq!(ids(&changed.replaced), ["3"]);
        assert!(changed.status.is_none());
    }

    #[test]
    fn starts_over_when_a_row_went_away_or_the_device_may_do_something_else() {
        let mut client = Follower::new(5);
        client.next(&snapshot(&[("1", "a"), ("2", "b")]), true);
        assert!(matches!(
            client.next(&snapshot(&[("1", "a"), ("3", "c")]), true),
            Some(Update::Full(_))
        ));
        assert!(matches!(
            client.next(&snapshot(&[("1", "a"), ("3", "c")]), false),
            Some(Update::Full(full)) if !full.may_type
        ));
    }

    #[test]
    fn a_client_that_follows_the_status_gets_no_rows() {
        let mut client = Follower::new(0);
        assert!(matches!(
            client.next(&snapshot(&[("1", "a")]), true),
            Some(Update::Full(full)) if full.rows.is_empty() && full.older
        ));
        assert_eq!(
            client.next(&snapshot(&[("1", "a"), ("2", "b")]), true),
            None
        );
    }

    #[test]
    fn the_first_rows_of_an_empty_conversation_are_added() {
        let mut client = Follower::new(5);
        client.next(&snapshot(&[]), true);
        assert!(matches!(
            client.next(&snapshot(&[("1", "a")]), true),
            Some(Update::Changed(changed)) if ids(&changed.added) == ["1"]
        ));
        assert!(matches!(
            client.next(&snapshot(&[("1", "a"), ("2", "b")]), true),
            Some(Update::Changed(changed)) if ids(&changed.added) == ["2"]
        ));
    }
}
