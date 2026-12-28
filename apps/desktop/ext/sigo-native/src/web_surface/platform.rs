//! WebKit host configuration and delayed sign-out cleanup supplied by the Desktop.

use super::WebSurfaceController;
use crate::appkit::ports::{WebConfiguration, WebSession};
use sigo_types::id::AccountId;
use sigo_web_surface_client::{WebHostEvent, WebHostFailure};
use std::time::Duration;

impl WebSurfaceController {
    /// Tracks whether a `WKWebView` exists for the automation endpoint.
    pub(crate) fn set_native_mounted(&self, mounted: bool) {
        let _ = self.store.with_hooks_mut(|hooks| {
            hooks.web_surface_mounted = mounted;
        });
    }

    /// Reports that the window's Web surface host view is gone.
    pub(crate) fn on_host_unmounted(&self) {
        self.set_native_mounted(false);
        self.apply_host_event(None, WebHostEvent::Unmounted);
    }

    pub(crate) fn on_load_failed(&self, generation: u64, reason: WebHostFailure) {
        self.apply_host_event(Some(generation), WebHostEvent::LoadFailed(reason));
    }

    pub(crate) fn on_content_process_terminated(&self, generation: u64) {
        let at = std::time::Instant::now();
        self.apply_host_event(Some(generation), WebHostEvent::ProcessCrashed { at });
    }
}

impl WebSession for WebSurfaceController {
    fn configuration(&self) -> Result<WebConfiguration, WebHostFailure> {
        let launch = crate::launch::current();
        let origin = launch.web_origin.clone().ok_or(
            if cfg!(any(debug_assertions, feature = "automation")) {
                WebHostFailure::OriginMissing
            } else {
                WebHostFailure::BundleMissing
            },
        )?;
        let snapshot = self.snapshot();
        Ok(WebConfiguration {
            origin,
            service: snapshot.service_origin,
            zoom: self.page_zoom(),
            store_uuid: snapshot
                .account_id
                .as_ref()
                .and_then(|id| launch.web_data.store_uuid(id)),
            signed_out_drafts: self.take_signed_out_drafts(),
        })
    }

    fn current(&self, generation: u64) -> bool {
        self.surface.snapshot().host_generation == generation
    }

    fn mounted(&self, mounted: bool) {
        self.set_native_mounted(mounted);
    }

    fn unmounted(&self) {
        self.on_host_unmounted();
    }

    fn failed(&self, generation: u64, reason: WebHostFailure) {
        self.on_load_failed(generation, reason);
    }

    fn store_wiped(&self, account: AccountId, uuid: String) {
        self.record_store_wiped(account, uuid);
    }

    fn after(&self, delay: Duration, task: Box<dyn FnOnce() + Send>) {
        let Some(spawner) = self.spawner.as_ref() else {
            return;
        };
        let shutdown = spawner.shutdown_token();
        spawner.spawn_tracked(async move {
            tokio::select! {
                () = shutdown.cancelled() => {}
                () = tokio::time::sleep(delay) => task(),
            }
        });
    }
}
