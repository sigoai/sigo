//! Exhaustive sign-in lifecycle enum, PKCE helpers, desktop callback parser, and plain view model.

use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_service_client::ServiceOrigin;
use sigo_service_client::account::{
    AccountProvider, AccountUser, DESKTOP_CALLBACK_URL, DESKTOP_RETRY_URL,
    DESKTOP_SIGN_IN_COMPUTER_PARAM, DESKTOP_SIGN_IN_PATH, decode_pkce_authorization_code,
};
use sigo_types::secret::SecretString;
use url::{Url, form_urlencoded};
use zeroize::Zeroizing;

use crate::error::AccountError;
use crate::ports::{PendingDesktopConfirmation, StoredDesktopSession};

/// Maximum display computer name length matching `DESKTOP_COMPUTER_NAME_MAX_LENGTH`.
pub const DESKTOP_COMPUTER_NAME_MAX_LENGTH: usize = 64;

/// Authenticated account profile safe for display in native UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountProfile {
    pub id: String,
    pub name: String,
    pub email: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<AccountProvider>,
}

impl From<AccountUser> for AccountProfile {
    fn from(user: AccountUser) -> Self {
        Self {
            id: user.id,
            name: user.name,
            email: user.email,
            image: user.image,
            provider: None,
        }
    }
}

/// Provenance of the active credential held by the Desktop app.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CredentialSource {
    InteractiveSession,
    PersonalAccessToken,
}

/// Notice surfaced when this computer is already linked via `sigo computer link` while Desktop is signed out (`DP-046`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedAccountNotice {
    pub server: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_name: Option<String>,
}

/// Reason a browser sign-in attempt did not finish.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SignInFailure {
    SignInFailed,
    ServiceUnreachable,
    StateMismatch,
    KeychainDenied,
    BrowserUnavailable,
    RequestExpired,
    ServiceUpdateRequired,
    DesktopUpdateRequired,
}

/// Coarse lifecycle phase projected to UI view models.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AccountPhase {
    SignedOut,
    SigningIn,
    SignedIn,
    Failed,
}

/// Exhaustive Desktop sign-in lifecycle enum (ADR-0087 §9: no empty `sigo-account-machine` crate).
///
/// Illegal combinations (such as a PKCE verifier while signed in, or a failure code while
/// signing in) are unrepresentable by construction.
#[derive(Debug, Clone)]
pub enum AccountLifecycle {
    /// No active desktop session; local workbench remains fully usable.
    SignedOut {
        linked_notice: Option<LinkedAccountNotice>,
    },
    /// System browser PKCE sign-in is in flight awaiting `sh.sigo.desktop:/auth/callback#...`.
    SigningIn {
        state: String,
        code_verifier: SecretString,
        browser_url: String,
        provider: Option<AccountProvider>,
        linked_notice: Option<LinkedAccountNotice>,
    },
    /// Creating a Service request before the browser can be opened.
    StartingBrowserRequest {
        attempt: String,
        linked_notice: Option<LinkedAccountNotice>,
    },
    /// HTTP handoff, before the Service has confirmed the credential is active.
    BrowserRequest {
        pending: PendingDesktopConfirmation,
        browser_url: Option<String>,
        staged: Option<Box<StoredDesktopSession>>,
        retire_requested: bool,
        failure: Option<SignInFailure>,
        linked_notice: Option<LinkedAccountNotice>,
    },
    /// Signed in with a Keychain-backed interactive session (the bearer secret itself is stored
    /// outside the view model and never exposed to TSX or Web surfaces).
    SignedIn {
        account: AccountProfile,
        service_origin: String,
        credential_source: CredentialSource,
    },
    /// Most recent browser sign-in attempt failed; user may retry cleanly.
    Failed {
        failure: SignInFailure,
        linked_notice: Option<LinkedAccountNotice>,
    },
}

impl AccountLifecycle {
    /// Returns the coarse UI phase for this lifecycle state.
    pub const fn phase(&self) -> AccountPhase {
        match self {
            Self::SignedOut { .. } => AccountPhase::SignedOut,
            Self::SigningIn { .. }
            | Self::StartingBrowserRequest { .. }
            | Self::BrowserRequest { .. } => AccountPhase::SigningIn,
            Self::SignedIn { .. } => AccountPhase::SignedIn,
            Self::Failed { .. } => AccountPhase::Failed,
        }
    }

    /// Returns the signed-in account profile, if authenticated.
    pub fn account(&self) -> Option<&AccountProfile> {
        match self {
            Self::SignedIn { account, .. } => Some(account),
            Self::SignedOut { .. }
            | Self::SigningIn { .. }
            | Self::StartingBrowserRequest { .. }
            | Self::BrowserRequest { .. }
            | Self::Failed { .. } => None,
        }
    }
}

/// Acyclic, secret-free account snapshot projected from Rust to NSH TSX signals.
///
/// Never contains the Keychain bearer token, PKCE verifier, or Account JWT string.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountViewModel {
    pub phase: AccountPhase,
    pub service_origin: String,
    pub server_host: String,
    pub official: bool,
    pub account: Option<AccountProfile>,
    pub provider: Option<AccountProvider>,
    pub failure: Option<SignInFailure>,
    pub linked_notice: Option<LinkedAccountNotice>,
    pub credential_source: Option<CredentialSource>,
    pub can_manage_personal_access_tokens: bool,
    pub has_cached_account_jwt: bool,
    pub account_jwt_expires_at_ms: Option<i64>,
}

