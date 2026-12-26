use super::{
    CheckConditionsRequest, CheckConditionsResponse, ConditionCheckOutcome, ConditionReading,
    ConditionSourceError, ConditionTrigger, DEFAULT_CONDITION_POLL_INTERVAL_MS,
    MIN_ROUTINE_INTERVAL_MS, REPOSITORY_CONDITION_TIMEOUT, RoutineSummary, RoutineTrigger,
    RoutinesServiceState, Trailer, TriggerOneof, evaluate_condition_step, internal_err,
    invalid_request, read_local_repository_condition,
};
use sigo_types::id::{BotId, RoutineId};
use sigo_types::patch::Patch;

impl RoutinesServiceState {
    pub async fn check_conditions(
        &self,
        req: CheckConditionsRequest,
    ) -> Result<CheckConditionsResponse, Trailer> {
        let _lease = self.activity.acquire_lease();
        let bot_id = (!req.bot_id.is_empty())
            .then(|| req.bot_id.parse())
            .transpose()
            .map_err(|_| invalid_request("Invalid botId."))?;
        let routine_id = (!req.routine_id.is_empty())
            .then(|| req.routine_id.parse())
            .transpose()
            .map_err(|_| invalid_request("Invalid routineId."))?;
        let now_ms = self.now_ms();
        let targets = self
            .select_condition_targets(bot_id.as_ref(), routine_id.as_ref(), req.force, now_ms)
            .await?;

        let mut checked = Vec::with_capacity(targets.len());
        for (routine, bot_id) in targets {
            let id: RoutineId = routine.id.parse().map_err(internal_err)?;
            let Some(RoutineTrigger {
                trigger: Some(TriggerOneof::Condition(ref cond)),
            }) = routine.trigger
            else {
                continue;
            };
            let poll_ms = if cond.poll_interval_ms >= MIN_ROUTINE_INTERVAL_MS {
                cond.poll_interval_ms
            } else {
                DEFAULT_CONDITION_POLL_INTERVAL_MS
            };
            let next_check_at = now_ms + poll_ms;

            let previous = self
                .store
                .get_condition_state(&id)
                .await
                .map_err(internal_err)?;

            let reading_res = self.read_condition_for_routine(cond, now_ms).await;
            let reading = match reading_res {
                Ok(r) => r,
                Err(err) => {
                    let mut failed_state = previous.clone();
                    failed_state.has_last_checked_at = true;
                    failed_state.last_checked_at = now_ms;
                    failed_state.consecutive_errors =
                        failed_state.consecutive_errors.saturating_add(1);
                    failed_state.has_last_error = true;
                    failed_state.last_error = err.to_string().chars().take(1000).collect();

                    self.store
                        .save_condition_state(&id, failed_state, now_ms)
                        .await
                        .map_err(internal_err)?;
                    self.store
                        .set_next_run_at(&id, Some(next_check_at), now_ms)
                        .await
                        .map_err(internal_err)?;

                    checked.push(ConditionCheckOutcome {
                        routine_id: routine.id.clone(),
                        state: previous.state,
                        fired: false,
                        rearmed: false,
                        has_value: previous.has_last_value,
                        value: previous.last_value,
                        has_fingerprint: previous.has_last_fingerprint,
                        fingerprint: previous.last_fingerprint,
                        error: err.to_string(),
                    });
                    continue;
                }
            };

            let evaluation = evaluate_condition_step(cond, &previous, &reading, now_ms);
            let next_state = evaluation.next_state.clone();

            self.store
                .save_condition_state(&id, next_state, now_ms)
                .await
                .map_err(internal_err)?;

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
                let triggered_at = if evaluation.next_state.has_triggered_at {
                    evaluation.next_state.triggered_at
                } else {
                    now_ms
                };
                let _ = self
                    .execute_routine_hit(
                        &routine,
                        summary,
                        &bot_id,
                        trigger_input,
                        format!("rtn_cond_{}_{}", routine.id, triggered_at)
                            .parse()
                            .map_err(internal_err)?,
                        false,
                        now_ms,
                        Patch::Set(Some(next_check_at)),
                        None,
                    )
                    .await?;
            } else {
                self.store
                    .set_next_run_at(&id, Some(next_check_at), now_ms)
                    .await
                    .map_err(internal_err)?;
            }

            checked.push(ConditionCheckOutcome {
                routine_id: routine.id.clone(),
                state: evaluation.next_state.state,
                fired: evaluation.fired,
                rearmed: evaluation.rearmed,
                has_value: evaluation.next_state.has_last_value,
                value: evaluation.next_state.last_value,
                has_fingerprint: evaluation.next_state.has_last_fingerprint,
                fingerprint: evaluation.next_state.last_fingerprint,
                error: String::new(),
            });
        }

        self.refresh_next_wake().await;
        Ok(CheckConditionsResponse { checked })
    }

    async fn select_condition_targets(
        &self,
        bot_id: Option<&BotId>,
        routine_id: Option<&RoutineId>,
        force: bool,
        now_ms: i64,
    ) -> Result<Vec<(RoutineSummary, BotId)>, Trailer> {
        let (targets, due_filter) = async {
            if let Some(rid) = routine_id {
                let one = self.store.get_routine(rid).await?;
                return Ok::<_, sigo_store::StoreError>((
                    one.into_iter()
                        .filter(|r| {
                            r.enabled
                                && matches!(
                                    r.trigger.as_ref().and_then(|t| t.trigger.as_ref()),
                                    Some(TriggerOneof::Condition(_))
                                )
                        })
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
                        .filter(|r| {
                            r.enabled
                                && matches!(
                                    r.trigger.as_ref().and_then(|t| t.trigger.as_ref()),
                                    Some(TriggerOneof::Condition(_))
                                )
                        })
                        .collect(),
                    false,
                ));
            }
            let due = self.store.list_due_routines("condition", now_ms).await?;
            Ok((
                match bot_id {
                    Some(bid) => due
                        .into_iter()
                        .filter(|r| r.bot_id == bid.as_str())
                        .collect(),
                    None => due,
                },
                true,
            ))
        }
        .await
        .map_err(internal_err)?;
        let mut active = Vec::with_capacity(targets.len());
        for routine in targets {
            let bot_id = routine.bot_id.parse().map_err(internal_err)?;
            if !due_filter || self.is_bot_active(&bot_id).await.unwrap_or(false) {
                active.push((routine, bot_id));
            }
        }
        Ok(active)
    }

    async fn read_condition_for_routine(
        &self,
        cond: &ConditionTrigger,
        now_ms: i64,
    ) -> Result<ConditionReading, ConditionSourceError> {
        let source = cond.source.as_ref().ok_or(ConditionSourceError::Missing)?;
        if source.source_kind == "repository" {
            Ok(read_local_repository_condition(
                &source.repo_path,
                &source.metric,
                REPOSITORY_CONDITION_TIMEOUT,
                now_ms,
            )
            .await)
        } else {
            Err(ConditionSourceError::ConnectorUnavailable)
        }
    }
}
