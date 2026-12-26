use super::{
    AgentStatusState, Arc, BotLivePreviewSpec, BotSummary, BotTask, BotTerminalRef,
    CaptureWorktreeDiffOptions, CommitDeliveryProofInput, InsertDelegatedInput, InsertRunInput,
    MutexExt, Path, RunInterruptionDecision, RunPatch, RunRequest, SpawnRunInput, StartRunError,
    TaskCoordinator, TaskPatch, Terminal, Value, add_release, bot_item_to_json,
    bot_summary_to_json, capture_worktree_diff, evaluate_run_interruption, extract_terminal_status,
    is_terminal_finished, short_hex_12,
};
use crate::presets::is_valid_agent_driver;
use sigo_types::id::{BotId, CoreId, RunId, TaskId};
use sigo_types::patch::Patch;

impl TaskCoordinator {
    pub async fn start_run_for_task(
        self: &Arc<Self>,
        task_id: &TaskId,
        command: Option<&str>,
        cwd: Option<&str>,
        branch: Option<&str>,
    ) -> Result<Option<(BotTask, BotSummary)>, StartRunError> {
        let Some(task) = self.task_store.get_task(task_id).await? else {
            return Ok(None);
        };
        let Some(bot) = self.core.bot_store.get_bot(&task.bot_id).await? else {
            return Ok(None);
        };

        let attempt = task.attempt_count + 1;
        let run_id: RunId = format!("run_{}", short_hex_12())
            .parse()
            .map_err(|err| sigo_store::StoreError::Io(std::io::Error::other(err)))?;
        let started_at = self.core.now_ms();

        let spawned = Box::pin(self.supervisor.spawn_run(SpawnRunInput {
            bot_id: task.bot_id.clone(),
            task_id: task.id.clone(),
            task_number: task.number,
            run_id: run_id.clone(),
            title: task.title.clone(),
            agent_driver: bot.agent_driver.clone(),
            command: command.map(ToOwned::to_owned),
            cwd: cwd.map(ToOwned::to_owned),
            branch: branch.map(ToOwned::to_owned),
        }))
        .await?;

        let core_id = spawned.core_id.clone();
        let address = spawned.terminal_address.clone();
        let terminal_ref = BotTerminalRef {
            environment_id: self.core.environment_id.clone(),
            core_id: core_id.clone(),
            address: address.clone(),
            space_id: None,
        };

        let ts = &self.task_store;
        let run_input = InsertRunInput {
            id: run_id,
            task_id: task.id.clone(),
            bot_id: task.bot_id.clone(),
            attempt,
            core_id: core_id.clone(),
            terminal_address: address.clone(),
            space_id: None,
            worktree_path: spawned.worktree_path,
            repo_root: spawned.repo_root,
            branch: spawned.branch,
            command: Some(spawned.command),
            started_at,
        };
        let (updated_task, _run, updated_bot) =
            ts.attach_spawned_run(run_input, terminal_ref).await?;

        self.emit_bot_and_task(&updated_bot, &updated_task).await;
        self.refresh_active_lease().await;

        // Probe immediately after SQLite commit so ultra-fast commands (e.g. `exit 2`) can never
        // race ahead of `attach_spawned_run` and lose their `Finished` event!
        let sup = Arc::clone(&self.supervisor);
        self.tracker.spawn(async move {
            sup.reconcile_terminal(&core_id, &address).await;
        });

        Ok(Some((updated_task, updated_bot)))
    }

