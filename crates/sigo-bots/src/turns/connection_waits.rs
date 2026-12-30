//! Asking the owner once for a connection that a turn needs, and going on when it works (ADR-0110).
//!
//! The owner answers the card only with `Not now`. Everything else they do in Connectors, from the card
//! or from anywhere, and [`TurnEngine::settle_connection_waits`] finds out what it means for the turns
//! that wait. It runs after each change of a connection and at the start of the Runtime.

use std::sync::Arc;

use serde_json::Value;
use sigo_connectors::{AccessStanding, AccessStep, MissingAccess, WantedAccess};
use sigo_types::BoxFuture;
use sigo_types::id::{BotId, ConnectorId, DecisionCardId, ToolCallId, TurnId};
use sigo_types::sync::MutexExt;

use super::connector_calls::SEARCH_TOOLS;
use super::decisions::CardAnswer;
use super::store::ConnectionWaitStarted;
use super::{
    BotSummary, BrainToolSpec, DecisionCardView, ModelToolCall, StoreError, ToolCallFlow,
    ToolEffect, ToolRunError, TurnCommandError, TurnEngine, bot_summary_to_json,
    compute_intent_hash,
};
use crate::config::ConnectorsPort;
use crate::turn_machine::{
    CONNECTOR_CARD_KIND, ConnectionWait, ConnectionWaitEnd, ConnectionWaitKind, TurnError,
};

pub(super) const REQUEST_CONNECTION: &str = "connectors_request_connection";

const MAX_WHY_CHARS: usize = 200;

pub(super) fn request_connection_spec() -> BrainToolSpec {
    let services: Vec<&str> = sigo_connectors::catalog_ids().collect();
    BrainToolSpec {
        name: REQUEST_CONNECTION.to_owned(),
        description: "Ask the owner for a service that this Bot has no connection to. They get a card in the conversation, and your turn goes on when the service works or they say no. Ask only when what you were told to do needs it.".to_owned(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "connectorId": { "type": "string", "enum": services },
                "why": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": MAX_WHY_CHARS,
                    "description": "What for, for the owner, as the end of the sentence \"I need it ...\", such as \"to read the page you linked\"."
                }
            },
            "required": ["connectorId", "why"]
        }),
    }
}

/// A call that has to wait for the owner.
pub(super) struct WaitingCall<'a> {
    pub(super) call_id: &'a ToolCallId,
    pub(super) tool_name: &'a str,
    pub(super) effect: ToolEffect,
    pub(super) kind: ConnectionWaitKind,
    pub(super) args: &'a Value,
}

/// The words of the Bot on one line, without the period that the card adds.
fn reason_in_words(why: &str) -> Option<String> {
    let line = why.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = line.chars().take(MAX_WHY_CHARS).collect();
    let words = cut.trim_end_matches(['.', ' ']);
    (!words.is_empty()).then(|| words.to_owned())
}

pub(super) fn card_payload(
    missing: &MissingAccess,
    bot_name: &str,
    why: Option<&str>,
) -> Result<Value, serde_json::Error> {
    let service = &missing.service;
    let title = match missing.step {
        AccessStep::Reconnect => format!("{service} needs you to sign in again"),
        AccessStep::Connect => format!("Connect {service} for {bot_name}?"),
        AccessStep::TurnOn => format!("Turn on {service} for {bot_name}?"),
    };
    let mut payload = serde_json::to_value(missing)?;
    if let Some(fields) = payload.as_object_mut() {
        fields.insert("title".to_owned(), title.into());
        if let Some(why) = why.and_then(reason_in_words) {
            fields.insert("why".to_owned(), why.into());
        }
    }
    Ok(payload)
}

impl TurnEngine {
    /// The model asks for a service.
    pub(super) async fn request_connection(
        &self,
        connectors: &dyn ConnectorsPort,
        bot_id: &BotId,
        turn_id: &TurnId,
        call: &ModelToolCall,
    ) -> Result<ToolCallFlow, ToolRunError> {
        let text = |key: &str| call.arguments.get(key).and_then(Value::as_str);
        let wanted = text("connectorId").unwrap_or_default();
        let service = sigo_connectors::catalog_ids()
            .find(|id| *id == wanted)
            .map(ConnectorId::from_static);
        let Some(service) = service else {
            let known: Vec<&str> = sigo_connectors::catalog_ids().collect();
            let answer = format!(
                "connectorId has to be one of: {}. For another service the owner can add its MCP server by address in Connectors.",
                known.join(", ")
            );
            return self
                .answer_model_call(bot_id, turn_id, call, answer, true)
                .await;
        };
        let missing = connectors
            .missing_access(bot_id, &WantedAccess::Service(service))
            .await;
        let (answer, is_error) = match missing {
            Ok(Some(missing)) => {
                let waiting = WaitingCall {
                    call_id: &call.id,
                    tool_name: &call.name,
                    effect: ToolEffect::Read,
                    kind: ConnectionWaitKind::Request,
                    args: &call.arguments,
                };
                return self
                    .wait_for_connection(bot_id, turn_id, waiting, &missing, text("why"))
                    .await;
            }
            Ok(None) => (
                format!("This Bot may use {wanted} already. Find its tools with {SEARCH_TOOLS}."),
                false,
            ),
            Err(error) => {
                let error = sigo_types::error::IntoDomainError::into_domain_error(error);
                (error.message, true)
            }
        };
        self.answer_model_call(bot_id, turn_id, call, answer, is_error)
            .await
    }

