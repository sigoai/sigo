//! Safe Web surface controller, appearance persistence, and Desktop <-> Web bridge router
//! (`sigo.webview`, ADR-0087 §5, SIGO-1059).
//!
//! All `unsafe` AppKit / `WKWebView` FFI lives under `src/appkit/webview/`. This module stays
//! 100% safe Rust and never imports `sigo_protocol` (all protobuf encoding/decoding is delegated
//! to Layer 3 `sigo-account-client`).

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_account_client::{
    AccountClient, BridgeDensityPreference, BridgeIncoming, BridgeOutgoing, BridgeRightPanel,
    BridgeThemePreference, decode_bridge_incoming, encode_bridge_outgoing,
    encode_connector_sign_in_returned,
};
use sigo_layout_machine::ThemeMode;
use sigo_types::secret::SecretString;
use tokio::sync::watch;

use crate::account::AccountController;
use crate::carrier_bridge::{CarrierBridge, CarrierBridgeSnapshot};
use crate::computers::ComputersManager;
use crate::layout::{LayoutController, LayoutShellIntent};
use crate::live_preview::controller::{LivePreviewController, PreviewRequest};
use crate::page_zoom::{PageZoom, PageZoomLevel};
use crate::projection::ShellProjectionController;
use crate::runtime::{RuntimeSpawner, ShellRuntime};
use crate::shortcuts::ShortcutsController;
use crate::state::{ShellError, ShellIntent, ShellStore};
use crate::web_host::{SLOW_AFTER, WebHost, WebHostEffect, WebHostEvent, WebHostPhase};
use crate::window::WindowWorkGate;

/// Maximum mounted Web tabs tracked in the bounded SPA tab pool (ADR-0087 §5).
pub const MAX_WEB_TABS: usize = 8;

/// Maximum queued outgoing frames before `WebSurfaceReady` arrives.
const MAX_PENDING_OUTGOING_FRAMES: usize = 32;

/// Acyclic Web tab summary exposed to NSH TSX signals.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WebTabVm {
    pub tab_id: String,
    pub route: String,
    pub title: String,
    pub active: bool,
    /// What the page last reported. The page owns the panel.
    pub right_panel: WebRightPanel,
}

/// What a Web page has at its right edge, for the one command that shows and hides it.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[prop(tag = "kind")]
pub enum WebRightPanel {
    #[default]
    None,
    BotHomeClosed,
    BotHomeOpen,
}

