use super::{
    RuntimeStatePublisher, Snapshot,
    alerts::{Alert, AlertSource},
};
use sigo_chat_apps::{DecisionNotice, NoticeSource};
use tokio::sync::watch;
use tokio_util::{sync::CancellationToken, task::TaskTracker};

impl RuntimeStatePublisher {
    pub(crate) fn decision_notices(
        &self,
        tracker: &TaskTracker,
        stop: CancellationToken,
    ) -> watch::Receiver<Vec<DecisionNotice>> {
        let mut snapshots = self.subscribe();
        let (sender, receiver) = watch::channel(Vec::new());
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
    fn notices(&self) -> Vec<DecisionNotice> {
        self.push_alerts
            .iter()
            .filter_map(Alert::decision_notice)
            .collect()
    }
}

impl Alert {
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
            "question" => "Question",
            "guardrail" => "Guardrail",
            "delivery" => "Review",
            "error" => "Error",
            _ => return None,
        };
        let summary = self
            .tail
            .iter()
            .chain(std::iter::once(&self.message))
            .flat_map(|text| text.lines())
            .map(str::trim)
            .find(|line| !line.is_empty())
            .unwrap_or("Open Sigo to review this decision.")
            .chars()
            .take(500)
            .collect();
        Some(DecisionNotice {
            bot: self.bot_id.clone(),
            card,
            source,
            version: self.card_version.try_into().ok()?,
            kind,
            summary,
        })
    }
}
