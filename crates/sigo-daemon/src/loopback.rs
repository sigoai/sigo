//! Loopback HTTP/1.1 & WebSocket mux gateway for Local workbench assets, Local owner auth,
//! and Protobuf RPC/streams over `/api/channel/local` (ADR-0014, ADR-0068, ADR-0072).

use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as BASE64_URL;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_channel::carrier::{
    BoxFuture, CarrierCloser, CarrierParts, CarrierReceiver, CarrierSender,
};
use sigo_channel::error::MuxError;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::{SUPPORTED_PROTOCOL_VERSIONS, negotiate_hello};
use sigo_types::secret::{SecretBytes, SecretString};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::{Role, WebSocketConfig};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::account_link::AccountLinkError;
use crate::core_manage::{
    SelectCoreError, account_link_status_to_json, core_log_to_json, core_state_to_json,
};
use crate::peer::PeerCredentials;
use crate::relay_link::read_environment_snapshot;
use crate::rpc_router::DaemonRouter;
use crate::rpc_server::{DaemonRpcState, serve_authenticated_mux_session_with_options};
use crate::terminal_directory::directory_response_to_json;

/// Persisted owner-only local signing key (`0600`), reused across ordinary daemon restarts so
/// open Local workbenches stay signed in (ADR-0068, ADR-0072).
pub const LOCAL_OWNER_KEY_FILE: &str = "local-owner.key";

/// Ephemeral per-run local credential (`0600`) recording the active loopback origin and secret.
pub const LOCAL_CREDENTIAL_FILE: &str = "local-credential.json";

/// Lifetime of a single-use Local owner token (5 minutes).
pub const LOCAL_TOKEN_TTL_MS: u64 = 5 * 60_000;

/// Max-Age for the Local owner cookie (30 days).
const SESSION_MAX_AGE_SECS: u64 = 30 * 24 * 60 * 60;

/// Loopback WebSocket mux endpoint and subprotocol matching `@sigo/relay/contract`.
pub const LOCAL_CHANNEL_PATH: &str = "/api/channel/local";
pub const LOCAL_CHANNEL_PROTOCOL: &str = "sigo-local-channel-v2";
pub const LOCAL_CHANNEL_FRAME_BYTES: usize = 65_536;

const LOCAL_SESSION_PATH: &str = "/api/local/session";
const PROTOCOL_HELLO_PATH: &str = "/api/protocol/hello";
const HOST_DAEMON_STATUS_PATH: &str = "/api/companion";
const TERMINALS_PATH: &str = "/api/terminals";
const LOCAL_ENVIRONMENT_PATH: &str = "/api/environment";
const ACCOUNT_LINK_PATH: &str = "/api/account/link";
const ACCOUNT_LINK_STATUS_PATH: &str = "/api/account/link/status";
const CORE_STATE_PATH: &str = "/api/core";
const CORE_SELECT_PATH: &str = "/api/core/select";
const CORE_LOG_PATH: &str = "/api/core/log";
const CORE_POWER_PATH: &str = "/api/core/power";

const MAX_HTTP_HEADER_BYTES: usize = 16 * 1024;
const MAX_API_BODY_BYTES: usize = 4096;
const HTTP_READ_TIMEOUT: Duration = Duration::from_secs(10);

const DIAGNOSTIC_HTML: &str = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Sigo Local Workbench</title><script src=\"/appearance-boot.js\"></script></head><body><div id=\"root\">Sigo Host daemon is running. Local workbench assets are not installed.</div></body></html>";
const DIAGNOSTIC_BOOT_JS: &str = "/* Sigo diagnostic appearance boot */\n";

const DEFAULT_PAGE_CSP: &str = "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

const API_SECURITY_HEADERS: &[(&str, &str)] = &[
    ("X-Content-Type-Options", "nosniff"),
    ("Referrer-Policy", "no-referrer"),
    (
        "Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'",
    ),
];

/// Persisted / published local credential file shape (aligned with `@sigo/access/server`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalOwnerInfo {
    pub origin: String,
    pub secret: SecretString,
}

/// Borrowed `local-credential.json` contents, built only when the file is published.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalCredentialFile<'a> {
    origin: &'a str,
    secret: &'a str,
}

/// Live handle to a bound loopback listener before RPC state is attached.
pub struct BoundLoopback {
    listener: TcpListener,
    addr: SocketAddr,
    auth: Arc<LocalOwnerAuth>,
    page_origins: Arc<HashSet<String>>,
    assets_dir: Option<PathBuf>,
    page_headers: Arc<Vec<(String, String)>>,
}

/// Live handle to a running loopback gateway; call `stop()` to remove `local-credential.json`.
pub struct RunningLoopback {
    auth: Arc<LocalOwnerAuth>,
    close_tx: watch::Sender<bool>,
    accept_task: Option<tokio::task::JoinHandle<()>>,
}

impl RunningLoopback {
    /// Issues a fresh single-use workbench URL for this running daemon.
    pub fn issue_workbench_url(&self, origin: &str) -> String {
        let token = self.auth.issue_token(now_unix_ms());
        local_workbench_url(origin, token.expose_secret())
    }

    /// Closes Local owner auth, removing `local-credential.json` (while preserving `local-owner.key`).
    pub fn stop(&self) {
        let _ = self.close_tx.send(true);
        self.auth.close();
    }

    /// Stops the loopback accept loop and waits for the `TcpListener` to be dropped so a
    /// handed-off replacement daemon can rebind the same port without `EADDRINUSE`.
    pub async fn stop_and_wait(mut self) {
        self.stop();
        if let Some(handle) = self.accept_task.take() {
            let _ = tokio::time::timeout(Duration::from_secs(2), handle).await;
        }
    }
}

/// Thread-safe Local owner authentication matching `@sigo/access/server`'s `LocalOwnerAuth`.
pub struct LocalOwnerAuth {
    state_dir: PathBuf,
    secret: SecretString,
    secret_bytes: SecretBytes,
    cookie_name: String,
    redeemed: Mutex<HashMap<String, u64>>,
    closed: AtomicBool,
    published: AtomicBool,
}

