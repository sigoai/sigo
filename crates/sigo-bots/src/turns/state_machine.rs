use super::{
    Arc, AsyncMutex, BotSummary, BrainMessage, CliCursorRecord, CliCursorResolution,
    CompactionMirrorRecord, ConnectorOutcome, DecisionCardView, FinishedCliSession,
    InsertQuietTurnInput, JUDGE_TURN_KIND, MAX_TOOL_STEPS_PER_TURN, McpToolExecutor, ModelToolCall,
    ProviderFailure, ProviderInvokeRequest, ProviderStepOutcome, ProviderStreamEvent,
    QuietTurnOutcome, RETRY_OPERATION_PREFIX, ResolvedBrainTarget, ResumedParkedTurn, StoreError,
    ToolCallFlow, ToolEffect, ToolExecutionResult, ToolIdempotencyRecord, ToolRunError,
    TurnContextError, TurnEngine, TurnMcpToolExecutor, TurnRecord, UnixMs, Value, WAKE_TURN_KIND,
    WakeTurn, canonical_json, compaction_trigger_tokens, compute_cli_cursor_prefix_hash,
    compute_tool_args_hash, estimate_tokens, invoke_brain_provider, io, is_session_resume_failure,
    mpsc, short_hex_12, tool_effect_for_name, tools, wait_at_barrier,
};
use crate::turn_machine::{
    ToolCallStatus, ToolExecutionResultState, TurnEffect, TurnEvent, TurnSnapshot, TurnStatus,
    step as machine_step,
};
use sigo_types::id::{
    BotId, CliSessionId, ConnectionId, ConversationItemId, OperationId, ToolCallId, TurnId,
};

/// A turn that no message of the owner starts.
struct QuietTurn {
    kind: &'static str,
    operation_id: OperationId,
    prompt: String,
    tainted: bool,
    only_when_idle: bool,
}

fn new_turn_id() -> Result<TurnId, StoreError> {
    let id = format!("turn_{}", short_hex_12()).parse();
    Ok(id.map_err(io::Error::other)?)
}

impl TurnEngine {
    async fn durable_state_for_bot(
        &self,
        bot_id: &BotId,
    ) -> Result<TurnSnapshot, TurnContextError> {
        self.core
            .turn_store
            .load_bot_durable_state(bot_id)
            .await?
            .ok_or_else(|| {
                TurnContextError::Store(StoreError::Io(io::Error::other(
                    "Bot durable state missing",
                )))
            })
    }

    pub(super) async fn run_compaction_checkpoint(
        &self,
        bot_id: &BotId,
        active_turn_id: Option<&TurnId>,
        instructions: Option<&str>,
    ) -> Result<CompactionMirrorRecord, TurnContextError> {
        let now_ms = self.core.now_ms();
        let mut snapshot = self.durable_state_for_bot(bot_id).await?;
        if let Some(tid) = active_turn_id {
            let (next, effects) = machine_step(
                snapshot,
                TurnEvent::CompactionRequired {
                    turn_id: tid.to_owned(),
                },
                UnixMs(now_ms),
            )?;
            for effect in &effects {
                self.core.turn_store.apply_turn_effect(effect).await?;
            }
            snapshot = next;
        }
        let (next, effects) = machine_step(
            snapshot,
            TurnEvent::CompactionCommit {
                turn_id: active_turn_id.map(ToOwned::to_owned),
                instructions: instructions.map(ToOwned::to_owned),
                candidates: Vec::new(),
            },
            UnixMs(self.core.now_ms()),
        )?;

        // Deterministic SIGKILL crash-injection boundary #4: during compaction before commit!
        wait_at_barrier("during_compaction").await;

        let mut committed = None;
        for effect in &effects {
            if let TurnEffect::CommitCompactionCheckpoint { record, .. } = effect {
                committed = Some(record.clone());
            }
            self.core.turn_store.apply_turn_effect(effect).await?;
        }
        let _ = next;
        let record = committed.ok_or_else(|| {
            TurnContextError::Store(StoreError::Io(io::Error::other(
                "compaction machine produced no checkpoint effect",
            )))
        })?;
        Ok(CompactionMirrorRecord {
            bot_id: record.bot_id,
            compaction_epoch: record.compaction_epoch,
            summary: record.summary,
            constraints: record.constraints,
            compacted_through_seq: record.compacted_through_seq,
            tainted: record.tainted,
            updated_at: record.updated_at,
        })
    }