    /// Parks the turn until the owner did what is missing. One card stands for all calls that need the
    /// same connection.
    pub(super) async fn wait_for_connection(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        call: WaitingCall<'_>,
        missing: &MissingAccess,
        why: Option<&str>,
    ) -> Result<ToolCallFlow, ToolRunError> {
        let not_run = |reason: StoreError| ToolRunError::NotRun {
            tool: call.tool_name.to_owned(),
            reason: reason.into(),
        };
        if let Some(turn) = self
            .core
            .turn_store
            .get_turn(turn_id)
            .await
            .map_err(not_run)?
            && turn.kind == "routine"
        {
            let error = ToolRunError::RoutineConnection {
                service: missing.service.clone(),
                started_at: turn.started_at,
            };
            if call.kind == ConnectionWaitKind::Call {
                self.core
                    .turn_store
                    .record_tool_committed(
                        bot_id,
                        call.call_id,
                        turn_id,
                        call.tool_name,
                        &super::ToolExecutionResult {
                            text: error.to_string(),
                            is_error: true,
                            details: None,
                        },
                        false,
                        self.core.now_ms(),
                    )
                    .await
                    .map_err(not_run)?;
            }
            return Err(error);
        }
        let bot = self.core.bot_store.get_bot(bot_id).await.map_err(not_run)?;
        let Some(bot) = bot else {
            return Ok(ToolCallFlow::Continue);
        };
        let card_payload = card_payload(missing, &bot.name, why)
            .map_err(|error| not_run(StoreError::Io(std::io::Error::other(error))))?;
        let connection = missing.connection_id.as_ref().map_or_else(
            || missing.connector_id.as_str(),
            |connection| connection.as_str(),
        );
        let wait = ConnectionWait {
            turn_id: turn_id.clone(),
            call_id: call.call_id.clone(),
            tool_name: call.tool_name.to_owned(),
            effect: call.effect,
            args: call.args.clone(),
            kind: call.kind,
            intent_hash: compute_intent_hash(&serde_json::json!({
                "kind": CONNECTOR_CARD_KIND,
                "botId": bot_id,
                "connection": connection,
            })),
            card_payload,
        };
        let started = self
            .core
            .turn_store
            .wait_for_connection(bot_id, wait, self.core.now_ms())
            .await
            .map_err(not_run)?;
        // The user stopped the turn or deleted the Bot meanwhile.
        let Some(Ok(started)) = started else {
            return Ok(ToolCallFlow::Continue);
        };
        let ConnectionWaitStarted::Parked(parked) = started else {
            return Ok(ToolCallFlow::Continue);
        };
        self.emit_parked(bot_id, parked.card_item.as_ref(), &parked.card, &parked.bot)
            .await;
        // The owner may have connected it after the call failed and before the card was there.
        let engine = self.clone();
        let _ = self
            .supervisor
            .spawn_task(Box::pin(
                async move { engine.settle_connection_waits().await },
            ))
            .await;
        Ok(ToolCallFlow::Parked)
    }

    /// Ends every wait for a connection whose question is settled by now, and starts the turns again
    /// that an earlier Runtime left waiting for their turn.
    pub async fn settle_connection_waits(&self) {
        let _lease = self.core.activity.acquire_lease();
        if let Some(connectors) = &self.ports.connectors {
            self.settle_connector_cards(&**connectors).await;
        }
        match self.core.turn_store.bots_that_can_go_on().await {
            Ok(bots) => {
                for bot in bots {
                    self.go_on_later(&bot).await;
                }
            }
            Err(error) => tracing::error!(%error, "Turns that can go on cannot be read"),
        }
    }

    async fn settle_connector_cards(&self, connectors: &dyn ConnectorsPort) {
        let cards = match self.core.turn_store.open_connector_cards().await {
            Ok(cards) => cards,
            Err(error) => {
                tracing::error!(%error, "Waits for a connection cannot be read");
                return;
            }
        };
        for card in cards {
            let missing: MissingAccess = match serde_json::from_value(card.payload.clone()) {
                Ok(missing) => missing,
                Err(error) => {
                    tracing::error!(card = %card.id, %error, "A connector card cannot be read");
                    continue;
                }
            };
            let end = match connectors.access_standing(&card.bot_id, &missing).await {
                Ok(AccessStanding::StillMissing) => continue,
                Ok(AccessStanding::Granted) => ConnectionWaitEnd::Granted,
                Ok(AccessStanding::Withdrawn(reason)) => ConnectionWaitEnd::Withdrawn { reason },
                Err(error) => {
                    tracing::error!(card = %card.id, %error, "A connection cannot be read");
                    continue;
                }
            };
            let ended = self
                .end_connection_wait(&card.bot_id, &card.id, card.version, end)
                .await;
            if let Err(error) = ended {
                tracing::error!(card = %card.id, %error, "A wait for a connection did not end");
            }
        }
    }

