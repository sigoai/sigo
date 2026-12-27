//! Authenticated Live Preview broker, isolated loopback HTTP/1.1 reverse proxy, and Relay
//! `preview:req ` / `preview:res ` tunnel handler for the Host daemon (ADR-0040, ADR-0049,
//! ADR-0072, Decision 0050, SIGO-866).
//!
//! Security & resource guarantees:
//! - Completely dormant until first Live Preview launch or `/preview/` request (zero listener,
//!   zero background timers, zero idle wakeups).
//! - Runs on a dedicated ephemeral loopback origin (`127.0.0.1:<port>`) separate from the main
//!   Host daemon workbench origin so preview HTML/JS can never access `/api/*` cookies or storage.
//! - Strictly validates loopback upstream targets (`127.0.0.1`, `localhost`, `[::1]` only; connects
//!   directly to loopback `SocketAddr` without arbitrary DNS resolution to prevent SSRF/rebinding).
//! - Single-use grant tokens hashed with SHA-256; constant-time session cookie digest comparison;
//!   immediate invalidation when the owning Trusted device is revoked or broker closes.
//! - Strips upstream security-header overrides and enforces `CSP: sandbox`, `Cache-Control: no-store`,
//!   `Referrer-Policy: no-referrer`, and `X-Content-Type-Options: nosniff`.

use sigo_types::id::{AttemptId, CoreId, DeviceId, TerminalId};
use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, SystemClock};
use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use zeroize::Zeroizing;

use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};
use sigo_types::sync::MutexExt;
use tokio::net::TcpListener;
use tokio::sync::Mutex as AsyncMutex;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

use http::{ERROR_CSP, handle_isolated_connection, json_error_outcome, proxy_loopback_http};
use sigo_access::{AccessManager, DeviceSessionWatch};

mod http;
mod rpc;
mod tunnel;
pub use rpc::{LivePreview, PreviewRuntime};
pub use tunnel::{
    PreviewProxyRequest, PreviewProxyResponse, RELAY_PREVIEW_REQUEST, RELAY_PREVIEW_RESPONSE,
};

const DEFAULT_GRANT_TTL_MS: i64 = 60_000;
const DEFAULT_SESSION_TTL_MS: i64 = 15 * 60_000;
const PROXY_PATH_PREFIX: &str = "/preview/app/";

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct PreviewSessionId(String);

impl PreviewSessionId {
    fn parse(value: &str) -> Option<Self> {
        let valid = value.len() == 24
            && value
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
        valid.then(|| Self(value.to_owned()))
    }
}

#[derive(Debug, Clone)]
struct IssuePreviewGrantInput {
    pub target_url: String,
    /// Present for Relay Trusted devices so device revocation immediately invalidates grants/sessions.
    pub device_id: Option<DeviceId>,
}

#[derive(Debug, Clone)]
struct IssuedPreviewGrant {
    pub grant_token: SecretString,
    pub redeem_path: SecretString,
    pub preview_origin: Option<String>,
    pub expires_at: i64,
}

#[derive(Debug, Clone)]
struct ValidatedLoopbackTarget {
    connect_addr: SocketAddr,
    host_header: String,
    initial_path: String,
}

#[derive(Debug, Clone)]
struct PreviewGrantRecord {
    target: ValidatedLoopbackTarget,
    device_id: Option<DeviceId>,
    expires_at: i64,
}

#[derive(Debug, Clone)]
struct PreviewSessionRecord {
    secret_digest: [u8; 32],
    target: ValidatedLoopbackTarget,
    device_id: Option<DeviceId>,
    expires_at: i64,
}

#[derive(Debug, Clone)]
struct RedeemedPreviewSession {
    session_id: PreviewSessionId,
    cookie_secret: SecretString,
    redirect_target: String,
}

// No `Debug`: the headers can carry a preview session cookie.
#[derive(Clone)]
struct PreviewOutcome {
    pub status: u16,
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
}

struct IsolatedListenerHandle {
    origin: String,
    stop: tokio_util::sync::DropGuard,
    tasks: JoinSet<()>,
}

#[derive(PartialEq, Eq, Hash)]
struct PreviewGrantDigest([u8; 32]);

struct BrokerState {
    grants: HashMap<PreviewGrantDigest, PreviewGrantRecord>,
    sessions: HashMap<PreviewSessionId, PreviewSessionRecord>,
    isolated_origin: Option<String>,
    grant_ttl_ms: i64,
    session_ttl_ms: i64,
}