    pub(super) async fn handle_terminal_fact(
        self: &Arc<Self>,
        core_id: &CoreId,
        terminal: Terminal,
    ) {
        let Ok(Some(run)) = self
            .task_store
            .find_run_by_terminal(core_id, &terminal.address)
            .await
        else {
            return;
        };
        if matches!(run.status.as_str(), "succeeded" | "failed" | "canceled") {
            return;
        }

        if is_terminal_finished(&terminal) {
            if terminal.exit_code == Some(0) {
                self.handle_run_succeeded(&run.id, None).await;
            } else {
                let reason = match terminal.exit_code {
                    Some(code) => format!("Task process exited with code {code}"),
                    None => "Task process exited unexpectedly".to_owned(),
                };
                self.handle_run_failure(&run.id, &reason, None).await;
            }
            return;
        }

        let (state_opt, msg_opt, status_ms) = extract_terminal_status(&terminal);
        match state_opt {
            Some(AgentStatusState::Blocked) => {
                let mut prompt_text = msg_opt.map_or("", str::trim).to_owned();
                if prompt_text.is_empty() {
                    let tail = self
                        .supervisor
                        .read_run_tail(core_id, &terminal.address, 8)
                        .await;
                    let non_empty: Vec<&str> = tail
                        .iter()
                        .map(String::as_str)
                        .filter(|l| !l.trim().is_empty())
                        .collect();
                    let start = non_empty.len().saturating_sub(3);
                    non_empty
                        .get(start..)
                        .unwrap_or_default()
                        .join("\n")
                        .trim()
                        .clone_into(&mut prompt_text);
                }
                if prompt_text.is_empty() {
                    "Waiting for confirmation to continue.".clone_into(&mut prompt_text);
                }
                let prefix: String = prompt_text.chars().take(160).collect();
                let prompt_key = format!("{status_ms}:{prefix}");
                if run.last_prompt_key.as_deref() == Some(prompt_key.as_str()) {
                    return;
                }
                let asked = self
                    .supervisor
                    .read_run_asked(
                        core_id,
                        &terminal.address,
                        msg_opt.map(str::trim).filter(|s| !s.is_empty()),
                        i64::try_from(status_ms).ok().filter(|ms| *ms > 0),
                    )
                    .await;
                let (full_prompt, request) = if let Some((asked_q, a)) = asked {
                    let combined = if prompt_text.contains(&asked_q) {
                        prompt_text
                    } else {
                        format!("{asked_q}\n{prompt_text}")
                    };
                    (combined, RunRequest::Asked(Box::new(a)))
                } else {
                    let app = terminal.status.as_ref().and_then(|s| s.app.as_deref());
                    let request = if app.is_some_and(is_valid_agent_driver) {
                        RunRequest::Unreadable { agent: true }
                    } else if msg_opt.is_some_and(|msg| !msg.trim().is_empty()) {
                        RunRequest::Said
                    } else {
                        RunRequest::Unreadable { agent: false }
                    };
                    (prompt_text, request)
                };
                self.handle_run_interruption(&run.id, &full_prompt, &prompt_key, request)
                    .await;
            }
            Some(AgentStatusState::Error) => {
                let reason = msg_opt
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Coding agent reported an error");
                self.handle_run_failure(&run.id, reason, None).await;
            }
            _ => {}
        }
    }

    pub(super) async fn handle_terminal_lost(self: &Arc<Self>, core_id: &CoreId, address: &str) {
        let Ok(Some(run)) = self.task_store.find_run_by_terminal(core_id, address).await else {
            return;
        };
        if matches!(run.status.as_str(), "succeeded" | "failed" | "canceled") {
            return;
        }
        self.handle_run_failure(
            &run.id,
            "Task terminal exited or was removed while disconnected",
            None,
        )
        .await;
    }

