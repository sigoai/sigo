//! Delivery revisions of a Task (ADR-0132), as in `contexts/tasks/src/contract/task-deliveries.ts`.

use serde::{Deserialize, Serialize};
use sigo_types::delivery::{DELIVER_TASK_MUTATION, Report};
use sigo_types::id::{AccountId, TaskId, WorkspaceMutationId};

use crate::mutations::OutboxEntry;

pub const TASK_DELIVERIES_COLLECTION: &str = "task_deliveries";

/// The newest Delivery revision, as every Task row has it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskDeliverySummary {
    pub revision: u32,
    pub state: TaskDeliveryState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskDeliveryState {
    /// Nobody has decided. It stays so while the Task is closed without a decision.
    Open,
    Accepted,
    ChangesRequested,
}

impl TaskDeliveryState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Accepted => "accepted",
            Self::ChangesRequested => "changes_requested",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        [Self::Open, Self::Accepted, Self::ChangesRequested]
            .into_iter()
            .find(|state| state.as_str() == raw)
    }
}

/// What a person decided. A Bot or an agent never does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TaskDeliveryDecision {
    #[serde(rename_all = "camelCase")]
    Accepted {
        account_id: AccountId,
        name: Option<String>,
        at: i64,
    },
    #[serde(rename_all = "camelCase")]
    ChangesRequested {
        account_id: AccountId,
        name: Option<String>,
        at: i64,
        feedback: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDelivery {
    /// The work that made it.
    pub id: WorkspaceMutationId,
    pub task_id: TaskId,
    pub revision: u32,
    pub environment_name: String,
    pub agent_name: String,
    pub delivered_by: AccountId,
    pub delivered_by_name: Option<String>,
    pub delivered_at: i64,
    #[serde(flatten)]
    pub report: Report,
    /// `None` while it waits, and for good when a newer revision came first.
    pub decision: Option<TaskDeliveryDecision>,
    /// It waits on this computer until the Service can be reached. Its number can still change.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub queued: bool,
}

/// The revisions of `task`, the newest first, with a report that the Service does not have yet.
pub(crate) fn optimistic_deliveries(
    mut rows: Vec<TaskDelivery>,
    overlay: &[OutboxEntry],
    task: &TaskId,
    account: &AccountId,
) -> Vec<TaskDelivery> {
    for entry in overlay {
        let payload = &entry.mutation.payload;
        if entry.mutation.mutation_type != DELIVER_TASK_MUTATION
            || payload.get("taskId").and_then(serde_json::Value::as_str) != Some(task.as_str())
        {
            continue;
        }
        let delivery = match &entry.result {
            Some(result) => result
                .get("delivery")
                .and_then(|it| TaskDelivery::deserialize(it).ok()),
            None => queued_delivery(&rows, entry, task, account),
        };
        if let Some(delivery) = delivery {
            rows.retain(|known| known.id != delivery.id);
            rows.push(delivery);
        }
    }
    rows.sort_by_key(|row| std::cmp::Reverse(row.revision));
    rows
}

fn queued_delivery(
    rows: &[TaskDelivery],
    entry: &OutboxEntry,
    task: &TaskId,
    account: &AccountId,
) -> Option<TaskDelivery> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Payload {
        work_id: WorkspaceMutationId,
        #[serde(flatten)]
        report: Report,
    }
    let Payload { work_id, report } = Payload::deserialize(&entry.mutation.payload).ok()?;
    if rows.iter().any(|known| known.id == work_id) {
        return None;
    }
    Some(TaskDelivery {
        id: work_id,
        task_id: task.clone(),
        revision: rows.iter().map(|row| row.revision).max().unwrap_or(0) + 1,
        environment_name: String::new(),
        agent_name: String::new(),
        delivered_by: account.clone(),
        delivered_by_name: None,
        delivered_at: entry.queued_at,
        report,
        decision: None,
        queued: true,
    })
}
