//! Native confirmation sheet broker for sensitive account operations (`DF-05`, ADR-0087 §5).

use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use sigo_account_client::{
    AccountError, ConfirmationDecision, ConfirmationPort, ConfirmationPrompt,
};
use sigo_types::BoxFuture;
use tokio::sync::{oneshot, watch};

use crate::state::ShellError;

/// Active native confirmation prompt currently awaiting a user decision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingConfirmation {
    pub id: u64,
    pub action_kind: String,
    pub title: String,
    pub message: String,
    pub target: String,
    pub confirm_label: String,
    pub cancel_label: String,
    pub destructive: bool,
}

/// Recorded confirmation prompt and outcome for `DF-05` automation assertions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmationRecord {
    pub id: u64,
    pub action_kind: String,
    pub title: String,
    pub message: String,
    pub target: String,
    pub confirm_label: String,
    pub cancel_label: String,
    pub destructive: bool,
    pub decision: Option<String>,
}

struct PendingWaiter {
    prompt: PendingConfirmation,
    reply_tx: oneshot::Sender<ConfirmationDecision>,
}

struct BrokerInner {
    next_id: u64,
    pending: Option<PendingWaiter>,
    records: Vec<ConfirmationRecord>,
    auto_answer: Option<ConfirmationDecision>,
}

/// Non-blocking confirmation broker shared between `AccountClient`, TSX dialog UI, and automation (`DF-05`).
#[derive(Clone)]
pub struct ConfirmationBroker {
    inner: Arc<Mutex<BrokerInner>>,
    pending_tx: watch::Sender<Option<PendingConfirmation>>,
}

impl Default for ConfirmationBroker {
    fn default() -> Self {
        Self::new()
    }
}

impl ConfirmationBroker {
    /// Creates an idle confirmation broker with no pre-programmed answer.
    pub fn new() -> Self {
        let (pending_tx, _) = watch::channel(None);
        Self {
            inner: Arc::new(Mutex::new(BrokerInner {
                next_id: 0,
                pending: None,
                records: Vec::new(),
                auto_answer: None,
            })),
            pending_tx,
        }
    }

    /// Returns the currently visible confirmation prompt, if any.
    pub fn pending(&self) -> Option<PendingConfirmation> {
        self.pending_tx.borrow().clone()
    }

    /// Subscribes to changes in the pending confirmation prompt.
    pub fn subscribe(&self) -> watch::Receiver<Option<PendingConfirmation>> {
        self.pending_tx.subscribe()
    }

    /// Returns all recorded confirmation prompts in invocation order (`DF-05`).
    pub fn records(&self) -> Vec<ConfirmationRecord> {
        self.inner
            .lock()
            .map(|guard| guard.records.clone())
            .unwrap_or_default()
    }

    /// Sets an automatic answer for subsequent confirmation prompts (`DF-05`).
    pub fn set_auto_answer(
        &self,
        decision: Option<ConfirmationDecision>,
    ) -> Result<(), ShellError> {
        let mut guard = self.inner.lock().map_err(|_| ShellError::StatePoisoned)?;
        guard.auto_answer = decision;
        Ok(())
    }

    /// Resolves the currently pending confirmation prompt with `decision`.
    pub fn resolve(
        &self,
        expected_id: Option<u64>,
        decision: ConfirmationDecision,
    ) -> Result<ConfirmationRecord, ShellError> {
        let (waiter, record) = {
            let mut guard = self.inner.lock().map_err(|_| ShellError::StatePoisoned)?;
            let Some(current) = guard.pending.as_ref() else {
                return Err(ShellError::InvalidIntent(
                    "no pending confirmation dialog".into(),
                ));
            };
            if let Some(id) = expected_id
                && current.prompt.id != id
            {
                return Err(ShellError::InvalidIntent(format!(
                    "confirmation dialog id mismatch: expected {id}, active {}",
                    current.prompt.id
                )));
            }
            let Some(waiter) = guard.pending.take() else {
                return Err(ShellError::InvalidIntent(
                    "no pending confirmation dialog".into(),
                ));
            };
            let decision_str = decision_label(decision).to_owned();
            let record = if let Some(entry) = guard
                .records
                .iter_mut()
                .rev()
                .find(|entry| entry.id == waiter.prompt.id)
            {
                entry.decision = Some(decision_str);
                entry.clone()
            } else {
                ConfirmationRecord {
                    id: waiter.prompt.id,
                    action_kind: waiter.prompt.action_kind.clone(),
                    title: waiter.prompt.title.clone(),
                    message: waiter.prompt.message.clone(),
                    target: waiter.prompt.target.clone(),
                    confirm_label: waiter.prompt.confirm_label.clone(),
                    cancel_label: waiter.prompt.cancel_label.clone(),
                    destructive: waiter.prompt.destructive,
                    decision: Some(decision_str),
                }
            };
            (waiter, record)
        };

        let _ = self.pending_tx.send_replace(None);
        let _ = waiter.reply_tx.send(decision);
        Ok(record)
    }

