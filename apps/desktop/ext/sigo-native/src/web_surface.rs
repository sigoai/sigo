//! Safe Web surface controller, appearance persistence, and Desktop <-> Web bridge router
//! (`sigo.webview`, ADR-0087 §5, SIGO-1059).
//!
//! All `unsafe` AppKit / `WKWebView` FFI lives under `src/appkit/webview/`. This module stays
//! 100% safe Rust and never imports `sigo_protocol` (all protobuf encoding/decoding is delegated
//! to Layer 3 `sigo-account-client`).

use crate::bindings::account::snapshot::AccountStatus;
pub use crate::bindings::web_surface::snapshot::{
    WebRightPanel, WebSurfacePresentation, WebSurfaceSnapshot, WebTabVm,
};
use nsh_core::prelude::PropEnum;
use sigo_types::id::{AccountId, BotId, OperationId, PaneId, TabId};
use std::sync::{Arc, OnceLock};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use sigo_account_client::{
    AccountClient, BridgeDensityPreference, BridgeIncoming, BridgeOutgoing, BridgeRightPanel,
    BridgeThemePreference, decode_bridge_incoming, encode_bridge_outgoing,
};
use tokio::sync::watch;

use crate::account::AccountController;
use crate::carrier_bridge::{CarrierBridge, CarrierBridgeSnapshot, DesktopCarrierPort};
use crate::computers::ComputersManager;
use crate::layout::{LayoutController, LayoutShellIntent};
use crate::live_preview::controller::{LivePreviewController, PreviewRequest};
use sigo_web_surface_client::{
    Command, PageZoom, PageZoomLevel, Snapshot, SurfacePort, WebSurface, default_data_dir,
    normalize_web_route, settings_section_for_route,
};
mod appearance;
use crate::bindings::web_surface::snapshot::WebHostPhase;
use crate::projection::ShellProjectionController;
use crate::runtime::{RuntimeSpawner, ShellRuntime};
use crate::shortcuts::ShortcutsController;
use crate::state::{ShellError, ShellIntent, ShellStore};
use sigo_environment_client::WindowWorkGate;
use sigo_web_surface_client::{SLOW_AFTER, WebHostEffect, WebHostEvent, WebHostFailure};

pub use sigo_web_surface_client::MAX_WEB_TABS;

impl From<BridgeRightPanel> for WebRightPanel {
    fn from(panel: BridgeRightPanel) -> Self {
        match panel {
            BridgeRightPanel::None => Self::None,
            BridgeRightPanel::BotHomeClosed => Self::BotHomeClosed,
            BridgeRightPanel::BotHomeOpen => Self::BotHomeOpen,
        }
    }
}

impl WebSurfacePresentation {
    /// Whether `sigo.webview` is on screen.
    pub const fn shows_web(self) -> bool {
        matches!(self, Self::Page | Self::Peek)
    }

    /// Whether the terminals are on screen. A page replaces them; a Peek floats above.
    pub const fn shows_terminals(self) -> bool {
        matches!(self, Self::Workbench | Self::Peek)
    }
}

/// Persistent Web storage to delete because its account signed out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StoreWipe {
    pub(crate) account_id: AccountId,
    pub(crate) store_uuid: String,
}

impl StoreWipe {
    #[cfg(target_os = "macos")]
    fn for_account(account_id: &AccountId) -> Option<Self> {
        let store_uuid = crate::launch::current().web_data.store_uuid(account_id)?;
        Some(Self {
            account_id: account_id.to_owned(),
            store_uuid,
        })
    }

    #[cfg(not(target_os = "macos"))]
    fn for_account(_account_id: &AccountId) -> Option<Self> {
        None
    }
}

struct DesktopSurface;

impl SurfacePort for DesktopSurface {
    fn deliver(&self, frame: String) {
        deliver_b64(frame);
    }

    fn picture_page(&self) {
        #[cfg(target_os = "macos")]
        crate::appkit::webview::picture_page();
    }

    fn zoom(&self, level: PageZoomLevel) {
        #[cfg(target_os = "macos")]
        crate::appkit::webview::set_page_zoom(level);
        #[cfg(not(target_os = "macos"))]
        let _ = level;
    }
}

/// Composition-root controller owning Web surface state, appearance persistence, Explainer Peek,
/// per-account `WKWebsiteDataStore` lifecycle, and protobuf Desktop Bridge routing.
#[derive(Clone)]
pub struct WebSurfaceController {
    pub(crate) appearance: crate::worker::Worker,
    #[cfg(target_os = "macos")]
    pub(crate) assets: crate::worker::Worker,
    surface: WebSurface,
    spawner: Arc<OnceLock<RuntimeSpawner>>,
    projection: Arc<OnceLock<ShellProjectionController>>,
    live_previews: Arc<OnceLock<LivePreviewController>>,
    launch_system_browser: bool,
    store: ShellStore,
    layout: LayoutController,
    account: AccountController,
    shortcuts: ShortcutsController,
    carrier: CarrierBridge,
}

