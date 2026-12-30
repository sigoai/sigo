use super::{
    RuntimeStatePublisher, Snapshot,
    alerts::{Alert, AlertSource},
};
use sigo_chat_apps::{DecisionNotice, NoticeKind, NoticeSource, Notices};
use tokio::sync::watch;
use tokio_util::{sync::CancellationToken, task::TaskTracker};

impl RuntimeStatePublisher {
    pub(crate) fn chat_notices(
        &self,
        tracker: &TaskTracker,
        stop: CancellationToken,
    ) -> watch::Receiver<Notices> {
        let mut snapshots = self.subscribe();
        let (sender, receiver) = watch::channel(Notices::default());
        tracker.spawn(async move {
            loop {
                let notices = snapshots
                    .borrow_and_update()
                    .as_ref()
                    .map(Snapshot::notices)
                    .unwrap_or_default();
                sender.send_if_modified(|previous| {
                    if *previous == notices {
                        return false;
                    }
                    *previous = notices;
                    true
                });
                tokio::select! {
                    () = stop.cancelled() => break,
                    result = snapshots.changed() => if result.is_err() { break; }
                }
            }
        });
        receiver
    }
}

impl Snapshot {
    fn notices(&self) -> Notices {
        Notices {
            reports: self.reports.clone(),
            decisions: self
                .push_alerts
                .iter()
                .filter_map(Alert::decision_notice)
                .collect(),
        }
    }
}

impl Alert {
    /// A decision that waits. One of a muted Bot is among them, because its Question can still be
    /// answered.
    pub(super) fn decision_notice(&self) -> Option<DecisionNotice> {
        if self.resolved {
            return None;
        }
        let (source, card) = match &self.source {
            AlertSource::Decision(card) => (NoticeSource::Decision, card.clone()),
            AlertSource::Task(..) => (NoticeSource::Task, self.source.card_id().parse().ok()?),
            _ => return None,
        };
        let kind = match self.category {
            "question" => NoticeKind::Question,
            "guardrail" => NoticeKind::Guardrail,
            "new_bot" => NoticeKind::Proposal,
            "delivery" => NoticeKind::Review,
            "error" => NoticeKind::Error,
            _ => return None,
        };
        Some(DecisionNotice {
            bot: self.bot_id.clone(),
            bot_name: self.bot_name.clone(),
            card,
            source,
            version: self.card_version.try_into().ok()?,
            kind,
            summary: one_line(self.tail.iter().chain(std::iter::once(&self.message))),
            muted: self.muted,
        })
    }
}

/// The first line that says something. A chat gets no more of a decision than that.
pub(crate) fn one_line<'a>(texts: impl IntoIterator<Item = &'a String>) -> String {
    texts
        .into_iter()
        .flat_map(|text| text.lines())
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("Open Sigo to review this decision.")
        .chars()
        .take(500)
        .collect()
}
