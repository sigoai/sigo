use sigo_environment_client::{EnvironmentClient, HandoffFocusTarget};
use sigo_terminal_client::HandoffAction;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

/// Follows the local Host daemon across client replacements and silent reconnects.
pub(super) struct ConnectionWatch {
    environment: watch::Receiver<Option<EnvironmentClient>>,
    generation: Option<watch::Receiver<Option<u64>>>,
}

impl ConnectionWatch {
    pub(super) fn new(environment: watch::Receiver<Option<EnvironmentClient>>) -> Self {
        let mut watch = Self {
            environment,
            generation: None,
        };
        watch.follow_current();
        watch
    }

    fn follow_current(&mut self) {
        self.generation = self
            .environment
            .borrow_and_update()
            .as_ref()
            .map(EnvironmentClient::subscribe_generation);
        if let Some(generation) = &mut self.generation {
            generation.mark_changed();
        }
    }

    /// Waits for a new generation. An unobserved replacement always wins over the old channel.
    pub(super) async fn next(&mut self) -> bool {
        loop {
            let generation = async {
                match self.generation.as_mut() {
                    Some(rx) => rx.changed().await.is_ok(),
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                biased;
                changed = self.environment.changed() => {
                    if changed.is_err() {
                        return false;
                    }
                    self.follow_current();
                }
                changed = generation => {
                    if !changed {
                        self.generation = None;
                    } else if self.generation.as_ref().is_some_and(|rx| rx.borrow().is_some()) {
                        return true;
                    }
                }
            }
        }
    }

    /// Never count an old reply or continue a replay on a different channel. Use temporary
    /// receivers so cancellation leaves the replacement unobserved for the next replay.
    pub(super) async fn report(&self, action: HandoffAction, shutdown: &CancellationToken) -> bool {
        let Some(mut generation) = self.generation.clone() else {
            return false;
        };
        let mut environment = self.environment.clone();
        let Some(host) = environment.borrow().clone() else {
            return false;
        };
        if generation.borrow().is_none() {
            return false;
        }
        let rpc = async {
            match action {
                HandoffAction::ReportFocus { target, since_ms } => {
                    let target = target.map(|t| HandoffFocusTarget {
                        core_id: t.core_id,
                        terminal_id: t.terminal_id,
                    });
                    host.report_handoff_focus(target, since_ms).await.is_ok()
                }
                HandoffAction::ReportPresence { away, at_ms } => {
                    host.report_handoff_presence(away, at_ms).await.is_ok()
                }
                HandoffAction::HandoffUpdated { .. } => false,
            }
        };
        tokio::select! {
            biased;
            () = shutdown.cancelled() => false,
            _ = environment.changed() => false,
            _ = generation.changed() => false,
            sent = rpc => sent,
        }
    }
}
