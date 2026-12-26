//! One stream reader per Environment, cancelled when its owner switches clients.

use super::{Command, retry::StreamRetry};
use sigo_environment_client::{
    CoreHealthKind, EnvironmentClient, EnvironmentConnectionSnapshot, EnvironmentStreamEvent,
};
use std::{sync::Arc, time::Instant};
use tokio::sync::{mpsc, watch};
use tokio_util::sync::CancellationToken;

/// Shell effects for events that the supervisor does not own.
pub trait StreamPort: Send + Sync {
    fn observe<'a>(
        &'a self,
        env: &'a EnvironmentClient,
        event: &'a EnvironmentStreamEvent,
    ) -> sigo_types::BoxFuture<'a, ()>;
}

pub(super) async fn follow(
    env: EnvironmentClient,
    commands: mpsc::Sender<Command>,
    port: Arc<dyn StreamPort>,
    cancel: CancellationToken,
    shutdown: CancellationToken,
) {
    let mut cursor = None;
    let mut retry = StreamRetry::default();
    let mut connection = env.subscribe();
    loop {
        let connected = tokio::select! {
            () = cancel.cancelled() => return,
            () = shutdown.cancelled() => return,
            ready = connection.wait_for(|state| state.connected) => ready.is_ok(),
        };
        if !connected {
            return;
        }
        let generation = connection.borrow().generation;
        let opened = tokio::select! {
            () = cancel.cancelled() => return,
            () = shutdown.cancelled() => return,
            result = env.stream_environment(cursor.clone()) => result,
        };
        if let Ok(stream) = opened {
            let started = Instant::now();
            loop {
                let event = tokio::select! {
                    biased;
                    () = cancel.cancelled() => break,
                    () = shutdown.cancelled() => break,
                    moved = connection.wait_for(|next| !next.connected || next.generation != generation) => {
                        if moved.is_err() {
                            stream.close();
                            return;
                        }
                        retry = StreamRetry::default();
                        break;
                    }
                    event = stream.next_event() => event,
                };
                let Ok(Some(event)) = event else {
                    retry.ended_after(started.elapsed());
                    break;
                };
                if let EnvironmentStreamEvent::CaughtUp { cursor: Some(next) } = &event {
                    cursor = Some(next.clone());
                }
                if !ingest(&env, generation, &event, &commands, port.as_ref(), &cancel).await {
                    break;
                }
            }
            stream.close();
            if !current(&connection, generation) {
                continue;
            }
        }
        if !retry.wait(&mut connection, &cancel, &shutdown).await {
            return;
        }
    }
}

fn current(rx: &watch::Receiver<EnvironmentConnectionSnapshot>, generation: u64) -> bool {
    let state = rx.borrow();
    state.connected && state.generation == generation
}

async fn ingest(
    env: &EnvironmentClient,
    generation: u64,
    event: &EnvironmentStreamEvent,
    commands: &mpsc::Sender<Command>,
    port: &dyn StreamPort,
    cancel: &CancellationToken,
) -> bool {
    let snapshot = env.snapshot();
    if !snapshot.connected || snapshot.generation != generation || cancel.is_cancelled() {
        return false;
    }
    tokio::select! {
        () = cancel.cancelled() => return false,
        () = port.observe(env, event) => {}
    }
    if matches!(
        event,
        EnvironmentStreamEvent::Heartbeat { .. } | EnvironmentStreamEvent::ExplainerReady(_)
    ) {
        return true;
    }
    let ingested = tokio::select! {
        () = cancel.cancelled() => return false,
        accepted = env.ingest_stream_event_for_generation(event, generation) => accepted,
    };
    if !ingested {
        return false;
    }
    let health = env.subscribe_core_health().await;
    let command = Command::StreamHealth {
        env: env.clone(),
        generation,
        health,
        event: true,
    };
    tokio::select! {
        () = cancel.cancelled() => false,
        sent = commands.send(command) => sent.is_ok(),
    }
}

pub(super) async fn follow_health(
    env: EnvironmentClient,
    commands: mpsc::Sender<Command>,
    cancel: CancellationToken,
) {
    let mut health = env.subscribe_core_health().await;
    loop {
        let phase = tokio::select! {
            () = cancel.cancelled() => return,
            changed = health.changed() => {
                if changed.is_err() {
                    return;
                }
                health.borrow_and_update().phase
            }
        };
        if !matches!(
            phase,
            CoreHealthKind::Reconnecting | CoreHealthKind::Warning
        ) {
            continue;
        }
        let command = Command::StreamHealth {
            env: env.clone(),
            generation: env.snapshot().generation,
            health: health.clone(),
            event: false,
        };
        tokio::select! {
            () = cancel.cancelled() => return,
            sent = commands.send(command) => if sent.is_err() { return; },
        }
    }
}
