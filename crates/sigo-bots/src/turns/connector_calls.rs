//! The tools a Bot has for all its connections: one finds tools, one calls a tool, and one asks for a
//! connection. Every model driver gets the same (ADR-0110). Also what a call needs approved, and the
//! record of each call.

use super::connection_waits::{REQUEST_CONNECTION, WaitingCall, request_connection_spec};
use super::{
    BrainToolSpec, ConnectorOutcome, ConnectorToolInput, ConnectorToolResult, ConversationKind,
    ModelToolCall, ParkTurnDecisionInput, StoreError, ToolCallFlow, ToolEffect,
    ToolExecutionResult, ToolRunError, ToolSearch, TurnEngine, Value, canonical_json,
    compute_intent_hash, compute_tool_args_hash, tools, wait_at_barrier,
};
use crate::approval_text::ApprovalText;
use crate::turn_machine::ConnectionWaitKind;
use sigo_connectors::{ConnectorFailureKind, WantedAccess};
use sigo_types::BoxFuture;
use sigo_types::id::{BotId, ConnectionId, ToolCallId, TurnId};

pub(super) const SEARCH_TOOLS: &str = "connectors_search_tools";
pub(super) const CALL_TOOL: &str = "connectors_call_tool";

/// The effect in the record of a connector call. The connector policy finds out what a tool does
/// when it runs, so the record holds the strongest: a crash never runs the call a second time.
const RECORDED_EFFECT: ToolEffect = ToolEffect::ExternalSend;

pub(super) fn connector_tool_specs() -> [BrainToolSpec; 3] {
    [
        request_connection_spec(),
        BrainToolSpec {
            name: SEARCH_TOOLS.to_owned(),
            description: "Find tools of the services this Bot is connected to, by what they do. Returns their names, what they take and what they may do. Search before you call a tool; a search that fits nothing says so.".to_owned(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200,
                        "description": "Two or three English words that name the action and its object, such as \"create issue\". Every word has to match."
                    },
                    "connectionId": {
                        "type": "string",
                        "maxLength": 128,
                        "description": "Search only this connection."
                    }
                },
                "required": ["query"]
            }),
        },
        BrainToolSpec {
            name: CALL_TOOL.to_owned(),
            description: format!(
                "Call a tool that {SEARCH_TOOLS} found. Some calls wait for the owner's approval."
            ),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "connectionId": { "type": "string", "minLength": 1, "maxLength": 128 },
                    "toolName": { "type": "string", "minLength": 1, "maxLength": 160 },
                    "args": {
                        "type": "object",
                        "description": "What the tool takes, as its inputSchema says."
                    }
                },
                "required": ["connectionId", "toolName"]
            }),
        },
    ]
}

/// One tool of a connection, as the model asked for it.
pub(super) struct ConnectorCall {
    pub(super) call_id: ToolCallId,
    pub(super) connection_id: ConnectionId,
    pub(super) tool_name: String,
    pub(super) args: Value,
}