/// Thread-safe, lazily-started Live Preview broker shared by the loopback gateway, Relay control
/// link, and Protobuf `OpenLivePreview` / `WakeLivePreview` RPC handlers.
#[derive(Clone)]
pub struct LivePreviewBroker {
    proxy: PreviewProxy,
    listener: Arc<AsyncMutex<Option<IsolatedListenerHandle>>>,
}

#[derive(Clone)]
struct PreviewProxy {
    state: Arc<Mutex<BrokerState>>,
    access: Option<AccessManager>,
    clock: Arc<dyn Clock>,
}

impl Default for LivePreviewBroker {
    fn default() -> Self {
        Self::new()
    }
}

impl LivePreviewBroker {
    pub fn new() -> Self {
        Self::with_dependencies(None, Arc::new(SystemClock))
    }

    /// Builds a broker whose isolated preview origin and Relay tunnel validate device trust
    /// against the constructor-injected access manager.
    pub fn with_access(access: AccessManager) -> Self {
        Self::with_dependencies(Some(access), Arc::new(SystemClock))
    }

    fn with_dependencies(access: Option<AccessManager>, clock: Arc<dyn Clock>) -> Self {
        Self {
            proxy: PreviewProxy {
                state: Arc::new(Mutex::new(BrokerState {
                    grants: HashMap::new(),
                    sessions: HashMap::new(),
                    isolated_origin: None,
                    grant_ttl_ms: DEFAULT_GRANT_TTL_MS,
                    session_ttl_ms: DEFAULT_SESSION_TTL_MS,
                })),
                access,
                clock,
            },
            listener: Arc::new(AsyncMutex::new(None)),
        }
    }

    /// Returns the isolated preview origin (`http://127.0.0.1:<port>`) if already started.
    #[cfg(test)]
    fn isolated_origin(&self) -> Option<String> {
        self.proxy.state.lock_unpoisoned().isolated_origin.clone()
    }

    /// Lazily binds and starts the dedicated isolated `127.0.0.1:0` preview HTTP server.
    async fn start_isolated_server(&self) -> std::io::Result<String> {
        let mut guard = self.listener.lock().await;
        if let Some(ref existing) = *guard {
            return Ok(existing.origin.clone());
        }

        let tcp = TcpListener::bind(("127.0.0.1", 0)).await?;
        let port = tcp.local_addr()?.port();
        let origin = format!("http://127.0.0.1:{port}");
        let stop = CancellationToken::new();
        let listener_stop = stop.clone();
        let broker = self.proxy.clone();
        let mut tasks = JoinSet::new();
        tasks.spawn(async move {
            let mut connections = JoinSet::new();
            loop {
                tokio::select! {
                    biased;
                    () = listener_stop.cancelled() => break,
                    Some(_) = connections.join_next(), if !connections.is_empty() => {}
                    accepted = tcp.accept() => {
                        let Ok((stream, _)) = accepted else {
                            break;
                        };
                        let broker_conn = broker.clone();
                        connections.spawn(async move {
                            let _ = handle_isolated_connection(stream, port, broker_conn).await;
                        });
                    }
                }
            }
            connections.shutdown().await;
        });

        self.proxy.state.lock_unpoisoned().isolated_origin = Some(origin.clone());
        *guard = Some(IsolatedListenerHandle {
            origin: origin.clone(),
            stop: stop.drop_guard(),
            tasks,
        });
        Ok(origin)
    }

    /// Issues a single-use grant bound to a strictly validated loopback upstream URL.
    fn issue_grant(&self, input: IssuePreviewGrantInput) -> Option<IssuedPreviewGrant> {
        let target = parse_loopback_preview_target(&input.target_url)?;
        let now = self.proxy.clock.now().0;

        let grant_token = random_base64url(32)?;
        let digest_key = PreviewGrantDigest(sha256_bytes(grant_token.expose_secret().as_bytes()));

        let mut st = self.proxy.state.lock_unpoisoned();
        prune_expired(&mut st, now);
        let expires_at = now.saturating_add(st.grant_ttl_ms);
        st.grants.insert(
            digest_key,
            PreviewGrantRecord {
                target,
                device_id: input.device_id,
                expires_at,
            },
        );
        let preview_origin = st.isolated_origin.clone();
        drop(st);

        let redeem_path = SecretString::new(format!(
            "/preview/redeem?grant={}",
            url_encode_component(grant_token.expose_secret())
        ));
        Some(IssuedPreviewGrant {
            grant_token,
            redeem_path,
            preview_origin,
            expires_at,
        })
    }

