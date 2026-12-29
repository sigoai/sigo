//! Watchers of the features of one online Computer (ADR-0095).
//!
//! Each feature has a watcher of its own, which owns its problem and its pause between tries: a
//! feature that fails says so in its place and slows down alone. The Computer stays online, because
//! only the loss of its Secure channel ends that.

use std::collections::BTreeMap;
use std::convert::Infallible;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sigo_environment_client::{
    BackoffConfig, BotCardAskInfo, BotInboxInfo, BotTasksInfo, BotsStreamPort, CallError,
    EnvironmentClient, EnvironmentClientError, InboxStreamEvent, InboxStreamPort, jitter_seed,
};
use sigo_types::BoxFuture;
use sigo_types::error::{ErrorKind, codes};
use sigo_types::id::{BotId, EnvironmentId};
use tokio::sync::Notify;

use crate::error::ShellClientError;
use crate::ports::ShellInboxStreamPort;
use crate::projection::{BotAsks, WorkbenchProjection, asks_itself};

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
        if error.domain_code() == Some(codes::STORE_MIGRATION_DRIFT) {
            Self::NeedsFix
        } else if error.domain.kind == ErrorKind::Unimplemented {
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

    /// The open decisions of the Local Tasks of one Bot.
    fn bot_tasks<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<BotTasksInfo, EnvironmentClientError>>;

    /// What a Bot itself asks in its conversation.
    fn bot_card_asks<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<Vec<BotCardAskInfo>, EnvironmentClientError>>;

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

    fn bot_tasks<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<BotTasksInfo, EnvironmentClientError>> {
        Box::pin(Self::bot_tasks(self, bot_id))
    }

    fn bot_card_asks<'a>(
        &'a self,
        bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<Vec<BotCardAskInfo>, EnvironmentClientError>> {
        Box::pin(Self::bot_card_asks(self, bot_id))
    }

    fn stream_inbox(
        &self,
    ) -> BoxFuture<'_, Result<Box<dyn InboxStreamPort>, EnvironmentClientError>> {
        Box::pin(Self::stream_inbox(self, None))
    }
}

/// The pauses between two tries of one feature.
const PAUSES: BackoffConfig = BackoffConfig {
    initial_ms: 1_000,
    max_ms: 30_000,
    max_jitter_percent: 20,
};

/// The first failure can be a passing one, so it is not shown before the next try fails too.
const FAILURES_SHOWN: u32 = 2;

/// Events that can change the Bot Inbox of a Host daemon that does not stream it.
fn can_change_bot_inbox(kind: &str) -> bool {
    matches!(
        kind,
        "snapshot" | "bots_updated" | "turn_finished" | "decision_card_updated" | "bot_deleted"
    )
}

impl WorkbenchProjection {
    /// Follows the Bots and the Bot Inbox of a connected Computer. Returns when its Secure channel
    /// is lost; `retry` ends the pause between two tries.
    pub async fn watch_bots(
        &self,
        environment_id: &EnvironmentId,
        port: &dyn ShellFeaturesPort,
        retry: &Notify,
    ) -> EnvironmentClientError {
        let changed = Notify::new();
        tokio::select! {
            lost = self.watch_feature(environment_id, Feature::Bots, port, retry, &changed) => lost,
            never = self.read_bot_asks(environment_id, port, &changed) => match never {},
        }
    }