    pub(super) async fn handle_run_interruption(
        self: &Arc<Self>,
        run_id: &RunId,
        prompt_text: &str,
        prompt_key: &str,
        request: RunRequest,
    ) {
        let Ok(Some(run)) = self.task_store.get_run(run_id).await else {
            return;
        };
        if matches!(run.status.as_str(), "succeeded" | "failed" | "canceled") {
            return;
        }
        if run.last_prompt_key.as_deref() == Some(prompt_key) {
            return;
        }
        let Ok(Some(task)) = self.task_store.get_task(&run.task_id).await else {
            return;
        };
        let Ok(Some(bot)) = self.core.bot_store.get_bot(&run.bot_id).await else {
            return;
        };

        let now_ms = self.core.now_ms();
        let run_elapsed_ms = (now_ms - run.started_at).max(0);
        let _ = self
            .task_store
            .update_run(
                &run.id,
                RunPatch {
                    status: Some("blocked".to_owned()),
                    last_prompt_key: Patch::Set(Some(prompt_key.to_owned())),
                    ..Default::default()
                },
            )
            .await;

        let terminal_ref = BotTerminalRef {
            environment_id: self.core.environment_id.clone(),
            core_id: run.core_id.clone(),
            address: run.terminal_address.clone(),
            space_id: run.space_id.clone(),
        };

        let decision = evaluate_run_interruption(
            &bot.autonomy_level,
            &bot.guardrails,
            prompt_text,
            run_elapsed_ms,
            &request,
        );

        match decision {
            RunInterruptionDecision::Delegate {
                question,
                answer,
                keys,
                policy_reason,
            } => {
                let _ = match keys {
                    Some(ref seq) => {
                        self.supervisor
                            .send_run_keys(&terminal_ref, seq, None)
                            .await
                    }
                    None => self.supervisor.send_run_input(&terminal_ref, &answer).await,
                };
                let _ = self
                    .task_store
                    .update_run(
                        &run.id,
                        RunPatch {
                            status: Some("running".to_owned()),
                            ..Default::default()
                        },
                    )
                    .await;

                let ts = &self.task_store;
                let del_input = InsertDelegatedInput {
                    bot_id: task.bot_id.clone(),
                    task_id: task.id.clone(),
                    task_number: task.number,
                    run_id: Some(run.id.clone()),
                    question,
                    answer,
                    policy_reason,
                    created_at: now_ms,
                };
                if let Ok(Some((delegated, item, latest_bot))) =
                    ts.record_delegated_answer(del_input, run_elapsed_ms).await
                {
                    let rev = self.core.next_revision();
                    self.core.emit_event(
                        "conversation_item",
                        rev,
                        Some(&task.bot_id),
                        &serde_json::json!({
                            "kind": "conversation_item",
                            "revision": rev,
                            "botId": bot.id,
                            "item": bot_item_to_json(&item),
                        }),
                    );
                    let rev2 = self.core.next_revision();
                    self.core.emit_event(
                        "delegated_answer_updated",
                        rev2,
                        Some(&task.bot_id),
                        &serde_json::json!({
                            "kind": "delegated_answer_updated",
                            "revision": rev2,
                            "botId": bot.id,
                            "delegatedAnswer": delegated,
                            "bot": bot_summary_to_json(&latest_bot),
                        }),
                    );
                    self.core.emit_bots_updated().await;
                }
            }
            RunInterruptionDecision::Guardrail {
                rule_id,
                rule_label,
                releases,
                detail,
            } => {
                let mut payload = serde_json::json!({
                    "taskId": task.id,
                    "taskNumber": task.number,
                    "title": task.title,
                    "ruleId": rule_id,
                    "ruleLabel": rule_label,
                    "detail": detail,
                    "terminalRef": terminal_ref,
                    "runId": run.id,
                });
                add_release(&mut payload, releases.as_ref(), &request);
                let intent_key = format!("{}:{prompt_key}:{rule_id}", run.id);
                self.open_and_broadcast_card(
                    &task.bot_id,
                    "guardrail",
                    &intent_key,
                    payload,
                    now_ms,
                )
                .await;
            }
            RunInterruptionDecision::Question { prompt, options } => {
                let mut payload = serde_json::json!({
                    "taskId": task.id,
                    "taskNumber": task.number,
                    "title": task.title,
                    "prompt": prompt,
                    "options": options,
                    "allowFreeText": true,
                    "terminalRef": terminal_ref,
                    "runId": run.id,
                });
                if let RunRequest::Asked(a) = request
                    && let Some(obj) = payload.as_object_mut()
                {
                    if let Some(header) = a.header {
                        obj.insert("header".to_owned(), Value::String(header));
                    }
                    if let Some(questions) = a.questions {
                        obj.insert("questions".to_owned(), serde_json::json!(questions));
                    }
                    if let Some(start) = a.start {
                        obj.insert("start".to_owned(), serde_json::json!(start));
                    }
                    if let Some(next) = a.next {
                        obj.insert("next".to_owned(), serde_json::json!(next));
                    }
                    if let Some(submit) = a.submit {
                        obj.insert("submit".to_owned(), serde_json::json!(submit));
                    }
                }
                let intent_key = format!("{}:{prompt_key}:question", run.id);
                self.open_and_broadcast_card(
                    &task.bot_id,
                    "question",
                    &intent_key,
                    payload,
                    now_ms,
                )
                .await;
            }
        }
    }