    /// True while any unexpired grant or session exists.
    #[cfg(test)]
    fn has_active_sessions(&self) -> bool {
        let mut st = self.proxy.state.lock_unpoisoned();
        prune_expired(&mut st, self.proxy.clock.now().0);
        !st.grants.is_empty() || !st.sessions.is_empty()
    }

    /// Cleanly tears down the isolated preview listener (if running) and clears all grants/sessions.
    pub async fn close(&self) {
        {
            let mut st = self.proxy.state.lock_unpoisoned();
            st.grants.clear();
            st.sessions.clear();
            st.isolated_origin = None;
        }
        let handle = self.listener.lock().await.take();
        if let Some(mut h) = handle {
            drop(h.stop);
            while h.tasks.join_next().await.is_some() {}
        }
    }
}

impl PreviewProxy {
    /// Immediately removes all grants and sessions owned by `device_id`.
    fn revoke_device(&self, device_id: &DeviceId) {
        let mut st = self.state.lock_unpoisoned();
        st.grants
            .retain(|_, record| record.device_id.as_ref() != Some(device_id));
        st.sessions
            .retain(|_, record| record.device_id.as_ref() != Some(device_id));
    }

    /// Whether the owner of a grant or session may still use it. `None` is this computer. An
    /// untrusted device loses all its grants and sessions.
    async fn owner_is_trusted(&self, device_id: Option<&DeviceId>) -> bool {
        let (Some(device_id), Some(access)) = (device_id, &self.access) else {
            return true;
        };
        if access.is_trusted_async(device_id).await {
            return true;
        }
        self.revoke_device(device_id);
        false
    }

    /// Extends the caller's session by a full session lifetime and returns its new expiry.
    /// `None` when `caller_device_id` has no such live session.
    async fn renew(
        &self,
        session_id: &PreviewSessionId,
        caller_device_id: Option<&DeviceId>,
    ) -> Option<i64> {
        if !self.owner_is_trusted(caller_device_id).await {
            return None;
        }
        let now = self.clock.now().0;
        let mut st = self.state.lock_unpoisoned();
        prune_expired(&mut st, now);
        let expires_at = now.saturating_add(st.session_ttl_ms);
        let session = st
            .sessions
            .get_mut(session_id)
            .filter(|session| session.device_id.as_ref() == caller_device_id)?;
        session.expires_at = expires_at;
        Some(expires_at)
    }

    /// Ends the caller's session at once. Sessions of other callers stay.
    fn end(&self, session_id: &PreviewSessionId, caller_device_id: Option<&DeviceId>) {
        self.state.lock_unpoisoned().sessions.retain(|id, session| {
            id != session_id || session.device_id.as_ref() != caller_device_id
        });
    }

    /// Core request handler shared by the isolated loopback origin and Relay tunnel.
    async fn process_request(
        &self,
        method: &str,
        raw_target: &str,
        cookie: Option<&str>,
        accept: Option<&str>,
        max_body_bytes: usize,
    ) -> PreviewOutcome {
        if raw_target.contains('\r') || raw_target.contains('\n') || raw_target.contains('\0') {
            return json_error_outcome(400, "invalid_request", &[]);
        }

        let (path_only, query_with_q) = split_path_and_query(raw_target);
        if path_only == "/preview/redeem" {
            if method != "GET" {
                return json_error_outcome(405, "method_not_allowed", &[("Allow", "GET")]);
            }
            return self.process_redeem(query_with_q).await;
        }

        if let Some(rest) = path_only.strip_prefix(PROXY_PATH_PREFIX) {
            let (session_id, upstream_path) = match rest.find('/') {
                Some(idx) => (&rest[..idx], &rest[idx..]),
                None => (rest, "/"),
            };
            let Some(session_id) = PreviewSessionId::parse(session_id) else {
                return json_error_outcome(401, "preview_auth_required", &[]);
            };
            let Some((target, mut watch)) = self.authorize(&session_id, cookie).await else {
                return json_error_outcome(401, "preview_auth_required", &[]);
            };
            if method != "GET" && method != "HEAD" {
                return json_error_outcome(405, "method_not_allowed", &[("Allow", "GET, HEAD")]);
            }
            let upstream_target = format!("{upstream_path}{query_with_q}");
            let proxy =
                proxy_loopback_http(method, &target, &upstream_target, accept, max_body_bytes);
            if let Some(watch) = watch.as_mut() {
                return tokio::select! {
                    biased;
                    () = watch.revoked() => {
                        self.revoke_device(watch.device_id());
                        json_error_outcome(401, "preview_auth_required", &[])
                    }
                    outcome = proxy => outcome,
                };
            }
            return proxy.await;
        }

        json_error_outcome(404, "not_found", &[])
    }