impl LocalOwnerAuth {
    pub fn new(state_dir: PathBuf, secret: SecretString) -> std::io::Result<Self> {
        if !is_valid_secret(secret.expose_secret()) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "Local owner secret must be 43 base64url characters.",
            ));
        }
        let secret_bytes = BASE64_URL
            .decode(secret.expose_secret())
            .map(SecretBytes::new)
            .map_err(|_| {
                std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "Local owner secret must be valid base64url.",
                )
            })?;
        let cookie_name = local_owner_cookie_name(&state_dir);
        Ok(Self {
            state_dir,
            secret,
            secret_bytes,
            cookie_name,
            redeemed: Mutex::new(HashMap::new()),
            closed: AtomicBool::new(false),
            published: AtomicBool::new(false),
        })
    }

    pub fn cookie_name(&self) -> &str {
        &self.cookie_name
    }

    pub fn secret(&self) -> &SecretString {
        &self.secret
    }

    /// Publishes `local-credential.json` (`0600`) atomically so `sigo open` can sign tokens.
    pub fn publish(&self, origin: &str) -> std::io::Result<LocalOwnerInfo> {
        let info = LocalOwnerInfo {
            origin: origin.to_owned(),
            secret: self.secret.clone(),
        };
        let encoded = serde_json::to_string(&LocalCredentialFile {
            origin: &info.origin,
            secret: info.secret.expose_secret(),
        })
        .map(Zeroizing::new)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;
        write_private_atomic(&self.state_dir.join(LOCAL_CREDENTIAL_FILE), &encoded)?;
        self.published.store(true, Ordering::Release);
        Ok(info)
    }

    /// Signs a fresh single-use token (`<expiresMs>.<nonce>.<HMAC>`).
    pub fn issue_token(&self, now_ms: u64) -> SecretString {
        issue_local_owner_token(self.secret.expose_secret(), now_ms)
    }

    /// Redeems a single-use token into a signed session cookie value, rejecting invalid, expired,
    /// or replayed tokens.
    pub fn redeem(&self, token: &str, now_ms: u64) -> Option<SecretString> {
        if self.closed.load(Ordering::Acquire) {
            return None;
        }
        let mut parts = token.split('.');
        let expires_str = parts.next()?;
        let nonce = parts.next()?;
        let given_mac = parts.next()?;
        if parts.next().is_some() {
            return None;
        }
        if expires_str.len() != 13
            || !expires_str.bytes().all(|b| b.is_ascii_digit())
            || nonce.len() != 22
            || !is_base64url(nonce)
            || given_mac.len() != 43
            || !is_base64url(given_mac)
        {
            return None;
        }

        let payload = format!("{expires_str}.{nonce}");
        let expected_mac = token_mac(self.secret_bytes.expose_secret(), &payload);
        if !constant_time_eq(given_mac.as_bytes(), expected_mac.as_bytes()) {
            return None;
        }

        let expires: u64 = expires_str.parse().ok()?;
        if expires <= now_ms || expires > now_ms.saturating_add(LOCAL_TOKEN_TTL_MS) {
            return None;
        }

        let mut redeemed = self.redeemed.lock().expect("redeemed lock poisoned");
        redeemed.retain(|_, &mut until| until > now_ms);
        if redeemed.contains_key(nonce) {
            return None;
        }
        redeemed.insert(nonce.to_owned(), expires);
        drop(redeemed);

        let session_nonce = BASE64_URL.encode(random_bytes_16());
        let mac = session_mac(self.secret_bytes.expose_secret(), &session_nonce);
        Some(SecretString::new(format!("{session_nonce}.{mac}")))
    }

    /// Extracts and verifies this instance's Local owner session from an HTTP `Cookie` header.
    pub fn verify_cookie(&self, cookie_header: Option<&str>) -> Option<SecretString> {
        if self.closed.load(Ordering::Acquire) {
            return None;
        }
        let header = cookie_header?;
        let prefix = format!("{}=", self.cookie_name);
        for part in header.split(';') {
            let trimmed = part.trim();
            if let Some(value) = trimmed.strip_prefix(&prefix)
                && self.verify_session(value)
            {
                return Some(SecretString::new(value.to_owned()));
            }
        }
        None
    }

    /// Verifies a raw session cookie value (`<22-char-nonce>.<43-char-mac>`).
    pub fn verify_session(&self, session: &str) -> bool {
        if self.closed.load(Ordering::Acquire) {
            return false;
        }
        let Some((nonce, given_mac)) = session.split_once('.') else {
            return false;
        };
        if nonce.len() != 22
            || !is_base64url(nonce)
            || given_mac.len() != 43
            || !is_base64url(given_mac)
        {
            return false;
        }
        let expected_mac = session_mac(self.secret_bytes.expose_secret(), nonce);
        constant_time_eq(given_mac.as_bytes(), expected_mac.as_bytes())
    }

    /// Builds the `Set-Cookie` header value establishing this session.
    pub fn set_cookie_header(&self, session: &str) -> String {
        format!(
            "{}={session}; Path=/; HttpOnly; SameSite=Strict; Max-Age={SESSION_MAX_AGE_SECS}",
            self.cookie_name
        )
    }

    /// Invalidates in-memory sessions and deletes `local-credential.json` if still owned by this
    /// instance. Leaves `local-owner.key` intact so ordinary restarts preserve browser cookies.
    pub fn close(&self) {
        self.closed.store(true, Ordering::Release);
        if !self.published.swap(false, Ordering::AcqRel) {
            return;
        }
        if read_local_owner_info(&self.state_dir).is_some_and(|current| {
            constant_time_eq(
                current.secret.expose_secret().as_bytes(),
                self.secret.expose_secret().as_bytes(),
            )
        }) {
            let _ = fs::remove_file(self.state_dir.join(LOCAL_CREDENTIAL_FILE));
        }
    }
}

/// Binds the loopback TCP listener strictly on `127.0.0.1:<port>`, loads/creates `local-owner.key`
/// (`0600`), and publishes `local-credential.json` (`0600`).
pub async fn bind_loopback_listener(
    state_dir: &Path,
    port: u16,
    extra_page_origins: &[String],
) -> std::io::Result<(BoundLoopback, SocketAddr, LocalOwnerInfo, String)> {
    let mut all_page_origins = parse_page_origins_from_env()
        .map_err(|msg| std::io::Error::new(std::io::ErrorKind::InvalidInput, msg))?;
    for origin in parse_page_origins(extra_page_origins)
        .map_err(|msg| std::io::Error::new(std::io::ErrorKind::InvalidInput, msg))?
    {
        all_page_origins.insert(origin);
    }

    let listener = TcpListener::bind(("127.0.0.1", port)).await?;
    let addr = listener.local_addr()?;
    let origin = format!("http://127.0.0.1:{}", addr.port());
    let secret = load_or_create_local_owner_secret(state_dir)?;
    let auth = Arc::new(LocalOwnerAuth::new(state_dir.to_path_buf(), secret)?);
    let info = auth.publish(&origin)?;
    let initial_url = local_workbench_url(&origin, auth.issue_token(now_unix_ms()).expose_secret());

    let assets_dir = resolve_web_assets_dir(state_dir);
    let page_headers = Arc::new(load_page_headers(assets_dir.as_deref()));

    let bound = BoundLoopback {
        listener,
        addr,
        auth,
        page_origins: Arc::new(all_page_origins),
        assets_dir,
        page_headers,
    };
    Ok((bound, addr, info, initial_url))
}

impl BoundLoopback {
    /// Starts serving HTTP & WebSocket mux traffic on the already-bound `127.0.0.1` listener.
    pub fn spawn(
        self,
        router: Arc<DaemonRouter>,
        shutdown: watch::Receiver<bool>,
    ) -> RunningLoopback {
        let (close_tx, close_rx) = watch::channel(false);
        let auth = Arc::clone(&self.auth);
        let ctx = Arc::new(GatewayContext {
            port: self.addr.port(),
            auth: self.auth,
            page_origins: self.page_origins,
            assets_root: self.assets_dir.and_then(|dir| fs::canonicalize(dir).ok()),
            page_headers: self.page_headers,
            rpc_state: Arc::clone(router.state()),
            router,
        });

        let listener = self.listener;
        let accept_task = tokio::spawn(async move {
            let mut shutdown = shutdown;
            let mut close_rx_accept = close_rx.clone();
            loop {
                tokio::select! {
                    accepted = listener.accept() => {
                        let Ok((stream, _)) = accepted else {
                            break;
                        };
                        let conn_ctx = Arc::clone(&ctx);
                        let mut conn_close = close_rx.clone();
                        tokio::spawn(async move {
                            let _ = handle_connection(stream, conn_ctx, &mut conn_close).await;
                        });
                    }
                    _ = shutdown.wait_for(|&v| v) => break,
                    _ = close_rx_accept.wait_for(|&v| v) => break,
                }
            }
        });

        RunningLoopback {
            auth,
            close_tx,
            accept_task: Some(accept_task),
        }
    }
}

struct GatewayContext {
    port: u16,
    auth: Arc<LocalOwnerAuth>,
    page_origins: Arc<HashSet<String>>,
    assets_root: Option<PathBuf>,
    page_headers: Arc<Vec<(String, String)>>,
    rpc_state: Arc<DaemonRpcState>,
    router: Arc<DaemonRouter>,
}

/// Reads the published `local-credential.json` without creating files.
pub fn read_local_owner_info(state_dir: &Path) -> Option<LocalOwnerInfo> {
    let raw = Zeroizing::new(fs::read_to_string(state_dir.join(LOCAL_CREDENTIAL_FILE)).ok()?);
    let info: LocalOwnerInfo = serde_json::from_str(&raw).ok()?;
    if !is_valid_secret(info.secret.expose_secret()) || !is_loopback_origin(&info.origin) {
        return None;
    }
    Some(info)
}

/// Loads or creates the persisted owner-only local signing key (`local-owner.key`, mode `0600`).
pub fn load_or_create_local_owner_secret(state_dir: &Path) -> std::io::Result<SecretString> {
    ensure_private_dir(state_dir)?;
    let path = state_dir.join(LOCAL_OWNER_KEY_FILE);
    if let Ok(raw) = fs::read_to_string(&path).map(Zeroizing::new) {
        let trimmed = raw.trim();
        if is_valid_secret(trimmed) {
            return Ok(SecretString::new(trimmed.to_owned()));
        }
    }
    let created = random_secret_43();
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);
    match opts.open(&path) {
        Ok(mut file) => {
            #[cfg(unix)]
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
            file.write_all(created.expose_secret().as_bytes())?;
            // The key is regenerated or atomically replaced if torn by a crash; skip fsync on the
            // daemon start-to-hello path (ADR-0072).
            Ok(created)
        }
        Err(_) => {
            if let Ok(raw) = fs::read_to_string(&path).map(Zeroizing::new) {
                let trimmed = raw.trim();
                if is_valid_secret(trimmed) {
                    return Ok(SecretString::new(trimmed.to_owned()));
                }
            }
            write_private_atomic(&path, created.expose_secret())?;
            Ok(created)
        }
    }
}