    /// Reads what the Bots ask after each change. It is beside the stream, so a slow answer never
    /// holds up the list; until it is there, a Task counts as the one thing that the stream names.
    async fn read_bot_asks(
        &self,
        environment_id: &EnvironmentId,
        port: &dyn ShellFeaturesPort,
        changed: &Notify,
    ) -> Infallible {
        let mut known: BTreeMap<BotId, BotAsks> = BTreeMap::new();
        let mut attempt = 0;
        loop {
            if attempt == 0 {
                changed.notified().await;
            } else {
                let pause = Duration::from_millis(PAUSES.delay_ms(attempt, jitter_seed()));
                let _ = tokio::time::timeout(pause, changed.notified()).await;
            }
            let mut failed = false;
            let mut read = BTreeMap::new();
            for bot in self.busy_bots(environment_id) {
                let asks = async {
                    let BotTasksInfo { asking, work } = port.bot_tasks(&bot.id).await?;
                    // The whole conversation comes with its cards, so it is not read for nothing.
                    let cards = if asks_itself(&bot, &asking) {
                        port.bot_card_asks(&bot.id).await?
                    } else {
                        Vec::new()
                    };
                    Ok::<_, EnvironmentClientError>(BotAsks {
                        tasks: asking,
                        cards,
                        work,
                    })
                };
                let asks = match asks.await {
                    Ok(asks) => Some(asks),
                    Err(error) => {
                        failed |= !matches!(
                            &error,
                            EnvironmentClientError::Call(call)
                                if FeatureProblem::of(call) == FeatureProblem::NeedsUpdate
                        );
                        known.remove(&bot.id)
                    }
                };
                if let Some(asks) = asks {
                    read.insert(bot.id, asks);
                }
            }
            known.clone_from(&read);
            self.set_bot_asks(environment_id, read);
            attempt = if failed { attempt + 1 } else { 0 };
        }
    }

    /// Follows the agents of a connected Computer, like [`Self::watch_bots`].
    pub async fn watch_inbox(
        &self,
        environment_id: &EnvironmentId,
        port: &dyn ShellFeaturesPort,
        retry: &Notify,
    ) -> EnvironmentClientError {
        self.watch_feature(environment_id, Feature::Inbox, port, retry, &Notify::new())
            .await
    }

    async fn watch_feature(
        &self,
        environment_id: &EnvironmentId,
        feature: Feature,
        port: &dyn ShellFeaturesPort,
        retry: &Notify,
        changed: &Notify,
    ) -> EnvironmentClientError {
        let mut attempt = 0;
        let mut failures = 0;
        loop {
            let mut worked = false;
            let ended = match feature {
                Feature::Bots => {
                    self.follow_bots(environment_id, port, &mut worked, changed)
                        .await
                }
                Feature::Inbox => self.follow_inbox(environment_id, port, &mut worked).await,
            };
            if worked {
                attempt = 0;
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
            attempt += 1;
            let pause = Duration::from_millis(PAUSES.delay_ms(attempt, jitter_seed()));
            tokio::select! {
                () = tokio::time::sleep(pause) => {}
                () = retry.notified() => attempt = 0,
            }
        }
    }

    async fn follow_bots(
        &self,
        environment_id: &EnvironmentId,
        port: &dyn ShellFeaturesPort,
        worked: &mut bool,
        changed: &Notify,
    ) -> Result<(), EnvironmentClientError> {
        let mut stream = port.stream_bots().await?;
        let mut streams_inbox = false;
        while let Some(event) = stream.recv().await? {
            // Any of them can have changed, and an answer on another device is one of the reasons.
            let asks_changed = event.bots.is_some() || event.inbox.is_some();
            if event.kind == "snapshot" {
                streams_inbox = event.inbox.is_some();
            }
            if let Some(bots) = event.bots {
                self.set_computer_bots(environment_id, bots, event.first_bot);
            }
            match event.inbox {
                Some(local_tasks) => self.set_waiting_local_tasks(environment_id, local_tasks),
                None if !streams_inbox && can_change_bot_inbox(&event.kind) => {
                    let inbox = port.bot_inbox().await?;
                    self.set_waiting_local_tasks(environment_id, inbox.local_tasks);
                }
                None => {}
            }
            if asks_changed {
                changed.notify_one();
            }
            *worked = true;
            self.set_feature_problem(environment_id, Feature::Bots, None);
        }
        Ok(())
    }

    async fn follow_inbox(
        &self,
        environment_id: &EnvironmentId,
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
        match self.ingest_inbox_stream(environment_id, &mut stream).await {
            Err(ShellClientError::Environment(error)) => Err(error),
            Ok(()) | Err(ShellClientError::StreamClosed { .. }) => Ok(()),
        }
    }
}

/// The Inbox stream, which ends the problem of the Inbox with its first event.
struct WorkingStream<'a> {
    stream: Box<dyn InboxStreamPort>,
    projection: &'a WorkbenchProjection,
    environment_id: &'a EnvironmentId,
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