/// Generated PKCE material for one Desktop browser sign-in attempt.
#[derive(Debug, Clone)]
pub struct PkceMaterial {
    pub state: String,
    pub code_verifier: SecretString,
    pub code_challenge: String,
}

/// Generates cryptographic PKCE verifier, S256 challenge, and CSRF state.
pub fn generate_pkce() -> Result<PkceMaterial, AccountError> {
    let rng = SystemRandom::new();
    let mut verifier_bytes = Zeroizing::new([0u8; 32]);
    rng.fill(verifier_bytes.as_mut_slice()).map_err(|_| {
        AccountError::Crypto("system random source failed for PKCE verifier".into())
    })?;
    let mut state_bytes = [0u8; 16];
    rng.fill(&mut state_bytes)
        .map_err(|_| AccountError::Crypto("system random source failed for PKCE state".into()))?;

    let verifier_raw = URL_SAFE_NO_PAD.encode(verifier_bytes.as_slice());
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier_raw.as_bytes()));
    let state = URL_SAFE_NO_PAD.encode(state_bytes);

    Ok(PkceMaterial {
        state,
        code_verifier: SecretString::new(verifier_raw),
        code_challenge: challenge,
    })
}

/// Normalizes a display-only computer name according to `desktopComputerNameSchema`.
pub fn sanitize_computer_name(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().count() > DESKTOP_COMPUTER_NAME_MAX_LENGTH {
        return None;
    }
    if trimmed
        .chars()
        .any(|ch| ch.is_control() || ch == '\u{007f}')
    {
        return None;
    }
    Some(trimmed.to_owned())
}

/// Builds the Service system-browser sign-in URL for Desktop PKCE sign-in.
pub fn build_desktop_sign_in_url(
    service: &ServiceOrigin,
    pkce: &PkceMaterial,
    provider: Option<&AccountProvider>,
    computer_name: Option<&str>,
) -> Result<Url, AccountError> {
    let path = match provider {
        Some(AccountProvider::Github) => format!("{DESKTOP_SIGN_IN_PATH}/github"),
        Some(AccountProvider::Google) => format!("{DESKTOP_SIGN_IN_PATH}/google"),
        Some(AccountProvider::Apple) => format!("{DESKTOP_SIGN_IN_PATH}/apple"),
        None => DESKTOP_SIGN_IN_PATH.to_owned(),
    };
    let mut url = service.join(&path)?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("state", &pkce.state);
        pairs.append_pair("code_challenge", &pkce.code_challenge);
        if let Some(name) = computer_name.and_then(sanitize_computer_name) {
            pairs.append_pair(DESKTOP_SIGN_IN_COMPUTER_PARAM, &name);
        }
    }
    Ok(url)
}

/// Parsed incoming Desktop auth deep link (`sh.sigo.desktop:/auth/callback#...` or `/auth/retry`).
#[derive(Debug, Clone)]
pub enum DesktopHandoff {
    /// Authorization code + state (plus optional provider) returned in fragment `#token=...`.
    Code {
        identifier: SecretString,
        state: String,
        provider: Option<AccountProvider>,
    },
    /// Browser returned an explicit or malformed sign-in error callback.
    Error,
    /// Browser `/desktop/connected` requested a fresh PKCE retry (`sh.sigo.desktop:/auth/retry`).
    Retry,
}

/// Parses a `sh.sigo.desktop:/auth/...` deep link. Returns `None` for unrelated URLs.
pub fn parse_desktop_handoff(link: &str) -> Option<DesktopHandoff> {
    if link == DESKTOP_RETRY_URL {
        return Some(DesktopHandoff::Retry);
    }
    let (base, fragment) = match link.split_once('#') {
        Some((b, f)) => (b, f),
        None => (link, ""),
    };
    if base != DESKTOP_CALLBACK_URL {
        return None;
    }
    let mut token: Option<String> = None;
    let mut provider: Option<AccountProvider> = None;
    for (k, v) in form_urlencoded::parse(fragment.as_bytes()) {
        if k == "token" && token.is_none() {
            token = Some(v.into_owned());
        } else if k == "provider" && provider.is_none() {
            provider = match v.as_ref() {
                "github" => Some(AccountProvider::Github),
                "google" => Some(AccountProvider::Google),
                "apple" => Some(AccountProvider::Apple),
                _ => None,
            };
        }
    }
    let Some(raw_token) = token else {
        return Some(DesktopHandoff::Error);
    };
    let Some(decoded) = decode_pkce_authorization_code(&raw_token) else {
        return Some(DesktopHandoff::Error);
    };
    Some(DesktopHandoff::Code {
        identifier: decoded.identifier,
        state: decoded.state,
        provider,
    })
}

/// Extracts the display host (`host[:port]`) from a canonical Service origin URL.
pub fn server_host_from_origin(origin: &ServiceOrigin) -> String {
    match Url::parse(origin.as_str()) {
        Ok(parsed) => match (parsed.host_str(), parsed.port()) {
            (Some(host), Some(port)) => format!("{host}:{port}"),
            (Some(host), None) => host.to_owned(),
            (None, _) => origin.as_str().to_owned(),
        },
        Err(_) => origin.as_str().to_owned(),
    }
}