impl WebSurfaceController {
    /// Creates a new `WebSurfaceController` loading persisted appearance preferences from env.
    #[must_use]
    pub fn from_env(
        store: ShellStore,
        layout: LayoutController,
        account: AccountController,
        computers: ComputersManager,
        shortcuts: ShortcutsController,
    ) -> Self {
        let data_dir = default_data_dir();
        let reduced_motion = store.snapshot().is_ok_and(|s| s.reduced_motion);
        let account_snap = account.snapshot();
        let launch_system_browser = {
            #[cfg(feature = "automation")]
            {
                std::env::var_os("SIGO_AUTOMATION_SOCKET").is_none()
            }
            #[cfg(not(feature = "automation"))]
            {
                true
            }
        };

        let surface = WebSurface::new(
            data_dir,
            Snapshot {
                reduced_motion,
                service_origin: account_snap.service_origin,
                account_id: account_snap.account_id.into_option(),
                ..Snapshot::default()
            },
            Arc::new(DesktopSurface),
        );
        layout.apply_persisted_theme(
            WebSurfaceSnapshot::from(surface.snapshot())
                .resolved_theme
                .into(),
        );
        let carrier = CarrierBridge::new(
            Arc::new(DesktopCarrierPort {
                computers,
                account: account.clone(),
            }),
            Arc::new(deliver_b64),
        );

        Self {
            appearance: surface.appearance_worker(),
            surface,
            spawner: Arc::default(),
            projection: Arc::default(),
            live_previews: Arc::default(),
            launch_system_browser,
            // Bundled reads and confinement checks must not block WebKit or preference saves.
            #[cfg(target_os = "macos")]
            assets: crate::worker::Worker::new("sigo-web-assets", 64),
            store,
            layout,
            account,
            shortcuts,
            carrier,
        }
    }

    /// Returns the Environment carrier bridge snapshot for automation/diagnostics.
    #[must_use]
    pub fn carrier_snapshot(&self) -> CarrierBridgeSnapshot {
        self.carrier.snapshot()
    }