/// Computes the instance-scoped cookie name `sigo_local_<sha256(realpath(state_dir))[0..24]>`.
pub fn local_owner_cookie_name(state_dir: &Path) -> String {
    let canonical = fs::canonicalize(state_dir).unwrap_or_else(|_| state_dir.to_path_buf());
    let digest = Sha256::digest(canonical.to_string_lossy().as_bytes());
    let mut hex = String::with_capacity(24);
    for byte in &digest[..12] {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    format!("sigo_local_{hex}")
}

/// Signs a single-use Local owner token (`<expiresMs>.<nonce>.<HMAC>`).
pub fn issue_local_owner_token(secret: &str, now_ms: u64) -> SecretString {
    let secret_bytes = SecretBytes::new(BASE64_URL.decode(secret).unwrap_or_default());
    let expires = now_ms.saturating_add(LOCAL_TOKEN_TTL_MS);
    let nonce = BASE64_URL.encode(random_bytes_16());
    let payload = format!("{expires}.{nonce}");
    let mac = token_mac(secret_bytes.expose_secret(), &payload);
    SecretString::new(format!("{payload}.{mac}"))
}

/// Formats a Local workbench URL carrying a single-use token.
pub fn local_workbench_url(origin: &str, token: &str) -> String {
    format!("{}/?token={token}", origin.trim_end_matches('/'))
}

/// Returns current UNIX epoch time in milliseconds.
pub fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Validates a list of loopback `pageOrigins` (`http://127.0.0.1:<port>` or `http://localhost:<port>`).
pub fn parse_page_origins(origins: &[String]) -> Result<HashSet<String>, String> {
    let mut out = HashSet::with_capacity(origins.len());
    for origin in origins {
        let trimmed = origin.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !is_loopback_origin(trimmed) {
            return Err(format!("Page origin must be loopback: {trimmed}"));
        }
        out.insert(trimmed.to_owned());
    }
    Ok(out)
}

fn parse_page_origins_from_env() -> Result<HashSet<String>, String> {
    let Ok(raw) = std::env::var("SIGO_PAGE_ORIGINS") else {
        return Ok(HashSet::new());
    };
    let items: Vec<String> = raw
        .split(',')
        .map(|part| part.trim().to_owned())
        .filter(|part| !part.is_empty())
        .collect();
    parse_page_origins(&items)
}

fn is_loopback_origin(origin: &str) -> bool {
    let rest = if let Some(r) = origin.strip_prefix("http://127.0.0.1:") {
        r
    } else if let Some(r) = origin.strip_prefix("http://localhost:") {
        r
    } else {
        return false;
    };
    !rest.is_empty() && rest.len() <= 5 && rest.parse::<u16>().is_ok()
}

/// Host & Origin validation matching `apps/host-daemon/src/loopback.ts` (`loopbackRefusal`).
pub fn loopback_refusal(
    method: &str,
    is_upgrade: bool,
    host: Option<&str>,
    origin: Option<&str>,
    port: u16,
    page_origins: &HashSet<String>,
) -> Option<&'static str> {
    let expected_ip = format!("127.0.0.1:{port}");
    let expected_lh = format!("localhost:{port}");
    let host = host?;
    if host != expected_ip && host != expected_lh {
        return Some("wrong_host");
    }
    if !is_upgrade && (method == "GET" || method == "HEAD") {
        return None;
    }
    let same_origin = format!("http://{host}");
    match origin {
        Some(o) if o == same_origin || page_origins.contains(o) => None,
        _ => Some("wrong_origin"),
    }
}

/// Searches for Local workbench static assets per ADR-0072:
/// 1. `SIGO_WEB_ASSETS` (exclusive when set — if empty/missing `index.html`, serves diagnostic page).
/// 2. Sibling `web/` directory next to the `sigo` executable.
/// 3. Runtime store (`versions/<ver>/web` via `current` symlink in state dir or `paths::runtime_store_dir`).
/// 4. Development checkout fallback (`apps/web/dist` relative to `target/{debug,release}/sigo`).
pub fn resolve_web_assets_dir(state_dir: &Path) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("SIGO_WEB_ASSETS")
        && !explicit.is_empty()
    {
        let p = PathBuf::from(explicit);
        return p.join("index.html").is_file().then_some(p);
    }

    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        let next_to_exe = dir.join("web");
        if next_to_exe.join("index.html").is_file() {
            return Some(next_to_exe);
        }
    }

    if let Some(runtime_web) = resolve_runtime_store_web_assets(state_dir) {
        return Some(runtime_web);
    }

    if let Ok(exe) = std::env::current_exe()
        && let Some(root) = exe.parent().and_then(Path::parent).and_then(Path::parent)
    {
        let repo_web = root.join("apps/web/dist");
        if repo_web.join("index.html").is_file() {
            return Some(repo_web);
        }
    }

    None
}

fn resolve_runtime_store_web_assets(state_dir: &Path) -> Option<PathBuf> {
    let runtime_dir = if let Ok(home) = std::env::var("HOME")
        && !home.is_empty()
    {
        Some(crate::paths::runtime_store_dir(&PathBuf::from(home)))
    } else {
        std::env::var("SIGO_RUNTIME_DIR")
            .ok()
            .filter(|dir| !dir.is_empty())
            .map(PathBuf::from)
    };
    resolve_runtime_store_web_assets_in(state_dir, runtime_dir.as_deref())
}

fn resolve_runtime_store_web_assets_in(
    state_dir: &Path,
    runtime_store_dir: Option<&Path>,
) -> Option<PathBuf> {
    let mut store_roots = vec![state_dir.join("runtime")];
    if let Some(dir) = runtime_store_dir
        && !store_roots.iter().any(|existing| existing == dir)
    {
        store_roots.push(dir.to_path_buf());
    }

    for store in store_roots {
        let current = store.join("current");
        let direct_web = current.join("web");
        if direct_web.join("index.html").is_file() {
            return Some(direct_web);
        }
        if let Ok(resolved) = fs::canonicalize(&current) {
            let resolved_web = resolved.join("web");
            if resolved_web.join("index.html").is_file() {
                return Some(resolved_web);
            }
        }
    }
    None
}

/// Loads Cross-Origin Isolation + security headers for Local workbench pages, merging `/*`
/// entries from `<assets>/_headers` if present.
pub fn load_page_headers(assets_dir: Option<&Path>) -> Vec<(String, String)> {
    let mut headers: Vec<(String, String)> = vec![
        (
            "Cross-Origin-Opener-Policy".to_owned(),
            "same-origin".to_owned(),
        ),
        (
            "Cross-Origin-Embedder-Policy".to_owned(),
            "require-corp".to_owned(),
        ),
        (
            "Cross-Origin-Resource-Policy".to_owned(),
            "same-origin".to_owned(),
        ),
        ("X-Content-Type-Options".to_owned(), "nosniff".to_owned()),
        ("Referrer-Policy".to_owned(), "no-referrer".to_owned()),
        (
            "Content-Security-Policy".to_owned(),
            DEFAULT_PAGE_CSP.to_owned(),
        ),
    ];

    let Some(dir) = assets_dir else {
        return headers;
    };
    let Ok(text) = fs::read_to_string(dir.join("_headers")) else {
        return headers;
    };

    let mut in_all = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if !line.starts_with(|c: char| c.is_whitespace()) {
            in_all = trimmed == "/*";
            continue;
        }
        if !in_all {
            continue;
        }
        if let Some((name, value)) = line.split_once(':') {
            let name = name.trim();
            let value = value.trim();
            if !name.is_empty() {
                if let Some(existing) = headers
                    .iter_mut()
                    .find(|(k, _)| k.eq_ignore_ascii_case(name))
                {
                    existing.1 = value.to_owned();
                } else {
                    headers.push((name.to_owned(), value.to_owned()));
                }
            }
        }
    }
    headers
}

