mod background;
mod parked;
mod room;
mod summary;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::attachments::PicturesSeen;
pub(super) use background::Summaries;
pub(super) use room::{CONTEXT_FULL, LastRequest, full_context_words};

use super::http_tools::{name_calls, reason_not_to_run};
use super::joining::TurnJoining;
use super::system_prompt::SystemPrompt;
use super::{
    Arc, AsyncMutex, BrainMessage, BrainToolSpec, CliCursorRecord, FailureCode, FinishedCliSession,
    JUDGE_TURN_KIND, MAX_TOOL_STEPS_PER_TURN, McpToolExecutor, ModelToolCall, ProviderFailure,
    ProviderInvokeRequest, ProviderStepOutcome, ProviderStreamEvent, ResolvedBrainTarget,
    ToolCallFlow, ToolIdempotencyRecord, ToolRunError, TurnContextError, TurnEngine,
    TurnMcpToolExecutor, TurnRecord, TurnReply, UnixMs, WAKE_TURN_KIND, compaction_trigger_tokens,
    compute_cli_cursor_prefix_hash, estimate_tokens, invoke_brain_provider, io,
    is_session_resume_failure, mpsc, request_images, tool_effect_for_name, wait_at_barrier,
};
use crate::memory::HeldMemory;
use crate::turn_machine::{
    ToolCallStatus, ToolExecutionResultState, TurnEffect, TurnEvent, TurnSnapshot,
    step as machine_step,
};
use sigo_types::id::{BotId, CliSessionId, ConversationId, ConversationItemId, TurnId};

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
                    FailureCode::RoutineConnection
                } else {
                    FailureCode::ModelError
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
        system_prompt: &SystemPrompt,
        messages: &[BrainMessage],
    ) {
        let Some(session) = session else {
            return;
        };
        let prompt = system_prompt.with_memory(&session.memory.begun_with);
        let prefix_hash = compute_cli_cursor_prefix_hash(session.basis(&prompt), messages);
        let cursor = CliCursorRecord {
            bot_id: turn.bot_id.clone(),
            conversation_id: turn.conversation_id.clone(),
            adapter: session.adapter.to_owned(),
            compaction_epoch: session.compaction_epoch,
            cli_session_id: session.cli_session_id,
            synced_message_count: u32::try_from(messages.len()).unwrap_or(u32::MAX),
            prefix_hash,
            updated_at: self.core.now_ms(),
            memory: session.memory,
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
    /// `waiting` is the call that a card held back and that may run now.
    pub(super) fn execute_turn_async(
        &self,
        initial_turn: TurnRecord,
        retry_item_id: Option<ConversationItemId>,
        waiting: Option<ToolIdempotencyRecord>,
    ) -> sigo_types::BoxFuture<'_, ()> {
        Box::pin(async move {
            let bot = initial_turn.bot_id.clone();
            let conversation = initial_turn.conversation_id.clone();
            let turn = initial_turn.id.clone();
            let ended = initial_turn.clone();
            Box::pin(self.run_turn(initial_turn, retry_item_id, waiting)).await;
            if self
                .turn_progress(&turn)
                .await
                .is_ok_and(|now| now.finished_at.is_some())
            {
                self.overheard.forget(&turn);
            }
            self.tidy_up_after(&ended).await;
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
                local_failure(
                    FailureCode::ModelError,
                    "Conversation unavailable.".to_owned(),
                ),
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
        waiting: Option<ToolIdempotencyRecord>,
    ) {
        let _lease = self.core.activity.acquire_lease();
        let (bot_id, turn_id) = (initial_turn.bot_id.clone(), initial_turn.id.clone());
        let started_at = initial_turn.started_at;

        let conversation = &initial_turn.conversation_id;
        let Some((kind, turn_token, cancel_tx, cancel_rx)) =
            self.register_turn(&initial_turn).await
        else {
            return;
        };

        if let Some(call) = waiting
            && !self
                .has_run_waiting_call(&initial_turn, &call, retry_item_id.as_ref())
                .await
        {
            return;
        }

        // Another model is for the next turn. This one ends with the model, and the key, that it began with.
        let target = self.resolve_turn_target(&bot_id, kind).await;
        let mut step_index = 0usize;
        let mut final_reply = String::new();

        loop {
            if self.end_silent_turn(&initial_turn).await {
                return;
            }
            step_index += 1;
            if step_index > 1 {
                self.take_waiting(&initial_turn, kind).await;
            }
            if step_index > MAX_TOOL_STEPS_PER_TURN {
                self.finish_failed(
                    &bot_id,
                    &turn_id,
                    started_at,
                    retry_item_id.as_ref(),
                    local_failure(
                        FailureCode::ModelError,
                        "Bot exceeded maximum tool execution steps in a single turn.".to_owned(),
                    ),
                )
                .await;
                return;
            }

            let pictures = self.core.attachments.pictures_seen();
            let prepared = async {
                let target = target.as_ref();
                let target = target
                    .map_err(|error| local_failure(FailureCode::ModelAccess, error.to_string()))?;
                let turn = self.turn_progress(&turn_id).await;
                let turn = turn.map_err(TurnContextError::from)?;
                let prompt = self
                    .prepare_turn_prompt(
                        target,
                        conversation,
                        kind,
                        &turn,
                        (step_index == 1).then(|| stopped(&turn_token, cancel_rx.clone())),
                    )
                    .await?;
                Ok::<_, ProviderFailure>((target, turn, prompt))
            };
            let (target, turn, (system_prompt, messages, epoch)) = match prepared.await {
                Ok(prepared) => prepared,
                Err(failure) => {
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
            };

            let tools = self.step_tools(kind, &turn, target).await;
            let mut memory = system_prompt.memory();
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

            let joining = self.joining(&turn, kind, target);
            let step_outcome = self
                .invoke_step(
                    ProviderInvokeRequest {
                        bot_id: bot_id.clone(),
                        target: target.clone(),
                        system_prompt: system_prompt.to_string(),
                        messages: messages.clone(),
                        tools: tools.clone(),
                        cli_session_id: None,
                        mode_delta: false,
                        mcp_executor,
                        joining: joining.clone().map(TurnJoining::as_port),
                        attachments: Arc::clone(&self.core.attachments),
                        state_dir: self.core.state_dir.clone(),
                        sessions: Some(self.core.sessions_of_turn(
                            conversation,
                            &pictures,
                            is_in_conversation(&turn, kind),
                        )),
                        codex: Arc::clone(&self.core.codex),
                    },
                    (&system_prompt, epoch, &mut memory),
                    (&turn, kind),
                    &turn_token,
                    &cancel_tx,
                    &cancel_rx,
                )
                .await;

            let turn = TurnJoining::read_by(joining.as_deref(), turn);
            let session = |id| finished_session(target, id, (epoch, &memory), &pictures, &tools);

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
                if failure.failure_code == FailureCode::UnexpectedTool);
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
                self.park_on_decision(&bot_id, &turn_id).await;
                return;
            }

            if self
                .interrupted_inference(&initial_turn, &step_outcome)
                .await
                || (!rejected_tool
                    && turn_token.is_cancelled()
                    && resumes_after_shutdown(&initial_turn, kind, &step_outcome))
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
                ProviderStepOutcome::Failed(mut failure) => {
                    failure.target = Some(Box::new(target.clone()));
                    self.report_model_failure(&bot_id, &failure).await;
                    let context = (&*system_prompt.to_string(), &*messages, epoch);
                    let failure = self
                        .name_full_context(conversation, target, context, failure)
                        .await;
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
                            self.keep_overtaken_answer(target, &bot_id, &turn_id).await;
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
                        .run_step_calls(&initial_turn, tool_calls, stopped_by_user)
                        .await;
                    match ran {
                        Ok(StepCalls::Answered) => {}
                        Ok(StepCalls::Stopped) => {
                            self.finish_aborted(&bot_id, &turn_id, started_at, final_reply, None)
                                .await;
                            return;
                        }
                        Ok(StepCalls::Parked) => {
                            self.park_on_decision(&bot_id, &turn_id).await;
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
            match self.run_model_call(bot_id, turn_id, call).await? {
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
    async fn report_model_failure(&self, bot_id: &BotId, failure: &ProviderFailure) {
        let Some(target) = failure.target.as_deref() else {
            return;
        };
        match target {
            ResolvedBrainTarget::SubscriptionCli {
                cli_kind, model_id, ..
            } if failure.is_quota_exhausted => {
                if let Some(ref ma) = self.ports.model_access {
                    ma.report_cli_quota_exhausted(
                        cli_kind,
                        failure.limit_is_of_model.then_some(model_id),
                        &failure.summary,
                        failure.resets_at.map(UnixMs),
                        vec![bot_id.clone()],
                    )
                    .await;
                }
            }
            ResolvedBrainTarget::SubscriptionCli { .. }
                if failure.failure_code == FailureCode::AuthFailed =>
            {
                self.report_signed_out(target).await;
            }
            ResolvedBrainTarget::HttpApi { credential_id, .. } if failure.is_quota_exhausted => {
                if let Some(ref ma) = self.ports.model_access {
                    ma.report_credential_limit(
                        credential_id,
                        &failure.summary,
                        failure.resets_at.map(UnixMs),
                        vec![bot_id.clone()],
                    )
                    .await;
                }
            }
            ResolvedBrainTarget::HttpApi { credential_id, .. }
                if matches!(
                    failure.failure_code,
                    FailureCode::InvalidKey | FailureCode::OutOfCredit
                ) =>
            {
                if let Some(ref ma) = self.ports.model_access {
                    ma.report_credential_runtime_failure(
                        credential_id,
                        failure.failure_code.as_str(),
                    )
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
        conversation: &ConversationId,
        kind: crate::ConversationKind,
        turn: &TurnRecord,
        stop: Option<impl Future<Output = ()> + Send>,
    ) -> Result<(SystemPrompt, Vec<BrainMessage>, u32), TurnContextError> {
        let (bot_id, turn_id) = (&turn.bot_id, &turn.id);
        let images = &self.core.attachments;
        let (mut system_prompt, mut messages, mut epoch) = self
            .build_turn_prompt(bot_id, conversation, kind, turn_id)
            .await?;
        request_images::choose(images, bot_id, target, &mut messages).await;
        // Rebuild the prompt and its epoch after a compaction, so that stale CLI session cursors are
        // invalidated.
        if let Some(stop) = stop
            && self
                .make_room(
                    turn,
                    target,
                    (&system_prompt.to_string(), &messages, epoch),
                    stop,
                )
                .await?
        {
            (system_prompt, messages, epoch) = self
                .build_turn_prompt(bot_id, conversation, kind, turn_id)
                .await?;
            request_images::choose(images, bot_id, target, &mut messages).await;
        }
        if turn.reply == TurnReply::Undecided && !kind.owner_talks() {
            system_prompt.push(super::reply::INSTRUCTIONS);
        }

        Ok((system_prompt, messages, epoch))
    }

    /// Leaves in `memory` what the session of the step knows of the memory.
    async fn invoke_step(
        &self,
        mut request: ProviderInvokeRequest,
        (system_prompt, epoch, memory): (&SystemPrompt, u32, &mut HeldMemory),
        (turn, kind): (&TurnRecord, crate::ConversationKind),
        turn_token: &tokio_util::sync::CancellationToken,
        cancel_tx: &tokio::sync::watch::Sender<bool>,
        cancel_rx: &tokio::sync::watch::Receiver<bool>,
    ) -> ProviderStepOutcome {
        let turn_id = &turn.id;
        let conversation = &turn.conversation_id;
        let bot_id = &request.bot_id;
        let target = &request.target;
        // Turns of other conversations run beside this one, also with the same CLI and account (SIGO-1577,
        // ADR-0032). Not verified: what happens when a CLI renews its sign-in while several sessions run.
        // Claude Code has a lock between its processes for that, as its changelog says, and all threads of
        // Codex are in one process, which renews once. Of Antigravity nothing is known.
        //
        // Two processes must not write to one session. A judgement has a session of its own.
        let session = super::shared_lock(&self.sessions, conversation);
        let reserve = async {
            if is_in_conversation(turn, kind) {
                Some(session.lock().await)
            } else {
                None
            }
        };
        let mut cancelled = cancel_rx.clone();
        let _session = tokio::select! {
            guard = reserve => guard,
            () = turn_token.cancelled() => return ProviderStepOutcome::Aborted { partial_text: String::new(), cli_session_id: None },
            _ = cancelled.wait_for(|stop| *stop) => return ProviderStepOutcome::Aborted { partial_text: String::new(), cli_session_id: None },
        };
        let store = &self.core.turn_store;
        let http = matches!(target, ResolvedBrainTarget::HttpApi { .. });
        let recorded = match turn.kind.as_str() {
            "user" if kind.owner_talks() => store.record_model_step(turn_id, http).await,
            "user" => store.mark_asked(turn_id).await,
            _ => Ok(()),
        };
        if let Err(error) = recorded {
            return ProviderStepOutcome::Failed(local_failure(
                FailureCode::ModelError,
                error.to_string(),
            ));
        }
        let messages = request.messages.clone();
        // A model that begins with the whole conversation has heard of no change of the memory.
        let gone = system_prompt.no_longer_holds(&messages);
        let all = || gone.iter().chain(&messages).cloned().collect::<Vec<_>>();
        // Resolve durable 4-tuple SQLite session cursor for Coding plan CLIs.
        let (mode_delta, resume_session_id, send_messages) = match target {
            ResolvedBrainTarget::SubscriptionCli { .. } if !is_in_conversation(turn, kind) => {
                (false, None, all())
            }
            ResolvedBrainTarget::SubscriptionCli {
                adapter, model_id, ..
            } => match self
                .session_to_go_on(
                    conversation,
                    epoch,
                    system_prompt,
                    (adapter, model_id, &request.tools),
                    &messages,
                )
                .await
            {
                Some((cli_session_id, delta_start_index, going_on))
                    if let Some(delta) = messages.get(delta_start_index..) =>
                {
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
                            FailureCode::ModelError,
                            "Sigo could not reset the agent session. Try again.".to_owned(),
                        ));
                    }
                    request.system_prompt = going_on.prompt;
                    *memory = going_on.memory;
                    let new = going_on.update.into_iter().chain(delta.iter().cloned());
                    (true, Some(cli_session_id), new.collect())
                }
                _ => (false, None, all()),
            },
            ResolvedBrainTarget::HttpApi { .. } => {
                let store = &self.core.turn_store;
                let calls = store.list_tool_calls_for_turn(bot_id, turn_id).await;
                // Only the system prompt has a place for it there.
                if let Some(gone) = &gone {
                    request.system_prompt = format!("{}\n\n{}", request.system_prompt, gone.text);
                }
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
            // or invalid, purge the stale SQLite cursor and retry once in fresh seed mode.
            // The same for a new session that was prepared and is gone. Not after the owner read a
            // part of an answer: the new session would write another one below it.
            if !retried_after_resume_error
                && !was_read.load(Ordering::Relaxed)
                && let ProviderStepOutcome::Failed(ref failure) = step_outcome
                && (request.mode_delta || failure.failure_code == FailureCode::SessionLost)
                && !failure.is_quota_exhausted
                && failure.failure_code != FailureCode::AuthFailed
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
                request.messages = all();
                request.system_prompt = system_prompt.to_string();
                *memory = system_prompt.memory();
                retried_after_resume_error = true;
                continue;
            }
            if let ProviderStepOutcome::Completed { usage, .. } = &step_outcome {
                self.note_usage(conversation, target, epoch, *usage);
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
            approved_for_call: false,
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

/// Ends when the owner stops the turn or the Runtime shuts down.
async fn stopped(
    turn: &tokio_util::sync::CancellationToken,
    mut cancelled: tokio::sync::watch::Receiver<bool>,
) {
    tokio::select! {
        () = turn.cancelled() => {}
        _ = cancelled.wait_for(|stop| *stop) => {}
    }
}

/// The Coding plan session that the last step leaves behind.
fn finished_session<'a>(
    target: &'a ResolvedBrainTarget,
    session: Option<CliSessionId>,
    (compaction_epoch, memory): (u32, &HeldMemory),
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
        memory: memory.clone(),
    })
}

impl From<TurnContextError> for ProviderFailure {
    fn from(error: TurnContextError) -> Self {
        match error {
            TurnContextError::Model(failure) => *failure,
            full @ TurnContextError::Full => {
                local_failure(FailureCode::ContextFull, full.to_string())
            }
            other => local_failure(FailureCode::ModelError, other.to_string()),
        }
    }
}

/// Whether the turn is part of what the owner reads. A judgement is not: it has a session of its own, so the one of
/// the conversation stays warm, and what it writes is not shown.
pub(super) fn is_in_conversation(turn: &TurnRecord, kind: crate::ConversationKind) -> bool {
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

fn local_failure(code: FailureCode, summary: String) -> ProviderFailure {
    ProviderFailure {
        failure_code: code,
        summary,
        agent_name: None,
        agent_label: None,
        output_tail: Vec::new(),
        is_quota_exhausted: false,
        limit_is_of_model: false,
        resets_at: None,
        target: None,
    }
}
