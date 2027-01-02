//! Domain-neutral Rust types for `sigo.desktop_bridge.v1` envelopes.
//!
//! Kept free of `sigo_protocol` imports so Layer 4 (`sigo-native`) can route Navigation & Sync
//! bridge frames without ever depending on `sigo-protocol` (ADR-0087 §9 & §10).

/// Theme preference carried across the Desktop <-> Web surface bridge.
use sigo_types::id::{
    AttemptId, BotId, CoreId, DeviceId, EnvironmentId, OperationId, TabId, TerminalId,
    WorkspaceEntityId, WorkspaceId,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum BridgeThemePreference {
    #[default]
    Unspecified,
    System,
    Dark,
    Light,
}

impl BridgeThemePreference {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unspecified => "unspecified",
            Self::System => "system",
            Self::Dark => "dark",
            Self::Light => "light",
        }
    }

    #[must_use]
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "dark" => Self::Dark,
            "light" => Self::Light,
            "system" => Self::System,
            _ => Self::Unspecified,
        }
    }
}

/// Layout density preference carried across the Desktop <-> Web surface bridge.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum BridgeDensityPreference {
    #[default]
    Unspecified,
    Comfortable,
    Compact,
}

impl BridgeDensityPreference {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unspecified => "unspecified",
            Self::Comfortable => "comfortable",
            Self::Compact => "compact",
        }
    }

    #[must_use]
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "compact" => Self::Compact,
            "comfortable" => Self::Comfortable,
            _ => Self::Unspecified,
        }
    }
}

/// Appearance and motion preferences updated by a Web surface.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct BridgePreferences {
    pub theme: BridgeThemePreference,
    pub density: BridgeDensityPreference,
    pub reduced_motion: Option<bool>,
}

/// Domain-neutral error code mirroring `SensitiveActionErrorCode` for OwnerAccess replies.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BridgeSensitiveErrorCode {
    Unspecified,
    Cancelled,
    Unauthenticated,
    LimitReached,
    Forbidden,
    InvalidRequest,
    ServiceError,
    Unsupported,
}

/// Decoded `OwnerAccessActionRequest` intent routed to native confirmation + `EnvironmentClient`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BridgeOwnerAccessAction {
    ListOwnerDevices,
    ApproveOwnerDevice {
        device_id: DeviceId,
        expected_code: Option<String>,
        expected_expires_at_ms: Option<i64>,
    },
    DenyOwnerDevice {
        device_id: DeviceId,
    },
    ConfirmOwnerDevice {
        device_id: DeviceId,
    },
    RevokeOwnerDevice {
        device_id: DeviceId,
    },
    RestoreOwnerDevice {
        device_id: DeviceId,
    },
    SetOwnerPolicy {
        policy: String,
    },
}

/// Kind of Web-owned entity returned by `PaletteSearchResponse`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BridgePaletteSearchItemKind {
    Task,
    Document,
    Explainer,
    Project,
}

impl BridgePaletteSearchItemKind {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Task => "task",
            Self::Document => "document",
            Self::Explainer => "explainer",
            Self::Project => "project",
        }
    }
}

/// A label that a Task was found by.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BridgePaletteSearchLabel {
    pub name: String,
    pub color: String,
}

/// Validated search result item from the embedded Web SPA for Command palette.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BridgePaletteSearchResultItem {
    pub kind: BridgePaletteSearchItemKind,
    pub id: WorkspaceEntityId,
    pub title: String,
    pub subtitle: String,
    pub route: String,
    pub workspace_id: Option<WorkspaceId>,
    pub workspace_name: String,
    pub unread: bool,
    pub labels: Vec<BridgePaletteSearchLabel>,
}

/// What a page has at its right edge, as the page reports it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BridgeRightPanel {
    None,
    BotHomeClosed,
    BotHomeOpen,
}