/// Injects `<meta name="sigo-local-environment">` (and optional `<meta name="sigo-local-service">`)
/// into the Local workbench SPA shell (matching `apps/host-daemon/src/web-assets.ts`).
pub fn mark_local_environment(
    html: &str,
    environment_id: &str,
    service_origin: Option<&str>,
) -> String {
    let mut meta = format!(r#"<meta name="sigo-local-environment" content="{environment_id}">"#);
    if let Some(origin) = service_origin
        && is_safe_service_origin(origin)
    {
        meta.push_str(&format!(
            r#"<meta name="sigo-local-service" content="{origin}">"#
        ));
    }
    if let Some(pos) = html.find("</head>") {
        let mut out = String::with_capacity(html.len() + meta.len());
        out.push_str(&html[..pos]);
        out.push_str(&meta);
        out.push_str(&html[pos..]);
        out
    } else {
        format!("{meta}{html}")
    }
}

fn is_safe_service_origin(origin: &str) -> bool {
    let Ok(parsed) = url::Url::parse(origin) else {
        return false;
    };
    let scheme_ok = parsed.scheme() == "https"
        || (parsed.scheme() == "http" && parsed.host_str() == Some("127.0.0.1"));
    scheme_ok
        && parsed.path() == "/"
        && parsed.query().is_none()
        && parsed.fragment().is_none()
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && !origin.contains(['"', '<', '>'])
}

/// Splits and validates a URL pathname into safe relative asset path segments.
/// Rejects interior empty segments (`//`), invalid percent-encoding, `.`/`..`, and separators.
pub fn read_asset_segments(pathname: &str) -> Option<Vec<String>> {
    let raws: Vec<&str> = pathname.split('/').collect();
    let last_idx = raws.len().saturating_sub(1);
    let mut segments = Vec::new();
    for (idx, raw) in raws.into_iter().enumerate() {
        if raw.is_empty() {
            if idx == 0 || idx == last_idx {
                continue;
            }
            return None;
        }
        let decoded = percent_decode(raw)?;
        if decoded == "."
            || decoded == ".."
            || decoded.contains('/')
            || decoded.contains('\\')
            || decoded.contains('\0')
        {
            return None;
        }
        segments.push(decoded);
    }
    Some(segments)
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_nibble(bytes[i + 1])?;
            let lo = hex_nibble(bytes[i + 2])?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn has_file_extension(segment: &str) -> bool {
    // Matches Node's `path.extname`: a dot after the first character and not trailing.
    match segment.rfind('.') {
        Some(pos) => pos > 0 && pos + 1 < segment.len(),
        None => false,
    }
}

fn content_type_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("css") => "text/css; charset=utf-8",
        Some("gif") => "image/gif",
        Some("html") => "text/html; charset=utf-8",
        Some("ico") => "image/x-icon",
        Some("jpeg" | "jpg") => "image/jpeg",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("json" | "map") => "application/json; charset=utf-8",
        Some("png") => "image/png",
        Some("svg") => "image/svg+xml",
        Some("txt") => "text/plain; charset=utf-8",
        Some("wasm") => "application/wasm",
        Some("webmanifest") => "application/manifest+json",
        Some("webp") => "image/webp",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        _ => "application/octet-stream",
    }
}

// ---- HTTP/1.1 connection handling & WebSocket mux upgrade ----

struct ParsedHttpRequest {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
    leftover: Vec<u8>,
}

impl ParsedHttpRequest {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    fn header_values(&self, name: &str) -> Vec<&str> {
        self.headers
            .iter()
            .filter(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
            .collect()
    }

    fn is_websocket_upgrade(&self) -> bool {
        self.header("upgrade")
            .is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
    }

    fn content_length(&self) -> Result<Option<usize>, ()> {
        let Some(raw) = self.header("content-length") else {
            return Ok(None);
        };
        raw.trim().parse::<usize>().map(Some).map_err(|_| ())
    }
}

async fn read_http_head(stream: &mut TcpStream) -> std::io::Result<Option<ParsedHttpRequest>> {
    let mut buf = Vec::with_capacity(2048);
    let mut tmp = [0u8; 2048];
    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() >= MAX_HTTP_HEADER_BYTES {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "HTTP headers exceed limit",
            ));
        }
        let read_res = tokio::time::timeout(HTTP_READ_TIMEOUT, stream.read(&mut tmp)).await;
        let n = match read_res {
            Ok(Ok(n)) => n,
            Ok(Err(err)) => return Err(err),
            Err(_) => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    "HTTP header timeout",
                ));
            }
        };
        if n == 0 {
            if buf.is_empty() {
                return Ok(None);
            }
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "Truncated HTTP request",
            ));
        }
        buf.extend_from_slice(&tmp[..n]);
    };

    let head_bytes = &buf[..header_end];
    let leftover = buf[header_end + 4..].to_vec();
    let head_str = std::str::from_utf8(head_bytes)
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidData, "Non-UTF8 headers"))?;
    let mut lines = head_str.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let Some(method) = parts.next() else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "Missing HTTP method",
        ));
    };
    let Some(target) = parts.next() else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "Missing HTTP target",
        ));
    };
    let mut headers = Vec::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.push((name.trim().to_owned(), value.trim().to_owned()));
        }
    }
    Ok(Some(ParsedHttpRequest {
        method: method.to_owned(),
        target: target.to_owned(),
        headers,
        leftover,
    }))
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

async fn read_body_limited(
    stream: &mut TcpStream,
    req: &ParsedHttpRequest,
    max_bytes: usize,
) -> Result<Vec<u8>, BodyReadError> {
    let expected = match req.content_length() {
        Ok(Some(len)) => len,
        Ok(None) => return Ok(req.leftover.clone()),
        Err(()) => return Err(BodyReadError::Invalid),
    };
    if expected > max_bytes {
        // Drain a bounded prefix of the oversized body so HTTP/1.1 clients (like Node's undici)
        // receive the 413 response cleanly without a TCP RST on unread kernel buffer bytes.
        let mut remaining = expected.saturating_sub(req.leftover.len()).min(64 * 1024);
        let mut discard = [0u8; 4096];
        while remaining > 0 {
            let to_read = remaining.min(discard.len());
            match tokio::time::timeout(
                Duration::from_millis(200),
                stream.read(&mut discard[..to_read]),
            )
            .await
            {
                Ok(Ok(0)) | Err(_) => break,
                Ok(Ok(n)) => remaining = remaining.saturating_sub(n),
                Ok(Err(_)) => break,
            }
        }
        return Err(BodyReadError::TooLarge);
    }
    let mut body = Vec::with_capacity(expected);
    let take = expected.min(req.leftover.len());
    body.extend_from_slice(&req.leftover[..take]);
    while body.len() < expected {
        let remaining = expected - body.len();
        let mut chunk = vec![0u8; remaining.min(4096)];
        let n = tokio::time::timeout(HTTP_READ_TIMEOUT, stream.read(&mut chunk))
            .await
            .map_err(|_| BodyReadError::Io)?
            .map_err(|_| BodyReadError::Io)?;
        if n == 0 {
            return Err(BodyReadError::Invalid);
        }
        body.extend_from_slice(&chunk[..n]);
    }
    Ok(body)
}

enum BodyReadError {
    TooLarge,
    Invalid,
    Io,
}

async fn handle_connection(
    mut stream: TcpStream,
    ctx: Arc<GatewayContext>,
    close_rx: &mut watch::Receiver<bool>,
) -> std::io::Result<()> {
    let Some(req) = read_http_head(&mut stream).await? else {
        return Ok(());
    };

    let path_only = req.target.split('?').next().unwrap_or("/");
    let is_upgrade = req.is_websocket_upgrade();

    // 1. WebSocket upgrade on `/api/channel/local`
    if is_upgrade && path_only == LOCAL_CHANNEL_PATH {
        return handle_local_channel_upgrade(stream, req, ctx, close_rx).await;
    }

    // 2. Host & Origin validation on every HTTP request.
    let refusal = loopback_refusal(
        &req.method,
        is_upgrade,
        req.header("host"),
        req.header("origin"),
        ctx.port,
        &ctx.page_origins,
    );

    if !path_only.starts_with("/api/") {
        if let Some(code) = refusal {
            return write_api_error(&mut stream, "403 Forbidden", code, None).await;
        }
        if path_only.starts_with("/preview/") {
            return ctx
                .rpc_state
                .runtime
                .live_preview()
                .handle_main_origin_http(
                    &mut stream,
                    &req.method,
                    &req.target,
                    Some(ctx.rpc_state.access.clone()),
                )
                .await;
        }
        if req.method != "GET" && req.method != "HEAD" {
            return write_api_error(
                &mut stream,
                "405 Method Not Allowed",
                "method_not_allowed",
                Some(("Allow", "GET, HEAD")),
            )
            .await;
        }
        return serve_page_request(&mut stream, &req.method, path_only, &ctx).await;
    }

    // 3. `/api/*` routes.
    if let Some(code) = refusal {
        return write_api_error(&mut stream, "403 Forbidden", code, None).await;
    }

    if path_only == LOCAL_SESSION_PATH {
        return handle_local_session_http(&mut stream, &req, &ctx).await;
    }

    if ctx.auth.verify_cookie(req.header("cookie")).is_none() {
        return write_api_error(&mut stream, "403 Forbidden", "local_owner_required", None).await;
    }

    if path_only == LOCAL_CHANNEL_PATH {
        if req.method != "POST" {
            return write_api_error(
                &mut stream,
                "405 Method Not Allowed",
                "method_not_allowed",
                Some(("Allow", "POST")),
            )
            .await;
        }
        return write_http_response(
            &mut stream,
            "204 No Content",
            None,
            API_SECURITY_HEADERS,
            &[],
        )
        .await;
    }

    if req.method != "POST" {
        return write_api_error(
            &mut stream,
            "405 Method Not Allowed",
            "method_not_allowed",
            Some(("Allow", "POST")),
        )
        .await;
    }

    let body = match read_body_limited(&mut stream, &req, MAX_API_BODY_BYTES).await {
        Ok(b) => b,
        Err(BodyReadError::TooLarge) => {
            return write_api_error(
                &mut stream,
                "413 Payload Too Large",
                "payload_too_large",
                None,
            )
            .await;
        }
        Err(BodyReadError::Invalid) => {
            return write_api_error(&mut stream, "400 Bad Request", "invalid_request", None).await;
        }
        Err(BodyReadError::Io) => return Ok(()),
    };

    match path_only {
        PROTOCOL_HELLO_PATH => handle_protocol_hello_http(&mut stream, &body, &ctx).await,
        HOST_DAEMON_STATUS_PATH => handle_companion_status_http(&mut stream, &ctx).await,
        TERMINALS_PATH => handle_terminals_directory_http(&mut stream, &ctx).await,
        LOCAL_ENVIRONMENT_PATH => handle_local_environment_http(&mut stream, &ctx).await,
        ACCOUNT_LINK_STATUS_PATH => handle_account_link_status_http(&mut stream, &ctx).await,
        ACCOUNT_LINK_PATH => handle_account_link_http(&mut stream, &body, &ctx).await,
        CORE_STATE_PATH => handle_core_state_http(&mut stream, &ctx).await,
        CORE_SELECT_PATH => handle_core_select_http(&mut stream, &body, &ctx).await,
        CORE_LOG_PATH => handle_core_log_http(&mut stream, &ctx).await,
        CORE_POWER_PATH => handle_core_power_http(&mut stream, &body, &ctx).await,
        _ => write_api_error(&mut stream, "404 Not Found", "not_found", None).await,
    }
}