    async fn process_redeem(&self, query_with_q: &str) -> PreviewOutcome {
        let Some(grant_token) = extract_query_param(query_with_q, "grant") else {
            return json_error_outcome(403, "preview_grant_invalid", &[]);
        };
        if grant_token.len() < 16 || grant_token.len() > 512 {
            return json_error_outcome(403, "preview_grant_invalid", &[]);
        }
        let Some(redeemed) = self.redeem(&grant_token).await else {
            return json_error_outcome(403, "preview_grant_invalid", &[]);
        };

        let mut headers = BTreeMap::new();
        headers.insert("Location".to_owned(), redeemed.redirect_target);
        // No `Max-Age`: the broker owns the lifetime, and a renewed session must keep its cookie.
        headers.insert(
            "Set-Cookie".to_owned(),
            format!(
                "sigo_preview_{}={}; HttpOnly; SameSite=Lax; Path=/preview/app/{}/",
                redeemed.session_id.0,
                redeemed.cookie_secret.expose_secret(),
                redeemed.session_id.0,
            ),
        );
        headers.insert("Cache-Control".to_owned(), "no-store".to_owned());
        headers.insert("Referrer-Policy".to_owned(), "no-referrer".to_owned());
        headers.insert("X-Content-Type-Options".to_owned(), "nosniff".to_owned());
        headers.insert("Content-Security-Policy".to_owned(), ERROR_CSP.to_owned());
        PreviewOutcome {
            status: 302,
            headers,
            body: Vec::new(),
        }
    }

    async fn redeem(&self, grant_token: &str) -> Option<RedeemedPreviewSession> {
        let now = self.clock.now().0;
        let digest_key = PreviewGrantDigest(sha256_bytes(grant_token.as_bytes()));
        let record = {
            let mut st = self.state.lock_unpoisoned();
            prune_expired(&mut st, now);
            // Single-use: remove immediately before validating TTL or trust to prevent replay races.
            st.grants.remove(&digest_key)?
        };
        if record.expires_at <= now {
            return None;
        }
        if !self.owner_is_trusted(record.device_id.as_ref()).await {
            return None;
        }

        let session_id = PreviewSessionId(random_hex(12)?);
        let cookie_secret = random_base64url(32)?;
        let secret_digest = sha256_bytes(cookie_secret.expose_secret().as_bytes());

        let mut st = self.state.lock_unpoisoned();
        let session_ttl_ms = st.session_ttl_ms;
        let normalized_initial = if record.target.initial_path.starts_with('/') {
            record.target.initial_path.clone()
        } else {
            format!("/{}", record.target.initial_path)
        };
        st.sessions.insert(
            session_id.clone(),
            PreviewSessionRecord {
                secret_digest,
                target: record.target,
                device_id: record.device_id,
                expires_at: now.saturating_add(session_ttl_ms),
            },
        );
        let redirect_target = format!("/preview/app/{}{normalized_initial}", session_id.0);
        drop(st);
        Some(RedeemedPreviewSession {
            session_id,
            cookie_secret,
            redirect_target,
        })
    }

    async fn authorize(
        &self,
        session_id: &PreviewSessionId,
        cookie_header: Option<&str>,
    ) -> Option<(ValidatedLoopbackTarget, Option<DeviceSessionWatch>)> {
        let now = self.clock.now().0;
        let session = {
            let mut st = self.state.lock_unpoisoned();
            prune_expired(&mut st, now);
            st.sessions.get(session_id).cloned()?
        };
        if session.expires_at <= now {
            self.state.lock_unpoisoned().sessions.remove(session_id);
            return None;
        }
        let watch = match (&session.device_id, &self.access) {
            (Some(device), Some(access)) => {
                let watch = access.watch_device_async(device).await.ok()?;
                if watch.is_revoked() {
                    self.revoke_device(device);
                    return None;
                }
                Some(watch)
            }
            _ => None,
        };

        let cookie_name = format!("sigo_preview_{}", session_id.0);
        let cookie_val = read_cookie(cookie_header?, &cookie_name)?;
        let candidate_digest = sha256_bytes(cookie_val.as_bytes());
        if !constant_time_eq(&candidate_digest, &session.secret_digest) {
            return None;
        }
        Some((session.target, watch))
    }
}

