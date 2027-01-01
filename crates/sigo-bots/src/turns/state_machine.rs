mod parked;
mod summary;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::attachments::PicturesSeen;
use sigo_types::sync::MutexExt;

use super::http_tools::{name_calls, reason_not_to_run};
use super::store::CliSessionBasis;
use super::{
    Arc, AsyncMutex, BrainMessage, BrainToolSpec, CliCursorRecord, CliCursorResolution,
    FinishedCliSession, JUDGE_TURN_KIND, MAX_TOOL_STEPS_PER_TURN, McpToolExecutor, ModelToolCall,
    ProviderFailure, ProviderInvokeRequest, ProviderStepOutcome, ProviderStreamEvent,
    ResolvedBrainTarget, ToolCallFlow, ToolRunError, TurnContextError, TurnEngine,
    TurnMcpToolExecutor, TurnRecord, TurnReply, UnixMs, WAKE_TURN_KIND, compaction_trigger_tokens,
    compute_cli_cursor_prefix_hash, estimate_tokens, invoke_brain_provider, io,
    is_session_resume_failure, mpsc, request_images, tool_effect_for_name, wait_at_barrier,
};
use crate::turn_machine::{
    ToolCallStatus, ToolExecutionResultState, TurnEffect, TurnEvent, TurnSnapshot,
    step as machine_step,
};
use sigo_types::id::{BotId, CliSessionId, ConversationItemId, ToolCallId, TurnId};

/// How the tool calls of one step ended.
enum StepCalls {
    /// Each has its answer, and the model goes on with them.
    Answered,
    /// One waits for a person.
    Parked,
    /// The owner stopped the turn.
    Stopped,
}

impl TurnEngine {
    pub(super) async fn conversation_for_turn(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
    ) -> Result<TurnSnapshot, TurnContextError> {
        let store = &self.core.turn_store;
        let turn = store
            .get_turn(turn_id)
            .await?
            .filter(|turn| &turn.bot_id == bot_id)
            .ok_or_else(|| io::Error::other("Turn unavailable"))?;
        store
            .load_conversation_state(&turn.conversation_id)
            .await?
            .ok_or_else(|| io::Error::other("Conversation unavailable").into())
    }

    pub(super) async fn spawn_turn(
        &self,
        turn: TurnRecord,
        retry_item_id: Option<ConversationItemId>,
    ) {
        let engine = self.clone();
        let _ = self
            .supervisor
            .spawn_task(Box::pin(async move {
                engine.execute_turn_async(turn, retry_item_id, None).await;
            }))
            .await;
    }