async fn handle_local_session_http(
    stream: &mut TcpStream,
    req: &ParsedHttpRequest,
    ctx: &GatewayContext,
) -> std::io::Result<()> {
    if req.method != "POST" {
        return write_api_error(
            stream,
            "405 Method Not Allowed",
            "method_not_allowed",
            Some(("Allow", "POST")),
        )
        .await;
    }
    let body = match read_body_limited(stream, req, MAX_API_BODY_BYTES).await {
        Ok(b) => b,
        Err(BodyReadError::TooLarge) => {
            return write_api_error(stream, "413 Payload Too Large", "payload_too_large", None)
                .await;
        }
        Err(BodyReadError::Invalid) => {
            return write_api_error(stream, "400 Bad Request", "invalid_request", None).await;
        }
        Err(BodyReadError::Io) => return Ok(()),
    };

    #[derive(Deserialize)]
    struct RedeemBody {
        token: SecretString,
    }
    let parsed = match serde_json::from_slice::<RedeemBody>(&body) {
        Ok(v) if v.token.expose_secret().len() <= 200 => v,
        _ => return write_api_error(stream, "400 Bad Request", "invalid_request", None).await,
    };

    let Some(session) = ctx.auth.redeem(parsed.token.expose_secret(), now_unix_ms()) else {
        return write_api_error(stream, "403 Forbidden", "invalid_token", None).await;
    };

    let cookie = ctx.auth.set_cookie_header(session.expose_secret());
    let mut headers: Vec<(&str, &str)> = API_SECURITY_HEADERS.to_vec();
    headers.push(("Set-Cookie", &cookie));
    write_http_response(
        stream,
        "200 OK",
        Some("application/json"),
        &headers,
        br#"{"owner":true}"#,
    )
    .await
}

async fn handle_protocol_hello_http(
    stream: &mut TcpStream,
    body: &[u8],
    ctx: &GatewayContext,
) -> std::io::Result<()> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ClientHello {
        protocol_version: Vec<u32>,
        app_version: String,
        features: Vec<String>,
    }
    let parsed = match serde_json::from_slice::<ClientHello>(body) {
        Ok(v) if !v.protocol_version.is_empty() && v.protocol_version.len() <= 16 => v,
        _ => return write_api_error(stream, "400 Bad Request", "invalid_request", None).await,
    };
    if !is_valid_app_version(&parsed.app_version)
        || parsed.features.len() > 32
        || parsed.features.iter().any(|f| !is_valid_feature_name(f))
    {
        return write_api_error(stream, "400 Bad Request", "invalid_request", None).await;
    }

    let daemon_features = &ctx.rpc_state.features;
    let result = match negotiate_hello(
        &parsed.protocol_version,
        &parsed.features,
        SUPPORTED_PROTOCOL_VERSIONS,
        daemon_features,
    ) {
        Ok((protocol_version, features)) => serde_json::json!({
            "kind": "compatible",
            "protocolVersion": protocol_version,
            "features": features,
        }),
        Err(action) => serde_json::json!({
            "kind": "incompatible",
            "action": action,
        }),
    };
    let reply = serde_json::json!({
        "daemon": {
            "protocolVersion": SUPPORTED_PROTOCOL_VERSIONS,
            "appVersion": ctx.rpc_state.app_version,
            "features": daemon_features,
        },
        "result": result,
    });
    let encoded = serde_json::to_vec(&reply).unwrap_or_default();
    write_http_response(
        stream,
        "200 OK",
        Some("application/json"),
        API_SECURITY_HEADERS,
        &encoded,
    )
    .await
}

async fn write_json_ok(stream: &mut TcpStream, value: &serde_json::Value) -> std::io::Result<()> {
    let encoded = serde_json::to_vec(value).unwrap_or_default();
    write_http_response(
        stream,
        "200 OK",
        Some("application/json"),
        API_SECURITY_HEADERS,
        &encoded,
    )
    .await
}

async fn handle_local_environment_http(
    stream: &mut TcpStream,
    ctx: &GatewayContext,
) -> std::io::Result<()> {
    let env = ctx.rpc_state.streams.account_linker().local_environment();
    write_json_ok(
        stream,
        &serde_json::json!({ "id": env.id, "name": env.name }),
    )
    .await
}

async fn handle_account_link_status_http(
    stream: &mut TcpStream,
    ctx: &GatewayContext,
) -> std::io::Result<()> {
    let status = ctx.rpc_state.streams.account_linker().status();
    let payload = account_link_status_to_json(status.linked.as_ref(), status.login.as_ref());
    write_json_ok(stream, &payload).await
}

async fn handle_account_link_http(
    stream: &mut TcpStream,
    body: &[u8],
    ctx: &GatewayContext,
) -> std::io::Result<()> {
    #[derive(Deserialize)]
    struct LinkBody {
        service: String,
        #[serde(default)]
        bearer: Option<SecretString>,
    }
    let Ok(parsed) = serde_json::from_slice::<LinkBody>(body) else {
        return write_api_error(stream, "400 Bad Request", "invalid_request", None).await;
    };
    match ctx
        .rpc_state
        .streams
        .account_linker()
        .link(
            &parsed.service,
            parsed.bearer.as_ref().map(SecretString::expose_secret),
        )
        .await
    {
        Ok(resp) => {
            let payload = account_link_status_to_json(resp.linked.as_ref(), resp.login.as_ref());
            write_json_ok(stream, &payload).await
        }
        Err(AccountLinkError::InvalidRequest(_)) => {
            write_api_error(stream, "400 Bad Request", "invalid_request", None).await
        }
    }
}

async fn handle_core_state_http(
    stream: &mut TcpStream,
    ctx: &GatewayContext,
) -> std::io::Result<()> {
    let state = ctx.rpc_state.streams.core_manager().get_core_state().await;
    write_json_ok(stream, &core_state_to_json(&state)).await
}

async fn handle_core_select_http(
    stream: &mut TcpStream,
    body: &[u8],
    ctx: &GatewayContext,
) -> std::io::Result<()> {
    #[derive(Deserialize)]
    struct SelectBody {
        socket: String,
    }
    let Ok(parsed) = serde_json::from_slice::<SelectBody>(body) else {
        return write_api_error(stream, "400 Bad Request", "invalid_request", None).await;
    };
    match ctx
        .rpc_state
        .streams
        .core_manager()
        .select_core(&parsed.socket)
        .await
    {
        Ok(resp) => {
            let outcome =
                match sigo_protocol::environment::v1::CoreSelectOutcome::try_from(resp.outcome) {
                    Ok(sigo_protocol::environment::v1::CoreSelectOutcome::Selected) => "selected",
                    Ok(sigo_protocol::environment::v1::CoreSelectOutcome::Explicit) => "explicit",
                    _ => "not_found",
                };
            write_json_ok(stream, &serde_json::json!({ "outcome": outcome })).await
        }
        Err(SelectCoreError::InvalidRequest(_)) => {
            write_api_error(stream, "400 Bad Request", "invalid_request", None).await
        }
        Err(SelectCoreError::Internal(_)) => {
            write_api_error(stream, "500 Internal Server Error", "internal_error", None).await
        }
    }
}

async fn handle_core_log_http(stream: &mut TcpStream, ctx: &GatewayContext) -> std::io::Result<()> {
    let log = ctx.rpc_state.streams.core_manager().get_core_log();
    write_json_ok(stream, &core_log_to_json(&log)).await
}

