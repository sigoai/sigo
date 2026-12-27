//! Calls of a Bot to a connector: which connector, what needs an approval, and the record of each call.

use super::{
    ConnectorCall, ConnectorCallError, ConnectorOutcome, ConnectorToolInput, ConnectorToolResult,
    McpToolRoute, McpToolRouting, ModelToolCall, ParkTurnDecisionInput, StoreError, ToolCallFlow,
    ToolEffect, ToolExecutionResult, ToolRunError, TurnEngine, Value, canonical_json,
    compute_intent_hash, compute_tool_args_hash, tools, wait_at_barrier,
};
use crate::approval_text::ApprovalText;
use sigo_types::id::{BotId, ConnectionId, TurnId};

impl TurnEngine {
    /// Turns a declared connector tool name and its arguments into the action to run.
    pub(super) fn resolve_connector_call(
        &self,
        call: ModelToolCall,
        routing: &McpToolRouting,
    ) -> Result<ConnectorCall, ConnectorCallError> {
        let ModelToolCall {
            id: call_id,
            name,
            arguments,
        } = call;
        if self.ports.connectors.is_none() {
            return Err(ConnectorCallError::RuntimeUnavailable(name));
        }
        let route = routing
            .routes
            .get(&name)
            .ok_or_else(|| ConnectorCallError::NotDeclared(name.clone()))?;
        let non_empty = |key: &str| {
            arguments
                .get(key)
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
        };
        let nested_args = || arguments.get("args").filter(|v| v.is_object()).cloned();
        Ok(match route {
            McpToolRoute::FirstParty {
                connection_id,
                effect,
            } => ConnectorCall {
                call_id,
                connection_id: non_empty("connectionId")
                    .map(|id| {
                        id.parse()
                            .map_err(|_| ConnectorCallError::MissingArgument("connectionId"))
                    })
                    .transpose()?
                    .unwrap_or_else(|| connection_id.clone()),
                effect: *effect,
                args: nested_args().unwrap_or_else(|| {
                    let mut own = arguments.as_object().cloned().unwrap_or_default();
                    own.remove("connectionId");
                    Value::Object(own)
                }),
                tool_name: name,
            },
            McpToolRoute::RemoteMcpDirect {
                connection_id,
                remote_tool_name,
                effect,
            } => ConnectorCall {
                call_id,
                connection_id: connection_id.clone(),
                tool_name: remote_tool_name.clone(),
                effect: *effect,
                args: arguments,
            },
            McpToolRoute::RemoteMcpGeneric => ConnectorCall {
                call_id,
                connection_id: non_empty("connectionId")
                    .and_then(|id| id.parse().ok())
                    .ok_or(ConnectorCallError::MissingArgument("connectionId"))?,
                tool_name: non_empty("toolName")
                    .ok_or(ConnectorCallError::MissingArgument("toolName"))?,
                // The manifest entry is only looked up when the call runs; assume the strongest.
                effect: ToolEffect::ExternalSend,
                args: nested_args().unwrap_or_else(|| serde_json::json!({})),
            },
        })
    }

    /// Runs a connector action behind its write-ahead record, or parks the turn when the
    /// connector policy asks for approval. The policy is evaluated by the same request that runs
    /// the action, so the record has to be saved before asking.
    pub(super) async fn handle_connector_call(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        call: &ConnectorCall,
    ) -> Result<ToolCallFlow, ToolRunError> {
        let store = &self.core.turn_store;
        let not_run = |reason: StoreError| ToolRunError::NotRun {
            tool: call.tool_name.clone(),
            reason: reason.into(),
        };
        let tainted = store
            .load_bot_durable_state(bot_id)
            .await
            .map_err(not_run)?
            .is_none_or(|state| state.context_tainted());
        let args_json = canonical_json(&call.args);
        let args_hash = compute_tool_args_hash(bot_id, &call.tool_name, &call.args);

        store
            .record_tool_in_flight(
                bot_id,
                &call.call_id,
                turn_id,
                &call.tool_name,
                call.effect,
                &args_json,
                &args_hash,
                tainted,
                self.core.now_ms(),
            )
            .await
            .map_err(not_run)?;
        wait_at_barrier("before_tool_exec").await;

        let outcome = self
            .run_connector_action(
                bot_id,
                turn_id,
                &call.connection_id,
                &call.tool_name,
                &args_json,
                tainted,
                false,
            )
            .await;
        let executed = match outcome {
            ConnectorOutcome::Finished(executed) => executed,
            ConnectorOutcome::NeedsApproval(response) => {
                let text =
                    ApprovalText::for_call(&call.tool_name, Some(&call.connection_id), &call.args);
                let text = match text {
                    Ok(text) => text,
                    Err(too_long) => {
                        return self
                            .commit_refused_call(bot_id, turn_id, call, &too_long.to_string())
                            .await;
                    }
                };
                let signal_key = format!("gate:{turn_id}:{}", call.call_id);
                // The policy's own hash is the same for every request of one action. A card approves
                // a single call, so two turns asking for the same action need a card each.
                let intent_hash = compute_intent_hash(&serde_json::json!({
                    "gate": response.code,
                    "signalKey": signal_key,
                    "botId": bot_id,
                    "connectionId": call.connection_id,
                    "tool": call.tool_name,
                    "args": call.args,
                }));
                let mut card_payload = serde_json::json!({
                    "title": format!("Approve {}", call.tool_name),
                    "ruleId": response.code,
                    "ruleLabel": "Connector action requires human approval",
                    "detail": response.message,
                    "signalKey": signal_key,
                    "toolName": call.tool_name,
                    "connectionId": call.connection_id,
                });
                text.add_to(&mut card_payload);
                let parked = store
                    .park_turn_for_decision(ParkTurnDecisionInput {
                        bot_id: bot_id.to_owned(),
                        turn_id: turn_id.to_owned(),
                        call_id: call.call_id.clone(),
                        tool_name: call.tool_name.clone(),
                        effect: call.effect,
                        args_json,
                        intent_hash,
                        args_hash,
                        tainted_at_call: tainted,
                        signal_key,
                        card_payload,
                        expires_at: None,
                        now_ms: self.core.now_ms(),
                    })
                    .await
                    .map_err(not_run)?;
                let Some(parked) = parked else {
                    return Ok(ToolCallFlow::Continue);
                };
                self.emit_parked(bot_id, parked.card_item.as_ref(), &parked.card, &parked.bot)
                    .await;
                return Ok(ToolCallFlow::Parked);
            }
        };
        wait_at_barrier("after_tool_exec_before_commit").await;
        store
            .record_tool_committed(
                bot_id,
                &call.call_id,
                turn_id,
                &call.tool_name,
                &executed.result,
                executed.tainted_output,
                self.core.now_ms(),
            )
            .await
            .map_err(|reason| ToolRunError::ResultNotSaved {
                tool: call.tool_name.clone(),
                reason: reason.into(),
            })?;
        Ok(ToolCallFlow::Continue)
    }