/// Strictly parses and validates a loopback-only preview target URL, preventing SSRF to LAN,
/// cloud metadata, wildcard bind, or DNS-rebound addresses.
fn parse_loopback_preview_target(raw_url: &str) -> Option<ValidatedLoopbackTarget> {
    let parsed = url::Url::parse(raw_url).ok()?;
    if parsed.scheme() != "http" {
        return None;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let port = parsed.port_or_known_default()?;
    if port == 0 {
        return None;
    }
    let (ip, host_header) = match parsed.host()? {
        url::Host::Ipv4(ipv4) if ipv4 == Ipv4Addr::LOCALHOST => {
            (IpAddr::V4(Ipv4Addr::LOCALHOST), format!("127.0.0.1:{port}"))
        }
        url::Host::Ipv6(ipv6) if ipv6 == Ipv6Addr::LOCALHOST => {
            (IpAddr::V6(Ipv6Addr::LOCALHOST), format!("[::1]:{port}"))
        }
        url::Host::Domain(domain) if domain.eq_ignore_ascii_case("localhost") => {
            // Connect strictly to 127.0.0.1 without performing arbitrary DNS resolution.
            (IpAddr::V4(Ipv4Addr::LOCALHOST), format!("localhost:{port}"))
        }
        _ => return None,
    };

    let mut initial_path = parsed.path().to_owned();
    if initial_path.is_empty() {
        initial_path.push('/');
    }
    if let Some(q) = parsed.query() {
        initial_path.push('?');
        initial_path.push_str(q);
    }
    if initial_path.contains('\r') || initial_path.contains('\n') || initial_path.contains('\0') {
        return None;
    }

    Some(ValidatedLoopbackTarget {
        connect_addr: SocketAddr::new(ip, port),
        host_header,
        initial_path,
    })
}

// ---- Isolated Loopback HTTP/1.1 Server ----

fn prune_expired(st: &mut BrokerState, now: i64) {
    st.grants.retain(|_, record| record.expires_at > now);
    st.sessions.retain(|_, record| record.expires_at > now);
}

fn split_path_and_query(raw: &str) -> (&str, &str) {
    match raw.find('?') {
        Some(idx) => (&raw[..idx], &raw[idx..]),
        None => (raw, ""),
    }
}

fn extract_query_param(query_with_q: &str, wanted: &str) -> Option<String> {
    let query = query_with_q.strip_prefix('?')?;
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        if k == wanted {
            return percent_decode_query(v);
        }
    }
    None
}

fn percent_decode_query(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut rest = bytes;
    while let Some((&byte, tail)) = rest.split_first() {
        rest = tail;
        match byte {
            b'%' => {
                let &[hi, lo, ref after @ ..] = tail else {
                    return None;
                };
                out.push((hex_nibble(hi)? << 4) | hex_nibble(lo)?);
                rest = after;
            }
            b'+' => out.push(b' '),
            b => out.push(b),
        }
    }
    String::from_utf8(out).ok()
}

fn url_encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            let _ = write!(&mut out, "%{b:02X}");
        }
    }
    out
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn read_cookie<'a>(header: &'a str, name: &str) -> Option<&'a str> {
    for part in header.split(';') {
        let Some((k, v)) = part.split_once('=') else {
            continue;
        };
        if k.trim() == name {
            return Some(v.trim());
        }
    }
    None
}

fn sha256_bytes(input: &[u8]) -> [u8; 32] {
    let digest = Sha256::digest(input);
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

fn random_base64url(len: usize) -> Option<SecretString> {
    let mut buf = Zeroizing::new(vec![0u8; len]);
    SystemRandom::new().fill(buf.as_mut_slice()).ok()?;
    Some(SecretString::new(URL_SAFE_NO_PAD.encode(buf.as_slice())))
}

fn random_hex(len: usize) -> Option<String> {
    let mut buf = vec![0u8; len];
    SystemRandom::new().fill(&mut buf).ok()?;
    let mut out = String::with_capacity(len * 2);
    for b in buf {
        let _ = write!(&mut out, "{b:02x}");
    }
    Some(out)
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

#[cfg(test)]
mod tests;

pub struct PreviewResult {
    pub ok: bool,
    pub reason: Option<String>,
    pub note: Option<String>,
    pub attempt_id: Option<AttemptId>,
    pub title: Option<String>,
    pub target_url: Option<String>,
    pub terminal_core_id: Option<CoreId>,
    pub terminal_address: Option<TerminalId>,
}