async fn handle_core_power_http(
    stream: &mut TcpStream,
    body: &[u8],
    ctx: &GatewayContext,
) -> std::io::Result<()> {
    #[derive(Deserialize)]
    struct PowerBody {
        event: String,
        at: i64,
    }
    let Ok(parsed) = serde_json::from_slice::<PowerBody>(body) else {
        return write_api_error(stream, "400 Bad Request", "invalid_request", None).await;
    };
    let event = match parsed.event.as_str() {
        "suspend" => sigo_protocol::environment::v1::CorePowerEventKind::Suspend,
        "resume" => sigo_protocol::environment::v1::CorePowerEventKind::Resume,
        _ => return write_api_error(stream, "400 Bad Request", "invalid_request", None).await,
    };
    if parsed.at < 0 {
        return write_api_error(stream, "400 Bad Request", "invalid_request", None).await;
    }
    let resp = ctx
        .rpc_state
        .streams
        .core_manager()
        .report_power(event, parsed.at)
        .await;
    let state = match sigo_protocol::environment::v1::CorePowerState::try_from(resp.state) {
        Ok(sigo_protocol::environment::v1::CorePowerState::Suspended) => "suspended",
        Ok(sigo_protocol::environment::v1::CorePowerState::Probing) => "probing",
        _ => "idle",
    };
    write_json_ok(stream, &serde_json::json!({ "ok": true, "state": state })).await
}

async fn handle_companion_status_http(
    stream: &mut TcpStream,
    ctx: &GatewayContext,
) -> std::io::Result<()> {
    let payload = serde_json::json!({
        "host": ctx.rpc_state.host,
        "pid": ctx.rpc_state.pid,
        "version": ctx.rpc_state.app_version,
        "startedAt": ctx.rpc_state.started_at_ms,
    });
    let encoded = serde_json::to_vec(&payload).unwrap_or_default();
    write_http_response(
        stream,
        "200 OK",
        Some("application/json"),
        API_SECURITY_HEADERS,
        &encoded,
    )
    .await
}

async fn handle_terminals_directory_http(
    stream: &mut TcpStream,
    ctx: &GatewayContext,
) -> std::io::Result<()> {
    let Ok(resp) = ctx.rpc_state.terminal_directory.list_directory(false).await else {
        return write_api_error(stream, "503 Service Unavailable", "core_unavailable", None).await;
    };
    let Some(payload) = directory_response_to_json(&resp) else {
        return write_api_error(stream, "503 Service Unavailable", "core_unavailable", None).await;
    };
    let encoded = serde_json::to_vec(&payload).unwrap_or_default();
    write_http_response(
        stream,
        "200 OK",
        Some("application/json"),
        API_SECURITY_HEADERS,
        &encoded,
    )
    .await
}

async fn serve_page_request(
    stream: &mut TcpStream,
    method: &str,
    pathname: &str,
    ctx: &GatewayContext,
) -> std::io::Result<()> {
    let header_pairs: Vec<(&str, &str)> = ctx
        .page_headers
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();

    let Some(segments) = read_asset_segments(pathname) else {
        return write_http_response(stream, "404 Not Found", None, &header_pairs, &[]).await;
    };

    let Some(ref root) = ctx.assets_root else {
        // Diagnostic fallback when web assets are not installed (ADR-0072).
        if segments.len() == 1 && segments[0] == "appearance-boot.js" {
            let body = if method == "HEAD" {
                &[][..]
            } else {
                DIAGNOSTIC_BOOT_JS.as_bytes()
            };
            return write_http_response(
                stream,
                "200 OK",
                Some("text/javascript; charset=utf-8"),
                &header_pairs,
                body,
            )
            .await;
        }
        if segments
            .last()
            .is_some_and(|seg| seg != "index.html" && has_file_extension(seg))
        {
            return write_http_response(stream, "404 Not Found", None, &header_pairs, &[]).await;
        }
        let body = if method == "HEAD" {
            &[][..]
        } else {
            DIAGNOSTIC_HTML.as_bytes()
        };
        return write_http_response(
            stream,
            "200 OK",
            Some("text/html; charset=utf-8"),
            &header_pairs,
            body,
        )
        .await;
    };

    let shell_path = root.join("index.html");
    let located = if !segments.is_empty() {
        locate_asset_file(root, &segments)
    } else {
        None
    };

    let (target_file, is_shell) = match located {
        Some(file) => {
            let shell = file == shell_path;
            (file, shell)
        }
        None => {
            if segments.last().is_some_and(|seg| has_file_extension(seg)) {
                return write_http_response(stream, "404 Not Found", None, &header_pairs, &[])
                    .await;
            }
            (shell_path, true)
        }
    };

    let Ok(raw_bytes) = fs::read(&target_file) else {
        return write_http_response(
            stream,
            "500 Internal Server Error",
            None,
            &header_pairs,
            &[],
        )
        .await;
    };

    let content_type = content_type_for_path(&target_file);
    let body = if is_shell {
        let html = String::from_utf8_lossy(&raw_bytes);
        let env_id = ctx.rpc_state.environment_id();
        let service_origin = read_environment_snapshot(&ctx.rpc_state.state_dir)
            .ok()
            .flatten()
            .filter(|s| s.unlinked_at.is_none() && !s.service_origin.is_empty())
            .map(|s| s.service_origin);
        mark_local_environment(&html, &env_id, service_origin.as_deref()).into_bytes()
    } else {
        raw_bytes
    };

    let reply_body = if method == "HEAD" { &[][..] } else { &body };
    write_http_response(
        stream,
        "200 OK",
        Some(content_type),
        &header_pairs,
        reply_body,
    )
    .await
}

fn locate_asset_file(canonical_root: &Path, segments: &[String]) -> Option<PathBuf> {
    let mut joined = canonical_root.to_path_buf();
    for seg in segments {
        joined.push(seg);
    }
    let resolved = fs::canonicalize(&joined).ok()?;
    if !resolved.starts_with(canonical_root) {
        return None;
    }
    resolved.is_file().then_some(resolved)
}

async fn handle_local_channel_upgrade(
    mut stream: TcpStream,
    req: ParsedHttpRequest,
    ctx: Arc<GatewayContext>,
    close_rx: &mut watch::Receiver<bool>,
) -> std::io::Result<()> {
    // 1. Validate WebSocket upgrade headers.
    if req.method != "GET" {
        return write_api_error(&mut stream, "400 Bad Request", "invalid_upgrade", None).await;
    }
    let has_upgrade_conn = req.header_values("connection").iter().any(|v| {
        v.split(',')
            .any(|tok| tok.trim().eq_ignore_ascii_case("upgrade"))
    });
    let version_ok = req.header("sec-websocket-version") == Some("13");
    let Some(ws_key) = req.header("sec-websocket-key").filter(|k| !k.is_empty()) else {
        return write_api_error(&mut stream, "400 Bad Request", "invalid_upgrade", None).await;
    };
    if !has_upgrade_conn || !version_ok {
        return write_api_error(&mut stream, "400 Bad Request", "invalid_upgrade", None).await;
    }

    // 2. Host & Origin validation (Upgrade is treated as non-GET to block cross-site WS hijacking).
    if let Some(refusal) = loopback_refusal(
        "UPGRADE",
        true,
        req.header("host"),
        req.header("origin"),
        ctx.port,
        &ctx.page_origins,
    ) {
        return write_api_error(&mut stream, "403 Forbidden", refusal, None).await;
    }

    // 3. Require valid Local owner cookie.
    if ctx.auth.verify_cookie(req.header("cookie")).is_none() {
        return write_api_error(&mut stream, "403 Forbidden", "local_owner_required", None).await;
    }

    // 4. Require `sigo-local-channel-v2` subprotocol.
    let offered_local_proto = req.header_values("sec-websocket-protocol").iter().any(|v| {
        v.split(',')
            .any(|proto| proto.trim() == LOCAL_CHANNEL_PROTOCOL)
    });
    if !offered_local_proto {
        return write_api_error(
            &mut stream,
            "426 Upgrade Required",
            "stream_protocol_mismatch",
            None,
        )
        .await;
    }

    // 5. Complete RFC 6455 handshake.
    let accept = derive_accept_key(ws_key.as_bytes());
    let handshake = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\nSec-WebSocket-Protocol: {LOCAL_CHANNEL_PROTOCOL}\r\n\r\n"
    );
    stream.write_all(handshake.as_bytes()).await?;
    stream.flush().await?;

    let mut ws_config = WebSocketConfig::default();
    ws_config.max_message_size = Some(LOCAL_CHANNEL_FRAME_BYTES);
    ws_config.max_frame_size = Some(LOCAL_CHANNEL_FRAME_BYTES);
    let ws =
        WebSocketStream::from_partially_read(stream, req.leftover, Role::Server, Some(ws_config))
            .await;

    let Ok(carrier) = websocket_carrier(ws, LOCAL_CHANNEL_FRAME_BYTES) else {
        return Ok(());
    };
    let session =
        MuxSession::open_local(carrier, SessionRole::Responder, SessionOptions::default());

    let peer = PeerCredentials::loopback_owner(current_uid());
    let early_inbox = req
        .target
        .split_once('?')
        .is_some_and(|(_, query)| query.split('&').any(|pair| pair == "early=inbox"));
    serve_authenticated_mux_session_with_options(
        session,
        Arc::clone(&ctx.router),
        peer,
        close_rx,
        early_inbox,
    )
    .await;
    Ok(())
}

