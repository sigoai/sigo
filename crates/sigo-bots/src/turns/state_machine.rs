use super::{
    Arc, AsyncMutex, BotSummary, BrainMessage, CliCursorRecord, CliCursorResolution,
    CompactionMirrorRecord, ConnectorOutcome, DecisionCardView, FinishedCliSession,
    MAX_TOOL_STEPS_PER_TURN, McpToolExecutor, ModelToolCall, ProviderFailure,
    ProviderInvokeRequest, ProviderStepOutcome, ProviderStreamEvent, RETRY_OPERATION_PREFIX,
    ResolvedBrainTarget, ResumedParkedTurn, StoreError, ToolCallFlow, ToolEffect,
    ToolExecutionResult, ToolIdempotencyRecord, ToolRunError, TurnContextError, TurnEngine,
    TurnMcpToolExecutor, TurnRecord, UnixMs, Value, canonical_json, compaction_trigger_tokens,
    compute_cli_cursor_prefix_hash, compute_tool_args_hash, estimate_tokens, invoke_brain_provider,
    io, is_session_resume_failure, mpsc, short_hex_12, tool_effect_for_name, tools,
    wait_at_barrier,
};
use crate::turn_machine::{
    ToolCallStatus, ToolExecutionResultState, TurnEffect, TurnEvent, TurnSnapshot, TurnStatus,
    step as machine_step,
};