    /// Applies the effects of a tool call the state machine let through: saves the write-ahead
    /// record, runs the tool, then saves its result. Nothing runs unless the record was saved.
    async fn run_recorded_tool(
        &self,
        next: TurnSnapshot,
        effects: &[TurnEffect],
    ) -> Result<(), ToolRunError> {
        let execution = effects.iter().find_map(|effect| match effect {
            TurnEffect::ExecuteTool {
                bot_id,
                turn_id,
                call_id,
                tool_name,
                args,
                tainted,
                ..
            } => Some((bot_id, turn_id, call_id, tool_name, args, *tainted)),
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
        let Some((bot_id, turn_id, call_id, tool_name, args, tainted)) = execution else {
            return Ok(());
        };

        // Deterministic SIGKILL crash-injection boundary #1: after WAL intent, BEFORE side effect!
        wait_at_barrier("before_tool_exec").await;

        let executed = self
            .execute_registered_tool(
                bot_id,
                turn_id,
                call_id,
                tool_name,
                args,
                tainted,
                next.conversation_kind,
            )
            .await;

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
        for entry in executed.activity {
            self.push_live_activity(bot_id, turn_id, entry).await;
        }
        Ok(())
    }

    pub(super) async fn finish_tool_run_error(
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
            local_failure(
                if matches!(err, ToolRunError::RoutineConnection { .. }) {
                    "routine_connection"
                } else {
                    "model_error"
                },
                err.to_string(),
            ),
        )
        .await;
    }

    /// Saves the Coding plan session of a step that ends in tool calls, so the next step resumes
    /// it with only the new tool results.
    async fn save_step_cursor(
        &self,
        turn: &TurnRecord,
        session: Option<FinishedCliSession<'_>>,
        system_prompt: &str,
        messages: &[BrainMessage],
    ) {
        let Some(session) = session else {
            return;
        };
        let prefix_hash = compute_cli_cursor_prefix_hash(session.basis(system_prompt), messages);
        let cursor = CliCursorRecord {
            bot_id: turn.bot_id.clone(),
            conversation_id: turn.conversation_id.clone(),
            adapter: session.adapter.to_owned(),
            compaction_epoch: session.compaction_epoch,
            cli_session_id: session.cli_session_id,
            synced_message_count: u32::try_from(messages.len()).unwrap_or(u32::MAX),
            prefix_hash,
            updated_at: self.core.now_ms(),
        };
        let store = &self.core.turn_store;
        let _ = store.upsert_cli_cursor(cursor, session.pictures).await;
    }

    /// Ends the turn `seen`, as the stopped step read it. The session goes on when it holds all that
    /// the next turn will read, and it has no message that joined the turn after this step began.
    async fn finish_stopped(
        &self,
        seen: &TurnRecord,
        kind: crate::ConversationKind,
        partial_text: String,
        session: Option<FinishedCliSession<'_>>,
    ) {
        let _admission = self.admission(&seen.conversation_id).lock_owned().await;
        let holds_all =
            is_in_conversation(seen, kind) && self.answers_what_it_saw(seen).await == Some(true);
        self.finish_aborted(
            &seen.bot_id,
            &seen.id,
            seen.started_at,
            partial_text,
            session.filter(|_| holds_all),
        )
        .await;
    }

    /// Runs a turn until it ends or waits for a person, then lets a wake-up that waited for it in.
    pub(super) fn execute_turn_async(
        &self,
        initial_turn: TurnRecord,
        retry_item_id: Option<ConversationItemId>,
        preapproved_call_id: Option<ToolCallId>,
    ) -> sigo_types::BoxFuture<'_, ()> {
        Box::pin(async move {
            let bot = initial_turn.bot_id.clone();
            let conversation = initial_turn.conversation_id.clone();
            let turn = initial_turn.id.clone();
            Box::pin(self.run_turn(initial_turn, retry_item_id, preapproved_call_id)).await;
            if self
                .turn_progress(&turn)
                .await
                .is_ok_and(|now| now.finished_at.is_some())
            {
                self.overheard.forget(&turn);
            }
            self.release_slot(&bot, &conversation).await;
            if let Ok(work) = &self.ports.local_tasks {
                work.attempts.look_again();
            }
        })
    }