    /// Closes the write-ahead record of a connector call that did not run, with the reason for the
    /// model.
    pub(super) async fn commit_refused_call(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        call: &ConnectorCall,
        reason: &str,
    ) -> Result<ToolCallFlow, ToolRunError> {
        self.core
            .turn_store
            .record_tool_committed(
                bot_id,
                &call.call_id,
                turn_id,
                &call.tool_name,
                &ToolExecutionResult {
                    text: reason.to_owned(),
                    is_error: true,
                    details: None,
                },
                false,
                self.core.now_ms(),
            )
            .await
            .map_err(|reason| ToolRunError::NotRun {
                tool: call.tool_name.clone(),
                reason: reason.into(),
            })?;
        Ok(ToolCallFlow::Continue)
    }

    /// Asks the connector runtime to run one action. The caller must have saved its write-ahead
    /// record; `approved` is true only for the exact call a user approved.
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub(super) async fn run_connector_action(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        connection_id: &ConnectionId,
        tool_name: &str,
        args_json: &str,
        tainted: bool,
        approved: bool,
    ) -> ConnectorOutcome {
        let finished = |text: String, is_error: bool, tainted_output: bool| {
            ConnectorOutcome::Finished(tools::ExecutedToolOutcome {
                result: ToolExecutionResult {
                    text,
                    is_error,
                    details: None,
                },
                memory_receipt: None,
                documents_updated: false,
                tainted_output,
            })
        };
        let Some(connectors) = self.ports.connectors.as_ref() else {
            return finished(
                format!("Connector runtime is unavailable for tool \"{tool_name}\"."),
                true,
                false,
            );
        };
        let result = connectors
            .execute_tool(ConnectorToolInput {
                bot_id: bot_id.clone(),
                connection_id: connection_id.clone(),
                tool_name: tool_name.to_owned(),
                args_json: args_json.to_owned(),
                tainted,
                guardrail_approved: approved,
            })
            .await;
        let (text, is_error, tainted_output) = match result {
            Err(error) => {
                let error = sigo_types::error::IntoDomainError::into_domain_error(error);
                return finished(
                    format!("Connector tool \"{tool_name}\" failed: {}", error.message),
                    true,
                    false,
                );
            }
            Ok(ConnectorToolResult::NeedsApproval(approval)) if !approved => {
                return ConnectorOutcome::NeedsApproval(approval);
            }
            Ok(ConnectorToolResult::NeedsApproval(approval)) => (
                format!("{}: {}", approval.code, approval.message),
                true,
                false,
            ),
            Ok(ConnectorToolResult::Success { text, tainted, .. }) => (text, false, tainted),
            Ok(ConnectorToolResult::Failure(failure)) => {
                let mut text = format!("{}: {}", failure.code, failure.message);
                if !failure.text.is_empty() {
                    // The connector already fenced this untrusted remote text.
                    text.push('\n');
                    text.push_str(&failure.text);
                }
                (text, true, failure.tainted)
            }
        };
        if tainted_output {
            let source = format!("connector:{connection_id}:{tool_name}");
            let _ = self
                .core
                .turn_store
                .mark_turn_tainted(turn_id, Some(&source), self.core.now_ms())
                .await;
        }
        finished(text, is_error, tainted_output)
    }
}
