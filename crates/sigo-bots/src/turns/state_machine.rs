use super::*;

impl TurnEngine {
    pub(super) async fn run_compaction_checkpoint(
        &self,
        bot_id: &str,
        active_turn_id: Option<&str>,
        instructions: Option<&str>,
    ) -> Result<CompactionMirrorRecord, TurnContextError> {
        let now_ms = self.core.now_ms();
        if let Some(tid) = active_turn_id {
            let _ = self
                .core
                .turn_store
                .set_turn_status(tid, "compacting", now_ms);
        }

        let prev_mirror = self.core.turn_store.get_compaction_mirror(bot_id)?;
        let after_seq = prev_mirror.as_ref().map_or(0, |m| m.compacted_through_seq);
        let items = self.core.bot_store.list_items(bot_id)?;
        let any_tainted = self.core.turn_store.any_bot_turn_tainted(bot_id)?;
        let prev_tainted = prev_mirror.as_ref().is_some_and(|m| m.tainted);

        let mut max_seq = after_seq;
        let mut lines = Vec::new();
        for item in &items {
            if item.seq <= after_seq {
                continue;
            }
            max_seq = max_seq.max(item.seq);
            match item.kind.as_str() {
                "user_message" => lines.push(format!("[User]: {}", item.text)),
                "assistant_message" => {
                    let text: String = item
                        .parts
                        .iter()
                        .filter(|p| p.kind == "text")
                        .map(|p| p.text.as_str())
                        .collect::<Vec<_>>()
                        .join("\n");
                    if !text.is_empty() {
                        lines.push(format!("[Assistant]: {text}"));
                    }
                }
                _ => {}
            }
        }
        let transcript_text = lines.join("\n");
        let candidates = extract_constraint_candidates(&transcript_text);
        let existing_constraints = prev_mirror
            .as_ref()
            .map(|m| m.constraints.as_slice())
            .unwrap_or(&[]);
        let verified = verify_constraint_candidates(
            &candidates,
            &transcript_text,
            now_ms,
            existing_constraints,
        );
        let summary = format_compaction_summary(
            prev_mirror.as_ref().map(|m| m.summary.as_str()),
            &transcript_text,
            &verified,
            instructions,
        );
        let next_epoch = prev_mirror.as_ref().map_or(1, |m| m.compaction_epoch + 1);

        // Deterministic SIGKILL crash-injection boundary #4: during compaction before commit!
        wait_at_barrier("during_compaction").await;

        let record = CompactionMirrorRecord {
            bot_id: bot_id.to_owned(),
            compaction_epoch: next_epoch,
            summary,
            constraints: verified,
            compacted_through_seq: max_seq,
            tainted: prev_tainted || any_tainted,
            updated_at: self.core.now_ms(),
        };
        let ts = self.core.turn_store.clone();
        let active_owned = active_turn_id.map(ToOwned::to_owned);
        Ok(tokio::task::spawn_blocking(move || {
            ts.commit_compaction_checkpoint(record, active_owned.as_deref())
        })
        .await??)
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
        let Ok(Some(user_item)) = self.core.turn_store.find_item_by_id(&bot.id, retry_item_id)
        else {
            return;
        };
        let op_id = format!("{RETRY_OPERATION_PREFIX}{}", card.id);
        let turn_id = format!("turn_{}", short_hex_12());
        let now_ms = self.core.now_ms();
        let ts = self.core.turn_store.clone();
        let bid = bot.id.clone();
        let tid = turn_id.clone();
        let prompt = user_item.text.clone();
        let inserted = tokio::task::spawn_blocking(move || {
            ts.insert_retry_turn(&bid, &tid, &op_id, &prompt, false, now_ms)
        })
        .await
        .ok()
        .and_then(Result::ok)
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

        if resumed.approved {
            let call = &resumed.tool_call;
            let call_id = call.pi_tool_call_id.clone();
            let args: Value =
                serde_json::from_str(&call.args_json).unwrap_or_else(|_| serde_json::json!({}));

            // Check idempotency again before executing (guarantee zero double-execution!).
            let current_row = self
                .core
                .turn_store
                .get_tool_call(&bot_id, &call_id)
                .ok()
                .flatten();
            let should_execute = current_row.as_ref().is_some_and(|r| r.status == "parked");

            if should_execute {
                let now_ms = self.core.now_ms();
                let _ = self.core.turn_store.record_tool_in_flight(
                    &bot_id,
                    &call_id,
                    &turn_id,
                    &call.tool_name,
                    call.effect_class,
                    &call.args_json,
                    &call.args_hash,
                    resumed.turn.tainted,
                    now_ms,
                );
                wait_at_barrier("before_tool_exec").await;

                let executed = self
                    .execute_registered_tool(
                        &bot_id,
                        &turn_id,
                        &call_id,
                        &call.tool_name,
                        &args,
                        resumed.turn.tainted,
                    )
                    .await;

                wait_at_barrier("after_tool_exec_before_commit").await;

                let _ = self.core.turn_store.record_tool_committed(
                    &bot_id,
                    &call_id,
                    &turn_id,
                    &call.tool_name,
                    &executed.result,
                    executed.tainted_output,
                    self.core.now_ms(),
                );
                if executed.documents_updated
                    && let Ok(Some(bot)) = self.core.bot_store.get_bot(&bot_id)
                    && let Ok(docs) = self.load_documents(&bot)
                {
                    self.emit_documents_updated(&bot, &docs);
                }
                if let Some(receipt) = executed.memory_receipt {
                    self.push_live_activity(&bot_id, receipt);
                }
            }
        }

        let retry_item_id = self
            .core
            .turn_store
            .find_user_item_for_turn(&bot_id, &turn_id)
            .ok()
            .flatten()
            .map(|i| i.id);

        // Reload turn so `tainted` reflects durable DB state (NEVER cleared by approval!).
        let refreshed_turn = self
            .core
            .turn_store
            .get_turn(&turn_id)
            .ok()
            .flatten()
            .unwrap_or(resumed.turn);

        Box::pin(self.execute_turn_async(refreshed_turn, retry_item_id, None)).await;
    }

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