impl From<BridgeRightPanel> for WebRightPanel {
    fn from(panel: BridgeRightPanel) -> Self {
        match panel {
            BridgeRightPanel::None => Self::None,
            BridgeRightPanel::BotHomeClosed => Self::BotHomeClosed,
            BridgeRightPanel::BotHomeOpen => Self::BotHomeOpen,
        }
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[prop(tag = "kind")]
pub enum WebSurfacePresentation {
    #[default]
    Workbench,
    Page,
    Peek,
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

/// Acyclic, secret-free Web surface snapshot exposed from Rust to NSH TSX signals.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WebSurfaceSnapshot {
    pub host: WebHostPhase,
    pub presentation: WebSurfacePresentation,
    pub active_tab_id: String,
    pub active_route: String,
    pub active_title: String,
    pub mounted_tabs: u32,
    pub open_tabs: Vec<WebTabVm>,
    /// The panel of the page in front; `None` when no page is.
    pub right_panel: WebRightPanel,
    pub peek_tab_id: String,
    pub peek_route: String,
    pub peek_title: String,
    /// The page in front is a dialog over the whole window (such as New Bot), so the stage keeps showing
    /// what was open before: the page at `behind_route`, or the terminals when that is empty.
    pub dialog: bool,
    pub behind_route: String,
    pub theme: String,
    pub resolved_theme: String,
    pub density: String,
    /// Zoom of all Web content, from 50 to 200.
    pub page_zoom_percent: u32,
    pub reduced_motion: bool,
    pub service_origin: String,
    pub account_id: String,
    pub last_focus_target: String,
    pub blocked_bridge_count: u64,
    pub blocked_navigation_count: u64,
    pub store_wipe_count: u64,
    pub last_wiped_account_id: String,
    pub last_wiped_store_uuid: String,
    pub revision: u64,
}

impl Default for WebSurfaceSnapshot {
    fn default() -> Self {
        Self {
            host: WebHostPhase::Dormant,
            presentation: WebSurfacePresentation::Workbench,
            active_tab_id: String::new(),
            active_route: "/".into(),
            active_title: String::new(),
            mounted_tabs: 0,
            open_tabs: Vec::new(),
            right_panel: WebRightPanel::None,
            peek_tab_id: String::new(),
            peek_route: String::new(),
            peek_title: String::new(),
            dialog: false,
            behind_route: String::new(),
            theme: "system".into(),
            resolved_theme: "dark".into(),
            density: "comfortable".into(),
            page_zoom_percent: PageZoomLevel::default().percent(),
            reduced_motion: false,
            service_origin: String::new(),
            account_id: String::new(),
            last_focus_target: "pane".into(),
            blocked_bridge_count: 0,
            blocked_navigation_count: 0,
            store_wipe_count: 0,
            last_wiped_account_id: String::new(),
            last_wiped_store_uuid: String::new(),
            revision: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedAppearance {
    theme: String,
    density: String,
    /// Absent in files written before page zoom existed.
    #[serde(default, deserialize_with = "PageZoomLevel::deserialize_or_default")]
    page_zoom_percent: PageZoomLevel,
}

#[derive(Debug, PartialEq, Eq)]
struct Appearance {
    theme: BridgeThemePreference,
    density: BridgeDensityPreference,
    page_zoom: PageZoomLevel,
}

impl Default for Appearance {
    fn default() -> Self {
        Self {
            theme: BridgeThemePreference::System,
            density: BridgeDensityPreference::Comfortable,
            page_zoom: PageZoomLevel::default(),
        }
    }
}

struct WebSurfaceInner {
    host: WebHost,
    /// Set once by `start_watchers`; runs the host's timers.
    spawner: Option<RuntimeSpawner>,
    snapshot: WebSurfaceSnapshot,
    page_zoom: PageZoomLevel,
    focus_generation: u64,
    navigation_epoch: u64,
    visits: VecDeque<Destination>,
    tab_requests: HashMap<String, String>,
    focus_request: Option<WebFocusRequest>,
    pending_outgoing: VecDeque<String>,
    pending_palette_search: Option<String>,
    data_dir: PathBuf,
    next_tab_seq: u64,
    next_search_seq: u64,
    launch_system_browser: bool,
    projection: Option<ShellProjectionController>,
    live_previews: Option<LivePreviewController>,
}

/// Persistent Web storage to delete because its account signed out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StoreWipe {
    pub(crate) account_id: String,
    pub(crate) store_uuid: String,
}

impl StoreWipe {
    #[cfg(target_os = "macos")]
    fn for_account(account_id: &str) -> Option<Self> {
        let store_uuid = crate::launch::current().web_data.store_uuid(account_id)?;
        Some(Self {
            account_id: account_id.to_owned(),
            store_uuid,
        })
    }

    #[cfg(not(target_os = "macos"))]
    fn for_account(_account_id: &str) -> Option<Self> {
        None
    }
}

#[derive(PartialEq, Eq)]
enum WebFocusRequest {
    AwaitingRoute,
    Ready,
}

#[derive(PartialEq, Eq)]
enum Destination {
    Workbench,
    WebTab(String),
}

impl WebSurfaceInner {
    fn enqueue(&mut self, outgoing: &BridgeOutgoing) {
        self.enqueue_frame(BASE64_STD.encode(encode_bridge_outgoing(outgoing)));
    }

    fn enqueue_frame(&mut self, frame: String) {
        if self.host.is_ready() && self.snapshot.presentation.shows_web() {
            self.flush_pending_frames();
            deliver_b64(frame);
        } else {
            if self.pending_outgoing.len() >= MAX_PENDING_OUTGOING_FRAMES {
                self.pending_outgoing.pop_front();
            }
            self.pending_outgoing.push_back(frame);
        }
    }

    fn flush_pending_frames(&mut self) {
        for frame in self.pending_outgoing.drain(..) {
            deliver_b64(frame);
        }
    }

    fn navigate(&mut self, tab_id: String, route: String, peek: bool) {
        let request_id = self.navigation_epoch.to_string();
        self.tab_requests.insert(tab_id.clone(), request_id.clone());
        self.enqueue(&BridgeOutgoing::NavigateWebSurface {
            request_id,
            tab_id,
            route,
            activate: true,
            peek,
        });
    }

    fn forget_tab(&mut self, tab_id: String) {
        self.tab_requests.remove(&tab_id);
        self.visits
            .retain(|visit| !matches!(visit, Destination::WebTab(id) if id == &tab_id));
        self.enqueue(&BridgeOutgoing::CloseWebTab {
            request_id: String::new(),
            tab_id,
        });
    }

    fn dismiss_peek(&mut self) {
        let tab_id = std::mem::take(&mut self.snapshot.peek_tab_id);
        if !tab_id.is_empty() {
            self.snapshot.peek_route.clear();
            self.snapshot.peek_title.clear();
            self.forget_tab(tab_id);
        }
    }

    fn visit(&mut self, destination: Destination) {
        self.visits.retain(|previous| previous != &destination);
        self.visits.push_back(destination);
    }

    fn select_page(&mut self, tab_id: &str, route: &str, title: &str) {
        self.navigation_epoch = self.navigation_epoch.wrapping_add(1);
        self.visit(Destination::WebTab(tab_id.into()));
        self.focus_request = Some(WebFocusRequest::AwaitingRoute);
        self.snapshot.presentation = WebSurfacePresentation::Page;
        self.snapshot.active_tab_id = tab_id.into();
        self.snapshot.active_route = route.into();
        self.snapshot.active_title = title.into();
    }

    /// Updates whether a dialog is in front and the page behind it.
    fn settle_dialog(&mut self) {
        let snap = &mut self.snapshot;
        snap.dialog = snap.presentation == WebSurfacePresentation::Page
            && is_dialog_route(&snap.active_route);
        // The dialog itself is the last visit.
        snap.behind_route = match self.visits.iter().rev().nth(1) {
            Some(Destination::WebTab(id)) if snap.dialog => snap
                .open_tabs
                .iter()
                .find(|tab| &tab.tab_id == id)
                .map(|tab| tab.route.clone())
                .unwrap_or_default(),
            _ => String::new(),
        };
    }

    /// Drops the panels of pages that are gone, and takes the one of the page in front. New Bot
    /// becomes the page of the Bot made in it, and that page can report before its route does, so
    /// the report stays with the tab.
    fn settle_right_panel(&mut self) {
        let ready = self.host.is_ready();
        let snap = &mut self.snapshot;
        for tab in &mut snap.open_tabs {
            if !ready || bot_of_route(&tab.route).is_none() {
                tab.right_panel = WebRightPanel::None;
            }
        }
        snap.right_panel = snap
            .open_tabs
            .iter()
            .find(|tab| {
                snap.presentation == WebSurfacePresentation::Page
                    && !snap.dialog
                    && tab.tab_id == snap.active_tab_id
            })
            .map_or(WebRightPanel::None, |tab| tab.right_panel);
    }

    fn reveal_workbench(&mut self) {
        self.navigation_epoch = self.navigation_epoch.wrapping_add(1);
        self.visit(Destination::Workbench);
        self.focus_request = None;
        self.dismiss_peek();
        self.snapshot.presentation = WebSurfacePresentation::Workbench;
    }
}

fn default_data_dir() -> PathBuf {
    for key in ["SIGO_TEST_DATA_DIR", "SIGO_STATE_DIR", "XDG_STATE_HOME"] {
        if let Ok(value) = std::env::var(key)
            && !value.trim().is_empty()
        {
            return PathBuf::from(value);
        }
    }
    if let Ok(home) = std::env::var("HOME")
        && !home.trim().is_empty()
    {
        return PathBuf::from(home).join(".config").join("sigo");
    }
    std::env::temp_dir().join("sigo-desktop")
}

fn appearance_file(data_dir: &Path) -> PathBuf {
    data_dir.join("appearance.json")
}

fn load_persisted_appearance(data_dir: &Path) -> Appearance {
    let Some(parsed) = std::fs::read_to_string(appearance_file(data_dir))
        .ok()
        .and_then(|raw| serde_json::from_str::<PersistedAppearance>(&raw).ok())
    else {
        return Appearance::default();
    };
    let theme = match BridgeThemePreference::parse(&parsed.theme) {
        BridgeThemePreference::Unspecified => BridgeThemePreference::System,
        other => other,
    };
    let density = match BridgeDensityPreference::parse(&parsed.density) {
        BridgeDensityPreference::Unspecified => BridgeDensityPreference::Comfortable,
        other => other,
    };
    Appearance {
        theme,
        density,
        page_zoom: parsed.page_zoom_percent,
    }
}

fn persist_appearance(data_dir: &Path, theme: &str, density: &str, page_zoom: PageZoomLevel) {
    let path = appearance_file(data_dir);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let payload = PersistedAppearance {
        theme: theme.to_owned(),
        density: density.to_owned(),
        page_zoom_percent: page_zoom,
    };
    if let Ok(json) = serde_json::to_string_pretty(&payload) {
        let _ = std::fs::write(path, json);
    }
}

fn resolve_theme(theme: &str) -> &'static str {
    if theme == "light" { "light" } else { "dark" }
}

/// Composition-root controller owning Web surface state, appearance persistence, Explainer Peek,
/// per-account `WKWebsiteDataStore` lifecycle, and protobuf Desktop Bridge routing.
#[derive(Clone)]
pub struct WebSurfaceController {
    inner: Arc<Mutex<WebSurfaceInner>>,
    /// Held during a write of `appearance.json`, never together with `inner`.
    appearance_write: Arc<Mutex<()>>,
    store: ShellStore,
    layout: LayoutController,
    account: AccountController,
    shortcuts: ShortcutsController,
    carrier: CarrierBridge,
    snapshot_tx: watch::Sender<WebSurfaceSnapshot>,
    revision: Arc<AtomicU64>,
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
        let Appearance {
            theme,
            density,
            page_zoom,
        } = load_persisted_appearance(&data_dir);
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

        let theme_str = theme.as_str().to_owned();
        let resolved = resolve_theme(&theme_str).to_owned();
        let initial_layout_theme = if resolved == "light" {
            ThemeMode::Light
        } else {
            ThemeMode::Dark
        };
        let density_str = density.as_str().to_owned();

        let initial = WebSurfaceSnapshot {
            theme: theme_str,
            resolved_theme: resolved,
            density: density_str,
            page_zoom_percent: page_zoom.percent(),
            reduced_motion,
            service_origin: account_snap.service_origin,
            account_id: account_snap.account_id,
            ..WebSurfaceSnapshot::default()
        };
        let (snapshot_tx, _) = watch::channel(initial.clone());
        layout.apply_persisted_theme(initial_layout_theme);
        let carrier = CarrierBridge::new(computers, account.clone(), Arc::new(deliver_b64));

        Self {
            inner: Arc::new(Mutex::new(WebSurfaceInner {
                host: WebHost::default(),
                spawner: None,
                snapshot: initial,
                page_zoom,
                focus_generation: 0,
                navigation_epoch: 0,
                visits: VecDeque::from([Destination::Workbench]),
                tab_requests: HashMap::new(),
                focus_request: None,
                pending_outgoing: VecDeque::new(),
                pending_palette_search: None,
                data_dir,
                next_tab_seq: 1,
                next_search_seq: 1,
                launch_system_browser,
                projection: None,
                live_previews: None,
            })),
            appearance_write: Arc::default(),
            store,
            layout,
            account,
            shortcuts,
            carrier,
            snapshot_tx,
            revision: Arc::new(AtomicU64::new(0)),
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
            let mode = if initial_resolved == "light" {
                ThemeMode::Light
            } else {
                ThemeMode::Dark
            };
            let _ = layout_startup
                .dispatch_intent_async(LayoutShellIntent::SetTheme { theme: mode })
                .await;
        });

        if let Ok(mut guard) = self.inner.lock() {
            guard.spawner = Some(runtime.spawner());
        }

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
                let became_signed_out = last_phase == "signedIn" && next.phase != "signedIn";
                let became_signed_in = next.phase == "signedIn"
                    && (last_phase != "signedIn" || next.account_id != last_account_id);
                let service_origin_changed =
                    !next.service_origin.is_empty() && next.service_origin != last_service_origin;
                let prev_account_id = last_account_id.clone();
                last_phase = next.phase.clone();
                last_account_id = next.account_id.clone();
                last_service_origin = next.service_origin.clone();

                if became_signed_out {
                    controller_acct
                        .handle_account_signed_out(&next.service_origin, &prev_account_id);
                } else if became_signed_in {
                    controller_acct
                        .handle_account_signed_in(&next.service_origin, &next.account_id)
                        .await;
                }
                if service_origin_changed {
                    controller_acct.update_snapshot(|snap| {
                        snap.service_origin.clone_from(&next.service_origin);
                    });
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
                    let snap = shortcuts_rx.borrow_and_update().clone();
                    let globals: Vec<String> = snap
                        .registered_bindings
                        .iter()
                        .filter(|b| b.when == "always")
                        .map(|b| b.keystroke.clone())
                        .collect();
                    controller_sc.push_outgoing(&BridgeOutgoing::SyncShortcuts {
                        request_id: String::new(),
                        preferences_json: snap.preferences_json,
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
        self.snapshot_tx.borrow().clone()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<WebSurfaceSnapshot> {
        self.snapshot_tx.subscribe()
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
    pub(crate) fn on_load_failed(&self, generation: u64, reason: crate::web_host::WebHostFailure) {
        self.apply_host_event(Some(generation), WebHostEvent::LoadFailed(reason));
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn on_content_process_terminated(&self, generation: u64) {
        let at = std::time::Instant::now();
        self.apply_host_event(Some(generation), WebHostEvent::ProcessCrashed { at });
    }

    pub(crate) fn is_current_host(&self, generation: u64) -> bool {
        self.inner
            .lock()
            .is_ok_and(|guard| guard.host.generation() == generation)
    }

    /// Applies `event`, publishes the phase and performs the effect. `generation` is the view that
    /// raised the event, or `None` for events about the host itself.
    fn apply_host_event(&self, generation: Option<u64>, event: WebHostEvent) {
        let (effect, current, spawner) = self.transition_host(generation, event);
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

    fn transition_host(
        &self,
        generation: Option<u64>,
        event: WebHostEvent,
    ) -> (WebHostEffect, u64, Option<RuntimeSpawner>) {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let effect = match generation {
            Some(generation) => guard.host.apply_from(generation, event),
            None => guard.host.apply(event),
        };
        if guard.snapshot.host != guard.host.phase() {
            self.publish_locked(&mut guard);
        }
        (effect, guard.host.generation(), guard.spawner.clone())
    }

    /// Replaces the native view, first removing the storage of a signed-out account.
    fn build_host(&self, generation: u64, wipe: Option<StoreWipe>) {
        // Streams opened by the replaced document have no reader any more.
        self.carrier.reset_all("web_host_replaced");
        let spawner = self.inner.lock().ok().and_then(|g| g.spawner.clone());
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
        projection.set_appearance(&snap.theme, &snap.resolved_theme, &snap.density);
        if let Ok(mut guard) = self.inner.lock() {
            guard.projection = Some(projection);
        }
    }

    pub(crate) fn attach_live_previews(&self, previews: LivePreviewController) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.live_previews = Some(previews);
        }
    }

    #[cfg(feature = "automation")]
    pub(crate) fn live_preview_snapshot(&self) -> crate::LivePreviewSnapshot {
        let previews = self.inner.lock().ok();
        let previews = previews.and_then(|guard| guard.live_previews.clone());
        previews.map(|p| p.snapshot()).unwrap_or_default()
    }

    fn open_live_preview(&self, mut request: PreviewRequest) {
        let (previews, projection) = match self.inner.lock() {
            Ok(guard) => (guard.live_previews.clone(), guard.projection.clone()),
            Err(_) => return,
        };
        let Some(previews) = previews else { return };
        if let Some(projection) = projection {
            let bots = projection.workbench();
            let name = bots.bot_name(&request.environment_id, &request.bot_id);
            request.bot = name.unwrap_or_default();
        }
        previews.open(request);
    }

    /// The first account-backed palette query requests WebKit without taking over the window.
    pub fn request_palette_search(&self, query: &str, limit: u32) -> bool {
        {
            let Ok(mut guard) = self.inner.lock() else {
                return false;
            };
            if guard.snapshot.account_id.is_empty() {
                return false;
            }
            let seq = guard.next_search_seq;
            guard.next_search_seq += 1;
            let frame = BASE64_STD.encode(encode_bridge_outgoing(
                &BridgeOutgoing::PaletteSearchRequest {
                    request_id: format!("palette-search-{seq}"),
                    query: query.to_owned(),
                    limit: limit.clamp(1, 50),
                },
            ));
            if guard.host.is_ready() {
                deliver_b64(frame);
            } else {
                guard.pending_palette_search = Some(frame);
            }
        }
        self.demand_host();
        true
    }

    pub fn record_blocked_bridge(&self, _origin: &str) {
        self.update_snapshot(|snap| {
            snap.blocked_bridge_count = snap.blocked_bridge_count.saturating_add(1);
        });
    }

    pub fn record_blocked_navigation(&self, _url: &str) {
        self.update_snapshot(|snap| {
            snap.blocked_navigation_count = snap.blocked_navigation_count.saturating_add(1);
        });
    }

    pub fn on_navigation_finished(&self, _url: &str, title: &str) {
        if title.is_empty() {
            return;
        }
        self.update_snapshot(|snap| {
            if snap.active_title.is_empty() {
                title.clone_into(&mut snap.active_title);
            }
        });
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
        let should_launch = self
            .inner
            .lock()
            .is_ok_and(|guard| guard.launch_system_browser);
        if should_launch {
            open_in_os_browser(url);
        }
        Ok(())
    }

    /// Opens or activates a Web surface tab in the bounded mounted tab pool and shows `sigo.webview`.
    pub fn open_tab(
        &self,
        tab_id: Option<String>,
        route: &str,
        title: Option<String>,
    ) -> WebSurfaceSnapshot {
        let normalized_route = normalize_web_route(route);
        if let Some(section) = settings_section_for_route(&normalized_route) {
            self.shortcuts.set_settings_state(true, section);
            return self.snapshot();
        }
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let tid = tab_id
            .filter(|id| !id.trim().is_empty())
            .unwrap_or_else(|| {
                let seq = guard.next_tab_seq;
                guard.next_tab_seq = seq.saturating_add(1);
                format!("web-tab-{seq}")
            });
        let title = title
            .filter(|title| !title.trim().is_empty())
            .unwrap_or_else(|| title_for_route(&normalized_route));

        for tab in &mut guard.snapshot.open_tabs {
            tab.active = tab.tab_id == tid;
        }
        if let Some(tab) = guard.snapshot.open_tabs.iter_mut().find(|tab| tab.active) {
            tab.route.clone_from(&normalized_route);
            tab.title.clone_from(&title);
        } else {
            if guard.snapshot.open_tabs.len() >= MAX_WEB_TABS {
                let oldest = guard
                    .visits
                    .iter()
                    .find_map(|visit| match visit {
                        Destination::WebTab(id) => guard
                            .snapshot
                            .open_tabs
                            .iter()
                            .position(|tab| &tab.tab_id == id),
                        Destination::Workbench => None,
                    })
                    .unwrap_or(0);
                let evicted = guard.snapshot.open_tabs.remove(oldest);
                guard.forget_tab(evicted.tab_id);
            }
            guard.snapshot.open_tabs.push(WebTabVm {
                tab_id: tid.clone(),
                route: normalized_route.clone(),
                title: title.clone(),
                active: true,
                right_panel: WebRightPanel::None,
            });
        }
        #[cfg(target_os = "macos")]
        if guard.snapshot.presentation == WebSurfacePresentation::Page
            && !guard.snapshot.dialog
            && is_dialog_route(&normalized_route)
        {
            crate::appkit::webview::picture_page();
        }
        guard.dismiss_peek();
        guard.select_page(&tid, &normalized_route, &title);
        guard.navigate(tid, normalized_route, false);
        guard.snapshot.mounted_tabs =
            u32::try_from(guard.snapshot.open_tabs.len()).unwrap_or(u32::MAX);
        self.publish_locked(&mut guard)
    }

    /// Selects an existing Web tab without unmounting the tab pool.
    pub fn select_tab(&self, tab_id: &str) -> WebSurfaceSnapshot {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(tab) = guard
            .snapshot
            .open_tabs
            .iter()
            .find(|tab| tab.tab_id == tab_id)
            .cloned()
        else {
            return guard.snapshot.clone();
        };
        for existing in &mut guard.snapshot.open_tabs {
            existing.active = existing.tab_id == tab_id;
        }
        guard.dismiss_peek();
        guard.select_page(tab_id, &tab.route, &tab.title);
        guard.navigate(tab.tab_id, tab.route, false);
        self.publish_locked(&mut guard)
    }

    /// Closes a Web tab and evicts its mounted subtree from the SPA.
    pub fn close_tab(&self, tab_id: &str) -> WebSurfaceSnapshot {
        self.close_tab_at(tab_id, None)
    }

    /// Closes the pages of a Bot. New Bot becomes the page of the Bot made in it, so its tab counts.
    pub fn close_bot_pages(&self, bot_id: &str) {
        for tab in self.snapshot().open_tabs {
            if bot_of_route(&tab.route).as_deref() == Some(bot_id) {
                self.close_tab(&tab.tab_id);
            }
        }
    }

    fn close_tab_at(&self, tab_id: &str, epoch: Option<u64>) -> WebSurfaceSnapshot {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if epoch.is_some_and(|value| guard.navigation_epoch != value) {
            return guard.snapshot.clone();
        }
        guard.snapshot.open_tabs.retain(|tab| tab.tab_id != tab_id);
        guard.forget_tab(tab_id.into());
        if guard.snapshot.active_tab_id == tab_id {
            guard.snapshot.active_tab_id.clear();
            guard.snapshot.active_route = "/".into();
            guard.snapshot.active_title.clear();
            if guard.snapshot.presentation == WebSurfacePresentation::Page {
                let previous = match guard.visits.back() {
                    Some(Destination::WebTab(id)) => guard
                        .snapshot
                        .open_tabs
                        .iter()
                        .find(|tab| &tab.tab_id == id)
                        .cloned(),
                    _ => None,
                };
                if let Some(tab) = previous {
                    if let Some(previous) = guard
                        .snapshot
                        .open_tabs
                        .iter_mut()
                        .find(|item| item.tab_id == tab.tab_id)
                    {
                        previous.active = true;
                    }
                    guard.select_page(&tab.tab_id, &tab.route, &tab.title);
                    guard.navigate(tab.tab_id, tab.route, false);
                } else {
                    guard.reveal_workbench();
                }
            }
        }
        guard.snapshot.mounted_tabs =
            u32::try_from(guard.snapshot.open_tabs.len()).unwrap_or(u32::MAX);
        self.publish_locked(&mut guard)
    }

    /// Hides the Web surface (without unmounting `WKWebView` or evicting mounted Web tabs) so
    /// switching back to native terminal panes preserves all Web state and latency stays < 20 ms.
    pub fn hide(&self) -> WebSurfaceSnapshot {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.reveal_workbench();
        self.publish_locked(&mut guard)
    }

    /// Opens an Explainer Peek floating over the native pane grid without tearing down or
    /// resizing underlying terminal panes (`DP-132`).
    pub fn open_explainer_peek(&self, route: &str, title: Option<String>) -> WebSurfaceSnapshot {
        let normalized = normalize_web_route(route);
        let peek_title = title
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Explainer".to_owned());
        let peek_tab_id = "explainer-peek".to_owned();

        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.navigation_epoch = guard.navigation_epoch.wrapping_add(1);
        guard.focus_request = Some(WebFocusRequest::AwaitingRoute);
        guard.snapshot.presentation = WebSurfacePresentation::Peek;
        guard.snapshot.peek_tab_id.clone_from(&peek_tab_id);
        guard.snapshot.peek_route.clone_from(&normalized);
        guard.snapshot.peek_title = peek_title;
        guard.navigate(peek_tab_id, normalized, true);
        self.publish_locked(&mut guard)
    }

    /// Pins the currently open Explainer Peek into a full Web surface tab (`DP-132`).
    pub fn pin_explainer_peek(&self) -> WebSurfaceSnapshot {
        let (route, title) = {
            let snap = self.snapshot();
            if snap.presentation != WebSurfacePresentation::Peek || snap.peek_route.is_empty() {
                return snap;
            }
            (snap.peek_route, snap.peek_title)
        };
        let pinned_id = format!(
            "explainer-tab-{}",
            self.inner.lock().map_or(1, |mut g| {
                let seq = g.next_tab_seq;
                g.next_tab_seq = seq.saturating_add(1);
                seq
            })
        );
        self.open_tab(Some(pinned_id), &route, Some(title))
    }

    /// Closes the floating Explainer Peek and hides `sigo.webview` if no regular Web tab is active.
    pub fn close_explainer_peek(&self) -> WebSurfaceSnapshot {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard.snapshot.presentation == WebSurfacePresentation::Peek {
            guard.reveal_workbench();
        }
        self.publish_locked(&mut guard)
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
        let (snap, epoch) = {
            let guard = self
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            (guard.snapshot.clone(), guard.navigation_epoch)
        };
        match snap.presentation {
            WebSurfacePresentation::Workbench => false,
            WebSurfacePresentation::Page => {
                #[cfg(target_os = "macos")]
                if snap.host == WebHostPhase::Ready {
                    let controller = self.clone();
                    if !crate::appkit::webview::can_close_active_webview(
                        snap.active_tab_id.clone(),
                        move || controller.is_current_navigation(epoch),
                    )
                    .await
                    {
                        return true;
                    }
                }
                self.close_tab_at(&snap.active_tab_id, Some(epoch));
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
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.navigation_epoch = guard.navigation_epoch.wrapping_add(1);
        guard.navigation_epoch
    }

    pub fn complete_workbench_navigation(&self, epoch: u64) {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard.navigation_epoch == epoch {
            guard.reveal_workbench();
            self.publish_locked(&mut guard);
        }
    }

    /// Advances the native focus generation token and returns it. Any in-flight focus request
    /// captured with an older token becomes a no-op (`SIGO-1189`).
    pub fn begin_focus_generation(&self) -> u64 {
        let Ok(mut guard) = self.inner.lock() else {
            return 0;
        };
        guard.focus_generation = guard.focus_generation.saturating_add(1);
        guard.focus_generation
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
        self.push_outgoing(&BridgeOutgoing::WebFocusState {
            page_focused,
            generation,
        });
    }

    /// Pushes a page focus-ownership update only while `generation` is still current, so a stale
    /// restore can never resume or steal Web focus (`SIGO-1189`, `SIGO-1191`).
    pub fn emit_web_focus_state_guarded(&self, page_focused: bool, generation: u64) -> bool {
        if !self.is_focus_generation_current(generation) {
            return false;
        }
        self.emit_web_focus_state(page_focused, generation);
        true
    }

    fn is_focus_generation_current(&self, token: u64) -> bool {
        token != 0
            && self
                .inner
                .lock()
                .is_ok_and(|guard| guard.focus_generation == token)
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
    fn focus_target(&self, expected: Option<u64>) -> Option<(u64, String, String)> {
        let guard = self.inner.lock().ok()?;
        let snap = &guard.snapshot;
        if expected.is_some_and(|epoch| guard.navigation_epoch != epoch) {
            return None;
        }
        match snap.presentation {
            WebSurfacePresentation::Workbench => None,
            WebSurfacePresentation::Page => Some((
                guard.navigation_epoch,
                snap.active_tab_id.clone(),
                snap.active_route.clone(),
            )),
            WebSurfacePresentation::Peek => Some((
                guard.navigation_epoch,
                snap.peek_tab_id.clone(),
                snap.peek_route.clone(),
            )),
        }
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

        self.emit_web_focus_state(true, token);
        self.push_outgoing(&BridgeOutgoing::FocusWebSurface {
            request_id: String::new(),
            tab_id: active_tab_id,
            restore_caret,
            generation: token,
            route: active_route,
        });

        let snap = self.update_snapshot(|s| {
            s.last_focus_target = "webview".into();
        });
        (focused, snap)
    }

    pub async fn focus_reported_page(&self) {
        let epoch = {
            let guard = self
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if guard.focus_request != Some(WebFocusRequest::Ready) {
                return;
            }
            guard.navigation_epoch
        };
        if self.focus_web_for_navigation(Some(epoch), true).await.0 {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if guard.navigation_epoch == epoch {
                guard.focus_request = None;
            }
        }
    }

    fn is_current_navigation(&self, epoch: u64) -> bool {
        self.inner
            .lock()
            .is_ok_and(|guard| guard.navigation_epoch == epoch)
    }

    /// Moves AppKit first responder explicitly back to a native `sigo.pane`.
    pub async fn focus_pane(&self, pane_id: Option<String>) -> (bool, WebSurfaceSnapshot) {
        let token = self.begin_focus_generation();
        self.focus_pane_with_token(pane_id, token).await
    }

    /// Guarded `focus_pane`: ignored unless `token` is still the current focus generation.
    pub async fn focus_pane_guarded(
        &self,
        token: u64,
        pane_id: Option<String>,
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
        pane_id: Option<String>,
        token: u64,
    ) -> (bool, WebSurfaceSnapshot) {
        if !self.is_focus_generation_current(token) {
            return (false, self.snapshot());
        }
        #[cfg(target_os = "macos")]
        let focused = {
            let target_pane = pane_id
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| self.layout.snapshot().focused_pane_id);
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

        let snap = self.update_snapshot(|s| {
            s.last_focus_target = "pane".into();
        });
        (focused, snap)
    }

    /// Zooms the Web content a page or Peek shows. Returns `false` when none is visible.
    pub fn zoom_page(&self, zoom: PageZoom) -> bool {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !guard.snapshot.presentation.shows_web() {
            return false;
        }
        let next = guard.page_zoom.after(zoom);
        if next != guard.page_zoom {
            guard.page_zoom = next;
            self.publish_locked(&mut guard);
            // Queued under the lock, so the view receives the levels in order.
            #[cfg(target_os = "macos")]
            crate::appkit::webview::set_page_zoom(next);
            self.save_appearance(guard);
        }
        true
    }

    /// Writes `appearance.json` off the calling thread, which can be AppKit's (ADR-0087 section 9).
    /// Each write takes the values of its own time, so the last one on disk is the newest.
    fn save_appearance(&self, guard: MutexGuard<'_, WebSurfaceInner>) {
        let spawner = guard.spawner.clone();
        drop(guard);
        let controller = self.clone();
        let write = move || {
            let _writing = controller
                .appearance_write
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let (data_dir, theme, density, page_zoom) = {
                let inner = controller
                    .inner
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                (
                    inner.data_dir.clone(),
                    inner.snapshot.theme.clone(),
                    inner.snapshot.density.clone(),
                    inner.page_zoom,
                )
            };
            persist_appearance(&data_dir, &theme, &density, page_zoom);
        };
        match spawner {
            Some(spawner) => spawner.spawn_blocking_tracked(write),
            // Before `start_watchers`, when no window is open yet.
            None => write(),
        }
    }

    /// The current zoom, for a Web view that is being built.
    #[cfg(target_os = "macos")]
    pub(crate) fn page_zoom(&self) -> PageZoomLevel {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .page_zoom
    }

    /// Updates theme, density, and/or reduced motion from either native shell or Web surface,
    /// persists to disk (`DP-118`), updates native `LayoutController` theme, and broadcasts
    /// `SyncPreferences` to the embedded Web surface.
    pub async fn set_appearance(
        &self,
        theme: Option<BridgeThemePreference>,
        density: Option<BridgeDensityPreference>,
        reduced_motion: Option<bool>,
    ) -> WebSurfaceSnapshot {
        let (next_theme, next_density, next_reduced, resolved, snap, projection) = {
            let Ok(mut guard) = self.inner.lock() else {
                return self.snapshot();
            };
            if let Some(t) = theme
                && t != BridgeThemePreference::Unspecified
            {
                t.as_str().clone_into(&mut guard.snapshot.theme);
                resolve_theme(&guard.snapshot.theme).clone_into(&mut guard.snapshot.resolved_theme);
            }
            if let Some(d) = density
                && d != BridgeDensityPreference::Unspecified
            {
                d.as_str().clone_into(&mut guard.snapshot.density);
            }
            if let Some(rm) = reduced_motion {
                guard.snapshot.reduced_motion = rm;
            }
            let next_theme = BridgeThemePreference::parse(&guard.snapshot.theme);
            let next_density = BridgeDensityPreference::parse(&guard.snapshot.density);
            let next_reduced = guard.snapshot.reduced_motion;
            let resolved = guard.snapshot.resolved_theme.clone();
            let snap = self.publish_locked(&mut guard);
            let projection = guard.projection.clone();
            self.save_appearance(guard);
            (
                next_theme,
                next_density,
                next_reduced,
                resolved,
                snap,
                projection,
            )
        };
        if let Some(proj) = projection {
            proj.set_appearance(&snap.theme, &snap.resolved_theme, &snap.density);
        }

        if let Some(rm) = reduced_motion {
            let _ = self
                .store
                .dispatch(ShellIntent::SetReducedMotion { enabled: rm });
        }
        let layout_theme = if resolved == "light" {
            ThemeMode::Light
        } else {
            ThemeMode::Dark
        };
        let _ = self
            .layout
            .dispatch_intent_async(LayoutShellIntent::SetTheme {
                theme: layout_theme,
            })
            .await;

        self.push_outgoing(&BridgeOutgoing::SyncPreferences {
            request_id: String::new(),
            theme: next_theme,
            density: next_density,
            reduced_motion: next_reduced,
        });
        snap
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
        let generation = {
            let guard = self
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.host.generation()
        };
        self.dispatch_bridge_frame(generation, frame_b64).await
    }

    /// Follows a page to its new route. Returns whether that page is in front.
    fn report_web_route(
        &self,
        request_id: &str,
        tab_id: &str,
        route: String,
        title: String,
        peek: bool,
    ) -> bool {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard.tab_requests.get(tab_id).map(String::as_str) != Some(request_id) {
            return false;
        }
        // A page in a tab asks for Settings by its route, and stays where it is.
        if let Some(section) = settings_section_of(&route) {
            drop(guard);
            self.shortcuts.set_settings_state(true, section);
            return false;
        }
        // `/` is My computers, which only a browser needs: here Settings has it. A page that goes
        // back there is done (New Bot was dismissed), so what was open before it is shown again.
        let was_elsewhere = |tab: &WebTabVm| tab.tab_id == tab_id && tab.route != "/";
        if !peek && route == "/" && guard.snapshot.open_tabs.iter().any(was_elsewhere) {
            drop(guard);
            self.close_tab(tab_id);
            return false;
        }
        let snap = &mut guard.snapshot;
        let current = if peek && snap.peek_tab_id == tab_id {
            snap.peek_route = route;
            if !title.is_empty() {
                snap.peek_title = title;
            }
            snap.presentation == WebSurfacePresentation::Peek
        } else {
            if !peek && snap.active_tab_id == tab_id {
                snap.active_route.clone_from(&route);
                if !title.is_empty() {
                    snap.active_title.clone_from(&title);
                }
            }
            if !peek && let Some(tab) = snap.open_tabs.iter_mut().find(|t| t.tab_id == tab_id) {
                tab.route = route;
                if !title.is_empty() {
                    tab.title = title;
                }
            }
            !peek
                && snap.presentation == WebSurfacePresentation::Page
                && snap.active_tab_id == tab_id
        };
        if current && guard.focus_request == Some(WebFocusRequest::AwaitingRoute) {
            guard.focus_request = Some(WebFocusRequest::Ready);
        }
        self.publish_locked(&mut guard);
        current
    }

    /// Keeps what the page of `tab_id` has at its right edge.
    fn report_right_panel(&self, tab_id: &str, panel: WebRightPanel) -> Result<(), ShellError> {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let tab = guard
            .snapshot
            .open_tabs
            .iter_mut()
            .find(|tab| tab.tab_id == tab_id)
            .ok_or_else(|| ShellError::InvalidIntent(format!("unknown Web tab: {tab_id}")))?;
        if tab.right_panel != panel {
            tab.right_panel = panel;
            self.publish_locked(&mut guard);
        }
        Ok(())
    }

    /// Asks the page in front to show or hide its right panel. Returns `false` when it has none.
    pub fn toggle_right_panel(&self) -> bool {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard.snapshot.right_panel == WebRightPanel::None {
            return false;
        }
        let tab_id = guard.snapshot.active_tab_id.clone();
        guard.enqueue(&BridgeOutgoing::ToggleRightPanel { tab_id });
        true
    }

    /// Hands the page what the system browser brought back from the sign-in to a connector. The page
    /// that started it is loaded even when a terminal is in front, so it does not wait to be shown.
    pub fn connector_sign_in_returned(&self, answer: &SecretString) {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let frame = BASE64_STD.encode(encode_connector_sign_in_returned(answer));
        if guard.host.is_ready() {
            deliver_b64(frame);
        } else {
            guard.enqueue_frame(frame);
        }
    }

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
                if !terminal_id.trim().is_empty() {
                    if peek {
                        let _ = crate::dispatch_desktop_layout_intent(
                            &self.layout,
                            self,
                            LayoutShellIntent::OpenPeek {
                                terminal_id,
                                title: None,
                                parent_terminal_id: None,
                                parent_title: None,
                                status: None,
                                initial_cols: None,
                                initial_rows: None,
                                helpers: None,
                            },
                        )
                        .await;
                    } else {
                        let _ = crate::dispatch_desktop_layout_intent(
                            &self.layout,
                            self,
                            LayoutShellIntent::FocusTerminal {
                                target: None,
                                terminal_id,
                            },
                        )
                        .await;
                    }
                    if self.snapshot().presentation == WebSurfacePresentation::Workbench {
                        let _ = self.focus_pane(None).await;
                    }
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
                if self.report_web_route(&request_id, &tab_id, route, title, peek) {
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
                if let Err(err) = self.shortcuts.save_preferences(&preferences_json) {
                    tracing::warn!(error = %err, "rejected shortcut update from Web surface");
                }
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
                let snap = {
                    let Ok(mut guard) = self.inner.lock() else {
                        return Ok(None);
                    };
                    guard.host.apply_from(generation, WebHostEvent::BridgeReady);
                    if !route.is_empty() && guard.snapshot.open_tabs.is_empty() {
                        guard.snapshot.active_route = route;
                    }
                    if mounted_tabs > 0 {
                        guard.snapshot.mounted_tabs = mounted_tabs;
                    }
                    let snapshot = &guard.snapshot;
                    let destination = match snapshot.presentation {
                        WebSurfacePresentation::Workbench => None,
                        WebSurfacePresentation::Page => {
                            Some((&snapshot.active_tab_id, &snapshot.active_route, false))
                        }
                        WebSurfacePresentation::Peek => {
                            Some((&snapshot.peek_tab_id, &snapshot.peek_route, true))
                        }
                    };
                    let replay = destination.and_then(|(tab_id, route, peek)| {
                        let request_id = guard.tab_requests.get(tab_id)?.clone();
                        Some(BridgeOutgoing::NavigateWebSurface {
                            request_id,
                            tab_id: tab_id.clone(),
                            route: route.clone(),
                            activate: true,
                            peek,
                        })
                    });
                    if let Some(navigation) = replay {
                        guard.enqueue(&navigation);
                    }
                    self.publish_locked(&mut guard)
                };

                // Flush initial appearance, shortcut sync, and Account JWT immediately on WebSurfaceReady
                // when presented; while hidden they queue so hidden presentation/work stays paused.
                let prefs_bytes = encode_bridge_outgoing(&BridgeOutgoing::SyncPreferences {
                    request_id: String::new(),
                    theme: BridgeThemePreference::parse(&snap.theme),
                    density: BridgeDensityPreference::parse(&snap.density),
                    reduced_motion: snap.reduced_motion,
                });
                let prefs_b64 = BASE64_STD.encode(prefs_bytes);

                let sc_snap = self.shortcuts.snapshot();
                let globals: Vec<String> = sc_snap
                    .registered_bindings
                    .iter()
                    .filter(|b| b.when == "always")
                    .map(|b| b.keystroke.clone())
                    .collect();
                let sc_bytes = encode_bridge_outgoing(&BridgeOutgoing::SyncShortcuts {
                    request_id: String::new(),
                    preferences_json: sc_snap.preferences_json,
                    global_keystrokes: globals,
                });
                let sc_b64 = BASE64_STD.encode(sc_bytes);

                let jwt_b64 = if self.account.snapshot().phase == "signedIn" {
                    self.account.account_jwt_push_frame_b64(false).await.ok()
                } else {
                    None
                };

                if let Ok(mut guard) = self.inner.lock() {
                    guard.enqueue_frame(prefs_b64);
                    guard.enqueue_frame(sc_b64);
                    if let Some(jwt) = jwt_b64 {
                        if guard.pending_palette_search.is_some() && guard.host.is_ready() {
                            deliver_b64(jwt);
                        } else {
                            guard.enqueue_frame(jwt);
                        }
                    }
                    if guard.host.is_ready()
                        && let Some(frame) = guard.pending_palette_search.take()
                    {
                        deliver_b64(frame);
                    }
                }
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
                if let Ok(guard) = self.inner.lock()
                    && let Some(proj) = &guard.projection
                {
                    proj.set_explainer_summary(available, count, has_unread);
                }
                Ok(None)
            }
            BridgeIncoming::PaletteSearchResponse { items, .. } => {
                if let Ok(guard) = self.inner.lock()
                    && let Some(proj) = &guard.projection
                {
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

    async fn handle_account_signed_in(&self, service_origin: &str, account_id: &str) {
        let previous_account = self.snapshot().account_id;
        self.update_snapshot(|snap| {
            service_origin.clone_into(&mut snap.service_origin);
            account_id.clone_into(&mut snap.account_id);
        });
        if previous_account != account_id && !account_id.is_empty() {
            self.apply_host_event(None, WebHostEvent::Replaced);
        }

        if let Ok(frame_b64) = self.account.account_jwt_push_frame_b64(false).await {
            self.push_raw_b64(frame_b64);
        }
    }

    fn handle_account_signed_out(&self, service_origin: &str, previous_account_id: &str) {
        self.carrier.reset_all("signed_out");
        let cleared = AccountClient::encode_session_cleared_frame(service_origin, "signed_out");
        deliver_b64(BASE64_STD.encode(cleared));

        if let Ok(mut guard) = self.inner.lock() {
            guard.snapshot.account_id.clear();
            service_origin.clone_into(&mut guard.snapshot.service_origin);
            guard.pending_palette_search = None;
            self.publish_locked(&mut guard);
            if let Some(proj) = &guard.projection {
                proj.reset_web_bridge_summaries();
            }
        }

        let wipe = StoreWipe::for_account(previous_account_id);
        let (effect, generation, spawner) = self.transition_host(None, WebHostEvent::Replaced);
        if effect == WebHostEffect::Build {
            self.build_host(generation, wipe);
        } else if let Some(spawner) = spawner {
            #[cfg(target_os = "macos")]
            crate::appkit::webview::replace(None, wipe, self.clone(), spawner);
            #[cfg(not(target_os = "macos"))]
            let _ = (spawner, wipe);
        }
    }

    pub fn record_store_wiped(&self, account_id: String, store_uuid: String) {
        self.update_snapshot(|snap| {
            snap.store_wipe_count = snap.store_wipe_count.saturating_add(1);
            snap.last_wiped_account_id = account_id;
            snap.last_wiped_store_uuid = store_uuid;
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
        let bytes = encode_bridge_outgoing(outgoing);
        self.push_raw_b64(BASE64_STD.encode(bytes));
    }

    fn push_raw_b64(&self, b64: String) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.enqueue_frame(b64);
        }
    }

    fn update_snapshot<F>(&self, mutate: F) -> WebSurfaceSnapshot
    where
        F: FnOnce(&mut WebSurfaceSnapshot),
    {
        let Ok(mut guard) = self.inner.lock() else {
            return self.snapshot();
        };
        mutate(&mut guard.snapshot);
        self.publish_locked(&mut guard)
    }

    fn publish_locked(&self, guard: &mut WebSurfaceInner) -> WebSurfaceSnapshot {
        if guard.host.is_ready() && guard.snapshot.presentation.shows_web() {
            guard.flush_pending_frames();
        }
        let rev = self
            .revision
            .fetch_add(1, Ordering::AcqRel)
            .saturating_add(1);
        guard.settle_dialog();
        guard.settle_right_panel();
        guard.snapshot.host = guard.host.phase();
        guard.snapshot.page_zoom_percent = guard.page_zoom.percent();
        guard.snapshot.revision = rev;
        let snap = guard.snapshot.clone();
        let _ = self.snapshot_tx.send_replace(snap.clone());
        snap
    }
}

#[cfg_attr(
    not(target_os = "macos"),
    expect(
        clippy::needless_pass_by_value,
        reason = "AppKit takes the frame by value on macOS; other platforms drop it"
    )
)]
fn deliver_b64(b64: String) {
    #[cfg(target_os = "macos")]
    crate::appkit::webview::deliver_bridge_frame_b64(b64);
    #[cfg(not(target_os = "macos"))]
    let _ = b64;
}

fn normalize_web_route(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "/".into();
    }
    if trimmed.starts_with('/') || trimmed.starts_with('?') {
        if trimmed.starts_with('?') {
            format!("/{trimmed}")
        } else {
            trimmed.to_owned()
        }
    } else {
        format!("/{trimmed}")
    }
}

fn settings_section_for_route(route: &str) -> Option<String> {
    let url = url::Url::parse(&format!("https://desktop.local{route}")).ok()?;
    if url.path() != "/" {
        return None;
    }
    if url.query_pairs().any(|(key, value)| {
        !value.is_empty() && matches!(key.as_ref(), "bot" | "explainers" | "workspaces")
    }) {
        return None;
    }
    settings_section_of(route)
}

/// The Settings page that a route names, whatever else is in it.
fn settings_section_of(route: &str) -> Option<String> {
    let section = query_of_route(route, "settings")?;
    match section.as_str() {
        // Settings knows which page holds an old section now, so those names pass through.
        "general" | "appearance" | "keyboard" | "models" | "connectors" | "account" | "plan"
        | "devices" | "add-phone" | "tokens" | "shortcuts" | "terminal" | "computer"
        | "updates" | "notifications" => Some(section),
        _ => None,
    }
}

/// The first `name` in the query of a route.
fn query_of_route(route: &str, name: &str) -> Option<String> {
    let url = url::Url::parse(&format!("https://desktop.local{route}")).ok()?;
    let (_, value) = url.query_pairs().find(|(key, _)| key == name)?;
    Some(value.into_owned())
}

fn bot_of_route(route: &str) -> Option<String> {
    query_of_route(route, "bot")
}

/// Whether the page draws a dialog over the whole window: New Bot, and signing in to a connector
/// again or reviewing it (`/?connector=<id>&env=<environmentId>`, opened by Settings).
fn is_dialog_route(route: &str) -> bool {
    bot_of_route(route).as_deref() == Some("new") || query_of_route(route, "connector").is_some()
}

fn title_for_route(route: &str) -> String {
    if route.contains("explainers=") {
        "Explainers".into()
    } else if route.contains("tab=projects") {
        "Projects".into()
    } else if route.contains("tab=documents") {
        "Documents".into()
    } else if route.contains("workspaces=") {
        "Workspaces".into()
    } else {
        "Web".into()
    }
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

    #[test]
    fn normalizes_routes_and_derives_titles() {
        assert_eq!(normalize_web_route(""), "/");
        assert_eq!(normalize_web_route("?workspaces=ws-1"), "/?workspaces=ws-1");
        assert_eq!(
            normalize_web_route("/?explainers=exp-1"),
            "/?explainers=exp-1"
        );
        assert_eq!(
            title_for_route("/?workspaces=ws-1&tab=projects"),
            "Projects"
        );
        assert_eq!(title_for_route("/?explainers=exp-1"), "Explainers");
        assert_eq!(title_for_route("/?settings=appearance"), "Web");
    }

    #[test]
    fn legacy_settings_routes_select_native_sections() {
        for section in [
            "appearance",
            "keyboard",
            "account",
            "plan",
            "devices",
            "add-phone",
            "models",
            "connectors",
            "tokens",
            "notifications",
        ] {
            assert_eq!(
                settings_section_for_route(&format!("/?settings={section}")),
                Some(section.to_owned())
            );
        }
        assert_eq!(
            settings_section_for_route("/?workspaceSettings=models"),
            None
        );
        assert_eq!(settings_section_for_route("/?settings=unknown"), None);
        assert_eq!(
            settings_section_for_route("/?settings=models&bot=b-1&env=e-1"),
            None
        );
    }

    #[test]
    fn appearance_persists_and_reloads_from_disk() {
        let dir = std::env::temp_dir().join(format!(
            "sigo-web-surface-appearance-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let page_zoom = PageZoomLevel::default().after(PageZoom::In);
        persist_appearance(&dir, "light", "compact", page_zoom);
        let light_compact = |page_zoom| Appearance {
            theme: BridgeThemePreference::Light,
            density: BridgeDensityPreference::Compact,
            page_zoom,
        };
        assert_eq!(load_persisted_appearance(&dir), light_compact(page_zoom));

        // A file without the zoom, or with an invalid one, keeps its theme and density.
        for zoom in [
            "",
            r#","pageZoomPercent":"big""#,
            r#","pageZoomPercent":null"#,
            r#","pageZoomPercent":-10"#,
            r#","pageZoomPercent":115"#,
            r#","pageZoomPercent":900"#,
        ] {
            std::fs::write(
                appearance_file(&dir),
                format!(r#"{{"theme":"light","density":"compact"{zoom}}}"#),
            )
            .unwrap();
            assert_eq!(
                load_persisted_appearance(&dir),
                light_compact(PageZoomLevel::default()),
                "{zoom}"
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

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
    fn a_page_that_goes_home_gives_way_to_what_was_open_before() {
        const BOT: &str = "/?bot=b-1&env=e-1";
        const NEW_BOT: &str = "/?bot=new&env=e-1";
        let runtime = ShellRuntime::new().expect("runtime");
        let web = web_surface(&runtime);
        let report = |tab_id: &str, route: &str| {
            let request_id = web.inner.lock().unwrap().tab_requests[tab_id].clone();
            web.report_web_route(&request_id, tab_id, route.to_owned(), String::new(), false);
            web.snapshot()
        };

        // Over the terminals.
        web.open_tab(Some("bot:new".into()), NEW_BOT, None);
        let open = report("bot:new", NEW_BOT);
        assert_eq!(open.active_route, NEW_BOT);
        assert!(open.dialog);
        assert_eq!(open.behind_route, "");
        let closed = report("bot:new", "/");
        assert_eq!(closed.presentation, WebSurfacePresentation::Workbench);
        assert_eq!(closed.open_tabs, []);
        assert!(!closed.dialog);

        // Over the page of another Bot.
        assert!(!web.open_tab(Some("bot:b-1".into()), BOT, None).dialog);
        let open = web.open_tab(Some("bot:new".into()), NEW_BOT, None);
        assert!(open.dialog);
        assert_eq!(open.behind_route, BOT);
        let closed = report("bot:new", "/");
        assert_eq!(closed.presentation, WebSurfacePresentation::Page);
        assert_eq!(closed.active_route, BOT);

        // A page that asks for Settings stays in front.
        let asked = report("bot:b-1", "/?bot=b-1&env=e-1&settings=connectors");
        assert_eq!(asked.active_route, BOT);
        assert_eq!(web.shortcuts.snapshot().settings_section, "connectors");

        // Signing in to a connector again is a dialog too.
        let connector = "/?connector=conn-1&env=e-1";
        assert!(
            web.open_tab(Some("connector".into()), connector, None)
                .dialog
        );
        assert_eq!(report("connector", "/").active_route, BOT);
        assert!(is_dialog_route("/?env=e-1&connector=conn-1"));
        assert!(!is_dialog_route("/?bot=b-1&connectors=show"));

        // One that was opened there stays.
        web.open_tab(Some("home".into()), "/", None);
        assert_eq!(report("home", "/").active_route, "/");
        web.close_tab("home");

        // The Bot made in New Bot is deleted again.
        web.open_tab(Some("bot:new".into()), NEW_BOT, None);
        report("bot:new", "/?bot=b-2&env=e-1");
        web.close_bot_pages("b-2");
        assert_eq!(web.snapshot().active_route, BOT);
    }

    #[test]
    fn the_right_panel_follows_the_page_in_front() {
        const BOT: &str = "/?bot=b-1&env=e-1";
        const NEW_BOT: &str = "/?bot=new&env=e-1";
        const WORKSPACES: &str = "/?workspaces=ws-1";
        let runtime = ShellRuntime::new().expect("runtime");
        let web = web_surface(&runtime);
        let start_page = || {
            web.demand_host();
            web.apply_host_event(None, WebHostEvent::BridgeReady);
        };
        let front = || web.snapshot().right_panel;
        let report_route = |tab_id: &str, route: &str| {
            let request_id = web.inner.lock().unwrap().tab_requests[tab_id].clone();
            web.report_web_route(&request_id, tab_id, route.to_owned(), String::new(), false);
        };
        let open = WebRightPanel::BotHomeOpen;
        let closed = WebRightPanel::BotHomeClosed;
        start_page();

        web.open_tab(Some("bot:b-1".into()), BOT, None);
        assert_eq!(front(), WebRightPanel::None);
        assert!(!web.toggle_right_panel());
        web.report_right_panel("bot:b-1", open).unwrap();
        assert_eq!(front(), open);
        assert!(web.toggle_right_panel());

        // A tab that is not open cannot report.
        assert!(web.report_right_panel("bot:b-9", closed).is_err());
        assert_eq!(front(), open);

        // Another page, New Bot and the terminals each hide it, and it is there again afterwards.
        web.open_tab(Some("workspaces".into()), WORKSPACES, None);
        assert_eq!(front(), WebRightPanel::None);
        assert_eq!(web.select_tab("bot:b-1").right_panel, open);
        web.open_tab(Some("bot:new".into()), NEW_BOT, None);
        assert_eq!(front(), WebRightPanel::None);
        assert_eq!(web.hide().right_panel, WebRightPanel::None);
        assert!(!web.toggle_right_panel());
        web.select_tab("bot:new");

        // New Bot becomes the page of its Bot, whose report can come before the route.
        web.report_right_panel("bot:new", closed).unwrap();
        assert_eq!(front(), WebRightPanel::None);
        report_route("bot:new", "/?bot=b-2&env=e-1");
        assert_eq!(front(), closed);

        // The page of the tab turns into one without a panel.
        report_route("bot:new", WORKSPACES);
        assert_eq!(front(), WebRightPanel::None);
        report_route("bot:new", "/?bot=b-2&env=e-1");
        assert_eq!(front(), WebRightPanel::None);

        // A closed tab and a Web process that ended take their state with them.
        web.close_tab("bot:new");
        web.select_tab("bot:b-1");
        assert_eq!(front(), open);
        web.close_tab("bot:b-1");
        web.open_tab(Some("bot:b-1".into()), BOT, None);
        assert_eq!(front(), WebRightPanel::None);
        web.report_right_panel("bot:b-1", open).unwrap();
        let at = std::time::Instant::now();
        web.apply_host_event(None, WebHostEvent::ProcessCrashed { at });
        assert_eq!(front(), WebRightPanel::None);
        web.apply_host_event(None, WebHostEvent::BridgeReady);
        assert_eq!(front(), WebRightPanel::None);
    }

    #[test]
    fn only_a_visible_page_or_peek_zooms() {
        let runtime = ShellRuntime::new().expect("runtime");
        let web = web_surface(&runtime);
        let dir =
            std::env::temp_dir().join(format!("sigo-web-surface-zoom-{}", uuid::Uuid::new_v4()));
        {
            let mut guard = web.inner.lock().unwrap();
            guard.data_dir.clone_from(&dir);
            guard.page_zoom = PageZoomLevel::default();
            guard.spawner = Some(runtime.spawner());
        }
        let percent = || web.inner.lock().unwrap().page_zoom.percent();

        let _ = web.hide();
        assert!(!web.zoom_page(PageZoom::In));
        assert_eq!(percent(), 100);
        assert!(!appearance_file(&dir).exists());

        let _ = web.open_explainer_peek("/?explainers=exp-1", None);
        // A key press only changes the level: the disk may be slow, and the main thread cannot wait.
        let slow_disk = web.appearance_write.lock().unwrap();
        assert!(web.zoom_page(PageZoom::In));
        assert!(web.zoom_page(PageZoom::In));
        assert_eq!(percent(), 120);
        assert!(!appearance_file(&dir).exists());
        drop(slow_disk);
        let started = std::time::Instant::now();
        while load_persisted_appearance(&dir).page_zoom.percent() != 120 {
            assert!(
                started.elapsed() < std::time::Duration::from_secs(10),
                "never saved"
            );
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