    /// Starts background watchers synchronizing persisted theme into `LayoutController`,
    /// account sign-in/sign-out into `WKWebsiteDataStore` & Account JWT pushes, and shortcut
    /// updates into `SyncShortcuts`.
    pub fn start_watchers(&self, runtime: &ShellRuntime) {
        // Apply persisted theme to native layout shell on startup (`DP-118`).
        let initial_resolved = self.snapshot().resolved_theme;
        let layout_startup = self.layout.clone();
        runtime.spawn_tracked(async move {
            let mode = initial_resolved.into();
            let _ = layout_startup
                .dispatch_intent_async(LayoutShellIntent::SetTheme { theme: mode })
                .await;
        });

        let _ = self.spawner.set(runtime.spawner());

        // Watch account sign-in / sign-out transitions.
        let controller_acct = self.clone();
        let mut account_rx = self.account.subscribe();
        let shutdown_acct = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            let initial = account_rx.borrow().clone();
            let mut last_phase = initial.phase;
            let mut last_account_id = initial.account_id;
            let mut last_service_origin = initial.service_origin;
            loop {
                tokio::select! {
                    () = shutdown_acct.cancelled() => break,
                    changed = account_rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                    }
                }
                let next = account_rx.borrow_and_update().clone();
                let became_signed_out =
                    last_phase == AccountStatus::SignedIn && next.phase != AccountStatus::SignedIn;
                let became_signed_in = next.phase == AccountStatus::SignedIn
                    && (last_phase != AccountStatus::SignedIn
                        || next.account_id != last_account_id);
                let service_origin_changed =
                    !next.service_origin.is_empty() && next.service_origin != last_service_origin;
                let prev_account_id = last_account_id.clone();
                last_phase = next.phase;
                last_account_id = next.account_id.clone();
                last_service_origin = next.service_origin.clone();

                if became_signed_out {
                    controller_acct
                        .handle_account_signed_out(&next.service_origin, prev_account_id.as_ref());
                } else if became_signed_in && let Some(account) = next.account_id.as_ref() {
                    controller_acct
                        .handle_account_signed_in(&next.service_origin, account)
                        .await;
                }
                if service_origin_changed {
                    controller_acct
                        .surface
                        .post(Command::ServiceOrigin(next.service_origin.clone()));
                    #[cfg(target_os = "macos")]
                    crate::appkit::webview::update_service_origin(&next.service_origin);
                }
            }
        });

        // Watch shortcut preference updates and push `SyncShortcuts` into `WKWebView` while a
        // window is present; reopen pushes the current binding snapshot.
        let controller_sc = self.clone();
        let demand = self.layout.workbench().window_demand();
        let shutdown_shortcuts = runtime.shutdown_token();
        let mut shortcuts_rx = self.shortcuts.subscribe();
        let mut window_gate =
            WindowWorkGate::new(&demand, &shutdown_shortcuts, "web-surface.shortcut-sync");
        runtime.spawn_tracked(async move {
            'outer: loop {
                if !window_gate.enter().await {
                    break 'outer;
                }
                loop {
                    let snap: crate::ShortcutsSnapshot =
                        shortcuts_rx.borrow_and_update().clone().into();
                    let globals: Vec<String> = snap
                        .registered_bindings
                        .iter()
                        .filter(|b| b.when == crate::shortcuts::ShortcutWhen::Always)
                        .map(|b| b.keystroke.clone())
                        .collect();
                    controller_sc.push_outgoing(&BridgeOutgoing::SyncShortcuts {
                        request_id: None,
                        preferences_json: crate::shortcuts::serialize_preferences(
                            &snap.preferences,
                        )
                        .unwrap_or_default(),
                        global_keystrokes: globals,
                    });
                    tokio::select! {
                        () = shutdown_shortcuts.cancelled() => break 'outer,
                        closed = window_gate.closed() => {
                            if !closed {
                                break 'outer;
                            }
                            break;
                        }
                        changed = shortcuts_rx.changed() => {
                            if changed.is_err() {
                                break 'outer;
                            }
                        }
                    }
                }
            }
        });
    }

    #[must_use]
    pub fn snapshot(&self) -> WebSurfaceSnapshot {
        self.surface.snapshot().into()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<Snapshot> {
        self.surface.subscribe()
    }

    /// Tracks whether a `WKWebView` exists for the automation endpoint.
    #[cfg(target_os = "macos")]
    pub(crate) fn set_native_mounted(&self, mounted: bool) {
        let _ = self.store.with_hooks_mut(|hooks| {
            hooks.web_surface_mounted = mounted;
        });
    }

    /// Loads the Web surface host again at the user's request.
    pub fn retry_load(&self) {
        self.apply_host_event(None, WebHostEvent::RetryRequested);
    }

    /// Reports that a Web surface or palette search needs the Web surface host.
    pub(crate) fn demand_host(&self) {
        self.apply_host_event(None, WebHostEvent::Demanded);
    }

    /// Reports that the window's Web surface host view is gone.
    #[cfg(target_os = "macos")]
    pub(crate) fn on_host_unmounted(&self) {
        self.set_native_mounted(false);
        self.apply_host_event(None, WebHostEvent::Unmounted);
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn on_load_failed(&self, generation: u64, reason: WebHostFailure) {
        self.apply_host_event(Some(generation), WebHostEvent::LoadFailed(reason));
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn on_content_process_terminated(&self, generation: u64) {
        let at = std::time::Instant::now();
        self.apply_host_event(Some(generation), WebHostEvent::ProcessCrashed { at });
    }

    pub(crate) fn is_current_host(&self, generation: u64) -> bool {
        self.surface.snapshot().host_generation == generation
    }

    /// Applies `event`, publishes the phase and performs the effect. `generation` is the view that
    /// raised the event, or `None` for events about the host itself.
    fn apply_host_event(&self, generation: Option<u64>, event: WebHostEvent) {
        let controller = self.clone();
        self.surface
            .transition(generation, event, move |effect, current| {
                controller.handle_host_effect(effect, current);
            });
    }

    fn handle_host_effect(&self, effect: WebHostEffect, current: u64) {
        let spawner = self.spawner.get().cloned();
        if effect == WebHostEffect::Build {
            self.build_host(current, None);
        } else if let (WebHostEffect::RetryAfter(delay), Some(spawner)) = (effect, spawner) {
            let controller = self.clone();
            let shutdown = spawner.shutdown_token();
            let mut snapshots = self.subscribe();
            spawner.spawn_tracked(async move {
                // A hidden Web surface waits until it is shown again.
                let due = async {
                    tokio::time::sleep(delay).await;
                    snapshots
                        .wait_for(|snap| snap.presentation.shows_web())
                        .await
                        .is_ok()
                };
                tokio::select! {
                    () = shutdown.cancelled() => {}
                    shown = due => if shown {
                        controller
                            .apply_host_event(Some(current), WebHostEvent::RetryTimerElapsed);
                    }
                }
            });
        }
    }

    /// Replaces the native view, first removing the storage of a signed-out account.
    fn build_host(&self, generation: u64, wipe: Option<StoreWipe>) {
        // Streams opened by the replaced document have no reader any more.
        self.carrier.reset_all("web_host_replaced");
        let spawner = self.spawner.get().cloned();
        let Some(spawner) = spawner else {
            return;
        };
        let controller = self.clone();
        let shutdown = spawner.shutdown_token();
        spawner.spawn_tracked(async move {
            tokio::select! {
                () = shutdown.cancelled() => {}
                () = tokio::time::sleep(SLOW_AFTER) => {
                    controller
                        .apply_host_event(Some(generation), WebHostEvent::SlowTimerElapsed);
                }
            }
        });
        #[cfg(target_os = "macos")]
        crate::appkit::webview::replace(Some(generation), wipe, self.clone(), spawner);
        #[cfg(not(target_os = "macos"))]
        drop(wipe);
    }

    /// Attaches the unified `ShellProjectionController` so validated bridge messages
    /// (`ReportExplainerSummary`, `PaletteSearchResponse`) update native projection slices.
    pub fn attach_projection(&self, projection: ShellProjectionController) {
        let snap = self.snapshot();
        projection.set_appearance(
            snap.theme.js_name(),
            snap.resolved_theme.js_name(),
            snap.density.js_name(),
        );
        let _ = self.projection.set(projection);
    }

    pub(crate) fn attach_live_previews(&self, previews: LivePreviewController) {
        let _ = self.live_previews.set(previews);
    }

    #[cfg(feature = "automation")]
    pub(crate) fn live_preview_snapshot(&self) -> crate::LivePreviewSnapshot {
        self.live_previews
            .get()
            .map(|p| p.snapshot())
            .unwrap_or_default()
    }

    fn open_live_preview(&self, mut request: PreviewRequest) {
        let Some(previews) = self.live_previews.get() else {
            return;
        };
        if let Some(projection) = self.projection.get() {
            let bots = projection.workbench();
            let name = bots.bot_name(&request.environment_id, &request.bot_id);
            request.bot = name.unwrap_or_default();
        }
        previews.open(request);
    }

    /// The first account-backed palette query requests WebKit without taking over the window.
    pub fn request_palette_search(&self, query: &str, limit: u32) -> bool {
        if !self
            .surface
            .apply(Command::Search {
                query: query.into(),
                limit,
            })
            .accepted
        {
            return false;
        }
        self.demand_host();
        true
    }

    pub fn record_blocked_bridge(&self, _origin: &str) {
        self.surface.post(Command::BlockedBridge);
    }

    pub fn record_blocked_navigation(&self, _url: &str) {
        self.surface.post(Command::BlockedNavigation);
    }

    pub fn on_navigation_finished(&self, _url: &str, title: &str) {
        if !title.is_empty() {
            self.surface.post(Command::Title(title.to_owned()));
        }
    }

    /// Opens a page's `http`/`https` URL in the system browser.
    pub fn handle_external_navigation(&self, url: &str) -> Result<(), ShellError> {
        self.open_outside(
            ShellIntent::OpenExternal {
                url: url.to_owned(),
            },
            url,
        )
    }

    /// Opens a link the user clicked in the page, which may also be `mailto:`.
    pub fn handle_link_click(&self, url: &str) -> Result<(), ShellError> {
        self.open_outside(
            ShellIntent::OpenLink {
                url: url.to_owned(),
            },
            url,
        )
    }

    /// Validates `url` through `intent` and hands it to macOS outside automation.
    fn open_outside(&self, intent: ShellIntent, url: &str) -> Result<(), ShellError> {
        self.store.dispatch(intent)?;
        if self.launch_system_browser {
            open_in_os_browser(url);
        }
        Ok(())
    }

    /// Opens or activates a Web surface tab in the bounded mounted tab pool and shows `sigo.webview`.
    pub fn open_tab(
        &self,
        tab_id: Option<TabId>,
        route: &str,
        title: Option<String>,
    ) -> WebSurfaceSnapshot {
        let normalized_route = normalize_web_route(route);
        if let Some(section) = settings_section_for_route(&normalized_route) {
            self.shortcuts.set_settings_state(true, section);
            return self.snapshot();
        }
        self.surface
            .apply(Command::Open {
                id: tab_id,
                route: normalized_route,
                title,
            })
            .snapshot
            .into()
    }

    pub fn select_tab(&self, tab_id: &TabId) -> WebSurfaceSnapshot {
        self.surface
            .apply(Command::Select(tab_id.clone()))
            .snapshot
            .into()
    }

    pub fn close_tab(&self, tab_id: &TabId) -> WebSurfaceSnapshot {
        self.close_tab_at(tab_id, None)
    }

    pub fn close_bot_pages(&self, bot_id: &BotId) {
        self.surface.apply(Command::CloseBot(bot_id.clone()));
    }

    fn close_tab_at(&self, tab_id: &TabId, epoch: Option<u64>) -> WebSurfaceSnapshot {
        self.surface
            .apply(Command::Close {
                id: tab_id.clone(),
                epoch,
            })
            .snapshot
            .into()
    }

    pub fn hide(&self) -> WebSurfaceSnapshot {
        self.surface.apply(Command::Hide).snapshot.into()
    }

    pub fn open_explainer_peek(&self, route: &str, title: Option<String>) -> WebSurfaceSnapshot {
        self.surface
            .apply(Command::OpenPeek {
                route: route.into(),
                title,
            })
            .snapshot
            .into()
    }

    pub fn pin_explainer_peek(&self) -> WebSurfaceSnapshot {
        self.surface.apply(Command::PinPeek).snapshot.into()
    }

    pub fn close_explainer_peek(&self) -> WebSurfaceSnapshot {
        self.surface.apply(Command::ClosePeek).snapshot.into()
    }

    /// Routes a window close gesture to the foreground Web presentation, if any.
    #[cfg_attr(
        not(target_os = "macos"),
        expect(
            clippy::unused_async,
            clippy::unused_async_trait_impl,
            reason = "awaits AppKit focus on macOS; other platforms build a stub"
        )
    )]
    pub async fn close_foreground(&self) -> bool {
        let snapshot = self.surface.snapshot();
        let epoch = snapshot.navigation_epoch;
        let snap = WebSurfaceSnapshot::from(snapshot);
        match snap.presentation {
            WebSurfacePresentation::Workbench => false,
            WebSurfacePresentation::Page => {
                let Some(tab) = snap.active_tab_id.into_option() else {
                    return false;
                };
                #[cfg(target_os = "macos")]
                if snap.host == WebHostPhase::Ready {
                    let controller = self.clone();
                    if !crate::appkit::webview::can_close_active_webview(tab.clone(), move || {
                        controller.is_current_navigation(epoch)
                    })
                    .await
                    {
                        return true;
                    }
                }
                self.close_tab_at(&tab, Some(epoch));
                true
            }
            WebSurfacePresentation::Peek => {
                #[cfg(target_os = "macos")]
                if crate::appkit::pane::has_focused_terminal().await {
                    return false;
                }
                if !self.is_current_navigation(epoch) {
                    return true;
                }
                self.close_explainer_peek();
                true
            }
        }
    }

    pub fn begin_workbench_navigation(&self) -> u64 {
        self.surface
            .apply(Command::BeginNavigation)
            .snapshot
            .navigation_epoch
    }

    pub fn complete_workbench_navigation(&self, epoch: u64) {
        self.surface.apply(Command::CompleteNavigation(epoch));
    }

    /// Invalidates in-flight focus requests from the previous generation (SIGO-1189).
    pub fn begin_focus_generation(&self) -> u64 {
        let outcome = self.surface.apply(Command::BeginFocus);
        if outcome.accepted {
            outcome.snapshot.focus_generation
        } else {
            0
        }
    }

    /// Advances the focus generation and tells the page that native (Scratch or its Space chooser)
    /// now owns focus, so the page captures its selection/scroll state and suspends focus-restore
    /// timers (`SIGO-1191`).
    pub fn suspend_web_focus_for_native(&self) -> u64 {
        let token = self.begin_focus_generation();
        self.emit_web_focus_state(false, token);
        token
    }

    /// Pushes a page focus-ownership update with the native focus generation token.
    pub fn emit_web_focus_state(&self, page_focused: bool, generation: u64) {
        self.emit_web_focus_state_guarded(page_focused, generation);
    }

    pub fn emit_web_focus_state_guarded(&self, page_focused: bool, generation: u64) -> bool {
        self.surface
            .apply(Command::FocusState {
                page_focused,
                generation,
            })
            .accepted
    }

    fn is_focus_generation_current(&self, token: u64) -> bool {
        token != 0 && self.surface.snapshot().focus_generation == token
    }

    /// Moves AppKit first responder into `sigo.webview` and notifies the SPA to restore caret.
    pub async fn focus_web(&self, restore_caret: bool) -> (bool, WebSurfaceSnapshot) {
        let token = self.begin_focus_generation();
        self.focus_web_guarded(token, restore_caret).await
    }

    /// Guarded `focus_web`: ignored unless `token` is still the current focus generation.
    pub async fn focus_web_guarded(
        &self,
        token: u64,
        restore_caret: bool,
    ) -> (bool, WebSurfaceSnapshot) {
        if !self.is_focus_generation_current(token) {
            return (false, self.snapshot());
        }
        self.focus_web_with_token(token, None, restore_caret).await
    }

    /// Resolves the foreground Web focus target while checking the navigation epoch and
    /// presentation. Hidden workbench has no Web focus target.
    fn focus_target(&self, expected: Option<u64>) -> Option<(u64, TabId, String)> {
        self.surface.snapshot().focus_target(expected)
    }

    async fn focus_web_for_navigation(
        &self,
        expected: Option<u64>,
        restore_caret: bool,
    ) -> (bool, WebSurfaceSnapshot) {
        if self.focus_target(expected).is_none() {
            return (false, self.snapshot());
        }
        let token = self.begin_focus_generation();
        self.focus_web_with_token(token, expected, restore_caret)
            .await
    }

    #[cfg_attr(
        not(target_os = "macos"),
        expect(
            clippy::unused_async,
            clippy::unused_async_trait_impl,
            reason = "awaits AppKit focus on macOS; other platforms build a stub"
        )
    )]
    async fn focus_web_with_token(
        &self,
        token: u64,
        expected: Option<u64>,
        restore_caret: bool,
    ) -> (bool, WebSurfaceSnapshot) {
        if !self.is_focus_generation_current(token) {
            return (false, self.snapshot());
        }
        let Some((epoch, active_tab_id, active_route)) = self.focus_target(expected) else {
            return (false, self.snapshot());
        };
        #[cfg(target_os = "macos")]
        let focused = {
            let controller = self.clone();
            crate::appkit::webview::focus_active_webview(move || {
                controller.is_current_navigation(epoch)
                    && controller.is_focus_generation_current(token)
            })
            .await
        };
        #[cfg(not(target_os = "macos"))]
        let focused = false;
        if !focused
            || !self.is_current_navigation(epoch)
            || !self.is_focus_generation_current(token)
        {
            return (false, self.snapshot());
        }

        let outcome = self.surface.apply(Command::FocusedWeb {
            generation: token,
            epoch,
            tab_id: active_tab_id,
            route: active_route,
            restore_caret,
        });
        (outcome.accepted, outcome.snapshot.into())
    }

    pub async fn focus_reported_page(&self) {
        let snapshot = self.surface.snapshot();
        if snapshot.focus_ready {
            self.focus_web_for_navigation(Some(snapshot.navigation_epoch), true)
                .await;
        }
    }

    fn is_current_navigation(&self, epoch: u64) -> bool {
        self.surface.snapshot().navigation_epoch == epoch
    }

    /// Moves AppKit first responder explicitly back to a native `sigo.pane`.
    pub async fn focus_pane(&self, pane_id: Option<PaneId>) -> (bool, WebSurfaceSnapshot) {
        let token = self.begin_focus_generation();
        self.focus_pane_with_token(pane_id, token).await
    }

    /// Guarded `focus_pane`: ignored unless `token` is still the current focus generation.
    pub async fn focus_pane_guarded(
        &self,
        token: u64,
        pane_id: Option<PaneId>,
    ) -> (bool, WebSurfaceSnapshot) {
        if !self.is_focus_generation_current(token) {
            return (false, self.snapshot());
        }
        self.focus_pane_with_token(pane_id, token).await
    }

    #[cfg_attr(
        not(target_os = "macos"),
        expect(
            clippy::unused_async,
            clippy::unused_async_trait_impl,
            reason = "awaits AppKit focus on macOS; other platforms build a stub"
        )
    )]
    async fn focus_pane_with_token(
        &self,
        pane_id: Option<PaneId>,
        token: u64,
    ) -> (bool, WebSurfaceSnapshot) {
        if !self.is_focus_generation_current(token) {
            return (false, self.snapshot());
        }
        #[cfg(target_os = "macos")]
        let focused = {
            let target_pane =
                pane_id.or_else(|| self.layout.snapshot().focused_pane_id.into_option());
            crate::appkit::pane::focus_pane_by_id(target_pane).await
        };
        #[cfg(not(target_os = "macos"))]
        let focused = {
            let _ = pane_id;
            false
        };
        if !self.is_focus_generation_current(token) {
            return (focused, self.snapshot());
        }

        let outcome = self.surface.apply(Command::FocusedPane(token));
        (focused && outcome.accepted, outcome.snapshot.into())
    }

    /// Dispatches an incoming base64-encoded `sigo.desktop_bridge.v1.WebToNative` frame received
    /// directly from `WKScriptMessageHandler` (never crossing TSX).
    pub fn handle_incoming_bridge_frame_b64(
        &self,
        spawner: &RuntimeSpawner,
        generation: u64,
        frame_b64: String,
    ) {
        if !self.is_current_host(generation) {
            return;
        }
        // Fast-path synchronous FIFO dispatch for carrier stream data/close/reset frames so
        // Tokio's multi-threaded scheduler can never reorder a request frame past `close_stream`.
        if let Ok(raw) = BASE64_STD.decode(frame_b64.trim())
            && let Ok(decoded) = decode_bridge_incoming(&raw)
        {
            match decoded {
                BridgeIncoming::CarrierStreamFrame {
                    stream_id,
                    data,
                    end_stream,
                    ..
                } => {
                    self.carrier
                        .handle_stream_frame(stream_id, data, end_stream);
                    return;
                }
                BridgeIncoming::CarrierCloseStream { stream_id, .. } => {
                    self.carrier.handle_close_stream(stream_id);
                    return;
                }
                BridgeIncoming::CarrierResetStream {
                    stream_id, reason, ..
                } => {
                    self.carrier.handle_reset_stream(stream_id, &reason);
                    return;
                }
                // In order too: of two quick reports, the last one is the state of the page.
                BridgeIncoming::ReportRightPanel { tab_id, panel } => {
                    if let Err(err) = self.report_right_panel(&tab_id, panel.into()) {
                        tracing::warn!(error = %err, "rejected right panel report");
                    }
                    return;
                }
                _ => {}
            }
        }

        let controller = self.clone();
        spawner.spawn_tracked(async move {
            if let Err(err) = controller
                .dispatch_bridge_frame(generation, &frame_b64)
                .await
            {
                tracing::warn!(error = %err, "failed to dispatch WebToNative bridge frame");
            }
        });
    }

    /// Processes a single base64-encoded `WebToNative` frame and delivers any reply directly to
    /// `WKWebView`, returning the optional base64-encoded reply for automation/unit tests.
    pub async fn dispatch_incoming_bridge_b64(
        &self,
        frame_b64: &str,
    ) -> Result<Option<String>, ShellError> {
        let generation = self.surface.snapshot().host_generation;
        self.dispatch_bridge_frame(generation, frame_b64).await
    }

    /// Follows a page to its new route. Returns whether that page is in front.
    fn report_web_route(
        &self,
        request_id: Option<&OperationId>,
        tab_id: &TabId,
        route: String,
        title: String,
        peek: bool,
    ) -> bool {
        self.surface
            .apply(Command::Route {
                request_id: request_id.cloned(),
                tab_id: tab_id.clone(),
                route,
                title,
                peek,
            })
            .accepted
    }

    fn report_right_panel(&self, tab_id: &TabId, panel: WebRightPanel) -> Result<(), ShellError> {
        let panel = match panel {
            WebRightPanel::None => BridgeRightPanel::None,
            WebRightPanel::BotHomeClosed => BridgeRightPanel::BotHomeClosed,
            WebRightPanel::BotHomeOpen => BridgeRightPanel::BotHomeOpen,
        };
        if self
            .surface
            .apply(Command::RightPanel {
                tab_id: tab_id.clone(),
                panel,
            })
            .accepted
        {
            Ok(())
        } else {
            Err(ShellError::InvalidIntent(format!(
                "unknown Web tab: {tab_id}"
            )))
        }
    }

    pub fn toggle_right_panel(&self) -> bool {
        self.surface.apply(Command::TogglePanel).accepted
    }

    #[expect(clippy::too_many_lines, reason = "split in SIGO-1255")]
    async fn dispatch_bridge_frame(
        &self,
        generation: u64,
        frame_b64: &str,
    ) -> Result<Option<String>, ShellError> {
        let raw = BASE64_STD.decode(frame_b64.trim()).map_err(|err| {
            ShellError::InvalidIntent(format!("invalid base64 desktop bridge frame: {err}"))
        })?;
        let decoded = decode_bridge_incoming(&raw)
            .map_err(|err| ShellError::InvalidIntent(err.to_string()))?;

        match decoded {
            BridgeIncoming::AccountRequest {
                request_id,
                passive_sign_in,
            } => {
                let snap = self.snapshot();
                if passive_sign_in && !snap.presentation.shows_web() {
                    // Do not launch the system browser while a hidden pre-warmed WKWebView probes auth.
                    let reply = encode_bridge_outgoing(&BridgeOutgoing::AccountSignedOut {
                        request_id,
                        service_origin: snap.service_origin,
                    });
                    let b64 = BASE64_STD.encode(reply);
                    deliver_b64(b64.clone());
                    return Ok(Some(b64));
                }
                let reply_b64 = self.account.dispatch_bridge_frame_b64(frame_b64).await?;
                deliver_b64(reply_b64.clone());
                Ok(Some(reply_b64))
            }
            BridgeIncoming::OpenLivePreview {
                environment_id,
                bot_id,
                proof_id,
                title,
                wake,
                ..
            } => {
                self.open_live_preview(PreviewRequest {
                    environment_id,
                    bot_id,
                    proof_id,
                    title,
                    wake,
                    bot: String::new(),
                });
                Ok(None)
            }
            BridgeIncoming::OpenTerminalPane {
                terminal_id, peek, ..
            } => {
                let intent = if peek {
                    LayoutShellIntent::OpenPeek {
                        terminal_id,
                        title: None,
                        parent_terminal_id: None,
                        parent_title: None,
                        status: None,
                        initial_cols: None,
                        initial_rows: None,
                        helpers: None,
                    }
                } else {
                    LayoutShellIntent::FocusTerminal {
                        target: None,
                        terminal_id,
                    }
                };
                let _ = crate::dispatch_desktop_layout_intent(&self.layout, self, intent).await;
                if self.snapshot().presentation == WebSurfacePresentation::Workbench {
                    let _ = self.focus_pane(None).await;
                }
                Ok(None)
            }
            BridgeIncoming::ReportWebRoute {
                request_id,
                tab_id,
                route,
                title,
                peek,
            } => {
                if self.report_web_route(request_id.as_ref(), &tab_id, route, title, peek) {
                    self.focus_reported_page().await;
                }
                Ok(None)
            }
            BridgeIncoming::ReportRightPanel { tab_id, panel } => {
                self.report_right_panel(&tab_id, panel.into())?;
                Ok(None)
            }
            BridgeIncoming::UpdatePreferences { preferences, .. } => {
                let theme = (preferences.theme != BridgeThemePreference::Unspecified)
                    .then_some(preferences.theme);
                let density = (preferences.density != BridgeDensityPreference::Unspecified)
                    .then_some(preferences.density);
                let _ = self
                    .set_appearance(theme, density, preferences.reduced_motion)
                    .await;
                Ok(None)
            }
            BridgeIncoming::UpdateShortcuts {
                preferences_json, ..
            } => {
                self.save_web_shortcuts(&preferences_json);
                Ok(None)
            }
            BridgeIncoming::WebSurfaceReady {
                route,
                mounted_tabs,
                ..
            } => {
                if !self.is_current_host(generation) {
                    return Ok(None);
                }
                #[cfg(target_os = "macos")]
                crate::appkit::webview::sync_active_visibility();
                if !self
                    .surface
                    .apply(Command::Ready {
                        generation,
                        route,
                        mounted_tabs,
                    })
                    .accepted
                {
                    return Ok(None);
                }
                let sc_snap = self.shortcuts.snapshot();
                let globals: Vec<String> = sc_snap
                    .registered_bindings
                    .iter()
                    .filter(|b| b.when == crate::shortcuts::ShortcutWhen::Always)
                    .map(|b| b.keystroke.clone())
                    .collect();
                let shortcuts = BridgeOutgoing::SyncShortcuts {
                    request_id: None,
                    preferences_json: crate::shortcuts::serialize_preferences(&sc_snap.preferences)
                        .unwrap_or_default(),
                    global_keystrokes: globals,
                };
                let jwt_b64 = if self.account.snapshot().phase == AccountStatus::SignedIn {
                    self.account.account_jwt_push_frame_b64(false).await.ok()
                } else {
                    None
                };

                self.surface.apply(Command::Synchronize {
                    generation,
                    shortcuts,
                    jwt: jwt_b64,
                });
                Ok(None)
            }
            BridgeIncoming::CarrierOpenStream {
                stream_id,
                environment_id,
                priority,
                compressible,
                open_header,
                ..
            } => {
                let reply = self
                    .carrier
                    .handle_open_stream(
                        stream_id,
                        environment_id,
                        priority,
                        compressible,
                        open_header,
                    )
                    .await;
                Ok(reply)
            }
            BridgeIncoming::CarrierStreamFrame {
                stream_id,
                data,
                end_stream,
                ..
            } => {
                self.carrier
                    .handle_stream_frame(stream_id, data, end_stream);
                Ok(None)
            }
            BridgeIncoming::CarrierCloseStream { stream_id, .. } => {
                self.carrier.handle_close_stream(stream_id);
                Ok(None)
            }
            BridgeIncoming::CarrierResetStream {
                stream_id, reason, ..
            } => {
                self.carrier.handle_reset_stream(stream_id, &reason);
                Ok(None)
            }
            BridgeIncoming::OwnerAccessAction {
                request_id,
                environment_id,
                action,
            } => {
                let b64 = self
                    .carrier
                    .handle_owner_access_action(request_id, environment_id, action)
                    .await;
                Ok(Some(b64))
            }
            BridgeIncoming::ReportExplainerSummary {
                available,
                count,
                has_unread,
                ..
            } => {
                if let Some(proj) = self.projection.get() {
                    proj.set_explainer_summary(available, count, has_unread);
                }
                Ok(None)
            }
            BridgeIncoming::PaletteSearchResponse { items, .. } => {
                if let Some(proj) = self.projection.get() {
                    let mapped = items
                        .into_iter()
                        .map(|item| sigo_shell_client::PaletteWebResultItem {
                            kind: item.kind.as_str().to_owned(),
                            id: item.id,
                            title: item.title,
                            subtitle: item.subtitle,
                            route: item.route,
                            workspace_id: item.workspace_id,
                            workspace_name: item.workspace_name,
                            unread: item.unread,
                        })
                        .collect();
                    proj.set_web_palette_results(mapped);
                }
                Ok(None)
            }
            BridgeIncoming::Empty { request_id } => {
                let reply = encode_bridge_outgoing(&BridgeOutgoing::Error {
                    request_id,
                    code: "empty_payload".into(),
                    message: "Desktop bridge frame had no payload.".into(),
                });
                let b64 = BASE64_STD.encode(reply);
                deliver_b64(b64.clone());
                Ok(Some(b64))
            }
        }
    }

    async fn handle_account_signed_in(&self, service_origin: &str, account_id: &AccountId) {
        let previous_account = self.snapshot().account_id;
        self.surface.apply(Command::Account {
            service_origin: service_origin.into(),
            id: Some(account_id.clone()),
        });
        if previous_account.as_ref() != Some(account_id) {
            self.apply_host_event(None, WebHostEvent::Replaced);
        }

        let generation = self.surface.snapshot().host_generation;
        if let Ok(frame) = self.account.account_jwt_push_frame_b64(false).await {
            self.surface.post(Command::Jwt { generation, frame });
        }
    }

    fn handle_account_signed_out(
        &self,
        service_origin: &str,
        previous_account_id: Option<&AccountId>,
    ) {
        self.carrier.reset_all("signed_out");
        let cleared = AccountClient::encode_session_cleared_frame(service_origin, "signed_out");
        deliver_b64(BASE64_STD.encode(cleared));

        self.surface.apply(Command::Account {
            service_origin: service_origin.into(),
            id: None,
        });
        if let Some(projection) = self.projection.get() {
            projection.reset_web_bridge_summaries();
        }
        let wipe = previous_account_id.and_then(StoreWipe::for_account);
        let controller = self.clone();
        self.surface
            .transition(None, WebHostEvent::Replaced, move |effect, generation| {
                if effect == WebHostEffect::Build {
                    controller.build_host(generation, wipe);
                } else if let Some(spawner) = controller.spawner.get().cloned() {
                    #[cfg(target_os = "macos")]
                    crate::appkit::webview::replace(None, wipe, controller, spawner);
                    #[cfg(not(target_os = "macos"))]
                    let _ = (spawner, wipe);
                }
            });
    }

    pub fn record_store_wiped(&self, account_id: AccountId, store_uuid: String) {
        self.surface.post(Command::StoreWiped {
            id: account_id,
            uuid: store_uuid,
        });
    }

    /// Evaluates JavaScript in the live `WKWebView` (test-only `automation` seam).
    #[cfg(feature = "automation")]
    #[cfg_attr(
        not(target_os = "macos"),
        expect(
            clippy::unused_async,
            clippy::unused_async_trait_impl,
            reason = "awaits the WKWebView on macOS; other platforms build a stub"
        )
    )]
    pub async fn eval_js(&self, script: String) -> Result<serde_json::Value, ShellError> {
        #[cfg(target_os = "macos")]
        {
            crate::appkit::webview::evaluate_js_json(script).await
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = script;
            Err(ShellError::WebViewNotMounted)
        }
    }

    fn push_outgoing(&self, outgoing: &BridgeOutgoing) {
        self.surface.post(Command::Outgoing(outgoing.clone()));
    }
}