// ---- WebSocket -> sigo-channel CarrierParts adapter ----

type WsSink = futures_util::stream::SplitSink<WebSocketStream<TcpStream>, WsMessage>;
type WsRecv = futures_util::stream::SplitStream<WebSocketStream<TcpStream>>;

struct WsCarrierSender {
    max_frame_size: usize,
    sink: WsSink,
    closer: CarrierCloser,
}

impl CarrierSender for WsCarrierSender {
    fn max_frame_size(&self) -> usize {
        self.max_frame_size
    }

    fn send<'a>(&'a mut self, frame: Vec<u8>) -> BoxFuture<'a, Result<(), MuxError>> {
        Box::pin(async move {
            if let Some(reason) = self.closer.closed_reason() {
                return Err(MuxError::SessionClosed(reason));
            }
            if frame.is_empty() || frame.len() > self.max_frame_size {
                return Err(MuxError::InvalidCarrierFrame);
            }
            let send_fut = self.sink.send(WsMessage::Binary(frame.into()));
            tokio::select! {
                res = send_fut => res.map_err(|err| {
                    let msg = format!("websocket write failed: {err}");
                    self.closer.close(msg.clone());
                    MuxError::SessionClosed(msg)
                }),
                reason = self.closer.closed() => Err(MuxError::SessionClosed(reason)),
            }
        })
    }
}

struct WsCarrierReceiver {
    max_frame_size: usize,
    stream: WsRecv,
    closer: CarrierCloser,
}

impl CarrierReceiver for WsCarrierReceiver {
    fn recv<'a>(&'a mut self) -> BoxFuture<'a, Result<Vec<u8>, MuxError>> {
        Box::pin(async move {
            loop {
                if let Some(reason) = self.closer.closed_reason() {
                    return Err(MuxError::SessionClosed(reason));
                }
                let next = tokio::select! {
                    item = self.stream.next() => item,
                    reason = self.closer.closed() => return Err(MuxError::SessionClosed(reason)),
                };
                match next {
                    Some(Ok(WsMessage::Binary(bytes))) => {
                        if bytes.is_empty() || bytes.len() > self.max_frame_size {
                            self.closer
                                .close("Invalid loopback WebSocket frame length.");
                            return Err(MuxError::InvalidCarrierFrame);
                        }
                        return Ok(bytes.to_vec());
                    }
                    Some(Ok(WsMessage::Ping(_) | WsMessage::Pong(_))) => continue,
                    Some(Ok(WsMessage::Close(_))) | None => {
                        self.closer.close("Loopback WebSocket closed.");
                        return Err(MuxError::SessionClosed("Loopback WebSocket closed.".into()));
                    }
                    Some(Ok(_)) => {
                        self.closer.close("Unexpected non-binary WebSocket frame.");
                        return Err(MuxError::InvalidCarrierFrame);
                    }
                    Some(Err(err)) => {
                        let msg = format!("websocket read failed: {err}");
                        self.closer.close(msg.clone());
                        return Err(MuxError::SessionClosed(msg));
                    }
                }
            }
        })
    }
}

fn websocket_carrier(
    ws: WebSocketStream<TcpStream>,
    max_frame_size: usize,
) -> Result<CarrierParts, MuxError> {
    let (sink, stream) = ws.split();
    let closer = CarrierCloser::new();
    CarrierParts::new(
        max_frame_size,
        Box::new(WsCarrierSender {
            max_frame_size,
            sink,
            closer: closer.clone(),
        }),
        Box::new(WsCarrierReceiver {
            max_frame_size,
            stream,
            closer: closer.clone(),
        }),
        closer,
    )
}

// ---- Low-level HTTP response writers & crypto helpers ----

async fn write_api_error(
    stream: &mut TcpStream,
    status: &str,
    code: &str,
    extra: Option<(&str, &str)>,
) -> std::io::Result<()> {
    let body = format!(r#"{{"error":"{code}"}}"#);
    let mut headers: Vec<(&str, &str)> = API_SECURITY_HEADERS.to_vec();
    if let Some(pair) = extra {
        headers.push(pair);
    }
    write_http_response(
        stream,
        status,
        Some("application/json"),
        &headers,
        body.as_bytes(),
    )
    .await
}

async fn write_http_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: Option<&str>,
    headers: &[(&str, &str)],
    body: &[u8],
) -> std::io::Result<()> {
    let mut head = format!("HTTP/1.1 {status}\r\n");
    if let Some(ct) = content_type {
        head.push_str(&format!("Content-Type: {ct}\r\n"));
    }
    for (name, value) in headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str(&format!(
        "Content-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    ));
    stream.write_all(head.as_bytes()).await?;
    if !body.is_empty() {
        stream.write_all(body).await?;
    }
    stream.flush().await?;
    let _ = stream.shutdown().await;
    Ok(())
}

fn ensure_private_dir(dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    Ok(())
}

fn write_private_atomic(target: &Path, content: &str) -> std::io::Result<()> {
    if let Some(parent) = target.parent() {
        ensure_private_dir(parent)?;
    }
    let staged = target.with_extension(format!("tmp.{}", Uuid::new_v4().simple()));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);

    let res = (|| -> std::io::Result<()> {
        let mut file = opts.open(&staged)?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(content.as_bytes())?;
        drop(file);
        // The rename keeps readers atomic; these loopback files are republished on startup and do
        // not need an fsync on the daemon start-to-hello path (ADR-0072).
        fs::rename(&staged, target)?;
        Ok(())
    })();
    if res.is_err() {
        let _ = fs::remove_file(&staged);
    }
    res
}

fn random_bytes_16() -> [u8; 16] {
    // Use UUID v4 (getrandom) to avoid triggering aws-lc-rs RNG seeding on startup (ADR-0072).
    Uuid::new_v4().into_bytes()
}

fn random_secret_43() -> SecretString {
    let mut bytes = Zeroizing::new([0u8; 32]);
    bytes[..16].copy_from_slice(&random_bytes_16());
    bytes[16..].copy_from_slice(&random_bytes_16());
    SecretString::new(BASE64_URL.encode(bytes.as_slice()))
}

fn is_base64url(s: &str) -> bool {
    s.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn is_valid_secret(s: &str) -> bool {
    s.len() == 43 && is_base64url(s)
}

fn is_valid_app_version(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 80
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'+' | b'-'))
}

fn is_valid_feature_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.as_bytes()[0].is_ascii_lowercase()
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Pure-Rust RFC 2104 HMAC-SHA256 using `sha2::Sha256` (zero `aws-lc-rs` on daemon startup).
fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    const BLOCK_SIZE: usize = 64;
    let mut key_block = Zeroizing::new([0u8; BLOCK_SIZE]);
    if key.len() > BLOCK_SIZE {
        let hashed = Sha256::digest(key);
        key_block[..32].copy_from_slice(&hashed);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }

    let mut ipad = Zeroizing::new([0x36u8; BLOCK_SIZE]);
    let mut opad = Zeroizing::new([0x5cu8; BLOCK_SIZE]);
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }

    let mut inner = Sha256::new();
    inner.update(ipad.as_slice());
    inner.update(message);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad.as_slice());
    outer.update(inner_hash);
    outer.finalize().into()
}

fn token_mac(secret_bytes: &[u8], payload: &str) -> String {
    let mut msg = Vec::with_capacity(23 + payload.len());
    msg.extend_from_slice(b"sigo-local-owner-token\0");
    msg.extend_from_slice(payload.as_bytes());
    BASE64_URL.encode(hmac_sha256(secret_bytes, &msg))
}

