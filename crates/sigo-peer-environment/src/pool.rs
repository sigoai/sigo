//! Public handle for the daemon-owned single-owner `PeerEnvironmentPool` actor.

use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::environment::v1::PeerEnvironmentTarget;
use tokio::sync::{mpsc, oneshot};

use crate::actor::{Actor, PoolCommand};
use crate::config::Config;
use crate::peer::{CachedRemotePeer, PeerScopeKey, PrepareOutcome};
use crate::ports::PeerIdentityPort;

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

    pub(crate) async fn prepare(
        &self,
        target: PeerEnvironmentTarget,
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
            return PrepareOutcome::Error("failed");
        }
        reply_rx.await.unwrap_or(PrepareOutcome::Error("failed"))
    }

    pub(crate) async fn evict(&self, scope: PeerScopeKey, peer: Arc<CachedRemotePeer>) {
        let _ = self.tx.send(PoolCommand::CacheEvict { scope, peer }).await;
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