    async fn register_turn(
        &self,
        turn: &TurnRecord,
    ) -> Option<(
        crate::ConversationKind,
        tokio_util::sync::CancellationToken,
        tokio::sync::watch::Sender<bool>,
        tokio::sync::watch::Receiver<bool>,
    )> {
        let _admission = self.admission(&turn.conversation_id).lock_owned().await;
        let store = &self.core.turn_store;
        let current = store.get_turn(&turn.id).await.ok().flatten()?;
        if current.status != "running" {
            return None;
        }
        let Ok(Some(kind)) = store
            .conversation_kind(&turn.bot_id, &turn.conversation_id)
            .await
        else {
            self.finish_failed(
                &turn.bot_id,
                &turn.id,
                turn.started_at,
                None,
                local_failure("model_error", "Conversation unavailable.".to_owned()),
            )
            .await;
            return None;
        };
        let token = self.active_turns_token.child_token();
        let (cancel_tx, cancel_rx) = self
            .supervisor
            .register(
                &turn.bot_id,
                &turn.conversation_id,
                kind,
                &turn.id,
                turn.started_at,
                token.is_cancelled(),
            )
            .await;
        self.emit_turn_started(turn);
        // A turn that waited in the queue starts here, and the list of Bots says that this one works.
        self.emit_bots_updated().await;
        Some((kind, token, cancel_tx, cancel_rx))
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

        let conversation = &initial_turn.conversation_id;
        let Some((kind, turn_token, cancel_tx, cancel_rx)) =
            self.register_turn(&initial_turn).await
        else {
            return;
        };

        let mut step_index = 0usize;
        let mut final_reply = String::new();

        loop {
            if self.end_silent_turn(&initial_turn).await {
                return;
            }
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

            let target = match self.resolve_turn_target(&bot_id, kind).await {
                Ok(target) => target,
                Err(failure) => {
                    self.finish_failed(
                        &bot_id,
                        &turn_id,
                        started_at,
                        retry_item_id.as_ref(),
                        local_failure("model_access", failure.to_string()),
                    )
                    .await;
                    return;
                }
            };
            let pictures = self.core.attachments.pictures_seen();
            let prepared = async {
                let turn = self.turn_progress(&turn_id).await?;
                let prompt = self
                    .prepare_turn_prompt(&target, conversation, kind, &turn, step_index == 1)
                    .await?;
                Ok::<_, TurnContextError>((turn, prompt))
            };
            let (turn, (system_prompt, messages, epoch)) = match prepared.await {
                Ok(prepared) => prepared,
                Err(err) => {
                    self.finish_failed(
                        &bot_id,
                        &turn_id,
                        started_at,
                        retry_item_id.as_ref(),
                        err.into(),
                    )
                    .await;
                    return;
                }
            };

            let tools = self.step_tools(kind, &turn, &target).await;
            let session = |id| finished_session(&target, id, epoch, &pictures, &tools);
            let run_parked = Arc::new(AsyncMutex::new(false));
            let mcp_executor: Option<Arc<dyn McpToolExecutor>> =
                if matches!(target, ResolvedBrainTarget::SubscriptionCli { .. }) {
                    Some(Arc::new(TurnMcpToolExecutor {
                        engine: self.clone(),
                        bot_id: bot_id.clone(),
                        turn_id: turn_id.clone(),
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
                        tools: tools.clone(),
                        cli_session_id: None,
                        mode_delta: false,
                        mcp_executor,
                        attachments: Arc::clone(&self.core.attachments),
                        state_dir: self.core.state_dir.clone(),
                        sessions: Some(self.core.sessions_of_turn(
                            conversation,
                            &pictures,
                            is_in_conversation(&turn, kind),
                        )),
                    },
                    epoch,
                    (&turn, kind),
                    &turn_token,
                    &cancel_tx,
                    &cancel_rx,
                )
                .await;

            if initial_turn.kind == "routine"
                && matches!(step_outcome, ProviderStepOutcome::Completed { .. })
            {
                wait_at_barrier("routine_before_report").await;
            }

            // A bridge call parked the turn and the CLI has now wound down. However it ended, the
            // answer to the card decides what happens next; only the user's Stop overrides that.
            let stopped_by_user = matches!(step_outcome, ProviderStepOutcome::Aborted { .. })
                && !turn_token.is_cancelled();
            let rejected_tool = matches!(&step_outcome, ProviderStepOutcome::Failed(failure)
                if failure.failure_code == super::adapters::UNEXPECTED_TOOL);
            if *run_parked.lock().await && !stopped_by_user && !rejected_tool {
                if let ProviderStepOutcome::Completed { cli_session_id, .. } = step_outcome {
                    self.save_step_cursor(
                        &initial_turn,
                        session(cli_session_id),
                        &system_prompt,
                        &messages,
                    )
                    .await;
                }
                self.keep_shown_text(&bot_id, &turn_id).await;
                self.release_active_turn_for_park(&bot_id, &turn_id).await;
                return;
            }

            if self
                .interrupted_inference(&initial_turn, &step_outcome)
                .await
            {
                self.release_active_turn_for_park(&bot_id, &turn_id).await;
                return;
            }

            if !rejected_tool
                && turn_token.is_cancelled()
                && resumes_after_shutdown(&initial_turn, kind, &step_outcome)
            {
                self.release_active_turn_for_park(&bot_id, &turn_id).await;
                return;
            }

            match step_outcome {
                ProviderStepOutcome::Aborted {
                    partial_text,
                    cli_session_id,
                } => {
                    let session = session(cli_session_id);
                    self.finish_stopped(&turn, kind, partial_text, session)
                        .await;
                    return;
                }
                ProviderStepOutcome::Failed(failure) => {
                    self.report_model_failure(&bot_id, &target, &failure).await;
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
                    ..
                } => {
                    let tool_calls = self
                        .calls_after_naming(&initial_turn, &text, tool_calls)
                        .await;
                    if !text.is_empty() {
                        final_reply = text;
                    }
                    if tool_calls.is_empty() {
                        let admission = self.admission(conversation).lock_owned().await;
                        let Some(answers) = self.answers_what_it_saw(&turn).await else {
                            // The owner may have read this answer. An API model answers again
                            // from the start, so its first answer gives way to that one.
                            if matches!(target, ResolvedBrainTarget::SubscriptionCli { .. }) {
                                self.keep_shown_text(&bot_id, &turn_id).await;
                            }
                            final_reply.clear();
                            continue;
                        };
                        if !answers {
                            final_reply.clear();
                        }
                        let cursor_update = session(cli_session_id.filter(|_| answers));
                        self.finish_done(
                            &bot_id,
                            &turn_id,
                            started_at,
                            &final_reply,
                            cursor_update,
                            admission,
                        )
                        .await;
                        return;
                    }

                    self.save_step_cursor(
                        &initial_turn,
                        session(cli_session_id),
                        &system_prompt,
                        &messages,
                    )
                    .await;

                    let stopped_by_user = || *cancel_rx.borrow() && !turn_token.is_cancelled();
                    let ran = self
                        .run_step_calls(
                            &initial_turn,
                            tool_calls,
                            preapproved_call_id.as_ref(),
                            stopped_by_user,
                        )
                        .await;
                    match ran {
                        Ok(StepCalls::Answered) => {}
                        Ok(StepCalls::Stopped) => {
                            self.finish_aborted(&bot_id, &turn_id, started_at, final_reply, None)
                                .await;
                            return;
                        }
                        Ok(StepCalls::Parked) => {
                            // Parked on human DecisionCard: clear live streaming state & drop lease!
                            self.keep_shown_text(&bot_id, &turn_id).await;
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

    /// Executes the tool calls of one step with capability gate and write-ahead idempotency.
    async fn run_step_calls(
        &self,
        turn: &TurnRecord,
        calls: Vec<ModelToolCall>,
        preapproved: Option<&ToolCallId>,
        stopped_by_user: impl Fn() -> bool,
    ) -> Result<StepCalls, ToolRunError> {
        let (bot_id, turn_id) = (&turn.bot_id, &turn.id);
        let mut parked = false;
        for call in calls {
            if stopped_by_user() {
                break;
            }
            if let Some(reason) = reason_not_to_run(&call, parked) {
                // The turn goes on without this record; the model only knows less.
                if let Err(error) = self
                    .answer_model_call(bot_id, turn_id, &call, reason, true)
                    .await
                {
                    tracing::warn!(%error, "A call that did not run was not recorded");
                }
                continue;
            }
            match self
                .run_model_call(bot_id, turn_id, call, preapproved)
                .await?
            {
                ToolCallFlow::Continue => {}
                ToolCallFlow::Parked => parked = true,
            }
        }
        Ok(if stopped_by_user() {
            StepCalls::Stopped
        } else if parked {
            StepCalls::Parked
        } else {
            StepCalls::Answered
        })
    }

    /// Only Runtime shutdown may leave a running owner turn for reconciliation.
    async fn interrupted_inference(
        &self,
        turn: &TurnRecord,
        outcome: &ProviderStepOutcome,
    ) -> bool {
        self.active_turns_token.is_cancelled()
            && matches!(outcome, ProviderStepOutcome::Aborted { .. })
            && turn.kind == "user"
            && self
                .core
                .turn_store
                .load_conversation_state(&turn.conversation_id)
                .await
                .is_ok_and(|state| state.is_some_and(|state| state.can_retry_model(&turn.id)))
    }

    /// Tells Model access what the provider said about the quota or the key.
    async fn report_model_failure(
        &self,
        bot_id: &BotId,
        target: &ResolvedBrainTarget,
        failure: &ProviderFailure,
    ) {
        match target {
            ResolvedBrainTarget::SubscriptionCli { cli_kind, .. } if failure.is_quota_exhausted => {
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
                    ma.report_credential_runtime_failure(credential_id, &failure.failure_code)
                        .await;
                }
            }
            _ => {}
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
                "conversationId": turn.conversation_id,
                "startedAt": started_at,
                "part": { "kind": "status", "id": "status", "status": "thinking" },
            }),
        );
    }

    async fn prepare_turn_prompt(
        &self,
        target: &ResolvedBrainTarget,
        conversation: &sigo_types::id::ConversationId,
        kind: crate::ConversationKind,
        turn: &TurnRecord,
        first_step: bool,
    ) -> Result<(String, Vec<BrainMessage>, u32), TurnContextError> {
        let (bot_id, turn_id) = (&turn.bot_id, &turn.id);
        let images = &self.core.attachments;
        let (mut system_prompt, mut messages, mut epoch) = self
            .build_turn_prompt(bot_id, conversation, kind, turn_id)
            .await?;
        request_images::choose(images, bot_id, target, &mut messages).await;
        // Automatic context compaction if transcript exceeds budget; rebuild prompt and
        // compaction epoch immediately so stale CLI session cursors are invalidated.
        if first_step {
            let usage = self
                .prompt_usage
                .lock_unpoisoned()
                .remove(conversation)
                .filter(|(reported_epoch, _)| *reported_epoch == epoch)
                .map(|(_, usage)| usage)
                .unwrap_or_default();
            let budget = compaction_trigger_tokens(usage.window);
            let tokens = usage.input.unwrap_or_else(|| {
                estimate_tokens(&system_prompt)
                    + messages
                        .iter()
                        .map(request_images::estimate_message_tokens)
                        .sum::<usize>()
            });
            if tokens > budget {
                match self
                    .run_compaction_checkpoint(conversation, Some(turn_id), None, budget)
                    .await
                {
                    Ok(_) => {
                        (system_prompt, messages, epoch) = self
                            .build_turn_prompt(bot_id, conversation, kind, turn_id)
                            .await?;
                        request_images::choose(images, bot_id, target, &mut messages).await;
                    }
                    Err(err @ TurnContextError::Limit(_)) => return Err(err),
                    Err(err) => tracing::warn!(%err,"Skipped automatic compaction"),
                }
            }
        }
        if turn.reply == TurnReply::Undecided && !kind.owner_talks() {
            system_prompt.push_str("\n\n");
            system_prompt.push_str(super::reply::INSTRUCTIONS);
        }

        Ok((system_prompt, messages, epoch))
    }

    async fn invoke_step(
        &self,
        mut request: ProviderInvokeRequest,
        epoch: u32,
        (turn, kind): (&TurnRecord, crate::ConversationKind),
        turn_token: &tokio_util::sync::CancellationToken,
        cancel_tx: &tokio::sync::watch::Sender<bool>,
        cancel_rx: &tokio::sync::watch::Receiver<bool>,
    ) -> ProviderStepOutcome {
        let turn_id = &turn.id;
        let conversation = &turn.conversation_id;
        let bot_id = &request.bot_id;
        let target = &request.target;
        let slots = super::shared_lock(&self.model_slots, bot_id);
        let reserve = async {
            match target {
                // An agent or the owner waits for each of these, and neither waits for the other.
                _ if kind == crate::ConversationKind::TASK => (None, None),
                ResolvedBrainTarget::SubscriptionCli { .. } => (Some(slots.write().await), None),
                ResolvedBrainTarget::HttpApi { .. } => (None, Some(slots.read().await)),
            }
        };
        let mut cancelled = cancel_rx.clone();
        let _slot = tokio::select! {
            guard = reserve => guard,
            () = turn_token.cancelled() => return ProviderStepOutcome::Aborted { partial_text: String::new(), cli_session_id: None },
            _ = cancelled.wait_for(|stop| *stop) => return ProviderStepOutcome::Aborted { partial_text: String::new(), cli_session_id: None },
        };
        if turn.kind == "user"
            && kind.owner_talks()
            && let Err(error) = self
                .core
                .turn_store
                .record_model_step(
                    turn_id,
                    matches!(target, ResolvedBrainTarget::HttpApi { .. }),
                )
                .await
        {
            return ProviderStepOutcome::Failed(local_failure("model_error", error.to_string()));
        }
        let system_prompt = &request.system_prompt;
        let messages = request.messages.clone();
        // Resolve durable 4-tuple SQLite session cursor for Coding plan CLIs.
        let (mode_delta, resume_session_id, send_messages) = match target {
            ResolvedBrainTarget::SubscriptionCli { .. } if !is_in_conversation(turn, kind) => {
                (false, None, messages.clone())
            }
            ResolvedBrainTarget::SubscriptionCli {
                adapter, model_id, ..
            } => match self
                .core
                .turn_store
                .resolve_cli_cursor(
                    conversation,
                    epoch,
                    CliSessionBasis {
                        adapter,
                        model_id,
                        system_prompt,
                        tools: &request.tools,
                    },
                    &messages,
                )
                .await
            {
                Ok(CliCursorResolution::Resume {
                    cli_session_id,
                    delta_start_index,
                }) if let Some(delta) = messages.get(delta_start_index..) => {
                    // A resumed CLI mutates its session before we can validate its events.
                    // Consume the cursor first so a crash or rejected call cannot replay it.
                    if self
                        .core
                        .turn_store
                        .delete_cli_cursor(conversation, adapter)
                        .await
                        .is_err()
                    {
                        return ProviderStepOutcome::Failed(local_failure(
                            "model_error",
                            "Sigo could not reset the agent session. Try again.".to_owned(),
                        ));
                    }
                    (true, Some(cli_session_id), delta.to_vec())
                }
                _ => (false, None, messages.clone()),
            },
            ResolvedBrainTarget::HttpApi { .. } => {
                let store = &self.core.turn_store;
                let calls = store.list_tool_calls_for_turn(bot_id, turn_id).await;
                let named = name_calls(messages.clone(), &calls.unwrap_or_default());
                (false, None, named)
            }
        };

        request.mode_delta = mode_delta;
        request.cli_session_id = resume_session_id;
        request.messages = send_messages;
        let mut retried_after_resume_error = false;
        loop {
            // Slow consumers apply backpressure to provider reads. Never discard text
            // deltas or tool events, and drain the receiver before finishing the step.
            let (ev_tx, ev_rx) = mpsc::channel::<ProviderStreamEvent>(64);
            let (engine, bot, turn_of_step) = (self.clone(), bot_id.clone(), turn_id.clone());
            let shows_text = is_in_conversation(turn, kind);
            let was_read = Arc::new(AtomicBool::new(false));
            let reads = Arc::clone(&was_read);
            let stream_task = self
                .supervisor
                .spawn_task(Box::pin(async move {
                    engine
                        .show_progress(&bot, &turn_of_step, shows_text, ev_rx, &reads)
                        .await;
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
            // or invalid, purge the stale SQLite cursor and retry once in fresh seed mode. Not after
            // the owner read a part of an answer: the new session would write another one below it.
            if request.mode_delta
                && !was_read.load(Ordering::Relaxed)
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
                    .delete_cli_cursor(conversation, adapter)
                    .await;
                request.mode_delta = false;
                request.cli_session_id = None;
                request.messages.clone_from(&messages);
                retried_after_resume_error = true;
                continue;
            }
            if let ProviderStepOutcome::Completed { usage, .. } = &step_outcome {
                self.prompt_usage
                    .lock_unpoisoned()
                    .insert(conversation.clone(), (epoch, *usage));
            }
            return step_outcome;
        }
    }

    /// Passes on what a step says, until it is over. Text is saved before a device gets it, in pieces
    /// of what came within [`TEXT_PAUSE`]. Clients pace it themselves.
    async fn show_progress(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        shows_text: bool,
        mut events: mpsc::Receiver<ProviderStreamEvent>,
        was_read: &AtomicBool,
    ) {
        let mut next_text = tokio::time::Instant::now();
        let mut read_ahead = None;
        loop {
            let event = match read_ahead.take() {
                Some(event) => event,
                None => match events.recv().await {
                    Some(event) => event,
                    None => return,
                },
            };
            let ProviderStreamEvent::TextDelta(mut text) = event else {
                self.apply_provider_stream_event(bot_id, turn_id, event)
                    .await;
                continue;
            };
            if !shows_text {
                continue;
            }
            // The first words do not wait.
            while let Ok(Some(event)) = tokio::time::timeout_at(next_text, events.recv()).await {
                match event {
                    ProviderStreamEvent::TextDelta(more) => text.push_str(&more),
                    event => {
                        read_ahead = Some(event);
                        break;
                    }
                }
            }
            next_text = tokio::time::Instant::now() + TEXT_PAUSE;
            was_read.store(true, Ordering::Relaxed);
            let saved = self
                .core
                .turn_store
                .append_shown_text(turn_id, text.clone());
            if let Err(error) = saved.await {
                tracing::warn!(turn = %turn_id, %error, "Shown text would not survive a crash");
            }
            self.apply_provider_stream_event(bot_id, turn_id, ProviderStreamEvent::TextDelta(text))
                .await;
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
        snapshot: TurnSnapshot,
    ) -> Result<ToolCallFlow, ToolRunError> {
        let now_ms = self.core.now_ms();
        let store = &self.core.turn_store;
        let not_run = |reason: TurnContextError| ToolRunError::NotRun {
            tool: call.name.clone(),
            reason,
        };

        let Some(effect) = tool_effect_for_name(&call.name) else {
            let reason = format!("Tool '{}' is not allowed on Bot brain path.", call.name);
            return self
                .answer_model_call(bot_id, turn_id, &call, reason, true)
                .await;
        };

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

        self.run_recorded_tool(next, &effects).await?;
        Ok(ToolCallFlow::Continue)
    }
}

/// At most this often a turn saves and sends its text.
const TEXT_PAUSE: std::time::Duration = std::time::Duration::from_millis(100);

/// The Coding plan session that the last step leaves behind.
fn finished_session<'a>(
    target: &'a ResolvedBrainTarget,
    session: Option<CliSessionId>,
    compaction_epoch: u32,
    pictures: &PicturesSeen,
    tools: &'a [BrainToolSpec],
) -> Option<FinishedCliSession<'a>> {
    let ResolvedBrainTarget::SubscriptionCli {
        adapter, model_id, ..
    } = target
    else {
        return None;
    };
    let cli_session_id = session.filter(|session| !session.as_str().is_empty())?;
    Some(FinishedCliSession {
        target,
        adapter,
        model_id,
        cli_session_id,
        compaction_epoch,
        pictures: pictures.clone(),
        tools,
    })
}

impl From<TurnContextError> for ProviderFailure {
    fn from(error: TurnContextError) -> Self {
        match error {
            TurnContextError::Limit(failure) => *failure,
            other => local_failure("model_error", other.to_string()),
        }
    }
}

/// Whether the turn is part of what the owner reads. A judgement is not: it has a session of its own, so the one of
/// the conversation stays warm, and what it writes is not shown.
fn is_in_conversation(turn: &TurnRecord, kind: crate::ConversationKind) -> bool {
    turn.reply.is_known() || !kind.owner_talks()
}

/// An interrupted unattended turn resumes on startup. Outside turns can also resume
/// because they can only read or propose.
fn resumes_after_shutdown(
    turn: &TurnRecord,
    kind: crate::ConversationKind,
    outcome: &ProviderStepOutcome,
) -> bool {
    let retryable = matches!(
        turn.kind.as_str(),
        WAKE_TURN_KIND | JUDGE_TURN_KIND | "routine"
    ) || kind.is_outside();
    retryable && !matches!(outcome, ProviderStepOutcome::Completed { .. })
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