fn session_mac(secret_bytes: &[u8], nonce: &str) -> String {
    let mut msg = Vec::with_capacity(25 + nonce.len());
    msg.extend_from_slice(b"sigo-local-owner-session\0");
    msg.extend_from_slice(nonce.as_bytes());
    BASE64_URL.encode(hmac_sha256(secret_bytes, &msg))
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn current_uid() -> u32 {
    #[cfg(unix)]
    {
        // SAFETY: `geteuid()` is a standard, thread-safe POSIX syscall with no preconditions.
        unsafe { libc::geteuid() }
    }
    #[cfg(not(unix))]
    {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_and_origin_validation_blocks_dns_rebinding_and_cross_site_requests() {
        let mut page_origins = HashSet::new();
        page_origins.insert("http://127.0.0.1:5173".to_owned());

        assert_eq!(
            loopback_refusal(
                "GET",
                false,
                Some("127.0.0.1:8080"),
                None,
                8080,
                &page_origins
            ),
            None
        );
        assert_eq!(
            loopback_refusal(
                "GET",
                false,
                Some("localhost:8080"),
                None,
                8080,
                &page_origins
            ),
            None
        );
        // Wrong port or foreign host rejected even on GET.
        assert_eq!(
            loopback_refusal(
                "GET",
                false,
                Some("evil.example:8080"),
                None,
                8080,
                &page_origins
            ),
            Some("wrong_host")
        );
        assert_eq!(
            loopback_refusal(
                "GET",
                false,
                Some("localhost:9999"),
                None,
                8080,
                &page_origins
            ),
            Some("wrong_host")
        );
        assert_eq!(
            loopback_refusal(
                "GET",
                false,
                Some("127.0.0.1:8081"),
                None,
                8080,
                &page_origins
            ),
            Some("wrong_host")
        );

        // Non-GET requires same-origin or allowed loopback pageOrigin.
        assert_eq!(
            loopback_refusal(
                "POST",
                false,
                Some("127.0.0.1:8080"),
                Some("http://127.0.0.1:8080"),
                8080,
                &page_origins
            ),
            None
        );
        assert_eq!(
            loopback_refusal(
                "POST",
                false,
                Some("127.0.0.1:8080"),
                Some("http://127.0.0.1:5173"),
                8080,
                &page_origins
            ),
            None
        );
        assert_eq!(
            loopback_refusal(
                "POST",
                false,
                Some("127.0.0.1:8080"),
                None,
                8080,
                &page_origins
            ),
            Some("wrong_origin")
        );
        assert_eq!(
            loopback_refusal(
                "POST",
                false,
                Some("127.0.0.1:8080"),
                Some("https://evil.example"),
                8080,
                &page_origins
            ),
            Some("wrong_origin")
        );
        // WebSocket Upgrade is validated as non-GET even though its HTTP method is GET.
        assert_eq!(
            loopback_refusal(
                "GET",
                true,
                Some("127.0.0.1:8080"),
                Some("https://evil.example"),
                8080,
                &page_origins
            ),
            Some("wrong_origin")
        );
        assert_eq!(
            loopback_refusal(
                "GET",
                true,
                Some("127.0.0.1:8080"),
                Some("http://127.0.0.1:8080"),
                8080,
                &page_origins
            ),
            None
        );
    }

    #[test]
    fn parse_page_origins_rejects_non_loopback() {
        assert!(parse_page_origins(&["https://evil.example".to_owned()]).is_err());
        assert!(parse_page_origins(&["http://192.168.1.2:5173".to_owned()]).is_err());
        let ok = parse_page_origins(&[
            "http://127.0.0.1:5173".to_owned(),
            "http://localhost:3000".to_owned(),
        ])
        .unwrap();
        assert_eq!(ok.len(), 2);
    }

    #[test]
    fn single_use_token_redemption_and_persisted_cookie_across_restarts() {
        let dir = PathBuf::from("/tmp").join(format!("sigo-lo-auth-{}", Uuid::new_v4()));
        let secret = load_or_create_local_owner_secret(&dir).unwrap();
        assert_eq!(secret.expose_secret().len(), 43);
        #[cfg(unix)]
        {
            let mode = fs::metadata(dir.join(LOCAL_OWNER_KEY_FILE))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        let auth1 = LocalOwnerAuth::new(dir.clone(), secret.clone()).unwrap();
        auth1.publish("http://127.0.0.1:40001").unwrap();
        let now = 1_750_000_000_000u64;
        let token = auth1.issue_token(now);

        let session = auth1
            .redeem(token.expose_secret(), now + 1000)
            .expect("first redeem");
        // Replay rejected.
        assert!(auth1.redeem(token.expose_secret(), now + 1001).is_none());
        // Expired token rejected.
        let expired = auth1.issue_token(now - LOCAL_TOKEN_TTL_MS - 1000);
        assert!(auth1.redeem(expired.expose_secret(), now).is_none());

        let cookie_header = format!("{}={}", auth1.cookie_name(), session.expose_secret());
        assert_eq!(
            auth1
                .verify_cookie(Some(&cookie_header))
                .unwrap()
                .expose_secret(),
            session.expose_secret()
        );

        // Close first instance: credential file removed, key file persists.
        auth1.close();
        assert!(read_local_owner_info(&dir).is_none());
        assert!(dir.join(LOCAL_OWNER_KEY_FILE).is_file());

        // Restarted daemon loads same key -> old cookie remains valid!
        let reloaded = load_or_create_local_owner_secret(&dir).unwrap();
        assert_eq!(reloaded.expose_secret(), secret.expose_secret());
        let auth2 = LocalOwnerAuth::new(dir.clone(), reloaded).unwrap();
        assert_eq!(
            auth2
                .verify_cookie(Some(&cookie_header))
                .unwrap()
                .expose_secret(),
            session.expose_secret()
        );

        // Rotating key invalidates old cookie.
        fs::remove_file(dir.join(LOCAL_OWNER_KEY_FILE)).unwrap();
        let rotated = load_or_create_local_owner_secret(&dir).unwrap();
        assert_ne!(rotated.expose_secret(), secret.expose_secret());
        let auth3 = LocalOwnerAuth::new(dir.clone(), rotated).unwrap();
        assert!(auth3.verify_cookie(Some(&cookie_header)).is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn asset_segments_reject_traversal_and_empty_interior_segments() {
        assert_eq!(read_asset_segments("/"), Some(vec![]));
        assert_eq!(
            read_asset_segments("/assets/app.js"),
            Some(vec!["assets".to_owned(), "app.js".to_owned()])
        );
        assert_eq!(read_asset_segments("//api/terminals"), None);
        assert_eq!(read_asset_segments("/a//b"), None);
        assert_eq!(read_asset_segments("/../etc/passwd"), None);
        assert_eq!(read_asset_segments("/%2e%2e/secret"), None);
        assert_eq!(read_asset_segments("/a%2fb"), None);
        assert_eq!(read_asset_segments("/a%00b"), None);
        assert_eq!(read_asset_segments("/%ZZ"), None);
    }

    #[test]
    fn mark_local_environment_injects_meta_tags_before_head_close() {
        let html = "<!doctype html><html><head><title>Sigo</title></head><body></body></html>";
        let marked = mark_local_environment(html, "env-123", Some("https://api.sigo.sh"));
        assert!(marked.contains(r#"<meta name="sigo-local-environment" content="env-123">"#));
        assert!(
            marked.contains(r#"<meta name="sigo-local-service" content="https://api.sigo.sh">"#)
        );
        assert!(marked.contains(r#"content="https://api.sigo.sh"></head>"#));
    }

    #[test]
    fn runtime_store_web_assets_uses_sigo_host_runtime_and_ignores_legacy_sigo_dir() {
        let root = PathBuf::from("/tmp").join(format!("sigo-lo-assets-{}", Uuid::new_v4()));
        let state_dir = root.join("isolated-state");
        let legacy_web = root.join(".sigo/runtime/current/web");
        fs::create_dir_all(&legacy_web).unwrap();
        fs::write(legacy_web.join("index.html"), "<html>legacy</html>").unwrap();

        // Only legacy ~/.sigo/runtime exists: must NOT be picked up (ADR-0072 clean-slate).
        let canonical_runtime = root
            .join(crate::paths::DEFAULT_STATE_DIR_NAME)
            .join("runtime");
        assert_eq!(
            resolve_runtime_store_web_assets_in(&state_dir, Some(&canonical_runtime)),
            None
        );

        // Once ~/.sigo-host/runtime/current/web exists, it resolves cleanly.
        let version_web = canonical_runtime.join("versions/1.0.0/web");
        fs::create_dir_all(&version_web).unwrap();
        fs::write(version_web.join("index.html"), "<html>rust</html>").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(
            canonical_runtime.join("versions/1.0.0"),
            canonical_runtime.join("current"),
        )
        .unwrap();
        #[cfg(not(unix))]
        {
            fs::create_dir_all(canonical_runtime.join("current/web")).unwrap();
            fs::write(
                canonical_runtime.join("current/web/index.html"),
                "<html>rust</html>",
            )
            .unwrap();
        }

        let resolved =
            resolve_runtime_store_web_assets_in(&state_dir, Some(&canonical_runtime)).unwrap();
        assert_eq!(resolved, canonical_runtime.join("current/web"));

        // State-local runtime takes precedence over global runtime store.
        let state_web = state_dir.join("runtime/current/web");
        fs::create_dir_all(&state_web).unwrap();
        fs::write(state_web.join("index.html"), "<html>state</html>").unwrap();
        assert_eq!(
            resolve_runtime_store_web_assets_in(&state_dir, Some(&canonical_runtime)),
            Some(state_web)
        );

        let _ = fs::remove_dir_all(&root);
    }
}
