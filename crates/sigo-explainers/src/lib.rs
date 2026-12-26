//! Host Explainer publication, follow-up delivery and source comparison.

mod explainer_follow_ups;
mod explainer_native;
mod explainer_outbox;
mod source_comparison_rpc;
mod source_registry;

pub use explainer_outbox::{
    CredentialReader, EnvironmentExplainerReady, ExplainerOutbox, PublicationCredential,
    sees_publications,
};
pub const OUTBOX_SCHEMA_PLAN: sigo_store::SchemaPlan = explainer_outbox::store::SCHEMA_PLAN;

use std::sync::Arc;
use tokio_util::sync::CancellationToken;

use tokio::sync::{Notify, watch};
use tokio_util::task::TaskTracker;

use explainer_follow_ups::ExplainerDeps;
pub use explainer_follow_ups::{ExplainerHost, NativeCallers};
mod rpc;

/// A single set of services and its follow-up scheduler share the same wake signal.
pub struct Explainers(Arc<ExplainerDeps>);

impl Explainers {
    pub fn new(
        host: ExplainerHost,
        outbox: Option<ExplainerOutbox>,
        link_changes: watch::Receiver<u64>,
    ) -> Self {
        Self(Arc::new(ExplainerDeps {
            host,
            outbox,
            follow_ups_wake: Notify::new(),
            link_changes,
        }))
    }

    pub fn spawn_follow_ups(&self, tasks: &TaskTracker, shutdown: CancellationToken) {
        explainer_follow_ups::spawn(tasks, Arc::clone(&self.0), shutdown);
    }
}

#[cfg(test)]
mod test_support;
