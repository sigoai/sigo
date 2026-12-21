//! Safe Web surface controller, appearance persistence, and Desktop <-> Web bridge router
//! (`sigo.webview`, ADR-0087 §5, SIGO-1059).
//!
//! All `unsafe` AppKit / `WKWebView` FFI lives under `src/appkit/webview/`. This module stays
//! 100% safe Rust and never imports `sigo_protocol` (all protobuf encoding/decoding is delegated
//! to Layer 3 `sigo-account-client`).

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_account_client::{
    AccountClient, BridgeDensityPreference, BridgeIncoming, BridgeOutgoing, BridgeThemePreference,
    decode_bridge_incoming, encode_bridge_outgoing,
};
use sigo_layout_machine::ThemeMode;
use tokio::sync::watch;

use crate::account::AccountController;
use crate::carrier_bridge::{CarrierBridge, CarrierBridgeSnapshot};
use crate::computers::ComputersManager;
use crate::layout::{LayoutController, LayoutShellIntent};
use crate::projection::ShellProjectionController;
use crate::runtime::ShellRuntime;
use crate::shortcuts::ShortcutsController;
use crate::state::{ShellError, ShellIntent, ShellStore, validate_external_url};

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
}

/// Acyclic, secret-free Web surface snapshot exposed from Rust to NSH TSX signals.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WebSurfaceSnapshot {
    pub mounted: bool,
    pub ready: bool,
    pub visible: bool,
    pub active_tab_id: String,
    pub active_route: String,
    pub active_title: String,
    pub mounted_tabs: u32,
    pub open_tabs: Vec<WebTabVm>,
    pub peek_open: bool,
    pub peek_tab_id: String,
    pub peek_route: String,
    pub peek_title: String,
    pub theme: String,
    pub resolved_theme: String,
    pub density: String,
    pub reduced_motion: bool,
    pub dev_origin: String,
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
            mounted: false,
            ready: false,
            visible: false,
            active_tab_id: String::new(),
            active_route: "/".into(),
            active_title: String::new(),
            mounted_tabs: 0,
            open_tabs: Vec::new(),
            peek_open: false,
            peek_tab_id: String::new(),
            peek_route: String::new(),
            peek_title: String::new(),
            theme: "system".into(),
            resolved_theme: "dark".into(),
            density: "comfortable".into(),
            reduced_motion: false,
            dev_origin: String::new(),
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
}

