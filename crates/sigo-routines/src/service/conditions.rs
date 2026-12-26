use super::{
    CheckConditionsRequest, CheckConditionsResponse, ConditionCheckOutcome,
    DEFAULT_CONDITION_POLL_INTERVAL_MS, MIN_ROUTINE_INTERVAL_MS, REPOSITORY_CONDITION_TIMEOUT,
    RoutineSummary, RoutineTrigger, RoutinesServiceState, Trailer, TriggerOneof,
    evaluate_condition_step, internal_err, invalid_request, is_valid_bot_id, is_valid_routine_id,
    read_local_repository_condition,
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
            let Some(source) = cond.source.as_ref() else {
                let store = self.store.clone();
                let rid = routine.id.clone();
                tokio::task::spawn_blocking(move || store.turn_off_without_source(&rid, now_ms))
                    .await
                    .map_err(internal_err)?
                    .map_err(internal_err)?;
                self.notify_changed();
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

            let reading = read_local_repository_condition(
                &source.repo_path,
                &source.metric,
                REPOSITORY_CONDITION_TIMEOUT,
                now_ms,
            )
            .await;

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
}
