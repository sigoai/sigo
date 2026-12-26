use std::path::Path;
use std::sync::Arc;

use crate::{ExplainerDeps, ExplainerHost, Explainers, NativeCallers};

#[path = "../tests/common/mod.rs"]
mod common;

pub(crate) use common::trust_device;

pub(crate) fn state(
    dir: &Path,
    allow_remote_writes: bool,
) -> (Arc<ExplainerDeps>, tokio::sync::watch::Sender<u64>) {
    let (link, changes) = tokio::sync::watch::channel(0);
    let explainers = Explainers::new(common::host(dir, allow_remote_writes), None, changes);
    (explainers.0, link)
}