struct WebSurfaceInner {
    snapshot: WebSurfaceSnapshot,
    pending_outgoing: VecDeque<String>,
    data_dir: PathBuf,
    next_tab_seq: u64,
    next_search_seq: u64,
    launch_system_browser: bool,
    projection: Option<ShellProjectionController>,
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

fn load_persisted_appearance(data_dir: &Path) -> (BridgeThemePreference, BridgeDensityPreference) {
    let path = appearance_file(data_dir);
    let Ok(raw) = std::fs::read_to_string(path) else {
        return (
            BridgeThemePreference::System,
            BridgeDensityPreference::Comfortable,
        );
    };
    let Ok(parsed) = serde_json::from_str::<PersistedAppearance>(&raw) else {
        return (
            BridgeThemePreference::System,
            BridgeDensityPreference::Comfortable,
        );
    };
    let theme = match BridgeThemePreference::parse(&parsed.theme) {
        BridgeThemePreference::Unspecified => BridgeThemePreference::System,
        other => other,
    };
    let density = match BridgeDensityPreference::parse(&parsed.density) {
        BridgeDensityPreference::Unspecified => BridgeDensityPreference::Comfortable,
        other => other,
    };
    (theme, density)
}

fn persist_appearance(data_dir: &Path, theme: &str, density: &str) {
    let path = appearance_file(data_dir);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let payload = PersistedAppearance {
        theme: theme.to_owned(),
        density: density.to_owned(),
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
        let (theme, density) = load_persisted_appearance(&data_dir);
        let dev_origin = {
            #[cfg(any(debug_assertions, feature = "automation"))]
            {
                std::env::var("SIGO_WEB_DEV_ORIGIN")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_default()
            }
            #[cfg(not(any(debug_assertions, feature = "automation")))]
            {
                String::new()
            }
        };
        let reduced_motion = store.snapshot().map(|s| s.reduced_motion).unwrap_or(false);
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
            reduced_motion,
            dev_origin,
            service_origin: account_snap.service_origin,
            account_id: account_snap.account_id,
            ..WebSurfaceSnapshot::default()
        };
        let (snapshot_tx, _) = watch::channel(initial.clone());
        layout.apply_persisted_theme(initial_layout_theme);
        let carrier = CarrierBridge::new(computers, account.clone(), Arc::new(deliver_b64));

        Self {
            inner: Arc::new(Mutex::new(WebSurfaceInner {
                snapshot: initial,
                pending_outgoing: VecDeque::new(),
                data_dir,
                next_tab_seq: 1,
                next_search_seq: 1,
                launch_system_browser,
                projection: None,
            })),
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

        // Watch account sign-in / sign-out transitions.
        let controller_acct = self.clone();
        let mut account_rx = self.account.subscribe();
        let spawner = runtime.spawner();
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
                    controller_acct.handle_account_signed_out(
                        &spawner,
                        &next.service_origin,
                        &prev_account_id,
                    );
                } else if became_signed_in {
                    controller_acct
                        .handle_account_signed_in(&spawner, &next.service_origin, &next.account_id)
                        .await;
                }
                if service_origin_changed {
                    controller_acct.update_snapshot(|snap| {
                        snap.service_origin = next.service_origin.clone();
                    });
                    #[cfg(target_os = "macos")]
                    crate::appkit::webview::update_service_origin(next.service_origin.clone());
                }
            }
        });

        // Watch shortcut preference updates and push `SyncShortcuts` into `WKWebView` while a
        // window is present; reopen pushes the current binding snapshot.
        let controller_sc = self.clone();
        let demand = self.layout.workbench().window_demand();
        let shutdown_shortcuts = runtime.shutdown_token();
        let mut shortcuts_rx = self.shortcuts.subscribe();
        let mut window_rx = demand.subscribe();
        runtime.spawn_tracked(async move {
            'outer: loop {
                if !*window_rx.borrow_and_update() {
                    tokio::select! {
                        () = shutdown_shortcuts.cancelled() => break 'outer,
                        changed = window_rx.changed() => {
                            if changed.is_err() {
                                break 'outer;
                            }
                        }
                    }
                    continue;
                }
                let _work = demand.work("web-surface.shortcut-sync");
                loop {
                    let snap = shortcuts_rx.borrow_and_update().clone();
                    let globals: Vec<String> = snap
                        .registered_bindings
                        .iter()
                        .filter(|b| b.when == "always")
                        .map(|b| b.keystroke.clone())
                        .collect();
                    controller_sc.push_outgoing(BridgeOutgoing::SyncShortcuts {
                        request_id: String::new(),
                        preferences_json: snap.preferences_json,
                        global_keystrokes: globals,
                    });
                    tokio::select! {
                        () = shutdown_shortcuts.cancelled() => break 'outer,
                        changed = window_rx.changed() => {
                            if changed.is_err() || !*window_rx.borrow_and_update() {
                                break;
                            }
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

    /// Whether the Web surface is currently presented (full tab or Explainer Peek).
    fn surface_visible(snap: &WebSurfaceSnapshot) -> bool {
        snap.visible || snap.peek_open
    }

    /// Delivers queued outgoing bridge frames once the SPA is ready and visible again.
    fn flush_pending_frames(&self, snap: &WebSurfaceSnapshot) {
        if !snap.ready || !Self::surface_visible(snap) {
            return;
        }
        let queued: Vec<String> = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            guard.pending_outgoing.drain(..).collect()
        };
        for frame in queued {
            deliver_b64(frame);
        }
    }

    /// Updates native mount tracking (synchronized with `ShellStore::web_surface_mounted`).
    pub fn set_native_mounted(&self, mounted: bool) {
        let _ = self.store.with_hooks_mut(|hooks| {
            hooks.web_surface_mounted = mounted;
        });
        self.update_snapshot(|snap| {
            snap.mounted = mounted;
            if !mounted {
                snap.ready = false;
            }
        });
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

    /// Sends a `PaletteSearchRequest` to the embedded Web SPA when ready; no-ops safely when
    /// the SPA has not yet reported `WebSurfaceReady`.
    pub fn request_palette_search(&self, query: &str, limit: u32) -> bool {
        let request_id = {
            let Ok(mut guard) = self.inner.lock() else {
                return false;
            };
            if !guard.snapshot.ready {
                return false;
            }
            let seq = guard.next_search_seq;
            guard.next_search_seq += 1;
            format!("palette-search-{seq}")
        };
        let frame = encode_bridge_outgoing(&BridgeOutgoing::PaletteSearchRequest {
            request_id,
            query: query.to_owned(),
            limit: limit.clamp(1, 50),
        });
        self.push_raw_b64(BASE64_STD.encode(frame));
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
                snap.active_title = title.to_owned();
            }
        });
    }

    pub fn on_content_process_terminated(&self) {
        self.carrier.reset_all("web_content_process_terminated");
        self.update_snapshot(|snap| {
            snap.ready = false;
        });
    }

    /// Validates an `http`/`https` URL and dispatches `ShellIntent::OpenExternal` (opening the
    /// system browser outside automation).
    pub fn handle_external_navigation(&self, url: &str) -> Result<(), ShellError> {
        validate_external_url(url)?;
        let _ = self.store.dispatch(ShellIntent::OpenExternal {
            url: url.to_owned(),
        });
        let should_launch = self
            .inner
            .lock()
            .map(|guard| guard.launch_system_browser)
            .unwrap_or(false);
        if should_launch {
            open_in_os_browser(url);
        }
        Ok(())
    }

    /// Opens or activates a Web surface tab in the bounded mounted tab pool and shows `sigo.webview`.
    pub fn open_tab(
        &self,
        tab_id: Option<String>,
        route: String,
        title: Option<String>,
    ) -> WebSurfaceSnapshot {
        let normalized_route = normalize_web_route(&route);
        if let Some(section) = settings_section_for_route(&normalized_route) {
            self.shortcuts.set_settings_state(true, section);
            return self.snapshot();
        }
        let (resolved_tab_id, snap) = {
            let Ok(mut guard) = self.inner.lock() else {
                return self.snapshot();
            };
            let tid = tab_id.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| {
                let seq = guard.next_tab_seq;
                guard.next_tab_seq = seq.saturating_add(1);
                format!("web-tab-{seq}")
            });
            let tab_title = title
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| title_for_route(&normalized_route));

            for existing in &mut guard.snapshot.open_tabs {
                existing.active = false;
            }
            if let Some(existing) = guard
                .snapshot
                .open_tabs
                .iter_mut()
                .find(|t| t.tab_id == tid)
            {
                existing.route = normalized_route.clone();
                existing.title = tab_title.clone();
                existing.active = true;
            } else {
                if guard.snapshot.open_tabs.len() >= MAX_WEB_TABS {
                    guard.snapshot.open_tabs.remove(0);
                }
                guard.snapshot.open_tabs.push(WebTabVm {
                    tab_id: tid.clone(),
                    route: normalized_route.clone(),
                    title: tab_title.clone(),
                    active: true,
                });
            }
            guard.snapshot.visible = true;
            guard.snapshot.peek_open = false;
            guard.snapshot.active_tab_id = tid.clone();
            guard.snapshot.active_route = normalized_route.clone();
            guard.snapshot.active_title = tab_title;
            guard.snapshot.mounted_tabs = guard.snapshot.open_tabs.len() as u32;
            let snap = self.publish_locked(&mut guard);
            (tid, snap)
        };

        #[cfg(target_os = "macos")]
        crate::appkit::webview::set_active_visible(true);
        self.flush_pending_frames(&snap);

        self.push_outgoing(BridgeOutgoing::NavigateWebSurface {
            request_id: String::new(),
            tab_id: resolved_tab_id,
            route: normalized_route,
            activate: true,
            peek: false,
        });
        snap
    }

    /// Selects an existing Web tab by ID and makes the Web surface visible without unmounting tabs.
    pub fn select_tab(&self, tab_id: &str) -> WebSurfaceSnapshot {
        let mut route_to_activate: Option<String> = None;
        let snap = {
            let Ok(mut guard) = self.inner.lock() else {
                return self.snapshot();
            };
            if let Some(idx) = guard
                .snapshot
                .open_tabs
                .iter()
                .position(|t| t.tab_id == tab_id)
            {
                for existing in &mut guard.snapshot.open_tabs {
                    existing.active = false;
                }
                let selected = guard.snapshot.open_tabs.get_mut(idx).map(|tab| {
                    tab.active = true;
                    (tab.tab_id.clone(), tab.route.clone(), tab.title.clone())
                });
                if let Some((tid, route, title)) = selected {
                    route_to_activate = Some(route.clone());
                    guard.snapshot.active_tab_id = tid;
                    guard.snapshot.active_route = route;
                    guard.snapshot.active_title = title;
                    guard.snapshot.visible = true;
                    guard.snapshot.peek_open = false;
                }
            }
            self.publish_locked(&mut guard)
        };

        if let Some(route) = route_to_activate {
            #[cfg(target_os = "macos")]
            crate::appkit::webview::set_active_visible(true);
            self.flush_pending_frames(&snap);

            self.push_outgoing(BridgeOutgoing::NavigateWebSurface {
                request_id: String::new(),
                tab_id: tab_id.to_owned(),
                route,
                activate: true,
                peek: false,
            });
        }
        snap
    }

    /// Closes a Web tab and asks the SPA to evict its mounted subtree from the bounded tab pool.
    pub fn close_tab(&self, tab_id: &str) -> WebSurfaceSnapshot {
        let (next_active, snap) = {
            let Ok(mut guard) = self.inner.lock() else {
                return self.snapshot();
            };
            guard.snapshot.open_tabs.retain(|tab| tab.tab_id != tab_id);
            let next_active = if guard.snapshot.active_tab_id == tab_id {
                guard.snapshot.open_tabs.last_mut().map(|last| {
                    last.active = true;
                    (last.tab_id.clone(), last.route.clone(), last.title.clone())
                })
            } else {
                None
            };
            if let Some((next_id, next_route, next_title)) = &next_active {
                guard.snapshot.active_tab_id = next_id.clone();
                guard.snapshot.active_route = next_route.clone();
                guard.snapshot.active_title = next_title.clone();
            } else if guard.snapshot.open_tabs.is_empty() {
                guard.snapshot.active_tab_id.clear();
                guard.snapshot.active_title.clear();
                guard.snapshot.visible = false;
            }
            guard.snapshot.mounted_tabs = guard.snapshot.open_tabs.len() as u32;
            let snap = self.publish_locked(&mut guard);
            (next_active, snap)
        };

        self.push_outgoing(BridgeOutgoing::CloseWebTab {
            request_id: String::new(),
            tab_id: tab_id.to_owned(),
        });

        if let Some((next_id, next_route, _)) = next_active {
            self.push_outgoing(BridgeOutgoing::NavigateWebSurface {
                request_id: String::new(),
                tab_id: next_id,
                route: next_route,
                activate: true,
                peek: false,
            });
        }

        #[cfg(target_os = "macos")]
        if !snap.visible && !snap.peek_open {
            crate::appkit::webview::set_active_visible(false);
        }

        snap
    }

    /// Hides the Web surface (without unmounting `WKWebView` or evicting mounted Web tabs) so
    /// switching back to native terminal panes preserves all Web state and latency stays < 20 ms.
    pub fn hide(&self) -> WebSurfaceSnapshot {
        let snap = self.update_snapshot(|snap| {
            snap.visible = false;
            snap.peek_open = false;
        });
        #[cfg(target_os = "macos")]
        crate::appkit::webview::set_active_visible(false);
        snap
    }

    /// Opens an Explainer Peek floating over the native pane grid without tearing down or
    /// resizing underlying terminal panes (`DP-132`).
    pub fn open_explainer_peek(&self, route: String, title: Option<String>) -> WebSurfaceSnapshot {
        let normalized = normalize_web_route(&route);
        let peek_title = title
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Explainer".to_owned());
        let peek_tab_id = "explainer-peek".to_owned();

        let snap = self.update_snapshot(|snap| {
            snap.peek_open = true;
            snap.peek_tab_id = peek_tab_id.clone();
            snap.peek_route = normalized.clone();
            snap.peek_title = peek_title.clone();
            snap.visible = false;
        });

        #[cfg(target_os = "macos")]
        crate::appkit::webview::set_active_visible(true);
        self.flush_pending_frames(&snap);

        self.push_outgoing(BridgeOutgoing::NavigateWebSurface {
            request_id: String::new(),
            tab_id: peek_tab_id,
            route: normalized,
            activate: true,
            peek: true,
        });
        snap
    }

    /// Pins the currently open Explainer Peek into a full Web surface tab (`DP-132`).
    pub fn pin_explainer_peek(&self) -> WebSurfaceSnapshot {
        let (route, title) = {
            let snap = self.snapshot();
            if !snap.peek_open || snap.peek_route.is_empty() {
                return snap;
            }
            (snap.peek_route, snap.peek_title)
        };
        let pinned_id = format!(
            "explainer-tab-{}",
            self.inner
                .lock()
                .map(|mut g| {
                    let seq = g.next_tab_seq;
                    g.next_tab_seq = seq.saturating_add(1);
                    seq
                })
                .unwrap_or(1)
        );
        self.open_tab(Some(pinned_id), route, Some(title))
    }

    /// Closes the floating Explainer Peek and hides `sigo.webview` if no regular Web tab is active.
    pub fn close_explainer_peek(&self) -> WebSurfaceSnapshot {
        let (peek_id, snap) = {
            let Ok(mut guard) = self.inner.lock() else {
                return self.snapshot();
            };
            let peek_id = guard.snapshot.peek_tab_id.clone();
            guard.snapshot.peek_open = false;
            guard.snapshot.peek_tab_id.clear();
            guard.snapshot.peek_route.clear();
            guard.snapshot.peek_title.clear();
            let snap = self.publish_locked(&mut guard);
            (peek_id, snap)
        };

        if !peek_id.is_empty() {
            self.push_outgoing(BridgeOutgoing::CloseWebTab {
                request_id: String::new(),
                tab_id: peek_id,
            });
        }
        #[cfg(target_os = "macos")]
        if !snap.visible {
            crate::appkit::webview::set_active_visible(false);
        }
        snap
    }

    /// Moves AppKit first responder into `sigo.webview` and notifies the SPA to restore caret.
    pub async fn focus_web(&self, restore_caret: bool) -> (bool, WebSurfaceSnapshot) {
        #[cfg(target_os = "macos")]
        let focused = crate::appkit::webview::focus_active_webview().await;
        #[cfg(not(target_os = "macos"))]
        let focused = false;

        let active_tab_id = {
            let snap = self.snapshot();
            if snap.peek_open {
                snap.peek_tab_id
            } else {
                snap.active_tab_id
            }
        };

        self.push_outgoing(BridgeOutgoing::FocusWebSurface {
            request_id: String::new(),
            tab_id: active_tab_id,
            restore_caret,
        });

        let snap = self.update_snapshot(|s| {
            s.last_focus_target = "webview".into();
        });
        (focused, snap)
    }

    /// Moves AppKit first responder explicitly back to a native `sigo.pane`.
    pub async fn focus_pane(&self, pane_id: Option<String>) -> (bool, WebSurfaceSnapshot) {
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

        let snap = self.update_snapshot(|s| {
            s.last_focus_target = "pane".into();
        });
        (focused, snap)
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
                guard.snapshot.theme = t.as_str().to_owned();
                guard.snapshot.resolved_theme = resolve_theme(&guard.snapshot.theme).to_owned();
            }
            if let Some(d) = density
                && d != BridgeDensityPreference::Unspecified
            {
                guard.snapshot.density = d.as_str().to_owned();
            }
            if let Some(rm) = reduced_motion {
                guard.snapshot.reduced_motion = rm;
            }
            persist_appearance(
                &guard.data_dir,
                &guard.snapshot.theme,
                &guard.snapshot.density,
            );
            let next_theme = BridgeThemePreference::parse(&guard.snapshot.theme);
            let next_density = BridgeDensityPreference::parse(&guard.snapshot.density);
            let next_reduced = guard.snapshot.reduced_motion;
            let resolved = guard.snapshot.resolved_theme.clone();
            let snap = self.publish_locked(&mut guard);
            let projection = guard.projection.clone();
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

        self.push_outgoing(BridgeOutgoing::SyncPreferences {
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
        spawner: &crate::runtime::RuntimeSpawner,
        frame_b64: String,
    ) {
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
                _ => {}
            }
        }

        let controller = self.clone();
        spawner.spawn_tracked(async move {
            if let Err(err) = controller.dispatch_incoming_bridge_b64(&frame_b64).await {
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
                if passive_sign_in && !snap.visible && !snap.peek_open {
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
            BridgeIncoming::OpenExternalUrl { request_id, url } => {
                if let Err(err) = self.handle_external_navigation(&url) {
                    let reply = encode_bridge_outgoing(&BridgeOutgoing::Error {
                        request_id,
                        code: "invalid_external_url".into(),
                        message: err.to_string(),
                    });
                    let b64 = BASE64_STD.encode(reply);
                    deliver_b64(b64.clone());
                    return Ok(Some(b64));
                }
                Ok(None)
            }
            BridgeIncoming::OpenTerminalPane {
                terminal_id, peek, ..
            } => {
                if !terminal_id.trim().is_empty() {
                    if peek {
                        let _ = self
                            .layout
                            .dispatch_intent_async(LayoutShellIntent::OpenPeek {
                                terminal_id,
                                title: None,
                                parent_terminal_id: None,
                                parent_title: None,
                                status: None,
                                initial_cols: None,
                                initial_rows: None,
                                helpers: None,
                            })
                            .await;
                    } else {
                        let _ = self.hide();
                        let _ = self
                            .layout
                            .dispatch_intent_async(LayoutShellIntent::FocusTerminal { terminal_id })
                            .await;
                    }
                    let _ = self.focus_pane(None).await;
                }
                Ok(None)
            }
            BridgeIncoming::ReportWebRoute {
                tab_id,
                route,
                title,
                peek,
                ..
            } => {
                self.update_snapshot(|snap| {
                    if peek {
                        snap.peek_route = route.clone();
                        if !title.is_empty() {
                            snap.peek_title = title;
                        }
                    } else {
                        snap.active_route = route.clone();
                        if !title.is_empty() {
                            snap.active_title = title.clone();
                        }
                        if let Some(tab) = snap.open_tabs.iter_mut().find(|t| t.tab_id == tab_id) {
                            tab.route = route;
                            if !title.is_empty() {
                                tab.title = title;
                            }
                        }
                    }
                });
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
                if let Err(err) = self.shortcuts.save_preferences(preferences_json) {
                    tracing::warn!(error = %err, "rejected shortcut update from Web surface");
                }
                Ok(None)
            }
            BridgeIncoming::WebSurfaceReady {
                route,
                mounted_tabs,
                ..
            } => {
                let (queued, snap) = {
                    let Ok(mut guard) = self.inner.lock() else {
                        return Ok(None);
                    };
                    guard.snapshot.ready = true;
                    if !route.is_empty() && guard.snapshot.open_tabs.is_empty() {
                        guard.snapshot.active_route = route;
                    }
                    if mounted_tabs > 0 {
                        guard.snapshot.mounted_tabs = mounted_tabs;
                    }
                    let visible = Self::surface_visible(&guard.snapshot);
                    let queued: Vec<String> = if visible {
                        guard.pending_outgoing.drain(..).collect()
                    } else {
                        Vec::new()
                    };
                    let snap = self.publish_locked(&mut guard);
                    (queued, snap)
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

                let nav_b64 = if snap.peek_open && !snap.peek_route.is_empty() {
                    Some(BASE64_STD.encode(encode_bridge_outgoing(
                        &BridgeOutgoing::NavigateWebSurface {
                            request_id: String::new(),
                            tab_id: snap.peek_tab_id.clone(),
                            route: snap.peek_route.clone(),
                            activate: true,
                            peek: true,
                        },
                    )))
                } else if !snap.active_tab_id.is_empty() {
                    Some(BASE64_STD.encode(encode_bridge_outgoing(
                        &BridgeOutgoing::NavigateWebSurface {
                            request_id: String::new(),
                            tab_id: snap.active_tab_id.clone(),
                            route: snap.active_route.clone(),
                            activate: true,
                            peek: false,
                        },
                    )))
                } else {
                    None
                };

                if Self::surface_visible(&snap) {
                    deliver_b64(prefs_b64);
                    deliver_b64(sc_b64);
                    if let Some(jwt) = jwt_b64 {
                        deliver_b64(jwt);
                    }
                    for frame in queued {
                        deliver_b64(frame);
                    }
                    if let Some(nav) = nav_b64 {
                        deliver_b64(nav);
                    }
                } else {
                    for frame in [Some(prefs_b64), Some(sc_b64), jwt_b64, nav_b64]
                        .into_iter()
                        .flatten()
                    {
                        self.queue_or_deliver(frame);
                    }
                }
                #[cfg(target_os = "macos")]
                crate::appkit::webview::set_active_visible(Self::surface_visible(&snap));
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

    async fn handle_account_signed_in(
        &self,
        spawner: &crate::runtime::RuntimeSpawner,
        service_origin: &str,
        account_id: &str,
    ) {
        let previous_account = self.snapshot().account_id;
        let will_recreate = previous_account != account_id && !account_id.is_empty();
        self.update_snapshot(|snap| {
            snap.service_origin = service_origin.to_owned();
            snap.account_id = account_id.to_owned();
            if will_recreate {
                // Hold outgoing bridge frames until the recreated per-account WKWebView emits WebSurfaceReady.
                snap.ready = false;
            }
        });

        if will_recreate {
            #[cfg(target_os = "macos")]
            {
                let controller_cb = self.clone();
                crate::appkit::webview::recreate_for_account(
                    account_id.to_owned(),
                    service_origin.to_owned(),
                    None,
                    spawner.clone(),
                    Arc::new(move |acct, uuid, removed, _| {
                        if removed {
                            controller_cb.record_store_wiped(acct, uuid);
                        }
                    }),
                );
            }
            #[cfg(not(target_os = "macos"))]
            let _ = spawner;
        }

        if let Ok(frame_b64) = self.account.account_jwt_push_frame_b64(false).await {
            self.push_raw_b64(frame_b64);
        }
    }

    fn handle_account_signed_out(
        &self,
        spawner: &crate::runtime::RuntimeSpawner,
        service_origin: &str,
        previous_account_id: &str,
    ) {
        self.carrier.reset_all("signed_out");
        let cleared = AccountClient::encode_session_cleared_frame(service_origin, "signed_out");
        deliver_b64(BASE64_STD.encode(cleared));

        self.update_snapshot(|snap| {
            snap.account_id.clear();
            snap.ready = false;
        });
        if let Ok(guard) = self.inner.lock()
            && let Some(proj) = &guard.projection
        {
            proj.reset_web_bridge_summaries();
        }

        let wipe_target =
            (!previous_account_id.trim().is_empty()).then(|| previous_account_id.to_owned());

        #[cfg(target_os = "macos")]
        {
            let controller_cb = self.clone();
            crate::appkit::webview::recreate_for_account(
                String::new(),
                service_origin.to_owned(),
                wipe_target,
                spawner.clone(),
                Arc::new(move |acct, uuid, removed, _| {
                    if removed {
                        controller_cb.record_store_wiped(acct, uuid);
                    }
                }),
            );
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (spawner, wipe_target);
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

    fn push_outgoing(&self, outgoing: BridgeOutgoing) {
        let bytes = encode_bridge_outgoing(&outgoing);
        self.push_raw_b64(BASE64_STD.encode(bytes));
    }

    fn queue_or_deliver(&self, b64: String) {
        let deliver_now = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            if guard.snapshot.ready && Self::surface_visible(&guard.snapshot) {
                true
            } else {
                if guard.pending_outgoing.len() >= MAX_PENDING_OUTGOING_FRAMES {
                    guard.pending_outgoing.pop_front();
                }
                guard.pending_outgoing.push_back(b64.clone());
                false
            }
        };
        if deliver_now {
            deliver_b64(b64);
        }
    }

    fn push_raw_b64(&self, b64: String) {
        self.queue_or_deliver(b64);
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
        let rev = self
            .revision
            .fetch_add(1, Ordering::AcqRel)
            .saturating_add(1);
        guard.snapshot.revision = rev;
        let snap = guard.snapshot.clone();
        let _ = self.snapshot_tx.send_replace(snap.clone());
        snap
    }
}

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
    let section = url.query_pairs().find(|(key, _)| key == "settings")?.1;
    match section.as_ref() {
        "general" | "appearance" | "account" | "plan" | "models" | "tokens" | "shortcuts"
        | "terminal" | "computer" | "updates" => Some(section.into_owned()),
        "keyboard" => Some("shortcuts".into()),
        _ => None,
    }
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
        for section in ["appearance", "account", "plan", "models", "tokens"] {
            assert_eq!(
                settings_section_for_route(&format!("/?settings={section}")),
                Some(section.to_owned())
            );
        }
        assert_eq!(
            settings_section_for_route("/?settings=keyboard"),
            Some("shortcuts".into())
        );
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
        persist_appearance(&dir, "light", "compact");
        let (theme, density) = load_persisted_appearance(&dir);
        assert_eq!(theme, BridgeThemePreference::Light);
        assert_eq!(density, BridgeDensityPreference::Compact);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
