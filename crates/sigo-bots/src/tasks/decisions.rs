use super::{
    Arc, BotSummary, BotTask, BotTerminalRef, DecisionCardView, RunPatch, TaskCoordinator, Value,
    answer_to_run, bot_summary_to_json, extract_terminal_ref,
};

impl TaskCoordinator {
    /// Routes post-commit side effects of answering a task-linked DecisionCard back to the
    /// coding terminal / run lifecycle.
    pub async fn on_decision_answered(
        self: &Arc<Self>,
        card: &DecisionCardView,
        answer: &Value,
        updated_task: Option<&BotTask>,
        bot: &BotSummary,
    ) {
        if let Some(task) = updated_task {
            let rev = self.core.next_revision();
            self.core.emit_event(
                "task_updated",
                rev,
                Some(&card.bot_id),
                &serde_json::json!({
                    "kind": "task_updated",
                    "revision": rev,
                    "botId": card.bot_id,
                    "task": task,
                    "bot": bot_summary_to_json(bot),
                }),
            );
        }

        let terminal = extract_terminal_ref(&card.payload)
            .or_else(|| updated_task.and_then(|t| t.active_terminal.clone()));
        let decision = answer.get("decision").and_then(Value::as_str);

        if card.kind == "delivery" && decision == Some("request_changes") {
            let note = answer
                .get("note")
                .and_then(Value::as_str)
                .map_or("", str::trim);
            if !note.is_empty() {
                let prefix = match card.task_number {
                    Some(n) => format!("Changes requested on #{n}: "),
                    None => "Changes requested: ".to_owned(),
                };
                let feedback_line = format!("{prefix}{note}");
                let mut delivered = false;
                if let Some(ref term) = terminal {
                    delivered = self.supervisor.send_run_input(term, &feedback_line).await;
                }
                if !delivered
                    && let Some(task) = updated_task
                    && let Ok(Some((started_task, _))) =
                        self.start_run_for_task(&task.id, None, None, None).await
                    && let Some(ref term) = started_task.active_terminal
                {
                    let _ = self.supervisor.send_run_input(term, &feedback_line).await;
                }
            }
            return;
        }

        if card.kind == "error" && decision == Some("cancel_task") {
            if let Some(ref term) = terminal {
                self.supervisor.stop_run(term).await;
            }
            self.refresh_active_lease().await;
            return;
        }

        if card.kind == "error"
            && decision == Some("retry_direction")
            && let Some(task) = updated_task
        {
            let last_run = self
                .task_store
                .list_runs_for_task(&task.id)
                .await
                .ok()
                .and_then(|mut v| v.pop());
            let cmd = last_run.as_ref().and_then(|r| r.command.as_deref());
            let cwd = last_run
                .as_ref()
                .and_then(|r| r.repo_root.as_deref().or(r.worktree_path.as_deref()));
            let branch = last_run.as_ref().and_then(|r| r.branch.as_deref());
            if let Err(err) = self.start_run_for_task(&task.id, cmd, cwd, branch).await {
                tracing::warn!(task_id = %task.id, %err, "Task Run could not be restarted after a retry decision");
            }
            return;
        }

        if let Some(ref term) = terminal
            && let Some(reply) = answer_to_run(&card.kind, &card.payload, answer)
        {
            let _ = match reply.keys {
                Some(ref keys) => {
                    self.supervisor
                        .send_run_keys(term, keys, reply.text.as_deref())
                        .await
                }
                None => {
                    self.supervisor
                        .send_run_input(term, reply.text.as_deref().unwrap_or(""))
                        .await
                }
            };
            if let Some(run_id) = card
                .payload
                .get("runId")
                .and_then(Value::as_str)
                .and_then(|id| id.parse().ok())
            {
                let _ = self
                    .task_store
                    .update_run(
                        &run_id,
                        RunPatch {
                            status: Some("running".to_owned()),
                            ..Default::default()
                        },
                    )
                    .await;
            }
        }
    }

    pub(super) async fn card_terminal(&self, card: &DecisionCardView) -> Option<BotTerminalRef> {
        let task_id = card.task_id.as_ref()?;
        self.task_store
            .get_task(task_id)
            .await
            .ok()??
            .active_terminal
    }

    /// Returns true when the card or its linked task points to an active terminal reference.
    pub async fn has_terminal_for_card(&self, card: &DecisionCardView) -> bool {
        let task_term = self.card_terminal(card).await;
        extract_terminal_ref(&card.payload).or(task_term).is_some()
    }

    /// Attempts to route a quoted DecisionCard reply directly to the live coding terminal PTY.
    pub async fn route_decision_reply(
        self: &Arc<Self>,
        card: &DecisionCardView,
        text: &str,
    ) -> bool {
        let task_term = self.card_terminal(card).await;
        let Some(terminal) = extract_terminal_ref(&card.payload).or(task_term) else {
            return false;
        };
        self.supervisor.send_run_input(&terminal, text).await
    }
}
