use sigo_inbox::{CoreFeedEvent, CoreFeedOrigin, CoreSessionRef, TerminalCorePort};
use sigo_terminal_streams::TerminalStreams;
use sigo_types::BoxFuture;
use sigo_types::id::{CoreId, EnvironmentId, TerminalId};
use sigo_workbench::EnvironmentProjectionHub;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

/// Core sessions and the shared Environment projection consumed by Inbox.
#[derive(Clone)]
pub struct InboxCore {
    streams: TerminalStreams,
    projection: EnvironmentProjectionHub,
    tasks: TaskTracker,
}

impl InboxCore {
    pub fn new(
        streams: TerminalStreams,
        projection: EnvironmentProjectionHub,
        tasks: TaskTracker,
    ) -> Self {
        Self {
            streams,
            projection,
            tasks,
        }
    }
}

fn map_feed_event(event: sigo_workbench::SharedCoreFeedEvent) -> CoreFeedEvent {
    use sigo_workbench::SharedCoreFeedEvent as E;
    match event {
        E::Snapshot {
            core_id,
            core_name,
            session,
            seq,
            terminals,
            machines,
            machine_ids,
            origin,
        } => CoreFeedEvent::Snapshot {
            core_id,
            core_name,
            session,
            seq,
            terminals,
            machines,
            machine_ids,
            origin: match origin {
                sigo_workbench::SharedFeedOrigin::Initial => CoreFeedOrigin::Initial,
                sigo_workbench::SharedFeedOrigin::Missed => CoreFeedOrigin::Missed,
            },
        },
        E::Event {
            core_id,
            session,
            seq,
            event_type,
            terminal,
            prefetched,
        } => CoreFeedEvent::Event {
            core_id,
            session,
            seq,
            event_type,
            terminal,
            prefetched,
        },
        E::Removed { core_id } => CoreFeedEvent::Removed { core_id },
    }
}

impl TerminalCorePort for InboxCore {
    fn local_environment_id(&self) -> BoxFuture<'_, EnvironmentId> {
        Box::pin(async move { self.streams.local_environment_id().await })
    }

    fn list_core_sessions(&self) -> BoxFuture<'_, Vec<CoreSessionRef>> {
        self.live_core_sessions()
    }

    fn live_core_sessions(&self) -> BoxFuture<'_, Vec<CoreSessionRef>> {
        Box::pin(async move {
            self.streams
                .live_core_sessions()
                .await
                .into_iter()
                .map(|(core_id, _, session)| CoreSessionRef { core_id, session })
                .collect()
        })
    }

    fn is_core_running(&self) -> BoxFuture<'_, bool> {
        Box::pin(self.streams.is_core_running())
    }

    fn find_core_session<'a>(
        &'a self,
        core_id: &'a CoreId,
    ) -> BoxFuture<'a, Option<CoreSessionRef>> {
        Box::pin(async move {
            self.streams
                .find_core_session(core_id)
                .await
                .map(|(_, session)| CoreSessionRef {
                    core_id: core_id.clone(),
                    session,
                })
        })
    }

    fn subscribe_core_feed(
        &self,
        environment_id: EnvironmentId,
        shutdown: CancellationToken,
    ) -> BoxFuture<'_, mpsc::Receiver<CoreFeedEvent>> {
        let streams = self.streams.clone();
        let tasks = self.tasks.clone();
        let projection = self.projection.clone();
        Box::pin(async move {
            let forward_shutdown = shutdown.clone();
            let mut source = projection
                .subscribe_core_feed(&streams, environment_id)
                .await;
            // Preserve event order. Backpressure lets the source detect lag and
            // recover with a fresh snapshot instead of dropping incremental updates.
            let (tx, rx) = mpsc::channel(64);
            tasks.spawn(async move {
                loop {
                    let event = tokio::select! {
                        biased;
                        () = forward_shutdown.cancelled() => break,
                        event = source.recv() => event,
                    };
                    let Some(event) = event else {
                        break;
                    };
                    if tokio::select! {
                        biased;
                        () = forward_shutdown.cancelled() => true,
                        result = tx.send(map_feed_event(event)) => result.is_err(),
                    } {
                        break;
                    }
                }
            });
            rx
        })
    }

    fn is_machine_target<'a>(
        &'a self,
        core_id: &'a CoreId,
        terminal_id: &'a TerminalId,
    ) -> BoxFuture<'a, bool> {
        Box::pin(async move { self.streams.is_machine_target(core_id, terminal_id).await })
    }
}
