//! Public handle for the daemon-owned single-owner `PeerEnvironmentPool` actor.

use std::sync::Arc;
use std::time::Duration;

use crate::model::Target;
use sigo_rpc::RpcError;
use tokio::sync::{mpsc, oneshot};

use crate::actor::{Actor, PoolCommand};
use crate::config::Config;
use crate::peer::{PrepareFailure, PrepareOutcome, ReadyRemotePeer};
use crate::ports::PeerIdentityPort;
use crate::prepare::refuses_trust;
use crate::rpc::check_protocol;

/// Cloneable handle to the daemon-owned `PeerEnvironmentPool` actor.
///
/// The pool owns every cached outbound Relay session. Preparation is serialized per
/// `(service_origin, target_environment_id)` through the actor, replacing both the process-global
/// `OnceLock` registry and the unbounded per-key lock map.
#[derive(Clone)]
pub struct PeerEnvironmentPool {
    tx: mpsc::Sender<PoolCommand>,
}

impl PeerEnvironmentPool {
    /// Starts the actor inside `config.tasks` and returns its handle.
    pub fn start(config: &Config, identity: Arc<dyn PeerIdentityPort>) -> Self {
        let (tx, rx) = mpsc::channel(64);
        let actor = Actor::new(config.clone(), identity, tx.clone(), rx);
        config.tasks.spawn(actor.run());
        Self { tx }
    }

    /// Connects to `target` for use. A Computer on another Environment protocol is refused with
    /// `update_client` or `update_daemon`, whichever side is older.
    pub(crate) async fn prepare(&self, target: Target, timeout: Duration) -> PrepareOutcome {
        match self.prepare_any_protocol(target, timeout).await {
            PrepareOutcome::Ready(ready) => match check_protocol(ready.status.protocol_version) {
                Ok(()) => PrepareOutcome::Ready(ready),
                Err(code) => PrepareOutcome::Error(PrepareFailure::Protocol(code)),
            },
            other => other,
        }
    }

    /// Connects to `target` even when its protocol differs, so it can still be told to update.
    pub(crate) async fn prepare_any_protocol(
        &self,
        target: Target,
        timeout: Duration,
    ) -> PrepareOutcome {
        let (reply_tx, reply_rx) = oneshot::channel();
        if self
            .tx
            .send(PoolCommand::Prepare {
                target,
                timeout,
                reply: reply_tx,
            })
            .await
            .is_err()
        {
            return PrepareOutcome::Error(PrepareFailure::Failed);
        }
        reply_rx
            .await
            .unwrap_or(PrepareOutcome::Error(PrepareFailure::Failed))
    }

    /// Takes the error of a call that failed on `ready`. The Secure channel is shared with every
    /// attached terminal, so only a refusal of trust closes it at once; after a call without an
    /// answer the actor looks whether the channel itself is dead (ADR-0095).
    pub(crate) async fn call_failed(&self, ready: &ReadyRemotePeer, err: &RpcError) {
        let scope = ready.scope.clone();
        let peer = Arc::clone(&ready.peer);
        let command = if refuses_trust(err) {
            PoolCommand::CacheEvict { scope, peer }
        } else if matches!(err, RpcError::DeadlineExceeded) {
            PoolCommand::CheckAlive { scope, peer }
        } else {
            return;
        };
        let _ = self.tx.send(command).await;
    }

    /// Closes every cached outbound peer session and waits for the actor to finish.
    pub async fn close(&self) {
        let (reply_tx, reply_rx) = oneshot::channel();
        if self
            .tx
            .send(PoolCommand::Shutdown { reply: reply_tx })
            .await
            .is_ok()
        {
            let _ = reply_rx.await;
        }
    }
}

#[cfg(test)]
mod tests;