fn deliver_b64(b64: String) {
    #[cfg(target_os = "macos")]
    crate::appkit::webview::deliver_bridge_frame_b64(b64);
    #[cfg(not(target_os = "macos"))]
    drop(b64);
}

fn open_in_os_browser(url: &str) {
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(url);
        c
    };
    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(url);
        c
    };
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = url;
        return;
    }
    let _ = cmd
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn web_surface(runtime: &ShellRuntime) -> WebSurfaceController {
        let store = ShellStore::new();
        let workbench = crate::workbench::WorkbenchManager::new(store.clone());
        let layout = LayoutController::new(workbench.clone());
        let account = AccountController::from_env_with_override(runtime, store.clone(), None)
            .expect("account");
        let computers = ComputersManager::new(runtime, account.clone(), workbench);
        WebSurfaceController::from_env(
            store,
            layout,
            account,
            computers,
            ShortcutsController::from_env(),
        )
    }

    #[test]
    fn opening_a_page_publishes_the_typed_snapshot() {
        let runtime = ShellRuntime::new().expect("runtime");
        let web = web_surface(&runtime);
        let id = TabId::from_static("bot:b-1");
        let snapshot = web.open_tab(Some(id.clone()), "/?bot=b-1", None);
        assert_eq!(snapshot.active_tab_id.as_ref(), Some(&id));
        assert_eq!(snapshot, web.snapshot());
        assert_eq!(web.hide().presentation, WebSurfacePresentation::Workbench);
    }
}