/// Decoded incoming `WebToNative` frame routed at the composition root.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BridgeIncoming {
    /// Account-domain payload (token, native sign-in, sign-out, sensitive actions) handled by
    /// `AccountClient::handle_desktop_bridge_frame`.
    AccountRequest {
        request_id: Option<OperationId>,
        /// `true` for automatic background `RequestNativeSignIn` (reason != "user_action"), which
        /// must not pop open the system browser while `sigo.webview` is hidden/pre-warming.
        passive_sign_in: bool,
    },
    /// Names a Live Preview. Native asks the computer for the grant itself.
    OpenLivePreview {
        request_id: Option<OperationId>,
        environment_id: EnvironmentId,
        bot_id: BotId,
        attempt_id: AttemptId,
        title: String,
        wake: bool,
    },
    OpenTerminalPane {
        request_id: Option<OperationId>,
        environment_id: Option<EnvironmentId>,
        terminal_id: TerminalId,
        core_id: Option<CoreId>,
        peek: bool,
    },
    ReportWebRoute {
        request_id: Option<OperationId>,
        tab_id: TabId,
        route: String,
        title: String,
        peek: bool,
    },
    ReportRightPanel {
        tab_id: TabId,
        panel: BridgeRightPanel,
    },
    UpdatePreferences {
        request_id: Option<OperationId>,
        preferences: BridgePreferences,
    },
    UpdateShortcuts {
        request_id: Option<OperationId>,
        preferences_json: String,
    },
    WebSurfaceReady {
        request_id: Option<OperationId>,
        route: String,
        mounted_tabs: u32,
    },
    CarrierOpenStream {
        request_id: Option<OperationId>,
        stream_id: u32,
        environment_id: EnvironmentId,
        priority: u32,
        compressible: bool,
        open_header: Vec<u8>,
    },
    CarrierStreamFrame {
        request_id: Option<OperationId>,
        stream_id: u32,
        data: Vec<u8>,
        end_stream: bool,
    },
    CarrierCloseStream {
        request_id: Option<OperationId>,
        stream_id: u32,
    },
    CarrierResetStream {
        request_id: Option<OperationId>,
        stream_id: u32,
        reason: String,
    },
    OwnerAccessAction {
        request_id: Option<OperationId>,
        environment_id: EnvironmentId,
        action: Option<BridgeOwnerAccessAction>,
    },
    /// Opens the Command palette on everything, with `query` already typed.
    SearchEverywhere {
        query: String,
    },
    ReportWaitingMentions {
        waiting: bool,
    },
    ReportUnsyncedChanges {
        changes: u32,
        sync_stopped: bool,
    },
    ReportKeptMessages {
        count: u32,
    },
    RequestDesktopUpdate,
    ReportExplainerSummary {
        request_id: Option<OperationId>,
        available: bool,
        count: u32,
        has_unread: bool,
    },
    PaletteSearchResponse {
        request_id: Option<OperationId>,
        query: String,
        items: Vec<BridgePaletteSearchResultItem>,
    },
    Empty {
        request_id: Option<OperationId>,
    },
}

/// How far this copy of Sigo is on the way to its next version.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BridgeUpdatePhase {
    /// Nothing is known or running.
    Idle,
    Checking,
    Downloading,
    Preparing,
    Ready,
    Restarting,
    Failed,
    /// The feed has no newer version.
    UpToDate,
    /// Updates are turned off on this computer.
    Off,
}

/// Outgoing `NativeToWeb` push or reply encoded by Layer 3 and delivered to `WKWebView`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BridgeOutgoing {
    NavigateWebSurface {
        request_id: Option<OperationId>,
        tab_id: TabId,
        route: String,
        activate: bool,
        peek: bool,
    },
    CloseWebTab {
        request_id: Option<OperationId>,
        tab_id: TabId,
    },
    SyncPreferences {
        request_id: Option<OperationId>,
        theme: BridgeThemePreference,
        density: BridgeDensityPreference,
        reduced_motion: bool,
    },
    SyncShortcuts {
        request_id: Option<OperationId>,
        preferences_json: String,
        global_keystrokes: Vec<String>,
    },
    FocusWebSurface {
        request_id: Option<OperationId>,
        tab_id: TabId,
        restore_caret: bool,
        generation: u64,
        route: String,
    },
    WebFocusState {
        page_focused: bool,
        generation: u64,
    },
    ToggleRightPanel {
        tab_id: TabId,
    },
    /// Asks the page in front to open `Find in view`.
    FindInView,
    SendKeptMessages,
    SyncDesktopUpdate {
        phase: BridgeUpdatePhase,
        /// Empty while no newer version is known.
        version: String,
        percent: u32,
    },
    SessionCleared {
        service_origin: String,
        reason: String,
    },
    Error {
        request_id: Option<OperationId>,
        code: String,
        message: String,
    },
    AccountSignedOut {
        request_id: Option<OperationId>,
        service_origin: String,
    },
    CarrierStreamOpened {
        stream_id: u32,
    },
    CarrierStreamData {
        stream_id: u32,
        data: Vec<u8>,
    },
    CarrierStreamClosed {
        stream_id: u32,
    },
    CarrierStreamReset {
        stream_id: u32,
        status_code: i32,
        domain_code: String,
        message: String,
    },
    OwnerAccessActionPayload {
        request_id: Option<OperationId>,
        payload_json: Vec<u8>,
    },
    OwnerAccessActionError {
        request_id: Option<OperationId>,
        code: BridgeSensitiveErrorCode,
        message: String,
        http_status: u32,
    },
    PaletteSearchRequest {
        request_id: Option<OperationId>,
        query: String,
        limit: u32,
    },
}
