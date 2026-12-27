//! Read snapshots and apply ordered WatchLayout updates.

use super::topic_view::{
    build_topic_view_value, extract_pending_repositories_from_topic_view,
    extract_places_from_topic_view,
};
use super::{LayoutClient, LayoutSceneView};
use crate::types::{LayoutClientError, LayoutReadResult, parse_repositories_value};
use serde_json::Value;
use sigo_layout_machine::{VersionedLayoutDocument, apply_topic_patch};

impl LayoutClient {
    /// Refreshes the layout snapshot via `LayoutService/ReadLayout`.
    pub async fn refresh(&self) -> Result<LayoutSceneView, LayoutClientError> {
        let _edit = self.inner.edit_lock.lock().await;
        self.refresh_locked().await
    }

    async fn refresh_locked(&self) -> Result<LayoutSceneView, LayoutClientError> {
        if self.inner.shutdown.is_cancelled() {
            return Err(LayoutClientError::Closed);
        }
        let read = self
            .inner
            .transport
            .read_layout(&self.inner.core_id)
            .await?;
        Ok(self.apply_layout_read(read))
    }

    pub(super) fn apply_layout_read(&self, read: LayoutReadResult) -> LayoutSceneView {
        let mut guard = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if read.document.version < guard.machine.document().version {
            return self.snapshot();
        }
        guard.places = read.places;
        guard.home = read.home;
        guard.pending_repositories = read.pending_repositories;
        guard.repositories = read.repositories;
        if guard.topic_view.is_none() {
            guard.topic_view = Some(build_topic_view_value(
                &read.document,
                &guard.places,
                guard.home.as_deref(),
                &guard.repositories,
                &guard.pending_repositories,
            ));
        }
        guard.machine.apply_document(read.document);
        self.publish_locked(&guard)
    }

    pub(super) fn spawn_watch_loop(&self) {
        let client = self.clone();
        let shutdown = self.inner.shutdown.clone();
        drop(self.inner.tracker.spawn(async move {
            loop {
                if shutdown.is_cancelled() {
                    break;
                }
                let cursor = client
                    .inner
                    .state
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .cursor
                    .clone();
                let stream_res = client
                    .inner
                    .transport
                    .watch_layout(vec![client.inner.core_id.clone()], cursor)
                    .await;
                let mut stream = match stream_res {
                    Ok(s) => s,
                    Err(err) => {
                        tracing::debug!(error = %err, "WatchLayout subscribe deferred");
                        tokio::select! {
                            () = shutdown.cancelled() => break,
                            () = tokio::time::sleep(client.inner.config.watch_retry_delay) => continue,
                        }
                    }
                };
                loop {
                    let frame = tokio::select! {
                        () = shutdown.cancelled() => {
                            stream.cancel();
                            return;
                        }
                        next = stream.next_frame() => next,
                    };
                    match frame {
                        Ok(Some(f)) => {
                            // A locally committed split must publish its layout and focus together,
                            // even when the Host broadcasts the document before replying.
                            let _edit = tokio::select! {
                                () = shutdown.cancelled() => {
                                    stream.cancel();
                                    return;
                                }
                                lock = client.inner.edit_lock.lock() => lock,
                            };
                            client.apply_watch_frame(f);
                        }
                        Ok(None) | Err(_) => break,
                    }
                }
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    () = tokio::time::sleep(client.inner.config.watch_retry_delay) => {}
                }
            }
        }));
    }

    fn apply_watch_frame(&self, frame: crate::types::LayoutWatchFrame) {
        let mut guard = self
            .inner
            .state
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if frame
            .core_id
            .as_ref()
            .is_some_and(|core| core != &self.inner.core_id)
            || frame
                .document
                .as_ref()
                .is_some_and(|doc| doc.version < guard.machine.document().version)
        {
            return;
        }
        if let Some(cursor) = frame.cursor {
            guard.cursor = Some(cursor);
        }
        if frame.caught_up && frame.document.is_none() && frame.patch_json.is_none() {
            return;
        }
        if let Some(doc) = frame.document {
            guard.places = frame.places;
            if frame.home.is_some() {
                guard.home = frame.home;
            }
            guard.pending_repositories = frame.pending_repositories;
            guard.repositories = frame.repositories;
            guard.topic_view = Some(build_topic_view_value(
                &doc,
                &guard.places,
                guard.home.as_deref(),
                &guard.repositories,
                &guard.pending_repositories,
            ));
            guard.machine.apply_document(doc);
            let _ = self.publish_locked(&guard);
            return;
        }
        if let Some(patch_json) = frame.patch_json
            && let Some(mut view) = guard.topic_view.clone()
            && apply_topic_patch(&mut view, &patch_json).is_ok()
        {
            let version = view.get("version").and_then(Value::as_u64).unwrap_or(0);
            let raw_doc = view.get("value").cloned().filter(|v| !v.is_null());
            if let Ok(doc) = VersionedLayoutDocument::from_value(version, raw_doc)
                && doc.version >= guard.machine.document().version
            {
                guard.places = extract_places_from_topic_view(&view);
                guard.home = view
                    .get("home")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
                guard.repositories = parse_repositories_value(view.get("repositories"));
                guard.pending_repositories = extract_pending_repositories_from_topic_view(&view);
                guard.topic_view = Some(view);
                guard.machine.apply_document(doc);
                let _ = self.publish_locked(&guard);
            }
        }
    }
}