            let target = match self.resolve_brain_target(&bot_id) {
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
                match self.build_turn_prompt(&bot_id, &turn_id) {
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
                && let Ok(rebuilt) = self.build_turn_prompt(&bot_id, &turn_id)
            {
                (system_prompt, messages, epoch) = rebuilt;
            }

            let (tools, mcp_routing) = match self.build_mcp_toolset_for_bot(&bot_id) {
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
            let mcp_executor: Option<Arc<dyn McpToolExecutor>> =
                if matches!(target, ResolvedBrainTarget::SubscriptionCli { .. }) {
                    Some(Arc::new(TurnMcpToolExecutor {
                        engine: self.clone(),
                        bot_id: bot_id.clone(),
                        turn_id: turn_id.clone(),
                        routing: mcp_routing,
                    }))
                } else {
                    None
                };

            // Resolve durable 4-tuple SQLite session cursor for Coding plan CLIs.
            let (mut mode_delta, mut resume_session_id, mut send_messages) = match &target {
                ResolvedBrainTarget::SubscriptionCli {
                    adapter, model_id, ..
                } => match self.core.turn_store.resolve_cli_cursor(
                    &bot_id,
                    adapter,
                    model_id,
                    epoch,
                    &system_prompt,
                    &messages,
                ) {
                    Ok(CliCursorResolution::Resume {
                        cli_session_id,
                        delta_start_index,
                    }) => (
                        true,
                        Some(cli_session_id),
                        messages[delta_start_index..].to_vec(),
                    ),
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
                    let _ = self.core.turn_store.delete_cli_cursor(&bot_id, adapter);
                    mode_delta = false;
                    resume_session_id = None;
                    send_messages = messages.clone();
                    retried_after_resume_error = true;
                    continue;
                }
                break;
            }

            match step_outcome {
                ProviderStepOutcome::Aborted { partial_text } => {
                    if let ResolvedBrainTarget::SubscriptionCli { ref adapter, .. } = target {
                        let _ = self.core.turn_store.delete_cli_cursor(&bot_id, adapter);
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
                                );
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
                                );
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
                            ) if !sid.is_empty() => {
                                Some((adapter.as_str(), model_id.as_str(), sid))
                            }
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

                    // Persist intermediate cursor before executing tool calls so the next step in
                    // this turn resumes the same Coding plan session with only `[ToolResult]`.
                    if let (
                        ResolvedBrainTarget::SubscriptionCli {
                            adapter, model_id, ..
                        },
                        Some(sid),
                    ) = (&target, cli_session_id)
                        && !sid.is_empty()
                    {
                        let prefix_hash = compute_cli_cursor_prefix_hash(
                            adapter,
                            model_id,
                            &system_prompt,
                            &messages,
                        );
                        let _ = self.core.turn_store.upsert_cli_cursor(CliCursorRecord {
                            bot_id: bot_id.clone(),
                            adapter: adapter.clone(),
                            compaction_epoch: epoch,
                            cli_session_id: sid,
                            synced_message_count: messages.len() as u32,
                            prefix_hash,
                            updated_at: self.core.now_ms(),
                        });
                    }

                    // Execute requested tool calls with capability gate + write-ahead idempotency!
                    for call in tool_calls {
                        let parked = self
                            .handle_tool_call(
                                &bot_id,
                                &turn_id,
                                call,
                                preapproved_call_id.as_deref(),
                            )
                            .await;
                        if parked {
                            // Parked on human DecisionCard: clear live streaming state & drop lease!
                            self.release_active_turn_for_park(&bot_id, &turn_id).await;
                            return;
                        }
                    }
                }
            }
        }
    }

    /// Evaluates capability gate, enforces write-ahead idempotency, and executes or parks a tool.
    /// Returns `true` if the turn parked awaiting a human DecisionCard.
    pub(super) async fn handle_tool_call(
        &self,
        bot_id: &str,
        turn_id: &str,
        call: ModelToolCall,
        preapproved_call_id: Option<&str>,
    ) -> bool {
        let now_ms = self.core.now_ms();

        // 1. Check write-ahead idempotency table FIRST.
        if let Ok(Some(existing)) = self.core.turn_store.get_tool_call(bot_id, &call.id) {
            match existing.status.as_str() {
                "committed" => {
                    // Already executed & committed: NEVER re-execute!
                    return false;
                }
                "uncertain" | "in_flight" => {
                    // Interrupted side-effecting tool: NEVER silently re-execute!
                    let uncertain_res = ToolExecutionResult {
                        text: format!(
                            "Tool '{}' outcome is unknown (outcome_unknown) because Runtime restarted mid-execution; it was not re-executed.",
                            call.name
                        ),
                        is_error: true,
                        details: Some(serde_json::json!({ "code": "outcome_unknown" })),
                    };
                    let _ = self.core.turn_store.record_tool_committed(
                        bot_id,
                        &call.id,
                        turn_id,
                        &call.name,
                        &uncertain_res,
                        false,
                        now_ms,
                    );
                    return false;
                }
                "parked" if preapproved_call_id != Some(call.id.as_str()) => {
                    return true;
                }
                _ => {}
            }
        }

        let Some(effect) = tool_effect_for_name(&call.name) else {
            let blocked = ToolExecutionResult {
                text: format!("Tool '{}' is not allowed on Bot brain path.", call.name),
                is_error: true,
                details: None,
            };
            let args_json = canonical_json(&call.arguments);
            let args_hash = compute_tool_args_hash(bot_id, &call.name, &call.arguments);
            let _ = self.core.turn_store.record_tool_in_flight(
                bot_id,
                &call.id,
                turn_id,
                &call.name,
                ToolEffect::Read,
                &args_json,
                &args_hash,
                false,
                now_ms,
            );
            let _ = self.core.turn_store.record_tool_committed(
                bot_id, &call.id, turn_id, &call.name, &blocked, false, now_ms,
            );
            return false;
        };

        // Load authoritative durable taint state (turn.tainted || compaction_mirror.tainted).
        let turn_tainted = self
            .core
            .turn_store
            .get_turn(turn_id)
            .ok()
            .flatten()
            .is_some_and(|t| t.tainted);
        let mirror_tainted = self
            .core
            .turn_store
            .get_compaction_mirror(bot_id)
            .ok()
            .flatten()
            .is_some_and(|m| m.tainted);
        let effective_tainted = turn_tainted || mirror_tainted;

        let args_json = canonical_json(&call.arguments);
        let args_hash = compute_tool_args_hash(bot_id, &call.name, &call.arguments);

        // 2. Evaluate CapabilityGate BEFORE executing any side effect.
        match evaluate_capability_gate(&CapabilityGateRequest {
            bot_id,
            turn_id,
            call_id: &call.id,
            tool_name: &call.name,
            effect,
            args: &call.arguments,
            tainted: effective_tainted,
            approved_for_call: preapproved_call_id == Some(call.id.as_str()),
        }) {
            CapabilityGateDecision::ParkForDecision {
                rule_id,
                rule_label,
                title,
                action_command,
                detail,
                signal_key,
                intent_hash,
            } => {
                let card_payload = serde_json::json!({
                    "title": title,
                    "ruleId": rule_id,
                    "ruleLabel": rule_label,
                    "actionCommand": action_command,
                    "detail": detail,
                    "signalKey": signal_key,
                    "toolName": call.name,
                });
                let park_input = ParkTurnDecisionInput {
                    bot_id: bot_id.to_owned(),
                    turn_id: turn_id.to_owned(),
                    call_id: call.id.clone(),
                    tool_name: call.name.clone(),
                    effect,
                    args_json,
                    args_hash,
                    tainted_at_call: effective_tainted,
                    signal_key,
                    intent_hash,
                    card_payload,
                    expires_at: None,
                    now_ms,
                };
                let ts = self.core.turn_store.clone();
                if let Ok(Ok(Some(parked))) =
                    tokio::task::spawn_blocking(move || ts.park_turn_for_decision(park_input)).await
                {
                    if let Some(item) = parked.card_item {
                        let rev = self.next_revision();
                        self.emit_event(
                            "conversation_item",
                            rev,
                            Some(bot_id),
                            &serde_json::json!({
                                "kind": "conversation_item",
                                "revision": rev,
                                "botId": bot_id,
                                "item": bot_item_to_json(&item),
                            }),
                        );
                    }
                    let rev = self.next_revision();
                    self.emit_event(
                        "decision_card_updated",
                        rev,
                        Some(bot_id),
                        &serde_json::json!({
                            "kind": "decision_card_updated",
                            "revision": rev,
                            "botId": bot_id,
                            "card": parked.card,
                            "bot": bot_summary_to_json(&parked.bot),
                        }),
                    );
                    self.emit_bots_updated();
                }
                return true;
            }
            CapabilityGateDecision::Allow => {}
        }

        // 3. Phase 1: Write-ahead SQLite WAL commit (`in_flight`) BEFORE invoking side effect.
        let _ = self.core.turn_store.record_tool_in_flight(
            bot_id,
            &call.id,
            turn_id,
            &call.name,
            effect,
            &args_json,
            &args_hash,
            effective_tainted,
            now_ms,
        );

        // Deterministic SIGKILL crash-injection boundary #1: after WAL intent, BEFORE side effect!
        wait_at_barrier("before_tool_exec").await;

        // 4. Phase 2: Execute the tool.
        let executed = self
            .execute_registered_tool(
                bot_id,
                turn_id,
                &call.id,
                &call.name,
                &call.arguments,
                effective_tainted,
            )
            .await;

        // Deterministic SIGKILL crash-injection boundary #2: AFTER side effect, BEFORE result commit!
        wait_at_barrier("after_tool_exec_before_commit").await;

        // 5. Phase 3: Durable result commit + optional memory receipt & document update broadcast.
        let _ = self.core.turn_store.record_tool_committed(
            bot_id,
            &call.id,
            turn_id,
            &call.name,
            &executed.result,
            executed.tainted_output,
            self.core.now_ms(),
        );
        if executed.documents_updated
            && let Ok(Some(bot)) = self.core.bot_store.get_bot(bot_id)
            && let Ok(docs) = self.load_documents(&bot)
        {
            self.emit_documents_updated(&bot, &docs);
        }
        if let Some(receipt) = executed.memory_receipt {
            self.push_live_activity(bot_id, receipt);
        }
        false
    }
}
