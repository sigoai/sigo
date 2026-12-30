use super::{
    CoreError, CoreSession, CoreSessionError, CoreSessionErrorCode, CoreSessionErrorStage,
    DriverCmd, Duration, HandshakeIdentity, HeartbeatEvent, HeartbeatOutcome, HeartbeatTrigger,
    Instant, Ordering, probe_core_alive, watch,
};

impl CoreSession {
    /// Subscribe to liveness heartbeat probe events.
    pub fn subscribe_heartbeats(&self) -> tokio::sync::broadcast::Receiver<HeartbeatEvent> {
        self.inner.heartbeat_tx.subscribe()
    }

    /// Wait until this session terminates, returning its terminal error.
    pub async fn closed(&self) -> CoreError {
        let mut rx = self.inner.close_rx.clone();
        loop {
            if let Some(err) = rx.borrow().clone() {
                return err;
            }
            if rx.changed().await.is_err() {
                return self.closed_error();
            }
        }
    }

    /// Pause idle heartbeat monitoring (e.g. during system sleep).
    pub fn pause_heartbeat(&self) {
        self.inner.heartbeat_paused.send_replace(true);
        self.inner.activity_notify.notify_waiters();
    }

    /// Resume idle heartbeat monitoring and optionally run an immediate active probe.
    pub async fn resume_heartbeat(&self, probe: bool) -> bool {
        if !self.is_open() {
            return false;
        }
        self.inner.heartbeat_paused.send_if_modified(std::mem::take);
        self.touch_activity();
        if !probe {
            return self.is_open();
        }
        self.probe_now(HeartbeatTrigger::Wake).await.is_ok() && self.is_open()
    }

    /// Run a deduplicated independent active liveness probe against `self.path()`.
    /// Terminates the session on failure or `IdentityChanged`.
    pub async fn probe_now(
        &self,
        trigger: HeartbeatTrigger,
    ) -> Result<HandshakeIdentity, CoreError> {
        // A cancelled leader drops its sender without publishing a result. A waiting
        // caller must compete for a fresh round instead of treating that as a closed core.
        let (tx, mut pause) = loop {
            let pause = self.inner.heartbeat_paused.subscribe();
            self.ensure_probe_allowed()?;
            let mut follower = {
                let mut slot = self.inner.active_probe.lock().await;
                if let Some(active) = slot.as_ref().filter(|rx| rx.has_changed().is_ok()) {
                    active.clone()
                } else {
                    let (tx, rx) = watch::channel(None);
                    *slot = Some(rx);
                    break (tx, pause);
                }
            };
            if let Ok(result) = follower.wait_for(Option::is_some).await
                && let Some(result) = result.clone()
            {
                return result;
            }
        };

        let started = Instant::now();
        let probe_res = tokio::select! {
            biased;
            _ = pause.changed() => return Err(probe_paused()),
            result = probe_core_alive(
                &self.inner.path,
                Some(&self.inner.identity.id),
                self.inner.probe_timeout,
            ) => result,
        };
        let duration = started.elapsed();

        {
            let mut slot = self.inner.active_probe.lock().await;
            *slot = None;
        }

        match &probe_res {
            Ok(_) => {
                if self.is_open() {
                    self.touch_activity();
                    let _ = self.inner.heartbeat_tx.send(HeartbeatEvent {
                        trigger,
                        outcome: HeartbeatOutcome::Ok,
                        duration,
                    });
                }
            }
            Err(err @ CoreError::IdentityChanged(_)) => {
                let _ = self.inner.heartbeat_tx.send(HeartbeatEvent {
                    trigger,
                    outcome: HeartbeatOutcome::IdentityChanged,
                    duration,
                });
                self.terminate_with_error(err.clone());
            }
            Err(err) => {
                let code = match &err {
                    CoreError::Session(session_err) => session_err.code,
                    _ => CoreSessionErrorCode::Timeout,
                };
                let _ = self.inner.heartbeat_tx.send(HeartbeatEvent {
                    trigger,
                    outcome: HeartbeatOutcome::Failed(code),
                    duration,
                });
                self.terminate_with_error(CoreError::session(
                    CoreSessionError::new(CoreSessionErrorStage::Heartbeat, code, err.to_string())
                        .with_source(err.clone())
                        .with_duration(duration),
                ));
            }
        }

        let _ = tx.send(Some(probe_res.clone()));
        probe_res
    }
}
impl CoreSession {
    fn ensure_probe_allowed(&self) -> Result<(), CoreError> {
        if !self.is_open() {
            return Err(CoreError::session(CoreSessionError::new(
                CoreSessionErrorStage::Heartbeat,
                CoreSessionErrorCode::Closed,
                "Core session is closed before probing.",
            )));
        }
        if *self.inner.heartbeat_paused.borrow() {
            return Err(probe_paused());
        }
        Ok(())
    }

    pub(super) fn touch_activity(&self) {
        let now_ms = u64::try_from(self.inner.started_at.elapsed().as_millis()).unwrap_or(u64::MAX);
        self.inner.last_activity_ms.store(now_ms, Ordering::Release);
        self.inner.activity_notify.notify_waiters();
    }

    pub(super) fn terminate_with_error(&self, error: CoreError) {
        let _ = self.inner.cmd_tx.send(DriverCmd::Terminate { error });
    }
}
fn probe_paused() -> CoreError {
    CoreError::session(CoreSessionError::new(
        CoreSessionErrorStage::Heartbeat,
        CoreSessionErrorCode::Aborted,
        "Core heartbeat is paused.",
    ))
}

pub(super) async fn run_idle_heartbeat(session: CoreSession, interval: Duration) {
    // An active `events.subscribe` stream emits `heartbeat` every 15 s on the existing
    // connection. Treat a recent inbound heartbeat as liveness so we do not open a duplicate
    // short-lived hello socket every interval; if heartbeats stop, the active probe runs again
    // and still detects a hung core or identity change.
    const EVENT_HEARTBEAT_GRACE_MS: u64 = 2_000;
    let interval_ms = u64::try_from(interval.as_millis()).unwrap_or(u64::MAX);
    let heartbeat_limit_ms = interval_ms.saturating_add(EVENT_HEARTBEAT_GRACE_MS);
    while session.is_open() {
        if *session.inner.heartbeat_paused.borrow() {
            session.inner.activity_notify.notified().await;
            continue;
        }
        let last_ms = session.inner.last_activity_ms.load(Ordering::Acquire);
        let now_ms =
            u64::try_from(session.inner.started_at.elapsed().as_millis()).unwrap_or(u64::MAX);
        let elapsed = Duration::from_millis(now_ms.saturating_sub(last_ms));
        if elapsed >= interval {
            let last_event_heartbeat = session
                .inner
                .last_event_heartbeat_ms
                .load(Ordering::Acquire);
            let heartbeat_age_ms = now_ms.saturating_sub(last_event_heartbeat);
            if last_event_heartbeat != 0 && heartbeat_age_ms < heartbeat_limit_ms {
                let wait = Duration::from_millis(heartbeat_limit_ms - heartbeat_age_ms);
                tokio::select! {
                    () = tokio::time::sleep(wait) => {}
                    () = session.inner.activity_notify.notified() => {}
                }
                continue;
            }
            if let Err(error) = session.probe_now(HeartbeatTrigger::Idle).await
                && !matches!(error, CoreError::Session(ref e) if e.code == CoreSessionErrorCode::Aborted)
            {
                break;
            }
            continue;
        }
        let wait = interval.saturating_sub(elapsed);
        tokio::select! {
            () = tokio::time::sleep(wait) => {}
            () = session.inner.activity_notify.notified() => {}
        }
    }
}
