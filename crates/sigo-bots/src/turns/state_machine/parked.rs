use super::super::connector_calls::ConnectorCall;
use super::super::{
    ModelToolCall, StoreError, ToolCallFlow, ToolIdempotencyRecord, ToolRunError, TurnContextError,
    TurnEngine, TurnRecord, UnixMs, Value, io,
};
use crate::turn_machine::{TurnEffect, TurnEvent, TurnStatus, step as machine_step};
use sigo_types::id::{BotId, ConversationItemId, TurnId};

impl TurnEngine {
    /// Goes on with a turn that a card had parked. `waiting` is the call that may run now; `None` when
    /// it has its result already.
    pub(in crate::turns) async fn resume_parked_turn_async(
        &self,
        turn: TurnRecord,
        waiting: Option<ToolIdempotencyRecord>,
    ) {
        let _lease = self.core.activity.acquire_lease();
        let bot_id = turn.bot_id.clone();
        let turn_id = turn.id.clone();

        // The card is answerable as soon as it opens, while the CLI that asked is still finishing.
        self.supervisor.wait_for_run_end(&bot_id, &turn_id).await;
        if self
            .core
            .turn_store
            .get_turn(&turn_id)
            .await
            .is_ok_and(|turn| turn.is_none_or(|turn| turn.status != TurnStatus::Running.as_str()))
        {
            // The user stopped the turn or deleted the Bot in the meantime.
            self.release_slot(&bot_id, &turn.conversation_id).await;
            return;
        }

        let retry_item_id = self
            .core
            .turn_store
            .find_user_item_for_turn(&turn.conversation_id, &turn_id)
            .await
            .ok()
            .flatten()
            .map(|i| i.id);

        self.execute_turn_async(turn, retry_item_id, waiting).await;
    }

    /// Runs the call that a card held back. `false` when the turn is over or waits again.
    pub(super) async fn has_run_waiting_call(
        &self,
        turn: &TurnRecord,
        call: &ToolIdempotencyRecord,
        retry_item_id: Option<&ConversationItemId>,
    ) -> bool {
        let (bot, id) = (&turn.bot_id, &turn.id);
        match Box::pin(self.run_waiting_call(bot, id, call)).await {
            Ok(ToolCallFlow::Continue) => true,
            // It needs the owner once more, for example to approve what was only connected.
            Ok(ToolCallFlow::Parked) => {
                self.park_on_decision(bot, id).await;
                false
            }
            Err(err) => {
                self.finish_tool_run_error(bot, id, turn.started_at, retry_item_id, &err)
                    .await;
                false
            }
        }
    }

    /// Runs the one tool call that waited for a card: the owner approved it, or connected its service.
    async fn run_waiting_call(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        call: &ToolIdempotencyRecord,
    ) -> Result<ToolCallFlow, ToolRunError> {
        let not_run = |reason: TurnContextError| ToolRunError::NotRun {
            tool: call.tool_name.clone(),
            reason,
        };
        let args: Value = serde_json::from_str(&call.args_json)
            .map_err(|err| not_run(StoreError::Io(io::Error::other(err)).into()))?;
        let snapshot = self
            .conversation_for_turn(bot_id, turn_id)
            .await
            .map_err(not_run)?;
        if !snapshot.conversation_kind.owner_talks() {
            return Err(not_run(
                io::Error::other("Outside turns cannot resume an approved call").into(),
            ));
        }
        let approved_rule = snapshot
            .approved_rule(turn_id, &call.pi_tool_call_id)
            .map(str::to_owned);
        // A connector action runs on the Connection its card showed. Remote MCP servers choose
        // their own tool names, so the card, not the name, tells a connector action from a
        // built-in tool.
        let connection_id = call
            .card_id
            .as_ref()
            .and_then(|card_id| snapshot.card(card_id))
            .and_then(|card| card.payload.get("connectionId"))
            .and_then(Value::as_str)
            .and_then(|id| id.parse().ok());
        let (next, effects) = machine_step(
            snapshot,
            TurnEvent::ToolCall {
                turn_id: turn_id.to_owned(),
                call_id: call.pi_tool_call_id.clone(),
                tool_name: call.tool_name.clone(),
                effect: call.effect_class,
                args: args.clone(),
                approved_for_call: approved_rule.is_some(),
                expires_at: None,
            },
            UnixMs(self.core.now_ms()),
        )
        .map_err(|err| not_run(err.into()))?;
        let Some(connection_id) = connection_id else {
            let shown = ModelToolCall {
                id: call.pi_tool_call_id.clone(),
                name: call.tool_name.clone(),
                arguments: args,
            };
            let run = Box::pin(self.run_recorded_tool(next, &effects));
            self.show_step(bot_id, turn_id, &shown, run).await?;
            return Ok(ToolCallFlow::Continue);
        };
        let mut execution = None;
        for effect in &effects {
            self.core
                .turn_store
                .apply_turn_effect(effect)
                .await
                .map_err(|err| not_run(err.into()))?;
            if let TurnEffect::ExecuteTool { tainted, .. } = effect {
                execution = Some(*tainted);
            }
        }
        // A call that has its result, or an unknown one, does not run again.
        let Some(tainted) = execution else {
            return Ok(ToolCallFlow::Continue);
        };
        let call = ConnectorCall {
            call_id: call.pi_tool_call_id.clone(),
            connection_id,
            tool_name: call.tool_name.clone(),
            args,
        };
        let rule = approved_rule.as_deref();
        let run = Box::pin(self.run_recorded_connector_call(bot_id, turn_id, &call, tainted, rule));
        self.show_step(bot_id, turn_id, &call.as_asked(), run).await
    }
}
