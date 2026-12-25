//! Watchers of the features of one online Computer (ADR-0095).
//!
//! Each feature has a watcher of its own, which owns its problem and its pause between tries: a
//! feature that fails says so in its place and slows down alone. The Computer stays online, because
//! only the loss of its Secure channel ends that.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    BotInboxInfo, BotsStreamPort, CallError, EnvironmentClient, EnvironmentClientError,
    InboxStreamEvent, InboxStreamPort,
};
use sigo_types::error::{ErrorKind, codes};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use crate::error::ShellClientError;
use crate::ports::{BoxFuture, ShellInboxStreamPort};
use crate::projection::WorkbenchProjection;

/// Why a feature of an online Computer is unavailable, by who can end it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FeatureProblem {
    /// Migration drift: its data does not fit this version of Sigo until someone on that Computer
    /// follows the recovery action.
    NeedsFix,
    /// The Sigo on that Computer is too old to know the feature.
    NeedsUpdate,
    /// It keeps failing, and the next try can end that.
    Failing,
}

impl FeatureProblem {
    fn of(error: &CallError) -> Self {
        if error.domain_code.as_deref() == Some(codes::STORE_MIGRATION_DRIFT) {
            Self::NeedsFix
        } else if error.kind == ErrorKind::Unimplemented {
            Self::NeedsUpdate
        } else {
            Self::Failing
        }
    }

    /// The name that the Desktop bridge gives it.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NeedsFix => "needsFix",
            Self::NeedsUpdate => "needsUpdate",
            Self::Failing => "failing",
        }
    }
}

/// A feature with a watcher of its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Feature {
    Bots,
    Inbox,
}

/// Consumer-owned port for what the watchers read from one Computer.
pub trait ShellFeaturesPort: Send + Sync {
    /// Opens a stream of all Bots that also carries the changes of the Bot Inbox.
    fn stream_bots(&self)
    -> BoxFuture<'_, Result<Box<dyn BotsStreamPort>, EnvironmentClientError>>;

    /// Reads the whole Bot Inbox, for a Host daemon that does not stream it.
    fn bot_inbox(&self) -> BoxFuture<'_, Result<BotInboxInfo, EnvironmentClientError>>;

    fn stream_inbox(
        &self,
    ) -> BoxFuture<'_, Result<Box<dyn InboxStreamPort>, EnvironmentClientError>>;
}

impl ShellFeaturesPort for EnvironmentClient {
    fn stream_bots(
        &self,
    ) -> BoxFuture<'_, Result<Box<dyn BotsStreamPort>, EnvironmentClientError>> {
        Box::pin(self.stream_all_bots())
    }

    fn bot_inbox(&self) -> BoxFuture<'_, Result<BotInboxInfo, EnvironmentClientError>> {
        Box::pin(self.get_bot_inbox())
    }

    fn stream_inbox(
        &self,
    ) -> BoxFuture<'_, Result<Box<dyn InboxStreamPort>, EnvironmentClientError>> {
        Box::pin(Self::stream_inbox(self, None))
    }
}

/// Growing pause between two tries of one feature.
struct Pause(Duration);

impl Pause {
    const FIRST: Duration = Duration::from_secs(1);
    const LONGEST: Duration = Duration::from_secs(30);

    async fn wait(&mut self) {
        let pause = self.0;
        self.0 = pause.saturating_mul(2).min(Self::LONGEST);
        tokio::time::sleep(pause).await;
    }
}

/// The first failure can be a passing one, so it is not shown before the next try fails too.
const FAILURES_SHOWN: u32 = 2;

/// Events that can change the Bot Inbox of a Host daemon that does not stream it.
fn can_change_bot_inbox(kind: &str) -> bool {
    matches!(
        kind,
        "snapshot"
            | "bots_updated"
            | "task_updated"
            | "turn_finished"
            | "decision_card_updated"
            | "bot_deleted"
    )
}

impl WorkbenchProjection {
    /// Follows the Bots and the Bot Inbox of a connected Computer. Returns when its Secure channel
    /// is lost; `retry` ends the pause between two tries.
    pub async fn watch_bots(
        &self,
        environment_id: &str,
        port: &dyn ShellFeaturesPort,
        retry: &Notify,
    ) -> EnvironmentClientError {
        self.watch_feature(environment_id, Feature::Bots, port, retry)
            .await
    }

