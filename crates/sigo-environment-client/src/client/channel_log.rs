//! Log records of Secure channels: when each connection generation began, when it ended and why
//! (ADR-0093). A development build also reports a connection that keeps being replaced.

use std::collections::VecDeque;
use std::time::Duration;

use sigo_environment_machine::DisconnectReason;
use sigo_types::time::UnixMs;
use tracing::Span;

use crate::error::ChannelError;
use crate::types::TransportTarget;

const CHURN_WINDOW: Duration = Duration::from_secs(60);
/// Generations a healthy connection may begin within [`CHURN_WINDOW`].
const MAX_GENERATIONS_PER_WINDOW: usize = 3;

pub(super) struct ChannelLog {
    transport: &'static str,
    /// Reports churn as an error. A release build only counts it.
    dev_build: bool,
    /// The span of the open channel.
    current: Option<Span>,
    /// When the generations of the running window began.
    began: VecDeque<UnixMs>,
    last_end: String,
}

impl ChannelLog {
    pub(super) fn new(target: &TransportTarget, dev_build: bool) -> Self {
        Self {
            transport: match target {
                TransportTarget::Local { .. } => "local",
                TransportTarget::Relay(_) => "relay",
            },
            dev_build,
            current: None,
            began: VecDeque::new(),
            last_end: String::from("none"),
        }
    }

    pub(super) fn established(
        &mut self,
        generation: u64,
        environment_id: Option<&sigo_types::id::EnvironmentId>,
        now: UnixMs,
    ) {
        let environment_id = environment_id.map_or("", sigo_types::id::EnvironmentId::as_str);
        let span = tracing::info_span!(
            "secure_channel",
            transport = self.transport,
            environment_id,
            generation
        );
        span.in_scope(|| tracing::info!("Secure channel established"));
        self.current = Some(span);

        self.began
            .retain(|began| now.saturating_duration_since(*began) < CHURN_WINDOW);
        self.began.push_back(now);
        if self.began.len() <= MAX_GENERATIONS_PER_WINDOW {
            return;
        }
        if self.dev_build {
            tracing::error!(
                transport = self.transport,
                environment_id,
                generation,
                generations = self.began.len(),
                last_end = %self.last_end,
                "more than {MAX_GENERATIONS_PER_WINDOW} connection generations began within a minute"
            );
        }
        // Count anew, so lasting churn is reported again but not for every generation.
        self.began.clear();
    }

    /// The channel ended by itself, or the computer refused this device.
    pub(super) fn lost(&mut self, error: &ChannelError) {
        let reason = error.disconnect_reason();
        self.last_end = format!("{reason:?}: {error}");
        if let Some(span) = self.current.take() {
            span.in_scope(|| tracing::warn!(?reason, %error, "Secure channel closed"));
        }
    }

    /// This client closed the channel on purpose.
    pub(super) fn closed(&mut self, reason: DisconnectReason) {
        self.last_end = format!("{reason:?}");
        if let Some(span) = self.current.take() {
            span.in_scope(|| tracing::info!(?reason, "Secure channel closed"));
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use sigo_host_core::{LogRotationConfig, build_desktop_subscriber, desktop_log_path};

    use super::*;

    #[test]
    fn churn_is_no_error_in_a_release_build() {
        let state = std::env::temp_dir().join(format!("sigo-release-churn-{}", std::process::id()));
        let config = LogRotationConfig::for_desktop(&state);
        let (subscriber, guard) =
            build_desktop_subscriber(config, Some("trace"), |_, _, _| {}).unwrap();
        tracing::subscriber::with_default(subscriber, || {
            let target = TransportTarget::Local {
                state_dir: PathBuf::new(),
            };
            let mut log = ChannelLog::new(&target, false);
            for generation in 1..=4 {
                log.established(
                    generation,
                    Some(&sigo_types::id::EnvironmentId::from_static("env-1")),
                    UnixMs(1_000),
                );
                log.lost(&ChannelError::Lost(String::from("peer reset")));
            }
        });
        drop(guard);
        let contents = std::fs::read_to_string(desktop_log_path(&state)).unwrap();
        let _ = std::fs::remove_dir_all(&state);

        assert!(contents.contains("generation=4"), "{contents}");
        assert!(!contents.contains("ERROR"), "{contents}");
    }

    #[test]
    fn a_pending_approval_does_not_put_its_code_in_the_text() {
        let error = ChannelError::ApprovalPending {
            verification_code: String::from("ABCD-1234"),
            expires_at_ms: 1,
        };
        assert!(!error.to_string().contains("ABCD-1234"));
    }
}