    /// The owner answered a card about a connection.
    pub(super) async fn answer_connector_card(
        &self,
        card: DecisionCardView,
        expected_version: u32,
        answer: &Value,
        answered_by: String,
    ) -> Result<CardAnswer, TurnCommandError> {
        if answer.get("decision").and_then(Value::as_str) != Some("not_now") {
            return Ok(CardAnswer::Rejected {
                reason: "invalid_answer",
                detail: Some("A connector card is answered with 'not_now'.".to_owned()),
                card: Some(card),
            });
        }
        let end = ConnectionWaitEnd::NotNow { answered_by };
        let ended = self
            .end_connection_wait(&card.bot_id, &card.id, expected_version, end)
            .await?;
        Ok(match ended {
            Some(Ok((card, bot))) => CardAnswer::Answered {
                bot: Box::new(bot),
                card,
                turn: None,
            },
            Some(Err(error)) => CardAnswer::Rejected {
                reason: if matches!(error, TurnError::StaleDecisionVersion { .. }) {
                    "conflict"
                } else {
                    "already_settled"
                },
                detail: None,
                card: self.core.turn_store.get_decision_card(&card.id).await?,
            },
            None => CardAnswer::Rejected {
                reason: "not_found",
                detail: None,
                card: None,
            },
        })
    }

    /// Settles the card, and starts the turns that waited for it again.
    async fn end_connection_wait(
        &self,
        bot_id: &BotId,
        card_id: &DecisionCardId,
        expected_version: u32,
        end: ConnectionWaitEnd,
    ) -> Result<Option<Result<(DecisionCardView, BotSummary), TurnError>>, StoreError> {
        let ended = self
            .core
            .turn_store
            .end_connection_wait(bot_id, card_id, expected_version, end, self.core.now_ms())
            .await?;
        let ended = match ended {
            Some(Ok(ended)) => ended,
            Some(Err(error)) => return Ok(Some(Err(error))),
            None => return Ok(None),
        };
        self.emit_card_updated(&ended.card, &ended.bot);
        if let Some((card, bot)) = &ended.proposal {
            self.emit_card_updated(card, bot);
        }
        self.emit_bots_updated().await;

        self.go_on_later(bot_id).await;
        Ok(Some(Ok((ended.card, ended.bot))))
    }

    /// A settled decision may have lost admission to a turn the supervisor had yet to see.
    pub(super) async fn release_slot(
        &self,
        bot: &BotId,
        _conversation: &sigo_types::id::ConversationId,
    ) {
        self.start_waiting(bot).await;
        self.go_on_later(bot).await;
    }

    /// Starts the turns of the Bot again whose decision is settled.
    pub(crate) async fn go_on_later(&self, bot_id: &BotId) {
        let going_on = self.go_on(bot_id.clone());
        let _ = self.supervisor.spawn_task(going_on).await;
    }

    /// One turn after the other, whichever cards they waited on. Each stays parked until it is its turn,
    /// so a restart or `Stop` finds it as it was. The type is written out, because a turn that goes on
    /// can come to wait again.
    fn go_on(&self, bot_id: BotId) -> BoxFuture<'static, ()> {
        let engine = self.clone();
        let order = {
            let mut orders = self.going_on.lock_unpoisoned();
            Arc::clone(orders.entry(bot_id.clone()).or_default())
        };
        Box::pin(async move {
            let _in_order = order.lock().await;
            let _lease = engine.core.activity.acquire_lease();
            loop {
                // Sigo ends. The next Runtime lets the others go on.
                if engine.active_turns_token.is_cancelled() {
                    break;
                }
                let store = &engine.core.turn_store;
                match store.next_turn_goes_on(&bot_id, engine.core.now_ms()).await {
                    Ok(Some((turn, call))) => {
                        if matches!(
                            store
                                .conversation_kind(&turn.bot_id, &turn.conversation_id)
                                .await,
                            Ok(Some(crate::ConversationKind::MAIN))
                        ) {
                            engine.supervisor.wait_for_active_run(&bot_id).await;
                        }
                        engine.resume_parked_turn_async(turn, call).await;
                    }
                    Ok(None) => break,
                    Err(error) => {
                        tracing::error!(%bot_id, %error, "A turn could not go on");
                        break;
                    }
                }
            }
        })
    }

    pub(super) fn emit_card_updated(&self, card: &DecisionCardView, bot: &BotSummary) {
        let rev = self.next_revision();
        self.emit_event(
            "decision_card_updated",
            rev,
            Some(&card.bot_id),
            &serde_json::json!({
                "kind": "decision_card_updated",
                "revision": rev,
                "botId": card.bot_id,
                "card": card,
                "bot": bot_summary_to_json(bot),
            }),
        );
    }
}