    /// Runs the turn of an error card again, when the card offers it.
    pub(super) async fn start_retry_turn_from_card(
        &self,
        bot: &BotSummary,
        card: &DecisionCardView,
    ) {
        if bot.status != "active" {
            return;
        }
        let field = |name: &str| card.payload.get(name).and_then(Value::as_str);
        let item_id = field("retryItemId").and_then(|id| id.parse().ok());
        let turn_id = field("retryTurnId").and_then(|id| id.parse().ok());
        match self.insert_retry_turn(card, item_id, turn_id).await {
            Ok(Some((turn, item_id))) => self.spawn_turn(turn, item_id).await,
            Ok(None) => {}
            Err(error) => {
                tracing::error!(card = %card.id, %error, "A turn could not be retried");
            }
        }
    }

    /// Inserts the turn that repeats the turn `turn_id`, or the message `item_id` of the owner.
    async fn insert_retry_turn(
        &self,
        card: &DecisionCardView,
        item_id: Option<ConversationItemId>,
        turn_id: Option<TurnId>,
    ) -> Result<Option<(TurnRecord, Option<ConversationItemId>)>, StoreError> {
        let store = &self.core.turn_store;
        let (kind, prompt_text, original, item_id) = if let Some(turn_id) = turn_id {
            let turn = store.get_turn(&turn_id).await?;
            let Some(turn) = turn.filter(|turn| turn.bot_id == card.bot_id) else {
                return Ok(None);
            };
            let prompt = turn.prompt_text.clone().unwrap_or_default();
            (turn.kind.clone(), prompt, Some(turn), None)
        } else {
            let Some(item_id) = item_id else {
                return Ok(None);
            };
            let Some(item) = store.find_item_by_id(&card.bot_id, &item_id).await? else {
                return Ok(None);
            };
            let turn = match &item.turn_id {
                Some(turn_id) => store.get_turn(turn_id).await?,
                None => None,
            };
            ("user".to_owned(), item.text, turn, Some(item.id))
        };
        let input = InsertQuietTurnInput {
            bot_id: card.bot_id.clone(),
            turn_id: new_turn_id()?,
            operation_id: format!("{RETRY_OPERATION_PREFIX}{}", card.id)
                .parse()
                .map_err(io::Error::other)?,
            kind,
            prompt_text,
            // What is sent again keeps its taint even after a clean context start.
            tainted: original.is_none_or(|original| original.tainted),
            only_when_idle: false,
            now_ms: self.core.now_ms(),
        };
        Ok(match store.insert_quiet_turn(input).await? {
            QuietTurnOutcome::Inserted(turn) => Some((*turn, item_id)),
            _ => None,
        })
    }

    async fn spawn_turn(&self, turn: TurnRecord, retry_item_id: Option<ConversationItemId>) {
        let engine = self.clone();
        let _ = self
            .supervisor
            .spawn_task(Box::pin(async move {
                Box::pin(engine.execute_turn_async(turn, retry_item_id, None)).await;
            }))
            .await;
    }

    /// Whether a wake-up of the Bot can start a turn now. A paused Bot keeps its wake-ups.
    pub(crate) async fn is_bot_active(&self, bot_id: &BotId) -> bool {
        let bot = self.core.bot_store.get_bot(bot_id).await;
        bot.is_ok_and(|bot| bot.is_some_and(|bot| bot.status == "active"))
    }

    /// Whether `bot` can judge what an agent asks: it is not paused and its own model is `Ready`.
    pub(crate) async fn can_judge(&self, bot: &BotId) -> bool {
        if !self.is_bot_active(bot).await {
            return false;
        }
        match &self.ports.model_access {
            Some(models) => models.model_readiness(bot).await.state == "ready",
            None => true,
        }
    }

    /// Starts a turn that no message of the owner started, once for `operation_id`. `prompt` holds
    /// what agents said, so the turn is tainted. The conversation shows only what the Bot replies.
    pub(crate) async fn start_wake_turn(
        &self,
        bot_id: &BotId,
        operation_id: &OperationId,
        prompt: String,
    ) -> Result<WakeTurn, TurnContextError> {
        self.start_when_idle(WAKE_TURN_KIND, bot_id, operation_id, prompt)
            .await
    }

    /// Like [`Self::start_wake_turn`] for a Request that the Bot judges. No card says that it failed,
    /// so the caller has to pass the Request on.
    pub(crate) async fn start_judging_turn(
        &self,
        bot_id: &BotId,
        operation_id: &OperationId,
        prompt: String,
    ) -> Result<WakeTurn, TurnContextError> {
        self.start_when_idle(JUDGE_TURN_KIND, bot_id, operation_id, prompt)
            .await
    }