/// Why a call names no tool that could run. The text goes back to the model.
#[derive(Debug, thiserror::Error)]
enum BadConnectorCall {
    #[error("{CALL_TOOL} needs {0}.")]
    Missing(&'static str),
    #[error("connectionId is not the id of a connection.")]
    ConnectionId(#[source] sigo_types::id::IdError),
    #[error("args must be a JSON object.")]
    Args,
}

impl ConnectorCall {
    /// As a model asks for it.
    pub(super) fn as_asked(&self) -> ModelToolCall {
        ModelToolCall {
            id: self.call_id.clone(),
            name: CALL_TOOL.to_owned(),
            arguments: serde_json::json!({
                "connectionId": self.connection_id,
                "toolName": self.tool_name,
            }),
        }
    }

    fn parse(call: &ModelToolCall) -> Result<Self, BadConnectorCall> {
        let text = |key: &'static str| {
            call.arguments
                .get(key)
                .and_then(Value::as_str)
                .filter(|text| !text.is_empty())
                .ok_or(BadConnectorCall::Missing(key))
        };
        let connection_id = text("connectionId")?
            .parse()
            .map_err(BadConnectorCall::ConnectionId)?;
        let args = match call.arguments.get("args") {
            None | Some(Value::Null) => serde_json::json!({}),
            Some(args) if args.is_object() => args.clone(),
            Some(_) => return Err(BadConnectorCall::Args),
        };
        Ok(Self {
            call_id: call.id.clone(),
            connection_id,
            tool_name: text("toolName")?.to_owned(),
            args,
        })
    }
}

impl TurnEngine {
    /// Runs one tool call of a model, whichever driver asked for it.
    pub(super) fn run_model_call<'a>(
        &'a self,
        bot_id: &'a BotId,
        turn_id: &'a TurnId,
        call: ModelToolCall,
    ) -> BoxFuture<'a, Result<ToolCallFlow, ToolRunError>> {
        Box::pin(async move {
            let shown = call.clone();
            let run = self.run_shown_call(bot_id, turn_id, call);
            self.show_step(bot_id, turn_id, &shown, run).await
        })
    }

    fn run_shown_call<'a>(
        &'a self,
        bot_id: &'a BotId,
        turn_id: &'a TurnId,
        call: ModelToolCall,
    ) -> BoxFuture<'a, Result<ToolCallFlow, ToolRunError>> {
        Box::pin(async move {
            let state = self
                .conversation_for_turn(bot_id, turn_id)
                .await
                .map_err(|reason| ToolRunError::NotRun {
                    tool: call.name.clone(),
                    reason,
                })?;
            let kind = state.conversation_kind;
            if !kind.owner_talks() || kind == crate::ConversationKind::TASK {
                let turn =
                    self.turn_progress(turn_id)
                        .await
                        .map_err(|reason| ToolRunError::NotRun {
                            tool: call.name.clone(),
                            reason: reason.into(),
                        })?;
                let reply = turn.reply;
                let wait = if kind.owner_talks() {
                    None
                } else {
                    super::reply::reason_to_wait(reply, &call.name)
                };
                let refusal = wait.or_else(|| {
                    let offered =
                        self.turn_tools(state.conversation_kind, reply, turn.kind == "routine");
                    (!offered.iter().any(|spec| spec.name == call.name))
                        .then_some("This tool is unavailable in this conversation.")
                });
                if let Some(refusal) = refusal {
                    return self
                        .answer_model_call(bot_id, turn_id, &call, refusal.to_owned(), true)
                        .await;
                }
            }
            if call.name == REQUEST_CONNECTION
                && let Some(connectors) = self.ports.connectors.as_ref()
            {
                return self
                    .request_connection(&**connectors, bot_id, turn_id, &call)
                    .await;
            }
            if call.name != CALL_TOOL {
                return Box::pin(self.handle_tool_call(bot_id, turn_id, call, state)).await;
            }
            match ConnectorCall::parse(&call) {
                Ok(call) => {
                    self.handle_connector_call(bot_id, turn_id, &call, state.context_tainted())
                        .await
                }
                Err(why) => {
                    self.answer_model_call(bot_id, turn_id, &call, why.to_string(), true)
                        .await
                }
            }
        })
    }

    /// Records a call that runs nothing, with what the model reads instead.
    pub(super) async fn answer_model_call(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        call: &ModelToolCall,
        text: String,
        is_error: bool,
    ) -> Result<ToolCallFlow, ToolRunError> {
        let store = &self.core.turn_store;
        let not_run = |reason: StoreError| ToolRunError::NotRun {
            tool: call.name.clone(),
            reason: reason.into(),
        };
        let now_ms = self.core.now_ms();
        let answer = ToolExecutionResult {
            text,
            is_error,
            details: None,
        };
        store
            .record_tool_in_flight(
                bot_id,
                &call.id,
                turn_id,
                &call.name,
                ToolEffect::Read,
                &canonical_json(&call.arguments),
                &compute_tool_args_hash(bot_id, &call.name, &call.arguments),
                false,
                now_ms,
            )
            .await
            .map_err(not_run)?;
        store
            .record_tool_committed(
                bot_id, &call.id, turn_id, &call.name, &answer, false, now_ms,
            )
            .await
            .map_err(not_run)?;
        Ok(ToolCallFlow::Continue)
    }

    /// Finds tools for the model. The descriptions come from the catalog's services and from servers
    /// that the owner reviewed, and stay inside their fence, so reading them does not taint the turn:
    /// otherwise no `own_write` could run without a question.
    pub(super) async fn search_connector_tools(
        &self,
        bot_id: &BotId,
        args: &Value,
        kind: crate::ConversationKind,
    ) -> tools::ExecutedToolOutcome {
        let finished = |text: String, is_error: bool| tools::ExecutedToolOutcome {
            result: ToolExecutionResult {
                text,
                is_error,
                details: None,
            },
            activity: Vec::new(),
            documents_updated: false,
            tainted_output: false,
        };
        let Some(connectors) = self.ports.connectors.as_ref() else {
            return finished("Connectors are unavailable.".to_owned(), true);
        };
        let text = |key: &str| args.get(key).and_then(Value::as_str);
        let Ok(connection_id) = text("connectionId")
            .filter(|id| !id.is_empty())
            .map(str::parse)
            .transpose()
        else {
            return finished(
                "connectionId is not the id of a connection.".to_owned(),
                true,
            );
        };
        let found = connectors
            .search_tools(ToolSearch {
                conversation: if kind.read_or_propose() {
                    ConversationKind::OutsideRead
                } else {
                    ConversationKind::Owner
                },
                bot_id: bot_id.clone(),
                query: text("query").unwrap_or_default().to_owned(),
                connection_id,
            })
            .await;
        match found {
            Ok(text) => finished(text, false),
            Err(error) => {
                let error = sigo_types::error::IntoDomainError::into_domain_error(error);
                finished(error.message, true)
            }
        }
    }

    /// Runs a connector action behind its write-ahead record, or parks the turn when the
    /// connector policy asks for approval. The policy is evaluated by the same request that runs
    /// the action, so the record has to be saved before asking.
    async fn handle_connector_call(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        call: &ConnectorCall,
        tainted: bool,
    ) -> Result<ToolCallFlow, ToolRunError> {
        let store = &self.core.turn_store;
        let not_run = |reason: StoreError| ToolRunError::NotRun {
            tool: call.tool_name.clone(),
            reason: reason.into(),
        };
        let args_json = canonical_json(&call.args);
        let args_hash = compute_tool_args_hash(bot_id, &call.tool_name, &call.args);

        store
            .record_tool_in_flight(
                bot_id,
                &call.call_id,
                turn_id,
                &call.tool_name,
                RECORDED_EFFECT,
                &args_json,
                &args_hash,
                tainted,
                self.core.now_ms(),
            )
            .await
            .map_err(not_run)?;
        self.run_recorded_connector_call(bot_id, turn_id, call, tainted, None)
            .await
    }

    /// Runs a connector call whose write-ahead record is saved, or parks the turn when the owner has to
    /// approve it or to connect the service first. `approved_rule` is the rule of the card with which
    /// the owner approved this exact call.
    pub(super) async fn run_recorded_connector_call(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        call: &ConnectorCall,
        tainted: bool,
        approved_rule: Option<&str>,
    ) -> Result<ToolCallFlow, ToolRunError> {
        let store = &self.core.turn_store;
        let not_run = |reason: StoreError| ToolRunError::NotRun {
            tool: call.tool_name.clone(),
            reason: reason.into(),
        };
        let args_json = canonical_json(&call.args);
        wait_at_barrier("before_tool_exec").await;

        let outcome = self
            .run_connector_action(
                bot_id,
                turn_id,
                &call.connection_id,
                &call.tool_name,
                &args_json,
                tainted,
                approved_rule,
            )
            .await;
        let executed = match outcome {
            ConnectorOutcome::Finished(executed) => executed,
            ConnectorOutcome::NeedsConnection(missing) => {
                let waiting = WaitingCall {
                    call_id: &call.call_id,
                    tool_name: &call.tool_name,
                    effect: RECORDED_EFFECT,
                    kind: ConnectionWaitKind::Call,
                    args: &call.args,
                };
                return self
                    .wait_for_connection(bot_id, turn_id, waiting, &missing, None)
                    .await;
            }
            ConnectorOutcome::NeedsApproval(response) => {
                let text = ApprovalText::for_call(
                    &call.tool_name,
                    Some(&response.connection_name),
                    &call.args,
                );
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
                        effect: RECORDED_EFFECT,
                        args_json,
                        intent_hash,
                        args_hash: compute_tool_args_hash(bot_id, &call.tool_name, &call.args),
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
    async fn commit_refused_call(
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
    /// record; `approved_rule` is set only for the exact call a user approved.
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    async fn run_connector_action(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        connection_id: &ConnectionId,
        tool_name: &str,
        args_json: &str,
        tainted: bool,
        approved_rule: Option<&str>,
    ) -> ConnectorOutcome {
        let finished = |text: String, is_error: bool, tainted_output: bool| {
            ConnectorOutcome::Finished(tools::ExecutedToolOutcome {
                result: ToolExecutionResult {
                    text,
                    is_error,
                    details: None,
                },
                activity: Vec::new(),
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
        let store = &self.core.turn_store;
        let kind = match store.get_turn(turn_id).await {
            Ok(Some(turn)) if &turn.bot_id == bot_id => {
                match store
                    .conversation_kind(&turn.bot_id, &turn.conversation_id)
                    .await
                {
                    Ok(Some(
                        crate::ConversationKind::Owner(_)
                        | crate::ConversationKind::Webhook { verified: true },
                    )) => ConversationKind::Owner,
                    Ok(Some(
                        crate::ConversationKind::Outside(crate::OutsideAccess::Read)
                        | crate::ConversationKind::Webhook { verified: false },
                    )) => ConversationKind::OutsideRead,
                    _ => return finished("No connection access.".to_owned(), true, false),
                }
            }
            _ => return finished("Conversation unavailable.".to_owned(), true, false),
        };
        let result = connectors
            .execute_tool(
                kind,
                ConnectorToolInput {
                    bot_id: bot_id.clone(),
                    connection_id: connection_id.clone(),
                    tool_name: tool_name.to_owned(),
                    args_json: args_json.to_owned(),
                    tainted,
                    guardrail_approved: approved_rule.is_some(),
                    approved_rule: approved_rule.map(str::to_owned),
                },
            )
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
            // Also after an approval, when the tool does more by now than the card said.
            Ok(ConnectorToolResult::NeedsApproval(_)) if kind == ConversationKind::OutsideRead => {
                return finished(
                    "Only granted reads are available in this conversation.".to_owned(),
                    true,
                    false,
                );
            }
            Ok(ConnectorToolResult::NeedsApproval(approval)) => {
                return ConnectorOutcome::NeedsApproval(approval);
            }
            Ok(ConnectorToolResult::Success { text, tainted, .. }) => (text, false, tainted),
            Ok(ConnectorToolResult::Failure(failure)) => {
                // Nothing of the service was read, so a wait does not taint the turn.
                if kind == ConversationKind::Owner
                    && matches!(
                        failure.kind,
                        ConnectorFailureKind::SignInEnded | ConnectorFailureKind::TurnedOff
                    )
                    && let Ok(Some(missing)) = connectors
                        .missing_access(bot_id, &WantedAccess::Connection(connection_id.clone()))
                        .await
                {
                    return ConnectorOutcome::NeedsConnection(missing);
                }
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