    /// Clears recorded confirmation history and resets any auto-answer (used by test reset).
    pub fn reset(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(waiter) = guard.pending.take() {
                let _ = waiter.reply_tx.send(ConfirmationDecision::Cancelled);
            }
            guard.records.clear();
            guard.auto_answer = None;
        }
        let _ = self.pending_tx.send_replace(None);
    }
}

// A dismissed operation can drop its confirmation future without leaving the broker busy.
struct PendingConfirmationGuard<'a> {
    broker: &'a ConfirmationBroker,
    id: u64,
}

impl Drop for PendingConfirmationGuard<'_> {
    fn drop(&mut self) {
        let _ = self
            .broker
            .resolve(Some(self.id), ConfirmationDecision::Cancelled);
    }
}

impl ConfirmationPort for ConfirmationBroker {
    fn confirm(
        &self,
        prompt: ConfirmationPrompt,
    ) -> BoxFuture<'_, Result<ConfirmationDecision, AccountError>> {
        Box::pin(async move {
            let (maybe_auto, maybe_rx, next_pending) = {
                let mut guard = self.inner.lock().map_err(|_| {
                    AccountError::InvalidRequest("confirmation broker poisoned".into())
                })?;
                guard.next_id = guard.next_id.saturating_add(1);
                let id = guard.next_id;

                if let Some(auto) = guard.auto_answer {
                    guard.records.push(ConfirmationRecord {
                        id,
                        action_kind: prompt.action_kind,
                        title: prompt.title,
                        message: prompt.message,
                        target: prompt.target,
                        confirm_label: prompt.confirm_label,
                        cancel_label: prompt.cancel_label,
                        destructive: prompt.destructive,
                        decision: Some(decision_label(auto).to_owned()),
                    });
                    (Some(auto), None, None)
                } else {
                    if let Some(previous) = guard.pending.take() {
                        let _ = previous.reply_tx.send(ConfirmationDecision::Cancelled);
                    }
                    let pending = PendingConfirmation {
                        id,
                        action_kind: prompt.action_kind.clone(),
                        title: prompt.title.clone(),
                        message: prompt.message.clone(),
                        target: prompt.target.clone(),
                        confirm_label: prompt.confirm_label.clone(),
                        cancel_label: prompt.cancel_label.clone(),
                        destructive: prompt.destructive,
                    };
                    guard.records.push(ConfirmationRecord {
                        id,
                        action_kind: prompt.action_kind,
                        title: prompt.title,
                        message: prompt.message,
                        target: prompt.target,
                        confirm_label: prompt.confirm_label,
                        cancel_label: prompt.cancel_label,
                        destructive: prompt.destructive,
                        decision: None,
                    });
                    let (reply_tx, reply_rx) = oneshot::channel();
                    guard.pending = Some(PendingWaiter {
                        prompt: pending.clone(),
                        reply_tx,
                    });
                    (None, Some(reply_rx), Some(pending))
                }
            };

            if let Some(decision) = maybe_auto {
                return Ok(decision);
            }

            let _pending = next_pending
                .as_ref()
                .map(|prompt| PendingConfirmationGuard {
                    broker: self,
                    id: prompt.id,
                });
            let _ = self.pending_tx.send_replace(next_pending);
            match maybe_rx {
                Some(rx) => match rx.await {
                    Ok(decision) => Ok(decision),
                    Err(_) => Ok(ConfirmationDecision::Cancelled),
                },
                None => Ok(ConfirmationDecision::Cancelled),
            }
        })
    }
}

fn decision_label(decision: ConfirmationDecision) -> &'static str {
    match decision {
        ConfirmationDecision::Confirmed => "confirm",
        ConfirmationDecision::Cancelled => "cancel",
    }
}
