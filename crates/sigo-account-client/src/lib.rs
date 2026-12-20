//! `sigo-account-client`: Desktop Account session client (Layer 3, ADR-0087).
//!
//! Owns the exhaustive sign-in lifecycle enum, Keychain-backed long-lived bearer persistence,
//! short-lived 15-minute Account JWT minting/caching/refresh, sign-out wipe notifications,
//! native-confirmed sensitive account operations, and private `sigo.desktop_bridge.v1` frame
//! translation.

#![forbid(unsafe_code)]

mod bridge;
mod bridge_types;
mod client;
mod error;
mod jwt;
mod lifecycle;
mod ports;
mod sensitive;

pub use crate::bridge::{decode_bridge_incoming, encode_bridge_outgoing};
pub use crate::bridge_types::{
    BridgeDensityPreference, BridgeIncoming, BridgeOutgoing, BridgeOwnerAccessAction,
    BridgePaletteSearchItemKind, BridgePaletteSearchResultItem, BridgePreferences,
    BridgeSensitiveErrorCode, BridgeThemePreference,
};
pub use crate::client::{AccountClient, AccountClientPorts};
pub use crate::error::{AccountError, BridgeDecodeError};
pub use crate::jwt::{
    ACCOUNT_JWT_REFRESH_LEAD_MS, AccountJwt, MAX_ACCOUNT_JWT_LIFETIME_MS,
    parse_and_validate_account_jwt,
};
pub use crate::lifecycle::{
    AccountLifecycle, AccountPhase, AccountProfile, AccountViewModel, CredentialSource,
    DESKTOP_COMPUTER_NAME_MAX_LENGTH, DesktopHandoff, LinkedAccountNotice, PkceMaterial,
    SignInFailure, build_desktop_sign_in_url, generate_pkce, parse_desktop_handoff,
    sanitize_computer_name, server_host_from_origin,
};
pub use crate::ports::{
    BoxFuture, ConfirmationDecision, ConfirmationPort, ConfirmationPrompt,
    DESKTOP_KEYCHAIN_SERVICE, ExternalBrowserPort, HttpServiceAccountPort, KeychainPort,
    NoopSignOutListener, PlatformKeychainPort, ServiceAccountPort, SignOutEvent,
    SignOutListenerPort, StoredDesktopSession, desktop_keychain_account_key,
};
pub use crate::sensitive::{
    SensitiveAction, SensitiveActionResult, build_confirmation_prompt, validate_sensitive_action,
};
