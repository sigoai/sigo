//! One pending confirmation per account. The owner never waits for the user.

use crate::{AccountError, ConfirmationDecision, ConfirmationPort, ConfirmationPrompt};
use serde::{Deserialize, Serialize};
use sigo_types::BoxFuture;
use std::future::Future;
use tokio::sync::{mpsc, oneshot, watch};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingConfirmation {
    pub id: u64,
    #[serde(flatten)]
    pub prompt: ConfirmationPrompt,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmationRecord {
    #[serde(flatten)]
    pub pending: PendingConfirmation,
    pub decision: Option<String>,
}

type Reply = oneshot::Sender<ConfirmationDecision>;

enum Command {
    Open(ConfirmationPrompt, Reply),
    Resolve(u64, ConfirmationDecision),
    #[cfg(any(test, feature = "automation"))]
    AutoAnswer(Option<ConfirmationDecision>),
}

#[derive(Clone)]
pub struct ConfirmationBroker {
    commands: mpsc::Sender<Command>,
    pending: watch::Receiver<Option<PendingConfirmation>>,
    #[cfg(any(test, feature = "automation"))]
    records: watch::Receiver<Vec<ConfirmationRecord>>,
}

impl ConfirmationBroker {
    pub fn new() -> (Self, impl Future<Output = ()> + Send + 'static) {
        let (commands, incoming) = mpsc::channel(16);
        let (visible, pending) = watch::channel(None);
        #[cfg(any(test, feature = "automation"))]
        let (history, records) = watch::channel(Vec::new());
        let broker = Self {
            commands,
            pending,
            #[cfg(any(test, feature = "automation"))]
            records,
        };
        let actor = Owner {
            next_id: 0,
            active: None,
            visible,
            #[cfg(any(test, feature = "automation"))]
            history,
            #[cfg(any(test, feature = "automation"))]
            auto_answer: None,
        };
        (broker, actor.run(incoming))
    }

    pub fn pending(&self) -> Option<PendingConfirmation> {
        self.pending.borrow().clone()
    }

    pub fn subscribe(&self) -> watch::Receiver<Option<PendingConfirmation>> {
        self.pending.clone()
    }

    #[cfg(any(test, feature = "automation"))]
    pub fn records(&self) -> Vec<ConfirmationRecord> {
        self.records.borrow().clone()
    }

    #[cfg(any(test, feature = "automation"))]
    pub fn set_auto_answer(
        &self,
        decision: Option<ConfirmationDecision>,
    ) -> Result<(), AccountError> {
        self.submit(Command::AutoAnswer(decision))
    }

    /// The native UI never waits on a full queue. A rejected decision can be retried.
    fn submit(&self, command: Command) -> Result<(), AccountError> {
        self.commands.try_send(command).map_err(|_| {
            AccountError::InvalidRequest("Could not submit the confirmation. Try again.".into())
        })
    }

    pub fn resolve(
        &self,
        expected_id: Option<u64>,
        decision: ConfirmationDecision,
    ) -> Result<ConfirmationRecord, AccountError> {
        let pending = self
            .pending()
            .ok_or_else(|| AccountError::InvalidRequest("no pending confirmation dialog".into()))?;
        if let Some(id) = expected_id
            && pending.id != id
        {
            return Err(AccountError::InvalidRequest(format!(
                "confirmation dialog id mismatch: expected {id}, active {}",
                pending.id
            )));
        }
        self.submit(Command::Resolve(pending.id, decision))?;
        Ok(ConfirmationRecord {
            pending,
            decision: Some(decision_label(decision).into()),
        })
    }
}

impl ConfirmationPort for ConfirmationBroker {
    fn confirm(
        &self,
        prompt: ConfirmationPrompt,
    ) -> BoxFuture<'_, Result<ConfirmationDecision, AccountError>> {
        Box::pin(async move {
            let (reply, answer) = oneshot::channel();
            self.commands
                .send(Command::Open(prompt, reply))
                .await
                .map_err(|_| AccountError::ActionCancelled)?;
            Ok(answer.await.unwrap_or(ConfirmationDecision::Cancelled))
        })
    }
}

