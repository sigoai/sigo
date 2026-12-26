//! Domain-neutral Rust types for `sigo.desktop_bridge.v1` envelopes.
//!
//! Kept free of `sigo_protocol` imports so Layer 4 (`sigo-native`) can route Navigation & Sync
//! bridge frames without ever depending on `sigo-protocol` (ADR-0087 §9 & §10).

/// Theme preference carried across the Desktop <-> Web surface bridge.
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
        device_id: String,
        expected_code: Option<String>,
        expected_expires_at_ms: Option<i64>,
    },
    DenyOwnerDevice {
        device_id: String,
    },
    ConfirmOwnerDevice {
        device_id: String,
    },
    RevokeOwnerDevice {
        device_id: String,
    },
    RestoreOwnerDevice {
        device_id: String,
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

/// Validated search result item from the embedded Web SPA for Command palette.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BridgePaletteSearchResultItem {
    pub kind: BridgePaletteSearchItemKind,
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub route: String,
    pub workspace_id: String,
    pub workspace_name: String,
    pub unread: bool,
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
        request_id: String,
        /// `true` for automatic background `RequestNativeSignIn` (reason != "user_action"), which
        /// must not pop open the system browser while `sigo.webview` is hidden/pre-warming.
        passive_sign_in: bool,
    },
    /// Names a Live Preview. Native asks the computer for the grant itself.
    OpenLivePreview {
        request_id: String,
        environment_id: String,
        bot_id: String,
        attempt_id: String,
        title: String,
        wake: bool,
    },
    OpenTerminalPane {
        request_id: String,
        environment_id: String,
        terminal_id: String,
        core_id: String,
        peek: bool,
    },
    ReportWebRoute {
        request_id: String,
        tab_id: String,
        route: String,
        title: String,
        peek: bool,
    },
    ReportRightPanel {
        tab_id: String,
        panel: BridgeRightPanel,
    },
    UpdatePreferences {
        request_id: String,
        preferences: BridgePreferences,
    },
    UpdateShortcuts {
        request_id: String,
        preferences_json: String,
    },
    WebSurfaceReady {
        request_id: String,
        route: String,
        mounted_tabs: u32,
    },
    CarrierOpenStream {
        request_id: String,
        stream_id: u32,
        environment_id: String,
        priority: u32,
        compressible: bool,
        open_header: Vec<u8>,
    },
    CarrierStreamFrame {
        request_id: String,
        stream_id: u32,
        data: Vec<u8>,
        end_stream: bool,
    },
    CarrierCloseStream {
        request_id: String,
        stream_id: u32,
    },
    CarrierResetStream {
        request_id: String,
        stream_id: u32,
        reason: String,
    },
    OwnerAccessAction {
        request_id: String,
        environment_id: String,
        action: Option<BridgeOwnerAccessAction>,
    },
    ReportExplainerSummary {
        request_id: String,
        available: bool,
        count: u32,
        has_unread: bool,
    },
    PaletteSearchResponse {
        request_id: String,
        query: String,
        items: Vec<BridgePaletteSearchResultItem>,
    },
    Empty {
        request_id: String,
    },
}

/// Outgoing `NativeToWeb` push or reply encoded by Layer 3 and delivered to `WKWebView`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BridgeOutgoing {
    NavigateWebSurface {
        request_id: String,
        tab_id: String,
        route: String,
        activate: bool,
        peek: bool,
    },
    CloseWebTab {
        request_id: String,
        tab_id: String,
    },
    SyncPreferences {
        request_id: String,
        theme: BridgeThemePreference,
        density: BridgeDensityPreference,
        reduced_motion: bool,
    },
    SyncShortcuts {
        request_id: String,
        preferences_json: String,
        global_keystrokes: Vec<String>,
    },
    FocusWebSurface {
        request_id: String,
        tab_id: String,
        restore_caret: bool,
        generation: u64,
        route: String,
    },
    WebFocusState {
        page_focused: bool,
        generation: u64,
    },
    ToggleRightPanel {
        tab_id: String,
    },
    SessionCleared {
        service_origin: String,
        reason: String,
    },
    Error {
        request_id: String,
        code: String,
        message: String,
    },
    AccountSignedOut {
        request_id: String,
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
        request_id: String,
        payload_json: Vec<u8>,
    },
    OwnerAccessActionError {
        request_id: String,
        code: BridgeSensitiveErrorCode,
        message: String,
        http_status: u32,
    },
    PaletteSearchRequest {
        request_id: String,
        query: String,
        limit: u32,
    },
}
