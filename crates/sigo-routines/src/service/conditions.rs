use super::{
    CheckConditionsRequest, CheckConditionsResponse, ConditionCheckOutcome, ConditionReading,
    ConditionSourceError, ConditionTrigger, DEFAULT_CONDITION_POLL_INTERVAL_MS,
    MIN_ROUTINE_INTERVAL_MS, REPOSITORY_CONDITION_TIMEOUT, RoutineSummary, RoutineTrigger,
    RoutinesServiceState, Trailer, TriggerOneof, evaluate_condition_step, internal_err,
    invalid_request, is_valid_bot_id, is_valid_routine_id, read_local_repository_condition,
};
use sigo_types::patch::Patch;

impl RoutinesServiceState {
    pub async fn check_conditions(
        &self,
        req: CheckConditionsRequest,
    ) -> Result<CheckConditionsResponse, Trailer> {
        let _lease = self.activity.acquire_lease();
        let bot_id = (!req.bot_id.is_empty()).then_some(req.bot_id.as_str());
        let routine_id = (!req.routine_id.is_empty()).then_some(req.routine_id.as_str());
        if let Some(bid) = bot_id
            && !is_valid_bot_id(bid)
        {
            return Err(invalid_request("Invalid botId."));
        }
        if let Some(rid) = routine_id
            && !is_valid_routine_id(rid)
        {
            return Err(invalid_request("Invalid routineId."));
        }

        let now_ms = self.now_ms();
        let targets = self
            .select_condition_targets(bot_id, routine_id, req.force, now_ms)
            .await?;

        let mut checked = Vec::with_capacity(targets.len());
        for routine in targets {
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

            let store = self.store.clone();
            let rid = routine.id.clone();
            let previous = tokio::task::spawn_blocking(move || store.get_condition_state(&rid))
                .await
                .map_err(internal_err)?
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

                    let store = self.store.clone();
                    let rid = routine.id.clone();
                    tokio::task::spawn_blocking(move || {
                        store.save_condition_state(&rid, failed_state, now_ms)?;
                        store.set_next_run_at(&rid, Some(next_check_at), now_ms)
                    })
                    .await
                    .map_err(internal_err)?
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
            let store = self.store.clone();
            let rid = routine.id.clone();
            tokio::task::spawn_blocking(move || {
                store.save_condition_state(&rid, next_state, now_ms)
            })
            .await
            .map_err(internal_err)?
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
                        trigger_input,
                        format!("rtn_cond_{}_{}", routine.id, triggered_at),
                        false,
                        now_ms,
                        Patch::Set(Some(next_check_at)),
                        None,
                    )
                    .await?;
            } else {
                let store = self.store.clone();
                let rid = routine.id.clone();
                tokio::task::spawn_blocking(move || {
                    store.set_next_run_at(&rid, Some(next_check_at), now_ms)
                })
                .await
                .map_err(internal_err)?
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

        self.refresh_next_wake();
        Ok(CheckConditionsResponse { checked })
    }

    async fn select_condition_targets(
        &self,
        bot_id: Option<&str>,
        routine_id: Option<&str>,
        force: bool,
        now_ms: i64,
    ) -> Result<Vec<RoutineSummary>, Trailer> {
        let store = self.store.clone();
        let bot_id_owned = bot_id.map(str::to_owned);
        let routine_id_owned = routine_id.map(str::to_owned);
        let (targets, due_filter) = tokio::task::spawn_blocking(
            move || -> Result<(Vec<RoutineSummary>, bool), sigo_store::StoreError> {
                if let Some(ref rid) = routine_id_owned {
                    let one = store.get_routine(rid)?;
                    return Ok((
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
                        store
                            .list_routines(bot_id_owned.as_deref())?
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
                let due = store.list_due_routines("condition", now_ms)?;
                Ok((
                    match bot_id_owned {
                        Some(ref bid) => due.into_iter().filter(|r| &r.bot_id == bid).collect(),
                        None => due,
                    },
                    true,
                ))
            },
        )
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;
        if !due_filter {
            return Ok(targets);
        }
        let mut active = Vec::with_capacity(targets.len());
        for routine in targets {
            if self.is_bot_active(&routine.bot_id).await.unwrap_or(false) {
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
