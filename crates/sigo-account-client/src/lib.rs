//! `sigo-account-client`: Desktop Account session client (Layer 3, ADR-0087).
//!
//! Owns the exhaustive sign-in lifecycle enum, Keychain-backed long-lived bearer persistence,
//! short-lived 15-minute Account JWT minting/caching/refresh, sign-out wipe notifications,
//! native-confirmed sensitive account operations, and private `sigo.desktop_bridge.v1` frame
//! translation.

mod bridge;
mod bridge_types;
mod client;
mod confirm_dialog;
mod desktop;
mod error;
#[cfg(any(debug_assertions, feature = "automation"))]
mod file_test_keychain;
mod jwt;
mod lifecycle;
mod ports;
pub mod self_host;
mod sensitive;

pub use crate::bridge::{
    decode_bridge_incoming, encode_bridge_outgoing, encode_connector_sign_in_returned,
};
pub use crate::bridge_types::{
    BridgeDensityPreference, BridgeIncoming, BridgeOutgoing, BridgeOwnerAccessAction,
    BridgePaletteSearchItemKind, BridgePaletteSearchLabel, BridgePaletteSearchResultItem,
    BridgePreferences, BridgeRightPanel, BridgeSensitiveErrorCode, BridgeThemePreference,
    BridgeUpdatePhase,
};
pub use crate::client::{AccountClient, AccountClientPorts};
pub use crate::confirm_dialog::{ConfirmationBroker, ConfirmationRecord, PendingConfirmation};
pub use crate::desktop::{
    DesktopAccount, DesktopAccountPorts, DesktopAccountSnapshot, LinkedNoticePort,
};
pub use crate::error::{AccountError, BridgeDecodeError};
#[cfg(any(debug_assertions, feature = "automation"))]
pub use crate::file_test_keychain::FileTestKeychain;
pub use crate::jwt::{
    ACCOUNT_JWT_REFRESH_LEAD_MS, AccountJwt, MAX_ACCOUNT_JWT_LIFETIME_MS,
    parse_and_validate_account_jwt,
};
pub use crate::lifecycle::{
    AccountLifecycle, AccountPhase, AccountProfile, AccountViewModel, CredentialSource,
    DESKTOP_COMPUTER_NAME_MAX_LENGTH, LinkedAccountNotice, SignInFailure, sanitize_computer_name,
    server_host_from_origin,
};
pub use crate::ports::{
    ConfirmationDecision, ConfirmationPort, ConfirmationPrompt, DESKTOP_KEYCHAIN_SERVICE,
    DeviceTrustPort, ExternalBrowserPort, HttpServiceAccountPort, KeychainPort,
    NoopSignOutListener, PlatformKeychainPort, ServiceAccountPort, SignOutEvent,
    SignOutListenerPort, StoredDesktopSession, desktop_keychain_account_key,
};
pub use crate::sensitive::{
    SensitiveAction, SensitiveActionResult, build_confirmation_prompt, validate_sensitive_action,
};