    pub async fn handle_run_failure(
        self: &Arc<Self>,
        run_id: &RunId,
        reason: &str,
        detail: Option<&str>,
    ) {
        let Ok(Some(run)) = self.task_store.get_run(run_id).await else {
            return;
        };
        if matches!(run.status.as_str(), "succeeded" | "failed" | "canceled") {
            return;
        }
        let Ok(Some(task)) = self.task_store.get_task(&run.task_id).await else {
            return;
        };
        let Ok(Some(bot)) = self.core.bot_store.get_bot(&run.bot_id).await else {
            return;
        };

        let now_ms = self.core.now_ms();
        let _ = self
            .task_store
            .update_run(
                &run.id,
                RunPatch {
                    status: Some("failed".to_owned()),
                    finished_at: Patch::Set(Some(now_ms)),
                    exit_summary: Patch::Set(Some(reason.to_owned())),
                    ..Default::default()
                },
            )
            .await;

        let tried_tail = {
            let mut map = self.run_retry_history.lock_unpoisoned();
            let entry = map.entry(task.id.clone()).or_default();
            let line = match detail {
                Some(d) => format!("Attempt {}: {reason} ({d})", run.attempt),
                None => format!("Attempt {}: {reason}", run.attempt),
            };
            entry.push(line);
            let start = entry.len().saturating_sub(5);
            entry.get(start..).unwrap_or_default().to_vec()
        };

        if task.retry_count < task.max_retries {
            let next_retry = task.retry_count + 1;
            let ts = &self.task_store;

            if let Ok(Some((updated_task, updated_bot))) = ts
                .update_task(
                    &task.id,
                    TaskPatch {
                        retry_count: Some(next_retry),
                        status: Some("in_progress".to_owned()),
                        updated_at: now_ms,
                        ..Default::default()
                    },
                )
                .await
            {
                self.emit_bot_and_task(&updated_bot, &updated_task).await;
            }

            let activity_entry = serde_json::json!({
                "kind": "task_event",
                "id": format!("act_{}", short_hex_12()),
                "taskId": task.id,
                "taskNumber": task.number,
                "summary": format!(
                    "Attempt {} failed ({reason}); retrying ({next_retry}/{})",
                    run.attempt, task.max_retries
                ),
                "createdAt": now_ms,
            });
            let ts2 = &self.task_store;

            let Ok(retry_turn_id) = format!("retry_{}", run.id).parse() else {
                return;
            };
            let elapsed = (now_ms - run.started_at).max(1000);
            if let Ok(Some((item, _))) = ts2
                .append_activity_entry(
                    &task.bot_id,
                    &retry_turn_id,
                    activity_entry,
                    elapsed,
                    now_ms,
                )
                .await
            {
                let rev = self.core.next_revision();
                self.core.emit_event(
                    "conversation_item",
                    rev,
                    Some(&task.bot_id),
                    &serde_json::json!({
                        "kind": "conversation_item",
                        "revision": rev,
                        "botId": bot.id,
                        "item": bot_item_to_json(&item),
                    }),
                );
                self.core.emit_bots_updated().await;
            }

            let retry_cwd = run.repo_root.as_deref().or(run.worktree_path.as_deref());
            let _ = self
                .start_run_for_task(
                    &task.id,
                    run.command.as_deref(),
                    retry_cwd,
                    run.branch.as_deref(),
                )
                .await;
            return;
        }

        let terminal_ref = BotTerminalRef {
            environment_id: self.core.environment_id.clone(),
            core_id: run.core_id.clone(),
            address: run.terminal_address.clone(),
            space_id: run.space_id.clone(),
        };
        let summary = match detail {
            Some(d) => format!("{reason}: {d}"),
            None => reason.to_owned(),
        };
        let meta = format!(
            "Stopped after {} {}",
            task.retry_count,
            if task.retry_count == 1 {
                "retry"
            } else {
                "retries"
            }
        );
        let payload = serde_json::json!({
            "taskId": task.id,
            "taskNumber": task.number,
            "title": task.title,
            "summary": summary,
            "meta": meta,
            "tried": tried_tail,
            "terminalRef": terminal_ref,
            "runId": run.id,
        });
        let intent_key = format!("{}:error:{}", task.id, run.attempt);
        self.open_and_broadcast_card(&task.bot_id, "error", &intent_key, payload, now_ms)
            .await;
        self.refresh_active_lease().await;
    }

