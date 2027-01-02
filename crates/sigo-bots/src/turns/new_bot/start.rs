use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sigo_routines::{RoutineTrigger, bot_proposal_label};
use sigo_types::id::BotId;

use super::{StoreError, store};
use crate::turn_machine::TurnStatus;

pub(super) fn schema() -> Value {
    json!({
        "type":"object","additionalProperties":false,
        "properties":{
            "kind":{"type":"string","enum":["on_message","now","routine"]},
            "trigger":{"type":"object","description":"Required only for routine. Use a schedule with scheduleKind cron and a five-field UTC cron, or scheduleKind interval and intervalMs (300000 to 2592000000). For a condition use source with sourceKind repository, repoPath and metric (behind_count, dirty_files, branch_changed, ci_failed or open_prs), operator (gt, gte, lt, lte, increased or changed) and threshold except for changed."}
        },
        "required":["kind"]
    })
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum StartRequest {
    OnMessage {},
    Now {},
    Routine { trigger: Value },
}

impl Default for StartRequest {
    fn default() -> Self {
        Self::OnMessage {}
    }
}

impl StartRequest {
    pub(super) fn validate(self) -> Result<Start, sigo_types::tool_args::ToolArgumentError> {
        Ok(match self {
            Self::OnMessage {} => Start::OnMessage,
            Self::Now {} => Start::Now,
            Self::Routine { trigger } => {
                let trigger = RoutineTrigger::from_bot_proposal(&trigger)?;
                let label = bot_proposal_label(&trigger);
                Start::Routine { trigger, label }
            }
        })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Start {
    OnMessage,
    Now,
    Routine {
        trigger: RoutineTrigger,
        label: String,
    },
}

pub(super) enum Dispatch {
    Now(BotId),
    Routine,
}

impl Dispatch {
    pub(super) async fn after_commit(self, engine: &super::TurnEngine) {
        super::super::wait_at_barrier("proposal_start_committed").await;
        match self {
            Self::Now(bot) => engine.start_waiting(&bot).await,
            Self::Routine => {
                if let Some(routines) = &engine.ports.routines {
                    routines.refresh_next_wake().await;
                }
            }
        }
    }
}

impl Start {
    pub(super) fn dispatch(&self, bot: BotId) -> Option<Dispatch> {
        match self {
            Self::OnMessage => None,
            Self::Now => Some(Dispatch::Now(bot)),
            Self::Routine { .. } => Some(Dispatch::Routine),
        }
    }

    pub(super) fn opening(&self, summary: &str) -> String {
        let when = match self {
            Self::OnMessage => "when you message me",
            Self::Now => "now",
            Self::Routine {
                trigger: RoutineTrigger::Condition(_),
                label,
            } => return format!("{summary}\n\nI start when {label}."),
            Self::Routine { label, .. } => return format!("{summary}\n\nMy schedule is {label}."),
        };
        format!("{summary}\n\nI start {when}.")
    }
}

pub(super) fn queue_now(tx: &Connection, bot: &BotId, now: i64) -> Result<(), StoreError> {
    store::insert_quiet_turn_tx(
        tx,
        store::InsertQuietTurnInput {
            item: None,
            bot_id: bot.clone(),
            place: store::QuietPlace::Main,
            turn_id: store::new_turn_id()?,
            operation_id: format!("start:{bot}")
                .parse()
                .map_err(std::io::Error::other)?,
            kind: store::WAKE_TURN_KIND.to_owned(),
            prompt_text: "The owner created you to start now. Begin your job from SOUL.md."
                .to_owned(),
            attachments: crate::MessageAttachments::default(),
            tainted: false,
            reply: crate::turns::TurnReply::Always,
            only_when_idle: false,
            now_ms: now,
        },
        TurnStatus::Queued,
    )?;
    Ok(())
}
