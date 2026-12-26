use super::{
    ConditionCheck, ConditionReading, ConditionSource, ConditionSourceError, ConditionTrigger,
    DEFAULT_CONDITION_POLL_INTERVAL_MS, MIN_ROUTINE_INTERVAL_MS, REPOSITORY_CONDITION_TIMEOUT,
    RoutineError, RoutineSummary, RoutineTrigger, RoutinesServiceState, evaluate_condition_step,
    read_local_repository_condition,
};
use sigo_types::id::{BotId, RoutineId};
use sigo_types::patch::Patch;

impl RoutinesServiceState {
    pub(super) async fn check_conditions(
        &self,
        bot_id: Option<BotId>,
        routine_id: Option<RoutineId>,
        force: bool,
    ) -> Result<Vec<ConditionCheck>, RoutineError> {
        let _lease = self.activity.acquire_lease();
        let now_ms = self.now_ms();
        let targets = self
            .select_condition_targets(bot_id.as_ref(), routine_id.as_ref(), force, now_ms)
            .await?;

        let mut checked = Vec::with_capacity(targets.len());
        for routine in targets {
            let id = &routine.id;
            let RoutineTrigger::Condition(cond) = &routine.trigger else {
                continue;
            };
            let poll_ms = if cond.poll_interval_ms >= MIN_ROUTINE_INTERVAL_MS {
                cond.poll_interval_ms
            } else {
                DEFAULT_CONDITION_POLL_INTERVAL_MS
            };
            let next_check_at = now_ms + poll_ms;

            let previous = self.store.get_condition_state(id).await?;

            let reading_res = self.read_condition_for_routine(cond, now_ms).await;
            let reading = match reading_res {
                Ok(r) => r,
                Err(err) => {
                    let mut failed_state = previous.clone();
                    failed_state.last_checked_at = Some(now_ms);
                    failed_state.consecutive_errors =
                        failed_state.consecutive_errors.saturating_add(1);
                    failed_state.last_error = Some(err.to_string().chars().take(1000).collect());

                    self.store
                        .save_condition_state(id, failed_state, now_ms)
                        .await?;
                    self.store
                        .set_next_run_at(id, Some(next_check_at), now_ms)
                        .await?;

                    checked.push(ConditionCheck {
                        routine_id: routine.id.clone(),
                        state: previous.state,
                        fired: false,
                        rearmed: false,
                        value: previous.last_value,
                        fingerprint: previous.last_fingerprint,
                        error: Some(err.to_string()),
                    });
                    continue;
                }
            };

            let evaluation = evaluate_condition_step(cond, &previous, &reading, now_ms);
            let next_state = evaluation.next_state.clone();

            self.store
                .save_condition_state(id, next_state, now_ms)
                .await?;

            if evaluation.fired {
                let reason = evaluation
                    .reason
                    .clone()
                    .unwrap_or_else(|| reading.summary.clone());
                let summary = format!("Condition met: {reason}");
                let trigger_input = serde_json::json!({
                    "summary": reading.summary,
                    "reason": evaluation.reason,
                    "value": reading.value,
                    "fingerprint": reading.fingerprint,
                    "checkedAt": reading.checked_at,
                })
                .to_string();
                let triggered_at = evaluation.next_state.triggered_at.unwrap_or(now_ms);
                let _ = self
                    .execute_routine_hit(
                        &routine,
                        summary,
                        &routine.bot_id,
                        trigger_input,
                        format!("rtn_cond_{}_{}", routine.id, triggered_at).parse()?,
                        false,
                        now_ms,
                        Patch::Set(Some(next_check_at)),
                        None,
                    )
                    .await?;
            } else {
                self.store
                    .set_next_run_at(id, Some(next_check_at), now_ms)
                    .await?;
            }

            checked.push(ConditionCheck {
                routine_id: routine.id.clone(),
                state: evaluation.next_state.state,
                fired: evaluation.fired,
                rearmed: evaluation.rearmed,
                value: evaluation.next_state.last_value,
                fingerprint: evaluation.next_state.last_fingerprint,
                error: None,
            });
        }

        self.refresh_next_wake().await;
        Ok(checked)
    }

    async fn select_condition_targets(
        &self,
        bot_id: Option<&BotId>,
        routine_id: Option<&RoutineId>,
        force: bool,
        now_ms: i64,
    ) -> Result<Vec<RoutineSummary>, RoutineError> {
        let (targets, due_filter) = async {
            if let Some(rid) = routine_id {
                let one = self.store.get_routine(rid).await?;
                return Ok::<_, sigo_store::StoreError>((
                    one.into_iter()
                        .filter(|r| r.enabled && matches!(r.trigger, RoutineTrigger::Condition(_)))
                        .collect(),
                    false,
                ));
            }
            if force {
                return Ok((
                    self.store
                        .list_routines(bot_id)
                        .await?
                        .into_iter()
                        .filter(|r| r.enabled && matches!(r.trigger, RoutineTrigger::Condition(_)))
                        .collect(),
                    false,
                ));
            }
            let due = self.store.list_due_routines("condition", now_ms).await?;
            Ok((
                match bot_id {
                    Some(bid) => due.into_iter().filter(|r| &r.bot_id == bid).collect(),
                    None => due,
                },
                true,
            ))
        }
        .await?;
        let mut active = Vec::with_capacity(targets.len());
        for routine in targets {
            if !due_filter || self.is_bot_active(&routine.bot_id).await.unwrap_or(false) {
                active.push(routine);
            }
        }
        Ok(active)
    }

    async fn read_condition_for_routine(
        &self,
        cond: &ConditionTrigger,
        now_ms: i64,
    ) -> Result<ConditionReading, ConditionSourceError> {
        if let ConditionSource::Repository { repo_path, metric } = &cond.source {
            Ok(read_local_repository_condition(
                repo_path,
                metric,
                REPOSITORY_CONDITION_TIMEOUT,
                now_ms,
            )
            .await)
        } else {
            Err(ConditionSourceError::ConnectorUnavailable)
        }
    }
}