struct Owner {
    next_id: u64,
    active: Option<(u64, Reply)>,
    visible: watch::Sender<Option<PendingConfirmation>>,
    #[cfg(any(test, feature = "automation"))]
    history: watch::Sender<Vec<ConfirmationRecord>>,
    #[cfg(any(test, feature = "automation"))]
    auto_answer: Option<ConfirmationDecision>,
}

impl Owner {
    async fn run(mut self, mut commands: mpsc::Receiver<Command>) {
        loop {
            let command = if let Some((id, reply)) = self.active.as_mut() {
                tokio::select! {
                    () = reply.closed() => Some(Command::Resolve(*id, ConfirmationDecision::Cancelled)),
                    command = commands.recv() => command,
                }
            } else {
                commands.recv().await
            };
            match command {
                Some(Command::Open(prompt, reply)) if !reply.is_closed() => {
                    self.open(prompt, reply);
                }
                Some(Command::Resolve(id, decision))
                    if self
                        .active
                        .as_ref()
                        .is_some_and(|(active, _)| *active == id) =>
                {
                    self.finish(decision);
                }
                #[cfg(any(test, feature = "automation"))]
                Some(Command::AutoAnswer(decision)) => self.auto_answer = decision,
                Some(_) => {}
                None => break,
            }
        }
        self.finish(ConfirmationDecision::Cancelled);
    }

    fn open(&mut self, prompt: ConfirmationPrompt, reply: Reply) {
        self.finish(ConfirmationDecision::Cancelled);
        self.next_id += 1;
        let pending = PendingConfirmation {
            id: self.next_id,
            prompt,
        };
        self.active = Some((pending.id, reply));
        #[cfg(any(test, feature = "automation"))]
        {
            self.history.send_modify(|records| {
                records.push(ConfirmationRecord {
                    pending: pending.clone(),
                    decision: None,
                });
            });
            if let Some(decision) = self.auto_answer {
                self.finish(decision);
                return;
            }
        }
        self.visible.send_replace(Some(pending));
    }

    fn finish(&mut self, decision: ConfirmationDecision) {
        let Some((_id, reply)) = self.active.take() else {
            return;
        };
        #[cfg(any(test, feature = "automation"))]
        self.history.send_modify(|records| {
            if let Some(last) = records.last_mut() {
                last.decision = Some(decision_label(decision).into());
            }
        });
        self.visible.send_replace(None);
        let _ = reply.send(decision);
    }
}

fn decision_label(decision: ConfirmationDecision) -> &'static str {
    match decision {
        ConfirmationDecision::Confirmed => "confirm",
        ConfirmationDecision::Cancelled => "cancel",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn stale_replies_and_dropped_waiters_cannot_resolve_a_new_prompt() {
        let (broker, actor) = ConfirmationBroker::new();
        let mut pending = broker.subscribe();
        let exercise = async {
            let prompt = ConfirmationPrompt {
                action_kind: "delete_account".into(),
                title: "Delete account".into(),
                message: "Confirm".into(),
                target: "Ada".into(),
                confirm_label: "Delete".into(),
                cancel_label: "Cancel".into(),
                destructive: true,
            };
            let mut first = broker.confirm(prompt.clone());
            let id = tokio::select! {
                _ = &mut first => panic!("prompt must wait"),
                result = pending.changed() => {
                    result.unwrap();
                    pending.borrow_and_update().as_ref().unwrap().id
                }
            };
            let mut second = broker.confirm(prompt.clone());
            let new_id = tokio::select! {
                _ = &mut second => panic!("prompt must wait"),
                result = pending.changed() => {
                    result.unwrap();
                    pending.borrow_and_update().as_ref().unwrap().id
                }
            };
            assert_ne!(id, new_id);
            assert_eq!(first.await.unwrap(), ConfirmationDecision::Cancelled);
            assert!(
                broker
                    .resolve(Some(id), ConfirmationDecision::Confirmed)
                    .is_err()
            );
            drop(second);
            pending.changed().await.unwrap();
            assert!(broker.pending().is_none());
            assert_eq!(broker.records()[0].decision.as_deref(), Some("cancel"));
            assert_eq!(broker.records()[1].decision.as_deref(), Some("cancel"));
            drop(broker);
        };
        tokio::join!(actor, exercise);
    }
}