impl TurnEngine {
    async fn durable_state_for_bot(&self, bot_id: &str) -> Result<TurnSnapshot, TurnContextError> {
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
        bot_id: &str,
        active_turn_id: Option<&str>,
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

    pub(super) async fn start_retry_turn_from_card(
        &self,
        bot: &BotSummary,
        card: &DecisionCardView,
        retry_item_id: &str,
    ) {
        if bot.status != "active" {
            return;
        }
        let Ok(Some(user_item)) = self
            .core
            .turn_store
            .find_item_by_id(&bot.id, retry_item_id)
            .await
        else {
            return;
        };
        let op_id = format!("{RETRY_OPERATION_PREFIX}{}", card.id);
        let turn_id = format!("turn_{}", short_hex_12());
        let now_ms = self.core.now_ms();
        let ts = &self.core.turn_store;
        let bid = bot.id.clone();
        let tid = turn_id.clone();
        let prompt = user_item.text.clone();
        let original_turn_id = user_item.turn_id.clone();
        let inserted = async {
            // The retried message keeps its taint even after a clean context start.
            let tainted = ts
                .get_turn(&original_turn_id)
                .await?
                .is_none_or(|original| original.tainted);
            ts.insert_retry_turn(&bid, &tid, &op_id, &prompt, tainted, now_ms)
                .await
        }
        .await
        .ok()
        .flatten();
        if let Some(turn) = inserted {
            let engine = self.clone();
            let item_id = user_item.id.clone();
            let _ = self
                .supervisor
                .spawn_task(Box::pin(async move {
                    engine.execute_turn_async(turn, Some(item_id), None).await;
                }))
                .await;
        }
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
                retry_item_id.as_deref(),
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
        bot_id: &str,
        turn_id: &str,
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
            .as_deref()
            .and_then(|card_id| snapshot.card(card_id))
            .and_then(|card| card.payload.get("connectionId"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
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
        self.run_recorded_tool(next, &effects, connection_id.as_deref())
            .await
    }

    /// Applies the effects of a tool call the state machine let through: saves the write-ahead
    /// record, runs the tool, then saves its result. Nothing runs unless the record was saved.
    /// `connection_id` is set for an approved connector action.
    async fn run_recorded_tool(
        &self,
        next: TurnSnapshot,
        effects: &[TurnEffect],
        connection_id: Option<&str>,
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
            && let Ok(docs) = self.load_documents(&bot)
        {
            self.emit_documents_updated(&bot, &docs);
        }
        if let Some(receipt) = executed.memory_receipt {
            self.push_live_activity(bot_id, receipt);
        }
        Ok(())
    }

    async fn finish_tool_run_error(
        &self,
        bot_id: &str,
        turn_id: &str,
        started_at: i64,
        retry_item_id: Option<&str>,
        err: &ToolRunError,
    ) {
        self.finish_failed(
            bot_id,
            turn_id,
            started_at,
            retry_item_id,
            ProviderFailure {
                failure_code: "model_error".to_owned(),
                summary: err.to_string(),
                agent_name: None,
                agent_label: None,
                output_tail: Vec::new(),
                is_quota_exhausted: false,
                resets_at: None,
            },
        )
        .await;
    }

    /// Saves the Coding plan session of a step that ends in tool calls, so the next step resumes
    /// it with only the new tool results.
    async fn save_step_cursor(
        &self,
        bot_id: &str,
        target: &ResolvedBrainTarget,
        cli_session_id: Option<String>,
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
            && !sid.is_empty()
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

    #[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
    pub(super) async fn execute_turn_async(
        &self,
        initial_turn: TurnRecord,
        retry_item_id: Option<String>,
        preapproved_call_id: Option<String>,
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
        let rev = self.next_revision();
        self.emit_event(
            "part_started",
            rev,
            Some(&bot_id),
            &serde_json::json!({
                "kind": "part_started",
                "revision": rev,
                "botId": bot_id,
                "turnId": turn_id,
                "startedAt": started_at,
                "part": { "kind": "status", "id": "status", "status": "thinking" },
            }),
        );

        let mut step_index = 0usize;
        let mut final_reply = String::new();

        loop {
            step_index += 1;
            if step_index > MAX_TOOL_STEPS_PER_TURN {
                self.finish_failed(
                    &bot_id,
                    &turn_id,
                    started_at,
                    retry_item_id.as_deref(),
                    ProviderFailure {
                        failure_code: "model_error".to_owned(),
                        summary: "Bot exceeded maximum tool execution steps in a single turn."
                            .to_owned(),
                        agent_name: None,
                        agent_label: None,
                        output_tail: Vec::new(),
                        is_quota_exhausted: false,
                        resets_at: None,
                    },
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
                        retry_item_id.as_deref(),
                        ProviderFailure {
                            failure_code: "model_access".to_owned(),
                            summary: err.to_string(),
                            agent_name: None,
                            agent_label: None,
                            output_tail: Vec::new(),
                            is_quota_exhausted: false,
                            resets_at: None,
                        },
                    )
                    .await;
                    return;
                }
            };

            let (mut system_prompt, mut messages, mut epoch) =
                match self.build_turn_prompt(&bot_id, &turn_id).await {
                    Ok(triple) => triple,
                    Err(err) => {
                        self.finish_failed(
                            &bot_id,
                            &turn_id,
                            started_at,
                            retry_item_id.as_deref(),
                            ProviderFailure {
                                failure_code: "model_error".to_owned(),
                                summary: err.to_string(),
                                agent_name: None,
                                agent_label: None,
                                output_tail: Vec::new(),
                                is_quota_exhausted: false,
                                resets_at: None,
                            },
                        )
                        .await;
                        return;
                    }
                };

            // Automatic context compaction if transcript exceeds budget; rebuild prompt and
            // compaction epoch immediately so stale CLI session cursors are invalidated.
            let est_tokens = estimate_tokens(&system_prompt)
                + messages
                    .iter()
                    .map(|m| estimate_tokens(&m.text))
                    .sum::<usize>();
            if est_tokens > compaction_trigger_tokens()
                && self
                    .run_compaction_checkpoint(&bot_id, Some(&turn_id), None)
                    .await
                    .is_ok()
                && let Ok(rebuilt) = self.build_turn_prompt(&bot_id, &turn_id).await
            {
                (system_prompt, messages, epoch) = rebuilt;
            }

            let (tools, mcp_routing) = match self.build_mcp_toolset_for_bot(&bot_id).await {
                Ok(toolset) => toolset,
                Err(err) => {
                    self.finish_failed(
                        &bot_id,
                        &turn_id,
                        started_at,
                        retry_item_id.as_deref(),
                        ProviderFailure {
                            failure_code: "model_error".to_owned(),
                            summary: err.to_string(),
                            agent_name: None,
                            agent_label: None,
                            output_tail: Vec::new(),
                            is_quota_exhausted: false,
                            resets_at: None,
                        },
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

            // Resolve durable 4-tuple SQLite session cursor for Coding plan CLIs.
            let (mut mode_delta, mut resume_session_id, mut send_messages) = match &target {
                ResolvedBrainTarget::SubscriptionCli {
                    adapter, model_id, ..
                } => match self
                    .core
                    .turn_store
                    .resolve_cli_cursor(
                        &bot_id,
                        adapter,
                        model_id,
                        epoch,
                        &system_prompt,
                        &messages,
                    )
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

            let mut step_outcome;
            let mut retried_after_resume_error = false;
            loop {
                let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<ProviderStreamEvent>();
                let engine_for_stream = self.clone();
                let bot_for_stream = bot_id.clone();
                let turn_for_stream = turn_id.clone();
                let stream_task = self
                    .supervisor
                    .spawn_task(Box::pin(async move {
                        while let Some(evt) = ev_rx.recv().await {
                            engine_for_stream.apply_provider_stream_event(
                                &bot_for_stream,
                                &turn_for_stream,
                                evt,
                            );
                        }
                    }))
                    .await;

                let invoke_req = ProviderInvokeRequest {
                    bot_id: bot_id.clone(),
                    target: target.clone(),
                    system_prompt: system_prompt.clone(),
                    messages: send_messages.clone(),
                    tools: tools.clone(),
                    cli_session_id: resume_session_id.clone(),
                    mode_delta,
                    mcp_executor: mcp_executor.clone(),
                };

                step_outcome = {
                    let mut invoke =
                        Box::pin(invoke_brain_provider(invoke_req, ev_tx, cancel_rx.clone()));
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
                if mode_delta
                    && !retried_after_resume_error
                    && let ProviderStepOutcome::Failed(ref failure) = step_outcome
                    && !failure.is_quota_exhausted
                    && failure.failure_code != "auth_failed"
                    && is_session_resume_failure(failure)
                    && let ResolvedBrainTarget::SubscriptionCli { ref adapter, .. } = target
                {
                    let _ = self
                        .core
                        .turn_store
                        .delete_cli_cursor(&bot_id, adapter)
                        .await;
                    mode_delta = false;
                    resume_session_id = None;
                    send_messages = messages.clone();
                    retried_after_resume_error = true;
                    continue;
                }
                break;
            }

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
                        retry_item_id.as_deref(),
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
                            ) if !sid.is_empty() => Some(FinishedCliSession {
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
                            .handle_tool_call(
                                &bot_id,
                                &turn_id,
                                call,
                                preapproved_call_id.as_deref(),
                            )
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
                                    retry_item_id.as_deref(),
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

    /// Evaluates the capability gate for a built-in tool, then runs it behind its write-ahead
    /// record or parks the turn on a Decision card.
    pub(super) async fn handle_tool_call(
        &self,
        bot_id: &str,
        turn_id: &str,
        call: ModelToolCall,
        preapproved_call_id: Option<&str>,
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
            approved_for_call: preapproved_call_id == Some(call.id.as_str()),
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