    /// Follows the agents of a connected Computer, like [`Self::watch_bots`].
    pub async fn watch_inbox(
        &self,
        environment_id: &str,
        port: &dyn ShellFeaturesPort,
        retry: &Notify,
    ) -> EnvironmentClientError {
        self.watch_feature(environment_id, Feature::Inbox, port, retry)
            .await
    }

    async fn watch_feature(
        &self,
        environment_id: &str,
        feature: Feature,
        port: &dyn ShellFeaturesPort,
        retry: &Notify,
    ) -> EnvironmentClientError {
        let mut pause = Pause(Pause::FIRST);
        let mut failures = 0;
        loop {
            let mut worked = false;
            let ended = match feature {
                Feature::Bots => self.follow_bots(environment_id, port, &mut worked).await,
                Feature::Inbox => self.follow_inbox(environment_id, port, &mut worked).await,
            };
            if worked {
                pause = Pause(Pause::FIRST);
                failures = 0;
            }
            match ended {
                Ok(()) => {}
                Err(EnvironmentClientError::Call(error)) => {
                    failures += 1;
                    let problem = FeatureProblem::of(&error);
                    if problem != FeatureProblem::Failing || failures >= FAILURES_SHOWN {
                        self.set_feature_problem(environment_id, feature, Some(problem));
                    }
                }
                Err(lost) => {
                    self.set_feature_problem(environment_id, feature, None);
                    return lost;
                }
            }
            tokio::select! {
                () = pause.wait() => {}
                () = retry.notified() => pause = Pause(Pause::FIRST),
            }
        }
    }

    async fn follow_bots(
        &self,
        environment_id: &str,
        port: &dyn ShellFeaturesPort,
        worked: &mut bool,
    ) -> Result<(), EnvironmentClientError> {
        let mut stream = port.stream_bots().await?;
        let mut streams_inbox = false;
        while let Some(event) = stream.recv().await? {
            if event.kind == "snapshot" {
                streams_inbox = event.inbox.is_some();
            }
            if let Some(bots) = event.bots {
                self.set_computer_bots(environment_id, bots);
            }
            match event.inbox {
                Some(change) => self.apply_bot_inbox_change(environment_id, change),
                None if !streams_inbox && can_change_bot_inbox(&event.kind) => {
                    let inbox = port.bot_inbox().await?;
                    self.set_computer_bot_inbox(environment_id, inbox.entries);
                }
                None => {}
            }
            *worked = true;
            self.set_feature_problem(environment_id, Feature::Bots, None);
        }
        Ok(())
    }

    async fn follow_inbox(
        &self,
        environment_id: &str,
        port: &dyn ShellFeaturesPort,
        worked: &mut bool,
    ) -> Result<(), EnvironmentClientError> {
        let stream = port.stream_inbox().await?;
        let mut stream = WorkingStream {
            stream,
            projection: self,
            environment_id,
            worked,
        };
        // Dropping the watcher closes the stream, so nothing cancels it here.
        match self
            .ingest_inbox_stream(environment_id, &mut stream, CancellationToken::new())
            .await
        {
            Err(ShellClientError::Environment(error)) => Err(error),
            Ok(()) | Err(ShellClientError::StreamClosed { .. }) => Ok(()),
        }
    }
}

/// The Inbox stream, which ends the problem of the Inbox with its first event.
struct WorkingStream<'a> {
    stream: Box<dyn InboxStreamPort>,
    projection: &'a WorkbenchProjection,
    environment_id: &'a str,
    worked: &'a mut bool,
}

impl ShellInboxStreamPort for WorkingStream<'_> {
    fn next_event(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<InboxStreamEvent>, EnvironmentClientError>> {
        Box::pin(async move {
            let next = self.stream.next_event().await?;
            if next.is_some() {
                *self.worked = true;
                self.projection
                    .set_feature_problem(self.environment_id, Feature::Inbox, None);
            }
            Ok(next)
        })
    }

    fn close(&mut self) {
        self.stream.close();
    }
}