    async fn start_when_idle(
        &self,
        kind: &'static str,
        bot_id: &BotId,
        operation_id: &OperationId,
        prompt: String,
    ) -> Result<WakeTurn, TurnContextError> {
        let turn = QuietTurn {
            kind,
            operation_id: operation_id.to_owned(),
            prompt,
            tainted: true,
            only_when_idle: true,
        };
        let inserted = self.insert_wake_turn(bot_id, turn).await?;
        Ok(match inserted {
            QuietTurnOutcome::Inserted(turn) => {
                self.spawn_turn(*turn, None).await;
                WakeTurn::Started
            }
            QuietTurnOutcome::InsertedBefore(turn) => WakeTurn::StartedBefore(turn),
            QuietTurnOutcome::Busy => WakeTurn::Busy,
            QuietTurnOutcome::NoBot => WakeTurn::NoBot,
        })
    }

    /// Gives the Bot the owner's answer to a question it asked itself. The card shows the answer,
    /// so the conversation gets no second bubble.
    pub(super) async fn start_answer_turn(&self, card: &DecisionCardView, answer: &str) {
        let field = |name: &str| card.payload.get(name).and_then(Value::as_str);
        let prompt = format!(
            "[The owner's answer to your question \"{}\" about Task {}]\n{answer}",
            field("title").unwrap_or("Question"),
            field("taskId").unwrap_or("(none)"),
        );
        let Ok(operation_id) = format!("answer:{}", card.id).parse() else {
            return;
        };
        let turn = QuietTurn {
            kind: WAKE_TURN_KIND,
            operation_id,
            prompt,
            tainted: false,
            only_when_idle: false,
        };
        match self.insert_wake_turn(&card.bot_id, turn).await {
            Ok(QuietTurnOutcome::Inserted(turn)) => {
                let engine = self.clone();
                let _ = self
                    .supervisor
                    .spawn_task(Box::pin(async move {
                        // The card is answerable while the turn that asked still ends.
                        engine.supervisor.wait_for_active_run(&turn.bot_id).await;
                        Box::pin(engine.execute_turn_async(*turn, None, None)).await;
                    }))
                    .await;
            }
            Ok(_) => {}
            Err(error) => {
                tracing::error!(card = %card.id, %error, "The Bot could not be given an answer");
            }
        }
    }

    async fn insert_wake_turn(
        &self,
        bot_id: &BotId,
        turn: QuietTurn,
    ) -> Result<QuietTurnOutcome, TurnContextError> {
        let input = InsertQuietTurnInput {
            bot_id: bot_id.to_owned(),
            turn_id: new_turn_id()?,
            operation_id: turn.operation_id,
            kind: turn.kind.to_owned(),
            prompt_text: turn.prompt,
            tainted: turn.tainted,
            only_when_idle: turn.only_when_idle,
            now_ms: self.core.now_ms(),
        };
        Ok(self.core.turn_store.insert_quiet_turn(input).await?)
    }

    pub(super) async fn resume_parked_turn_async(&self, resumed: ResumedParkedTurn) {
        let _lease = self.core.activity.acquire_lease();
        let bot_id = resumed.turn.bot_id.clone();
        let turn_id = resumed.turn.id.clone();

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
            return;
        }

        let retry_item_id = self
            .core
            .turn_store
            .find_user_item_for_turn(&bot_id, &turn_id)
            .await
            .ok()
            .flatten()
            .map(|i| i.id);

        if resumed.approved
            && let Err(err) = self
                .run_approved_tool_call(&bot_id, &turn_id, &resumed.tool_call)
                .await
        {
            self.finish_tool_run_error(
                &bot_id,
                &turn_id,
                resumed.turn.started_at,
                retry_item_id.as_ref(),
                &err,
            )
            .await;
            return;
        }

        // Reload turn so `tainted` reflects durable DB state (NEVER cleared by approval!).
        let refreshed_turn = self
            .core
            .turn_store
            .get_turn(&turn_id)
            .await
            .ok()
            .flatten()
            .unwrap_or(resumed.turn);