    pub async fn handle_run_succeeded(self: &Arc<Self>, run_id: &RunId, summary: Option<&str>) {
        let Ok(Some(run)) = self.task_store.get_run(run_id).await else {
            return;
        };
        if matches!(run.status.as_str(), "succeeded" | "canceled") {
            return;
        }
        let Ok(Some(task)) = self.task_store.get_task(&run.task_id).await else {
            return;
        };

        let now_ms = self.core.now_ms();

        // Capture read-only git worktree changes before marking run succeeded or cleaning up.
        if let Some(wt_path) = run.worktree_path.as_deref() {
            let proofs = Arc::clone(&self.proofs);
            let captured =
                capture_worktree_diff(Path::new(wt_path), CaptureWorktreeDiffOptions::default())
                    .await;
            if !captured.unavailable && captured.total_files > 0 {
                let _ = self
                    .task_store
                    .update_run(
                        &run.id,
                        RunPatch {
                            status: Some("succeeded".to_owned()),
                            finished_at: Patch::Set(Some(now_ms)),
                            exit_summary: summary
                                .map_or(Patch::Keep, |s| Patch::Set(Some(s.to_owned()))),
                            ..Default::default()
                        },
                    )
                    .await;
                let terminal_ref = BotTerminalRef {
                    environment_id: self.core.environment_id.clone(),
                    core_id: run.core_id.clone(),
                    address: run.terminal_address.clone(),
                    space_id: run.space_id.clone(),
                };
                let summary_headline = summary
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map_or_else(
                        || format!("Completed work on {}", task.title),
                        ToOwned::to_owned,
                    );
                let file_word = if captured.total_files == 1 {
                    "file"
                } else {
                    "files"
                };
                let diff_line = format!(
                    "Changed {} {file_word} (+{} −{})",
                    captured.total_files, captured.additions, captured.deletions
                );
                let proof_input = CommitDeliveryProofInput {
                    bot_id: task.bot_id.clone(),
                    task_id: task.id.clone(),
                    run_id: Some(run.id.clone()),
                    title: Some(task.title.clone()),
                    elapsed_ms: Some((now_ms - task.created_at).max(1_000)),
                    summary: vec![summary_headline, diff_line],
                    criteria: Some(task.acceptance_criteria.clone()),
                    checks: vec!["Changes captured".to_owned()],
                    media: Vec::new(),
                    preview: Some(BotLivePreviewSpec {
                        state: "unavailable".to_owned(),
                        title: None,
                        note: Some("No live preview server detected for this task".to_owned()),
                        target_url: None,
                        environment_kind: None,
                        wake_estimate_seconds: None,
                    }),
                    files: captured.files,
                    additions: Some(captured.additions),
                    deletions: Some(captured.deletions),
                    total_files: Some(captured.total_files),
                    pr_url: None,
                    pr_label: None,
                    terminal_ref: Some(terminal_ref),
                    now_ms,
                };
                let _ = proofs.submit_captured_run_proof(proof_input).await;
                self.refresh_active_lease().await;
                return;
            }
        }

        let ts = &self.task_store;

        if let Ok(Some((task, bot))) = ts
            .mark_run_and_task_succeeded(run_id, summary, now_ms)
            .await
        {
            self.emit_bot_and_task(&bot, &task).await;
        }
        self.refresh_active_lease().await;
    }

    pub async fn check_active_run_durations(self: &Arc<Self>) {
        let Ok(active_runs) = self.task_store.list_active_runs().await else {
            return;
        };
        let now_ms = self.core.now_ms();
        for run in active_runs {
            if run.status != "running" {
                continue;
            }
            let Ok(Some(bot)) = self.core.bot_store.get_bot(&run.bot_id).await else {
                continue;
            };
            let Some(rule) = bot
                .guardrails
                .iter()
                .find(|r| r.id == "max_run_duration" && r.enabled)
            else {
                continue;
            };
            if !rule.has_max_duration_ms || rule.max_duration_ms <= 0 {
                continue;
            }
            let elapsed = (now_ms - run.started_at).max(0);
            if elapsed >= rule.max_duration_ms {
                let bucket = elapsed / rule.max_duration_ms;
                let prompt_key = format!("max_run_duration:{bucket}");
                self.handle_run_interruption(
                    &run.id,
                    "Single-session duration limit reached. Continue?",
                    &prompt_key,
                    RunRequest::Nothing,
                )
                .await;
            }
        }
    }

    pub(super) async fn open_and_broadcast_card(
        &self,
        bot_id: &BotId,
        kind: &str,
        intent_key: &str,
        payload: Value,
        now_ms: i64,
    ) {
        let ts = &self.task_store;

        let Ok(Some(outcome)) = ts
            .open_task_decision_card(bot_id, kind, intent_key, payload, None, now_ms)
            .await
        else {
            return;
        };

        if let Some(ref item) = outcome.item {
            let rev = self.core.next_revision();
            self.core.emit_event(
                "conversation_item",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "conversation_item",
                    "revision": rev,
                    "botId": bot_id,
                    "item": bot_item_to_json(item),
                }),
            );
        }
        self.emit_decision_card_updated(&outcome.bot, &outcome.card);
        if let Some(ref task) = outcome.task {
            let rev = self.core.next_revision();
            self.core.emit_event(
                "task_updated",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "task_updated",
                    "revision": rev,
                    "botId": bot_id,
                    "task": task,
                    "bot": bot_summary_to_json(&outcome.bot),
                }),
            );
        }
        self.core.emit_bots_updated().await;
    }
}
