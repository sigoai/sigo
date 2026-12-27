use std::path::{Path, PathBuf};

use tokio::sync::watch;

use sigo_explainer_capture::explainer_sources::{SourceError, SourceOrigin, checkout_marker};

/// Register the actual checkout of an authenticated native publication.
pub(crate) async fn register_checkout(
    state_dir: &Path,
    origin: &SourceOrigin,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), SourceError> {
    let root = PathBuf::from(&origin.root);
    let marker = checkout_marker(&root, cancel).await?;
    sigo_store::checkouts::register(state_dir, origin.root.clone(), marker)
        .await
        .map_err(|_| SourceError::Unavailable)
}

pub(crate) async fn registered_checkout(
    state_dir: &Path,
    origin: &SourceOrigin,
    cancel: &mut watch::Receiver<bool>,
) -> Option<PathBuf> {
    let root = PathBuf::from(&origin.root);
    let expected = sigo_store::checkouts::marker(state_dir, origin.root.clone()).await?;
    let actual = checkout_marker(&root, cancel).await.ok()?;
    (expected == actual).then_some(root)
}

/// List recently registered local checkouts whose git common directory markers still match.
pub(crate) async fn registered_checkouts(
    state_dir: &Path,
    limit: usize,
    cancel: &mut watch::Receiver<bool>,
) -> Vec<PathBuf> {
    let entries = sigo_store::checkouts::recent(state_dir, limit).await;
    let mut verified = Vec::new();
    for (root, marker) in entries {
        let path = PathBuf::from(root);
        if checkout_marker(&path, cancel).await.ok().as_deref() == Some(marker.as_str()) {
            verified.push(path);
        }
    }
    verified
}