        Box::pin(self.execute_turn_async(refreshed_turn, retry_item_id, None)).await;
    }

    /// Runs the one tool call its Decision card approved.
    async fn run_approved_tool_call(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        call: &ToolIdempotencyRecord,
    ) -> Result<(), ToolRunError> {
        let not_run = |reason: TurnContextError| ToolRunError::NotRun {
            tool: call.tool_name.clone(),
            reason,
        };
        let args: Value = serde_json::from_str(&call.args_json)
            .map_err(|err| not_run(StoreError::Io(io::Error::other(err)).into()))?;
        let snapshot = self.durable_state_for_bot(bot_id).await.map_err(not_run)?;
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
                args,
                approved_for_call: true,
                expires_at: None,
            },
            UnixMs(self.core.now_ms()),
        )
        .map_err(|err| not_run(err.into()))?;
        self.run_recorded_tool(next, &effects, connection_id.as_ref())
            .await
    }

    /// Applies the effects of a tool call the state machine let through: saves the write-ahead
    /// record, runs the tool, then saves its result. Nothing runs unless the record was saved.
    /// `connection_id` is set for an approved connector action.
    async fn run_recorded_tool(
        &self,
        next: TurnSnapshot,
        effects: &[TurnEffect],
        connection_id: Option<&ConnectionId>,
    ) -> Result<(), ToolRunError> {
        let execution = effects.iter().find_map(|effect| match effect {
            TurnEffect::ExecuteTool {
                bot_id,
                turn_id,
                call_id,
                tool_name,
                args,
                args_json,
                tainted,
                ..
            } => Some((
                bot_id, turn_id, call_id, tool_name, args, args_json, *tainted,
            )),
            _ => None,
        });
        let tool = execution.map_or("The tool", |(_, _, _, tool_name, ..)| tool_name.as_str());
        for effect in effects {
            self.core
                .turn_store
                .apply_turn_effect(effect)
                .await
                .map_err(|reason| ToolRunError::NotRun {
                    tool: tool.to_owned(),
                    reason: reason.into(),
                })?;
        }
        let Some((bot_id, turn_id, call_id, tool_name, args, args_json, tainted)) = execution
        else {
            return Ok(());
        };

        // Deterministic SIGKILL crash-injection boundary #1: after WAL intent, BEFORE side effect!
        wait_at_barrier("before_tool_exec").await;

        let executed = match connection_id {
            None => {
                self.execute_registered_tool(bot_id, turn_id, call_id, tool_name, args, tainted)
                    .await
            }
            Some(connection_id) => match self
                .run_connector_action(
                    bot_id,
                    turn_id,
                    connection_id,
                    tool_name,
                    args_json,
                    tainted,
                    true,
                )
                .await
            {
                ConnectorOutcome::Finished(executed) => executed,
                ConnectorOutcome::NeedsApproval(response) => tools::ExecutedToolOutcome {
                    result: ToolExecutionResult {
                        text: format!("{}: {}", response.code, response.message),
                        is_error: true,
                        details: None,
                    },
                    memory_receipt: None,
                    documents_updated: false,
                    tainted_output: false,
                },
            },
        };

        // Deterministic SIGKILL crash-injection boundary #2: AFTER side effect, BEFORE result commit!
        wait_at_barrier("after_tool_exec_before_commit").await;

        let committed = TurnEvent::ToolCallCommitted {
            turn_id: turn_id.clone(),
            call_id: call_id.clone(),
            tool_name: tool_name.clone(),
            result: ToolExecutionResultState {
                text: executed.result.text,
                is_error: executed.result.is_error,
                details: executed.result.details,
            },
            tainted_output: executed.tainted_output,
        };
        let not_saved = |reason: TurnContextError| ToolRunError::ResultNotSaved {
            tool: tool_name.clone(),
            reason,
        };
        let (_, commit_effects) = machine_step(next, committed, UnixMs(self.core.now_ms()))
            .map_err(|err| not_saved(err.into()))?;
        for effect in &commit_effects {
            self.core
                .turn_store
                .apply_turn_effect(effect)
                .await
                .map_err(|err| not_saved(err.into()))?;
        }
        if executed.documents_updated
            && let Ok(Some(bot)) = self.core.bot_store.get_bot(bot_id).await
            && let Ok(docs) = self.load_documents(bot_id, &bot).await
        {
            self.emit_documents_updated(bot_id, &bot, &docs);
        }
        if let Some(receipt) = executed.memory_receipt {
            self.push_live_activity(bot_id, receipt).await;
        }
        Ok(())
    }

    async fn finish_tool_run_error(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        started_at: i64,
        retry_item_id: Option<&ConversationItemId>,
        err: &ToolRunError,
    ) {
        self.finish_failed(
            bot_id,
            turn_id,
            started_at,
            retry_item_id,
            local_failure("model_error", err.to_string()),
        )
        .await;
    }

    /// Saves the Coding plan session of a step that ends in tool calls, so the next step resumes
    /// it with only the new tool results.
    async fn save_step_cursor(
        &self,
        bot_id: &BotId,
        target: &ResolvedBrainTarget,
        cli_session_id: Option<CliSessionId>,
        compaction_epoch: u32,
        system_prompt: &str,
        messages: &[BrainMessage],
    ) {
        if let (
            ResolvedBrainTarget::SubscriptionCli {
                adapter, model_id, ..
            },
            Some(sid),
        ) = (target, cli_session_id)
            && !sid.as_str().is_empty()
        {
            let prefix_hash =
                compute_cli_cursor_prefix_hash(adapter, model_id, system_prompt, messages);
            let _ = self
                .core
                .turn_store
                .upsert_cli_cursor(CliCursorRecord {
                    bot_id: bot_id.to_owned(),
                    adapter: adapter.clone(),
                    compaction_epoch,
                    cli_session_id: sid,
                    synced_message_count: u32::try_from(messages.len()).unwrap_or(u32::MAX),
                    prefix_hash,
                    updated_at: self.core.now_ms(),
                })
                .await;
        }
    }

    /// Runs a turn until it ends or waits for a person, then lets a wake-up that waited for it in.
    pub(super) async fn execute_turn_async(
        &self,
        initial_turn: TurnRecord,
        retry_item_id: Option<ConversationItemId>,
        preapproved_call_id: Option<ToolCallId>,
    ) {
        Box::pin(self.run_turn(initial_turn, retry_item_id, preapproved_call_id)).await;
        if let Ok(work) = &self.ports.local_tasks {
            work.attempts.look_again();
        }
    }

    async fn run_turn(
        &self,
        initial_turn: TurnRecord,
        retry_item_id: Option<ConversationItemId>,
        preapproved_call_id: Option<ToolCallId>,
    ) {
        let _lease = self.core.activity.acquire_lease();
        let bot_id = initial_turn.bot_id.clone();
        let turn_id = initial_turn.id.clone();
        let started_at = initial_turn.started_at;

        // Register active turn with the single-owner TurnSupervisor Actor.
        let turn_token = self.active_turns_token.child_token();
        let (cancel_tx, cancel_rx) = self
            .supervisor
            .register(&bot_id, &turn_id, started_at, turn_token.is_cancelled())
            .await;
        self.emit_turn_started(&initial_turn);

        let mut step_index = 0usize;
        let mut final_reply = String::new();

        loop {
            step_index += 1;
            if step_index > MAX_TOOL_STEPS_PER_TURN {
                self.finish_failed(
                    &bot_id,
                    &turn_id,
                    started_at,
                    retry_item_id.as_ref(),
                    local_failure(
                        "model_error",
                        "Bot exceeded maximum tool execution steps in a single turn.".to_owned(),
                    ),
                )
                .await;
                return;
            }

            let target = match self.resolve_brain_target(&bot_id).await {
                Ok(t) => t,
                Err(err) => {
                    self.finish_failed(
                        &bot_id,
                        &turn_id,
                        started_at,
                        retry_item_id.as_ref(),
                        local_failure("model_access", err.to_string()),
                    )
                    .await;
                    return;
                }
            };

            let (system_prompt, messages, epoch) =
                match self.prepare_turn_prompt(&bot_id, &turn_id).await {
                    Ok(triple) => triple,
                    Err(err) => {
                        self.finish_failed(
                            &bot_id,
                            &turn_id,
                            started_at,
                            retry_item_id.as_ref(),
                            local_failure("model_error", err.to_string()),
                        )
                        .await;
                        return;
                    }
                };

            let (tools, mcp_routing) = match self.build_mcp_toolset_for_bot(&bot_id).await {
                Ok(toolset) => toolset,
                Err(err) => {
                    self.finish_failed(
                        &bot_id,
                        &turn_id,
                        started_at,
                        retry_item_id.as_ref(),
                        local_failure("model_error", err.to_string()),
                    )
                    .await;
                    return;
                }
            };
            let run_parked = Arc::new(AsyncMutex::new(false));
            let mcp_executor: Option<Arc<dyn McpToolExecutor>> =
                if matches!(target, ResolvedBrainTarget::SubscriptionCli { .. }) {
                    Some(Arc::new(TurnMcpToolExecutor {
                        engine: self.clone(),
                        bot_id: bot_id.clone(),
                        turn_id: turn_id.clone(),
                        routing: mcp_routing,
                        parked: Arc::clone(&run_parked),
                    }))
                } else {
                    None
                };

            let step_outcome = self
                .invoke_step(
                    ProviderInvokeRequest {
                        bot_id: bot_id.clone(),
                        target: target.clone(),
                        system_prompt: system_prompt.clone(),
                        messages: messages.clone(),
                        tools,
                        cli_session_id: None,
                        mode_delta: false,
                        mcp_executor,
                    },
                    epoch,
                    &turn_id,
                    &turn_token,
                    &cancel_tx,
                    &cancel_rx,
                )
                .await;

            // A bridge call parked the turn and the CLI has now wound down. However it ended, the
            // answer to the card decides what happens next; only the user's Stop overrides that.
            let stopped_by_user = matches!(step_outcome, ProviderStepOutcome::Aborted { .. })
                && !turn_token.is_cancelled();
            if *run_parked.lock().await && !stopped_by_user {
                if let ProviderStepOutcome::Completed { cli_session_id, .. } = step_outcome {
                    self.save_step_cursor(
                        &bot_id,
                        &target,
                        cli_session_id,
                        epoch,
                        &system_prompt,
                        &messages,
                    )
                    .await;
                }
                self.release_active_turn_for_park(&bot_id, &turn_id).await;
                return;
            }

            // Sigo ends. A turn that no message started stays as after a crash, and the next start runs
            // it again.
            if turn_token.is_cancelled()
                && matches!(initial_turn.kind.as_str(), WAKE_TURN_KIND | JUDGE_TURN_KIND)
                && !matches!(step_outcome, ProviderStepOutcome::Completed { .. })
            {
                self.release_active_turn_for_park(&bot_id, &turn_id).await;
                return;
            }

            match step_outcome {
                ProviderStepOutcome::Aborted { partial_text } => {
                    if let ResolvedBrainTarget::SubscriptionCli { ref adapter, .. } = target {
                        let _ = self
                            .core
                            .turn_store
                            .delete_cli_cursor(&bot_id, adapter)
                            .await;
                    }
                    let text = if partial_text.is_empty() {
                        self.supervisor.reply_text(&bot_id).unwrap_or(partial_text)
                    } else {
                        partial_text
                    };
                    self.finish_aborted(&bot_id, &turn_id, started_at, &text)
                        .await;
                    return;
                }
                ProviderStepOutcome::Failed(failure) => {
                    match &target {
                        ResolvedBrainTarget::SubscriptionCli { cli_kind, .. }
                            if failure.is_quota_exhausted =>
                        {
                            if let Some(ref ma) = self.ports.model_access {
                                ma.report_cli_quota_exhausted(
                                    cli_kind,
                                    &failure.summary,
                                    failure.resets_at.map(UnixMs),
                                    vec![bot_id.clone()],
                                )
                                .await;
                            }
                        }
                        ResolvedBrainTarget::HttpApi { credential_id, .. }
                            if matches!(
                                failure.failure_code.as_str(),
                                "invalid_key" | "out_of_credit"
                            ) =>
                        {
                            if let Some(ref ma) = self.ports.model_access {
                                ma.report_credential_runtime_failure(
                                    credential_id,
                                    &failure.failure_code,
                                )
                                .await;
                            }
                        }
                        _ => {}
                    }
                    self.finish_failed(
                        &bot_id,
                        &turn_id,
                        started_at,
                        retry_item_id.as_ref(),
                        failure,
                    )
                    .await;
                    return;
                }
                ProviderStepOutcome::Completed {
                    text,
                    tool_calls,
                    cli_session_id,
                } => {
                    if !text.is_empty() {
                        final_reply = text;
                    }
                    if tool_calls.is_empty() {
                        let cursor_update = match (&target, cli_session_id) {
                            (
                                ResolvedBrainTarget::SubscriptionCli {
                                    adapter, model_id, ..
                                },
                                Some(sid),
                            ) if !sid.as_str().is_empty() => Some(FinishedCliSession {
                                adapter,
                                model_id,
                                cli_session_id: sid,
                                compaction_epoch: epoch,
                            }),
                            _ => None,
                        };
                        self.finish_done(
                            &bot_id,
                            &turn_id,
                            started_at,
                            &final_reply,
                            cursor_update,
                        )
                        .await;
                        return;
                    }

                    self.save_step_cursor(
                        &bot_id,
                        &target,
                        cli_session_id,
                        epoch,
                        &system_prompt,
                        &messages,
                    )
                    .await;

                    // Execute requested tool calls with capability gate + write-ahead idempotency!
                    for call in tool_calls {
                        match self
                            .handle_tool_call(&bot_id, &turn_id, call, preapproved_call_id.as_ref())
                            .await
                        {
                            Ok(ToolCallFlow::Continue) => {}
                            Ok(ToolCallFlow::Parked) => {
                                // Parked on human DecisionCard: clear live streaming state & drop lease!
                                self.release_active_turn_for_park(&bot_id, &turn_id).await;
                                return;
                            }
                            Err(err) => {
                                self.finish_tool_run_error(
                                    &bot_id,
                                    &turn_id,
                                    started_at,
                                    retry_item_id.as_ref(),
                                    &err,
                                )
                                .await;
                                return;
                            }
                        }
                    }
                }
            }
        }
    }

    fn emit_turn_started(&self, turn: &TurnRecord) {
        let bot_id = &turn.bot_id;
        let turn_id = &turn.id;
        let started_at = turn.started_at;
        let rev = self.next_revision();
        self.emit_event(
            "part_started",
            rev,
            Some(bot_id),
            &serde_json::json!({
                "kind": "part_started",
                "revision": rev,
                "botId": bot_id,
                "turnId": turn_id,
                "startedAt": started_at,
                "part": { "kind": "status", "id": "status", "status": "thinking" },
            }),
        );
    }

    async fn prepare_turn_prompt(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
    ) -> Result<(String, Vec<BrainMessage>, u32), TurnContextError> {
        let (mut system_prompt, mut messages, mut epoch) =
            self.build_turn_prompt(bot_id, turn_id).await?;
        // Automatic context compaction if transcript exceeds budget; rebuild prompt and
        // compaction epoch immediately so stale CLI session cursors are invalidated.
        let est_tokens = estimate_tokens(&system_prompt)
            + messages
                .iter()
                .map(|m| estimate_tokens(&m.text))
                .sum::<usize>();
        if est_tokens > compaction_trigger_tokens()
            && self
                .run_compaction_checkpoint(bot_id, Some(turn_id), None)
                .await
                .is_ok()
            && let Ok(rebuilt) = self.build_turn_prompt(bot_id, turn_id).await
        {
            (system_prompt, messages, epoch) = rebuilt;
        }

        Ok((system_prompt, messages, epoch))
    }

    async fn invoke_step(
        &self,
        mut request: ProviderInvokeRequest,
        epoch: u32,
        turn_id: &TurnId,
        turn_token: &tokio_util::sync::CancellationToken,
        cancel_tx: &tokio::sync::watch::Sender<bool>,
        cancel_rx: &tokio::sync::watch::Receiver<bool>,
    ) -> ProviderStepOutcome {
        let bot_id = &request.bot_id;
        let target = &request.target;
        let system_prompt = &request.system_prompt;
        let messages = request.messages.clone();
        // Resolve durable 4-tuple SQLite session cursor for Coding plan CLIs.
        let (mode_delta, resume_session_id, send_messages) = match target {
            ResolvedBrainTarget::SubscriptionCli {
                adapter, model_id, ..
            } => match self
                .core
                .turn_store
                .resolve_cli_cursor(bot_id, adapter, model_id, epoch, system_prompt, &messages)
                .await
            {
                Ok(CliCursorResolution::Resume {
                    cli_session_id,
                    delta_start_index,
                }) if let Some(delta) = messages.get(delta_start_index..) => {
                    (true, Some(cli_session_id), delta.to_vec())
                }
                _ => (false, None, messages.clone()),
            },
            ResolvedBrainTarget::HttpApi { .. } => (false, None, messages.clone()),
        };

        request.mode_delta = mode_delta;
        request.cli_session_id = resume_session_id;
        request.messages = send_messages;
        let mut retried_after_resume_error = false;
        loop {
            // Slow consumers apply backpressure to provider reads. Never discard text
            // deltas or tool events, and drain the receiver before finishing the step.
            let (ev_tx, mut ev_rx) = mpsc::channel::<ProviderStreamEvent>(64);
            let engine_for_stream = self.clone();
            let bot_for_stream = bot_id.clone();
            let turn_for_stream = turn_id.clone();
            let stream_task = self
                .supervisor
                .spawn_task(Box::pin(async move {
                    while let Some(evt) = ev_rx.recv().await {
                        engine_for_stream
                            .apply_provider_stream_event(&bot_for_stream, &turn_for_stream, evt)
                            .await;
                    }
                }))
                .await;

            let step_outcome = {
                let mut invoke = Box::pin(invoke_brain_provider(
                    request.clone(),
                    ev_tx,
                    cancel_rx.clone(),
                ));
                let mut forwarded = turn_token.is_cancelled();
                if forwarded {
                    cancel_tx.send_replace(true);
                }
                loop {
                    tokio::select! {
                        outcome = &mut invoke => break outcome,
                        () = turn_token.cancelled(), if !forwarded => {
                            forwarded = true;
                            cancel_tx.send_replace(true);
                        }
                    }
                }
            };
            if let Some(handle) = stream_task {
                let _ = handle.await;
            }

            // If a resumed delta session failed because the provider's CLI session is missing
            // or invalid, purge the stale SQLite cursor and retry once in fresh seed mode.
            if request.mode_delta
                && !retried_after_resume_error
                && let ProviderStepOutcome::Failed(ref failure) = step_outcome
                && !failure.is_quota_exhausted
                && failure.failure_code != "auth_failed"
                && is_session_resume_failure(failure)
                && let ResolvedBrainTarget::SubscriptionCli { adapter, .. } = target
            {
                let _ = self
                    .core
                    .turn_store
                    .delete_cli_cursor(bot_id, adapter)
                    .await;
                request.mode_delta = false;
                request.cli_session_id = None;
                request.messages.clone_from(&messages);
                retried_after_resume_error = true;
                continue;
            }
            return step_outcome;
        }
    }

    /// Evaluates the capability gate for a built-in tool, then runs it behind its write-ahead
    /// record or parks the turn on a Decision card.
    pub(super) async fn handle_tool_call(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        call: ModelToolCall,
        preapproved_call_id: Option<&ToolCallId>,
    ) -> Result<ToolCallFlow, ToolRunError> {
        let now_ms = self.core.now_ms();
        let store = &self.core.turn_store;
        let not_run = |reason: TurnContextError| ToolRunError::NotRun {
            tool: call.name.clone(),
            reason,
        };

        let Some(effect) = tool_effect_for_name(&call.name) else {
            let blocked = ToolExecutionResult {
                text: format!("Tool '{}' is not allowed on Bot brain path.", call.name),
                is_error: true,
                details: None,
            };
            let args_json = canonical_json(&call.arguments);
            let args_hash = compute_tool_args_hash(bot_id, &call.name, &call.arguments);
            store
                .record_tool_in_flight(
                    bot_id,
                    &call.id,
                    turn_id,
                    &call.name,
                    ToolEffect::Read,
                    &args_json,
                    &args_hash,
                    false,
                    now_ms,
                )
                .await
                .map_err(|err| not_run(err.into()))?;
            store
                .record_tool_committed(
                    bot_id, &call.id, turn_id, &call.name, &blocked, false, now_ms,
                )
                .await
                .map_err(|err| not_run(err.into()))?;
            return Ok(ToolCallFlow::Continue);
        };

        let snapshot = self.durable_state_for_bot(bot_id).await.map_err(not_run)?;
        let already_parked = snapshot
            .tool_call(bot_id, &call.id)
            .is_some_and(|existing| existing.status == ToolCallStatus::Parked);
        let event = TurnEvent::ToolCall {
            turn_id: turn_id.to_owned(),
            call_id: call.id.clone(),
            tool_name: call.name.clone(),
            effect,
            args: call.arguments.clone(),
            approved_for_call: preapproved_call_id == Some(&call.id),
            expires_at: None,
        };
        let Ok((next, effects)) = machine_step(snapshot, event, UnixMs(now_ms)) else {
            return Ok(ToolCallFlow::Continue);
        };
        if effects.is_empty() && already_parked {
            return Ok(ToolCallFlow::Parked);
        }

        if let Some(park) = effects
            .iter()
            .find(|effect| matches!(effect, TurnEffect::ParkTurn { .. }))
            && let TurnEffect::ParkTurn {
                card, card_item, ..
            } = park
        {
            store
                .apply_turn_effect(park)
                .await
                .map_err(|err| not_run(err.into()))?;
            let item = match card_item {
                Some(item) => store.find_item_by_id(bot_id, &item.id).await.ok().flatten(),
                None => None,
            };
            if let Ok(Some(card)) = store.get_decision_card(&card.id).await
                && let Ok(Some(bot)) = self.core.bot_store.get_bot(bot_id).await
            {
                self.emit_parked(bot_id, item.as_ref(), &card, &bot).await;
            }
            return Ok(ToolCallFlow::Parked);
        }

        self.run_recorded_tool(next, &effects, None).await?;
        Ok(ToolCallFlow::Continue)
    }
}

fn local_failure(code: &str, summary: String) -> ProviderFailure {
    ProviderFailure {
        failure_code: code.to_owned(),
        summary,
        agent_name: None,
        agent_label: None,
        output_tail: Vec::new(),
        is_quota_exhausted: false,
        resets_at: None,
    }
}
