//! Authenticated Live Preview broker, isolated loopback HTTP/1.1 reverse proxy, and Relay
//! `preview:req ` / `preview:res ` tunnel handler for `sigo-daemon` (ADR-0040, ADR-0049,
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

use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, SystemClock};
use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use zeroize::Zeroizing;

use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64_STANDARD, URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_protocol::bots::v1::{
    EndLivePreviewRequest, EndLivePreviewResponse, LivePreviewService, OpenLivePreviewRequest,
    OpenLivePreviewResponse, RenewLivePreviewRequest, RenewLivePreviewResponse,
    WakeLivePreviewRequest, WakeLivePreviewResponse,
};
use sigo_rpc::Trailer;
use sigo_types::sync::MutexExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex as AsyncMutex, watch};
use tokio_util::task::TaskTracker;

use crate::rpc_auth::{DaemonAuthorizer, WorkbenchCtx};
use crate::runtime_supervisor::RuntimeSupervisor;
use sigo_access::{AccessManager, DeviceTrust, SessionCaller};

/// Relay control-frame prefix for incoming Remote Live Preview requests (matches `@sigo/cloud-environments/contract`).
pub(crate) const RELAY_PREVIEW_REQUEST: &str = "preview:req ";

/// Relay control-frame prefix for outgoing Remote Live Preview responses (matches `@sigo/cloud-environments/contract`).
pub(crate) const RELAY_PREVIEW_RESPONSE: &str = "preview:res ";

/// Security CSP applied to all proxied preview documents so preview code cannot escape into Sigo's origin.
pub(crate) const LIVE_PREVIEW_CSP: &str =
    "sandbox allow-scripts allow-forms allow-popups allow-downloads; frame-ancestors 'none'";

const ERROR_CSP: &str = "default-src 'none'; frame-ancestors 'none'";
const DEFAULT_GRANT_TTL_MS: i64 = 60_000;
const DEFAULT_SESSION_TTL_MS: i64 = 15 * 60_000;
const PROXY_TIMEOUT: Duration = Duration::from_secs(15);
const HTTP_READ_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_HTTP_HEADER_BYTES: usize = 16 * 1024;
const MAX_UPSTREAM_HEADER_BYTES: usize = 64 * 1024;
const MAX_TUNNELED_PREVIEW_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_DIRECT_PREVIEW_BODY_BYTES: usize = 32 * 1024 * 1024;
const PROXY_PATH_PREFIX: &str = "/preview/app/";

const STRIPPED_UPSTREAM_HEADERS: &[&str] = &[
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "set-cookie",
    "content-length",
    "content-encoding",
    // Never let upstream preview servers overwrite Sigo's security headers.
    "cache-control",
    "referrer-policy",
    "x-content-type-options",
    "content-security-policy",
    "content-security-policy-report-only",
    "x-frame-options",
    "x-sigo-live-preview",
    "access-control-allow-origin",
    "access-control-allow-credentials",
    "access-control-allow-headers",
    "access-control-allow-methods",
];

/// Wire payload arriving after `RELAY_PREVIEW_REQUEST` on the Relay control WebSocket.
// No `Debug`: the path and cookie carry preview grants and session secrets.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreviewProxyRequest {
    pub request_id: String,
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub cookie: Option<SecretString>,
    #[serde(default)]
    pub accept: Option<String>,
}

/// Wire payload emitted after `RELAY_PREVIEW_RESPONSE` on the Relay control WebSocket.
// No `Debug`: the headers can carry a preview session cookie.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreviewProxyResponse {
    pub request_id: String,
    pub status: u16,
    pub headers: BTreeMap<String, String>,
    pub body_base64: String,
}

#[derive(Debug, Clone)]
pub(crate) struct IssuePreviewGrantInput {
    pub target_url: String,
    /// Present for Relay Trusted devices so device revocation immediately invalidates grants/sessions.
    pub device_id: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct IssuedPreviewGrant {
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
    device_id: Option<String>,
    expires_at: i64,
}

#[derive(Debug, Clone)]
struct PreviewSessionRecord {
    secret_digest: [u8; 32],
    target: ValidatedLoopbackTarget,
    device_id: Option<String>,
    expires_at: i64,
}

#[derive(Debug, Clone)]
struct RedeemedPreviewSession {
    session_id: String,
    cookie_secret: SecretString,
    redirect_target: String,
}

// No `Debug`: the headers can carry a preview session cookie.
#[derive(Clone)]
pub(crate) struct PreviewOutcome {
    pub status: u16,
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
}

struct IsolatedListenerHandle {
    origin: String,
    close_tx: watch::Sender<bool>,
    task: tokio::task::JoinHandle<()>,
    _tasks: TaskTracker,
}

struct BrokerState {
    grants: HashMap<String, PreviewGrantRecord>,
    sessions: HashMap<String, PreviewSessionRecord>,
    isolated_origin: Option<String>,
    grant_ttl_ms: i64,
    session_ttl_ms: i64,
}

/// Thread-safe, lazily-started Live Preview broker shared by the loopback gateway, Relay control
/// link, and Protobuf `OpenLivePreview` / `WakeLivePreview` RPC handlers.
#[derive(Clone)]
pub(crate) struct LivePreviewBroker {
    state: Arc<Mutex<BrokerState>>,
    listener: Arc<AsyncMutex<Option<IsolatedListenerHandle>>>,
    access: Option<AccessManager>,
    clock: Arc<dyn Clock>,
}

impl Default for LivePreviewBroker {
    fn default() -> Self {
        Self::new()
    }
}

impl LivePreviewBroker {
    pub(crate) fn new() -> Self {
        Self::with_dependencies(None, Arc::new(SystemClock))
    }

    /// Builds a broker whose isolated preview origin and Relay tunnel validate device trust
    /// against the constructor-injected access manager.
    pub(crate) fn with_access(access: AccessManager) -> Self {
        Self::with_dependencies(Some(access), Arc::new(SystemClock))
    }

    fn with_dependencies(access: Option<AccessManager>, clock: Arc<dyn Clock>) -> Self {
        Self {
            state: Arc::new(Mutex::new(BrokerState {
                grants: HashMap::new(),
                sessions: HashMap::new(),
                isolated_origin: None,
                grant_ttl_ms: DEFAULT_GRANT_TTL_MS,
                session_ttl_ms: DEFAULT_SESSION_TTL_MS,
            })),
            listener: Arc::new(AsyncMutex::new(None)),
            access,
            clock,
        }
    }

    /// Returns the isolated preview origin (`http://127.0.0.1:<port>`) if already started.
    #[cfg(test)]
    pub(crate) fn isolated_origin(&self) -> Option<String> {
        self.state.lock_unpoisoned().isolated_origin.clone()
    }

    /// Lazily binds and starts the dedicated isolated `127.0.0.1:0` preview HTTP server.
    pub(crate) async fn start_isolated_server(&self) -> std::io::Result<String> {
        let mut guard = self.listener.lock().await;
        if let Some(ref existing) = *guard {
            return Ok(existing.origin.clone());
        }

        let tcp = TcpListener::bind(("127.0.0.1", 0)).await?;
        let port = tcp.local_addr()?.port();
        let origin = format!("http://127.0.0.1:{port}");
        let (close_tx, mut close_rx) = watch::channel(false);

        let broker = self.clone();
        let tasks = TaskTracker::new();
        let loop_tasks = tasks.clone();
        let task = tasks.spawn(async move {
            loop {
                tokio::select! {
                    accepted = tcp.accept() => {
                        let Ok((stream, _)) = accepted else {
                            break;
                        };
                        let broker_conn = broker.clone();
                        loop_tasks.spawn(async move {
                            let _ = handle_isolated_connection(stream, port, broker_conn).await;
                        });
                    }
                    _ = close_rx.wait_for(|&v| v) => break,
                }
            }
        });

        self.state.lock_unpoisoned().isolated_origin = Some(origin.clone());
        *guard = Some(IsolatedListenerHandle {
            origin: origin.clone(),
            close_tx,
            task,
            _tasks: tasks,
        });
        Ok(origin)
    }

    /// Issues a single-use grant bound to a strictly validated loopback upstream URL.
    pub(crate) fn issue_grant(&self, input: IssuePreviewGrantInput) -> Option<IssuedPreviewGrant> {
        let target = parse_loopback_preview_target(&input.target_url)?;
        let now = self.clock.now().0;

        let grant_token = random_base64url(32)?;
        let digest_key = sha256_hex(grant_token.expose_secret().as_bytes());

        let mut st = self.state.lock_unpoisoned();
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
    pub(crate) fn has_active_sessions(&self) -> bool {
        let mut st = self.state.lock_unpoisoned();
        prune_expired(&mut st, self.clock.now().0);
        !st.grants.is_empty() || !st.sessions.is_empty()
    }

    /// Immediately removes all grants and sessions owned by `device_id`.
    pub(crate) fn revoke_device(&self, device_id: &str) {
        let mut st = self.state.lock_unpoisoned();
        st.grants
            .retain(|_, record| record.device_id.as_deref() != Some(device_id));
        st.sessions
            .retain(|_, record| record.device_id.as_deref() != Some(device_id));
    }

    /// Whether the owner of a grant or session may still use it. `None` is this computer. An
    /// untrusted device loses all its grants and sessions.
    fn owner_is_trusted(&self, device_id: Option<&str>) -> bool {
        let (Some(device_id), Some(access)) = (device_id, &self.access) else {
            return true;
        };
        let trusted = sigo_types::id::DeviceId::try_from(device_id.to_owned())
            .is_ok_and(|id| access.check_device_trust(&id) == DeviceTrust::Trusted);
        if !trusted {
            self.revoke_device(device_id);
        }
        trusted
    }

    /// Extends the caller's session by a full session lifetime and returns its new expiry.
    /// `None` when `caller_device_id` has no such live session.
    pub(crate) fn renew(&self, session_id: &str, caller_device_id: Option<&str>) -> Option<i64> {
        if !self.owner_is_trusted(caller_device_id) {
            return None;
        }
        let now = self.clock.now().0;
        let mut st = self.state.lock_unpoisoned();
        prune_expired(&mut st, now);
        let expires_at = now.saturating_add(st.session_ttl_ms);
        let session = st
            .sessions
            .get_mut(session_id)
            .filter(|session| session.device_id.as_deref() == caller_device_id)?;
        session.expires_at = expires_at;
        Some(expires_at)
    }

    /// Ends the caller's session at once. Sessions of other callers stay.
    pub(crate) fn end(&self, session_id: &str, caller_device_id: Option<&str>) {
        self.state.lock_unpoisoned().sessions.retain(|id, session| {
            id != session_id || session.device_id.as_deref() != caller_device_id
        });
    }

    /// Handles a remote Live Preview request tunneled over the authenticated Relay control socket.
    pub(crate) async fn handle_tunneled_request(
        &self,
        request: PreviewProxyRequest,
    ) -> PreviewProxyResponse {
        if request.request_id.is_empty()
            || request.request_id.len() > 128
            || request.path.is_empty()
            || request.path.len() > 2048
            || !matches!(request.method.as_str(), "GET" | "HEAD")
        {
            let outcome = json_error_outcome(400, "invalid_request", &[]);
            return PreviewProxyResponse {
                request_id: request.request_id,
                status: outcome.status,
                headers: outcome.headers,
                body_base64: BASE64_STANDARD.encode(&outcome.body),
            };
        }

        let outcome = self
            .process_request(
                &request.method,
                &request.path,
                request.cookie.as_ref().map(SecretString::expose_secret),
                request.accept.as_deref(),
                MAX_TUNNELED_PREVIEW_BODY_BYTES,
            )
            .await;

        PreviewProxyResponse {
            request_id: request.request_id,
            status: outcome.status,
            headers: outcome.headers,
            body_base64: BASE64_STANDARD.encode(&outcome.body),
        }
    }

    /// Core request handler shared by the isolated loopback origin and Relay tunnel.
    pub(crate) async fn process_request(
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
            return self.process_redeem(query_with_q);
        }

        if let Some(rest) = path_only.strip_prefix(PROXY_PATH_PREFIX) {
            let (session_id, upstream_path) = match rest.find('/') {
                Some(idx) => (&rest[..idx], &rest[idx..]),
                None => (rest, "/"),
            };
            let Some(target) = self.authorize(session_id, cookie) else {
                return json_error_outcome(401, "preview_auth_required", &[]);
            };
            if method != "GET" && method != "HEAD" {
                return json_error_outcome(405, "method_not_allowed", &[("Allow", "GET, HEAD")]);
            }
            let upstream_target = format!("{upstream_path}{query_with_q}");
            return proxy_loopback_http(method, &target, &upstream_target, accept, max_body_bytes)
                .await;
        }

        json_error_outcome(404, "not_found", &[])
    }

    fn process_redeem(&self, query_with_q: &str) -> PreviewOutcome {
        let Some(grant_token) = extract_query_param(query_with_q, "grant") else {
            return json_error_outcome(403, "preview_grant_invalid", &[]);
        };
        if grant_token.len() < 16 || grant_token.len() > 512 {
            return json_error_outcome(403, "preview_grant_invalid", &[]);
        }
        let Some(redeemed) = self.redeem(&grant_token) else {
            return json_error_outcome(403, "preview_grant_invalid", &[]);
        };

        let mut headers = BTreeMap::new();
        headers.insert("Location".to_owned(), redeemed.redirect_target);
        // No `Max-Age`: the broker owns the lifetime, and a renewed session must keep its cookie.
        headers.insert(
            "Set-Cookie".to_owned(),
            format!(
                "sigo_preview_{}={}; HttpOnly; SameSite=Lax; Path=/preview/app/{}/",
                redeemed.session_id,
                redeemed.cookie_secret.expose_secret(),
                redeemed.session_id,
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

    fn redeem(&self, grant_token: &str) -> Option<RedeemedPreviewSession> {
        let now = self.clock.now().0;
        let digest_key = sha256_hex(grant_token.as_bytes());
        let record = {
            let mut st = self.state.lock_unpoisoned();
            prune_expired(&mut st, now);
            // Single-use: remove immediately before validating TTL or trust to prevent replay races.
            st.grants.remove(&digest_key)?
        };
        if record.expires_at <= now {
            return None;
        }
        if !self.owner_is_trusted(record.device_id.as_deref()) {
            return None;
        }

        let session_id = random_hex(12)?;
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
        let redirect_target = format!("/preview/app/{session_id}{normalized_initial}");
        drop(st);
        Some(RedeemedPreviewSession {
            session_id,
            cookie_secret,
            redirect_target,
        })
    }

    fn authorize(
        &self,
        session_id: &str,
        cookie_header: Option<&str>,
    ) -> Option<ValidatedLoopbackTarget> {
        if !is_valid_session_id(session_id) {
            return None;
        }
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
        if !self.owner_is_trusted(session.device_id.as_deref()) {
            return None;
        }

        let cookie_name = format!("sigo_preview_{session_id}");
        let cookie_val = read_cookie(cookie_header?, &cookie_name)?;
        let candidate_digest = sha256_bytes(cookie_val.as_bytes());
        if !constant_time_eq(&candidate_digest, &session.secret_digest) {
            return None;
        }
        Some(session.target)
    }

    /// Cleanly tears down the isolated preview listener (if running) and clears all grants/sessions.
    pub(crate) async fn close(&self) {
        {
            let mut st = self.state.lock_unpoisoned();
            st.grants.clear();
            st.sessions.clear();
            st.isolated_origin = None;
        }
        let handle = self.listener.lock().await.take();
        if let Some(h) = handle {
            let _ = h.close_tx.send(true);
            let _ = tokio::time::timeout(Duration::from_secs(2), h.task).await;
        }
    }
}

/// Generated `sigo.bots.v1.LivePreviewService` implementation mounted directly on
/// `sigo-daemon`'s global `DaemonRouter` under `AUTH_POLICY_WORKBENCH` (ADR-0081).
/// Constructor-injected dependencies of the `LivePreviewService` implementation.
#[derive(Clone)]
pub(crate) struct LivePreviewDeps {
    pub runtime: RuntimeSupervisor,
}

pub(crate) struct LivePreview {
    state: Arc<LivePreviewDeps>,
}

impl LivePreview {
    pub(crate) fn new(state: Arc<LivePreviewDeps>) -> Self {
        Self { state }
    }
}

impl LivePreviewService<DaemonAuthorizer> for LivePreview {
    async fn open_live_preview(
        &self,
        caller: WorkbenchCtx,
        request: OpenLivePreviewRequest,
    ) -> Result<OpenLivePreviewResponse, Trailer> {
        execute_open_or_wake_preview(
            &self.state,
            &caller,
            request.bot_id,
            request.proof_id,
            request.wake,
        )
        .await
    }

    async fn wake_live_preview(
        &self,
        caller: WorkbenchCtx,
        request: WakeLivePreviewRequest,
    ) -> Result<WakeLivePreviewResponse, Trailer> {
        let open = execute_open_or_wake_preview(
            &self.state,
            &caller,
            request.bot_id,
            request.proof_id,
            true,
        )
        .await?;
        Ok(WakeLivePreviewResponse {
            ok: open.ok,
            reason: open.reason,
            note: open.note,
            proof_id: open.proof_id,
            title: open.title,
            state: open.state,
            grant_token: open.grant_token,
            redeem_path: open.redeem_path,
            preview_origin: open.preview_origin,
            expires_at: open.expires_at,
        })
    }

    fn renew_live_preview(
        &self,
        caller: WorkbenchCtx,
        request: RenewLivePreviewRequest,
    ) -> impl Future<Output = Result<RenewLivePreviewResponse, Trailer>> + Send {
        let expires_at = self
            .state
            .runtime
            .live_preview()
            .renew(&request.session_id, caller_device_id(&caller).as_deref());
        std::future::ready(Ok(RenewLivePreviewResponse {
            renewed: expires_at.is_some(),
            expires_at: expires_at.unwrap_or_default(),
        }))
    }

    fn end_live_preview(
        &self,
        caller: WorkbenchCtx,
        request: EndLivePreviewRequest,
    ) -> impl Future<Output = Result<EndLivePreviewResponse, Trailer>> + Send {
        self.state
            .runtime
            .live_preview()
            .end(&request.session_id, caller_device_id(&caller).as_deref());
        std::future::ready(Ok(EndLivePreviewResponse {}))
    }
}

/// The Trusted device behind `caller`, or `None` for a caller on this computer.
fn caller_device_id(caller: &WorkbenchCtx) -> Option<String> {
    match caller.caller() {
        SessionCaller::Local(_) => None,
        SessionCaller::Relay(ctx) => Some(ctx.device_id.to_string()),
    }
}

async fn execute_open_or_wake_preview(
    state: &LivePreviewDeps,
    caller: &WorkbenchCtx,
    bot_id: String,
    proof_id: String,
    wake: bool,
) -> Result<OpenLivePreviewResponse, Trailer> {
    let prep = state
        .runtime
        .prepare_live_preview(&bot_id, &proof_id, wake)
        .await?;

    if !prep.ok {
        return Ok(OpenLivePreviewResponse {
            ok: false,
            reason: prep.reason.unwrap_or_else(|| "not_found".to_owned()),
            note: prep.note.unwrap_or_default(),
            proof_id: String::new(),
            title: String::new(),
            state: String::new(),
            grant_token: String::new(),
            redeem_path: String::new(),
            preview_origin: String::new(),
            expires_at: 0,
            terminal_core_id: String::new(),
            terminal_address: String::new(),
        });
    }

    let target_url = prep.target_url.unwrap_or_default();
    let title = prep.title.unwrap_or_else(|| "Live preview".to_owned());
    let resolved_proof_id = prep.proof_id.unwrap_or(proof_id);
    let _ = prep.bot_id.unwrap_or(bot_id);

    // Only start the dedicated isolated loopback listener for Local callers (Remote Trusted devices
    // load via Relay's `/v1/environments/:id/preview/*` tunnel and never touch loopback).
    let device_id = caller_device_id(caller);
    if device_id.is_none() {
        let _ = state.runtime.live_preview().start_isolated_server().await;
    }

    let Some(grant) = state
        .runtime
        .live_preview()
        .issue_grant(IssuePreviewGrantInput {
            target_url,
            device_id,
        })
    else {
        return Ok(OpenLivePreviewResponse {
            ok: false,
            reason: "invalid_target".to_owned(),
            note: "Preview target must be a local environment service.".to_owned(),
            proof_id: String::new(),
            title: String::new(),
            state: String::new(),
            grant_token: String::new(),
            redeem_path: String::new(),
            preview_origin: String::new(),
            expires_at: 0,
            terminal_core_id: String::new(),
            terminal_address: String::new(),
        });
    };

    Ok(OpenLivePreviewResponse {
        ok: true,
        reason: String::new(),
        note: String::new(),
        proof_id: resolved_proof_id,
        title,
        state: "ready".to_owned(),
        grant_token: grant.grant_token.expose_secret().to_owned(),
        redeem_path: grant.redeem_path.expose_secret().to_owned(),
        preview_origin: grant.preview_origin.unwrap_or_default(),
        expires_at: grant.expires_at,
        terminal_core_id: prep.terminal_core_id.unwrap_or_default(),
        terminal_address: prep.terminal_address.unwrap_or_default(),
    })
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

async fn handle_isolated_connection(
    mut stream: TcpStream,
    port: u16,
    broker: LivePreviewBroker,
) -> std::io::Result<()> {
    let Some(req) = read_http_head(&mut stream).await? else {
        return Ok(());
    };
    let expected_ip = format!("127.0.0.1:{port}");
    let expected_lh = format!("localhost:{port}");
    let host_ok = req
        .header("host")
        .is_some_and(|h| h == expected_ip || h == expected_lh);
    if !host_ok {
        let outcome = json_error_outcome(403, "wrong_host", &[]);
        return write_outcome(&mut stream, &outcome).await;
    }

    let outcome = broker
        .process_request(
            &req.method,
            &req.target,
            req.header("cookie"),
            req.header("accept"),
            MAX_DIRECT_PREVIEW_BODY_BYTES,
        )
        .await;
    write_outcome(&mut stream, &outcome).await
}

struct ParsedHttpHead {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
}

impl ParsedHttpHead {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

async fn read_http_head(stream: &mut TcpStream) -> std::io::Result<Option<ParsedHttpHead>> {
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
        let n = tokio::time::timeout(HTTP_READ_TIMEOUT, stream.read(&mut tmp))
            .await
            .map_err(|_| {
                std::io::Error::new(std::io::ErrorKind::TimedOut, "HTTP read timeout")
            })??;
        if n == 0 {
            if buf.is_empty() {
                return Ok(None);
            }
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "Truncated HTTP request",
            ));
        }
        // `read` never reports more bytes than the buffer holds.
        buf.extend_from_slice(tmp.get(..n).unwrap_or_default());
    };

    let head_str = std::str::from_utf8(buf.get(..header_end).unwrap_or_default())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidData, "Non-UTF8 headers"))?;
    let mut lines = head_str.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidData, "Missing method"))?
        .to_owned();
    let target = parts
        .next()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidData, "Missing target"))?
        .to_owned();
    let mut headers = Vec::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.push((k.trim().to_owned(), v.trim().to_owned()));
        }
    }
    Ok(Some(ParsedHttpHead {
        method,
        target,
        headers,
    }))
}

// ---- Pure `tokio::net::TcpStream` HTTP/1.1 Loopback Reverse Proxy ----

async fn proxy_loopback_http(
    method: &str,
    target: &ValidatedLoopbackTarget,
    upstream_target: &str,
    accept: Option<&str>,
    max_body_bytes: usize,
) -> PreviewOutcome {
    let result = tokio::time::timeout(
        PROXY_TIMEOUT,
        proxy_loopback_http_inner(method, target, upstream_target, accept, max_body_bytes),
    )
    .await;

    match result {
        Ok(Ok(outcome)) => outcome,
        Ok(Err(ProxyError::PayloadTooLarge)) => {
            json_error_outcome(502, "preview_payload_too_large", &[])
        }
        Ok(Err(ProxyError::Unreachable)) | Err(_) => {
            json_error_outcome(502, "preview_upstream_unreachable", &[])
        }
    }
}

enum ProxyError {
    Unreachable,
    PayloadTooLarge,
}

async fn proxy_loopback_http_inner(
    method: &str,
    target: &ValidatedLoopbackTarget,
    upstream_target: &str,
    accept: Option<&str>,
    max_body_bytes: usize,
) -> Result<PreviewOutcome, ProxyError> {
    let mut stream = TcpStream::connect(target.connect_addr)
        .await
        .map_err(|_| ProxyError::Unreachable)?;

    let mut req_buf = format!(
        "{method} {upstream_target} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n",
        target.host_header
    );
    if let Some(acc) = accept {
        let sanitized: String = acc.chars().filter(|&c| c != '\r' && c != '\n').collect();
        if !sanitized.is_empty() && sanitized.len() <= 1024 {
            req_buf.push_str("Accept: ");
            req_buf.push_str(&sanitized);
            req_buf.push_str("\r\n");
        }
    }
    req_buf.push_str("\r\n");

    stream
        .write_all(req_buf.as_bytes())
        .await
        .map_err(|_| ProxyError::Unreachable)?;

    // Read response header block.
    let mut raw = Vec::with_capacity(4096);
    let mut tmp = vec![0u8; 4096];
    let header_end = loop {
        if let Some(pos) = find_header_end(&raw) {
            break pos;
        }
        if raw.len() >= MAX_UPSTREAM_HEADER_BYTES {
            return Err(ProxyError::Unreachable);
        }
        let n = stream
            .read(&mut tmp)
            .await
            .map_err(|_| ProxyError::Unreachable)?;
        if n == 0 {
            return Err(ProxyError::Unreachable);
        }
        raw.extend_from_slice(tmp.get(..n).unwrap_or_default());
    };

    let head = raw.get(..header_end).ok_or(ProxyError::Unreachable)?;
    let head_str = std::str::from_utf8(head).map_err(|_| ProxyError::Unreachable)?;
    let mut lines = head_str.split("\r\n");
    let status_line = lines.next().ok_or(ProxyError::Unreachable)?;
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .filter(|&c| (100..=599).contains(&c))
        .ok_or(ProxyError::Unreachable)?;

    let mut headers = BTreeMap::new();
    let mut is_chunked = false;
    let mut content_length: Option<usize> = None;

    for line in lines {
        let Some((name, val)) = line.split_once(':') else {
            continue;
        };
        let key = name.trim();
        let value = val.trim();
        let lower = key.to_ascii_lowercase();
        if lower == "transfer-encoding" && value.to_ascii_lowercase().contains("chunked") {
            is_chunked = true;
        }
        if lower == "content-length"
            && let Ok(parsed_len) = value.parse::<usize>()
        {
            content_length = Some(parsed_len);
        }
        if is_stripped_upstream_header(&lower) {
            continue;
        }
        headers.insert(key.to_owned(), value.to_owned());
    }

    // Always enforce security headers AFTER copying upstream headers so upstream can never overwrite them.
    headers.insert("Cache-Control".to_owned(), "no-store".to_owned());
    headers.insert("Referrer-Policy".to_owned(), "no-referrer".to_owned());
    headers.insert("X-Content-Type-Options".to_owned(), "nosniff".to_owned());
    headers.insert(
        "Content-Security-Policy".to_owned(),
        LIVE_PREVIEW_CSP.to_owned(),
    );
    headers.insert("X-Sigo-Live-Preview".to_owned(), "authenticated".to_owned());

    if method == "HEAD" || matches!(status, 100..=199 | 204 | 304) {
        return Ok(PreviewOutcome {
            status,
            headers,
            body: Vec::new(),
        });
    }

    let leftover = raw.get(header_end + 4..).unwrap_or_default();
    let body = if is_chunked {
        read_chunked_body(&mut stream, leftover, max_body_bytes).await?
    } else if let Some(expected) = content_length {
        if expected > max_body_bytes {
            return Err(ProxyError::PayloadTooLarge);
        }
        read_exact_body(&mut stream, leftover, expected).await?
    } else {
        read_eof_body(&mut stream, leftover, max_body_bytes).await?
    };

    Ok(PreviewOutcome {
        status,
        headers,
        body,
    })
}

async fn read_exact_body(
    stream: &mut TcpStream,
    leftover: &[u8],
    expected: usize,
) -> Result<Vec<u8>, ProxyError> {
    let mut body = Vec::with_capacity(expected);
    let take = expected.min(leftover.len());
    body.extend_from_slice(leftover.get(..take).unwrap_or_default());
    let mut tmp = vec![0u8; 8192];
    while body.len() < expected {
        let to_read = (expected - body.len()).min(tmp.len());
        let n = stream
            .read(tmp.get_mut(..to_read).unwrap_or_default())
            .await
            .map_err(|_| ProxyError::Unreachable)?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(tmp.get(..n).unwrap_or_default());
    }
    Ok(body)
}

async fn read_eof_body(
    stream: &mut TcpStream,
    leftover: &[u8],
    max_body_bytes: usize,
) -> Result<Vec<u8>, ProxyError> {
    if leftover.len() > max_body_bytes {
        return Err(ProxyError::PayloadTooLarge);
    }
    let mut body = leftover.to_vec();
    let mut tmp = vec![0u8; 8192];
    loop {
        let n = stream
            .read(&mut tmp)
            .await
            .map_err(|_| ProxyError::Unreachable)?;
        if n == 0 {
            break;
        }
        if body.len().saturating_add(n) > max_body_bytes {
            return Err(ProxyError::PayloadTooLarge);
        }
        body.extend_from_slice(tmp.get(..n).unwrap_or_default());
    }
    Ok(body)
}

async fn read_chunked_body(
    stream: &mut TcpStream,
    leftover: &[u8],
    max_body_bytes: usize,
) -> Result<Vec<u8>, ProxyError> {
    let mut wire = leftover.to_vec();
    let mut out = Vec::new();
    let mut tmp = vec![0u8; 8192];
    let mut cursor = 0usize;

    loop {
        // Ensure we have the chunk size line ending in `\r\n`.
        let line_end = loop {
            if let Some(rel) = wire.get(cursor..).and_then(find_crlf) {
                break cursor + rel;
            }
            if wire.len() - cursor > 1024 {
                return Err(ProxyError::Unreachable);
            }
            let n = stream
                .read(&mut tmp)
                .await
                .map_err(|_| ProxyError::Unreachable)?;
            if n == 0 {
                return Err(ProxyError::Unreachable);
            }
            wire.extend_from_slice(tmp.get(..n).unwrap_or_default());
        };

        let size_line = wire.get(cursor..line_end).ok_or(ProxyError::Unreachable)?;
        let size_line = std::str::from_utf8(size_line).map_err(|_| ProxyError::Unreachable)?;
        let size_hex = size_line.split(';').next().unwrap_or("").trim();
        let chunk_size =
            usize::from_str_radix(size_hex, 16).map_err(|_| ProxyError::Unreachable)?;
        cursor = line_end + 2;

        if chunk_size == 0 {
            break;
        }
        if out.len().saturating_add(chunk_size) > max_body_bytes {
            return Err(ProxyError::PayloadTooLarge);
        }

        let needed = cursor + chunk_size + 2;
        while wire.len() < needed {
            let n = stream
                .read(&mut tmp)
                .await
                .map_err(|_| ProxyError::Unreachable)?;
            if n == 0 {
                return Err(ProxyError::Unreachable);
            }
            wire.extend_from_slice(tmp.get(..n).unwrap_or_default());
        }

        out.extend_from_slice(
            wire.get(cursor..cursor + chunk_size)
                .ok_or(ProxyError::Unreachable)?,
        );
        cursor = needed;
        if cursor > 64 * 1024 {
            wire.drain(..cursor);
            cursor = 0;
        }
    }

    Ok(out)
}

// ---- HTTP Formatting & Security Utilities ----

fn is_stripped_upstream_header(lower_name: &str) -> bool {
    STRIPPED_UPSTREAM_HEADERS.contains(&lower_name)
}

pub(crate) fn json_error_outcome(
    status: u16,
    error: &str,
    extra_headers: &[(&str, &str)],
) -> PreviewOutcome {
    let mut headers = BTreeMap::new();
    for &(k, v) in extra_headers {
        headers.insert(k.to_owned(), v.to_owned());
    }
    headers.insert("Content-Type".to_owned(), "application/json".to_owned());
    headers.insert("Cache-Control".to_owned(), "no-store".to_owned());
    headers.insert("X-Content-Type-Options".to_owned(), "nosniff".to_owned());
    headers.insert("Referrer-Policy".to_owned(), "no-referrer".to_owned());
    headers.insert("Content-Security-Policy".to_owned(), ERROR_CSP.to_owned());
    let body = serde_json::json!({ "error": error })
        .to_string()
        .into_bytes();
    PreviewOutcome {
        status,
        headers,
        body,
    }
}

async fn write_outcome(stream: &mut TcpStream, outcome: &PreviewOutcome) -> std::io::Result<()> {
    let reason = status_reason(outcome.status);
    let mut head = format!(
        "HTTP/1.1 {} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n",
        outcome.status,
        outcome.body.len()
    );
    for (k, v) in &outcome.headers {
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).await?;
    if !outcome.body.is_empty() {
        stream.write_all(&outcome.body).await?;
    }
    stream.flush().await
}

fn status_reason(status: u16) -> &'static str {
    match status {
        204 => "No Content",
        301 => "Moved Permanently",
        302 => "Found",
        304 => "Not Modified",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        // `200` and codes this broker never sends.
        _ => "OK",
    }
}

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

fn is_valid_session_id(id: &str) -> bool {
    id.len() == 24 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn find_crlf(buf: &[u8]) -> Option<usize> {
    buf.windows(2).position(|w| w == b"\r\n")
}

fn sha256_bytes(input: &[u8]) -> [u8; 32] {
    let digest = Sha256::digest(input);
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

fn sha256_hex(input: &[u8]) -> String {
    let digest = sha256_bytes(input);
    let mut hex = String::with_capacity(64);
    for b in digest {
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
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
mod tests {
    use sigo_types::time::{FakeClock, UnixMs};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    async fn spawn_mock_upstream(response_bytes: Vec<u8>) -> (String, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let resp = response_bytes.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let _ = sock.read(&mut buf).await;
                    let _ = sock.write_all(&resp).await;
                    let _ = sock.shutdown().await;
                });
            }
        });
        (format!("http://127.0.0.1:{port}/pay?tab=1"), task)
    }

    #[test]
    fn parse_loopback_preview_target_blocks_ssrf_and_allows_loopback() {
        assert!(parse_loopback_preview_target("http://127.0.0.1:3000/pay").is_some());
        assert!(parse_loopback_preview_target("http://localhost:5173/app").is_some());
        assert!(parse_loopback_preview_target("http://[::1]:8080/").is_some());

        // SSRF / LAN / metadata / non-HTTP / credential traps MUST be rejected.
        assert!(parse_loopback_preview_target("http://169.254.169.254/latest/meta-data").is_none());
        assert!(parse_loopback_preview_target("http://10.0.0.5:3000/").is_none());
        assert!(parse_loopback_preview_target("http://192.168.1.1/").is_none());
        assert!(parse_loopback_preview_target("http://0.0.0.0:3000/").is_none());
        assert!(parse_loopback_preview_target("http://example.com:80/").is_none());
        assert!(parse_loopback_preview_target("http://user:pass@127.0.0.1:3000/").is_none());
        assert!(parse_loopback_preview_target("http://127.0.0.1:0/").is_none());
        assert!(parse_loopback_preview_target("file:///etc/passwd").is_none());
    }

    #[tokio::test]
    async fn grant_redeem_proxy_security_headers_replay_protection_and_revocation() {
        let upstream_resp = concat!(
            "HTTP/1.1 200 OK\r\n",
            "Content-Type: text/html; charset=utf-8\r\n",
            "Cache-Control: public, max-age=99999\r\n",
            "Content-Security-Policy: default-src *\r\n",
            "Set-Cookie: evil=1\r\n",
            "Transfer-Encoding: chunked\r\n",
            "\r\n",
            "16\r\n<h1>Preview Ready</h1>\r\n",
            "0\r\n\r\n"
        )
        .as_bytes()
        .to_vec();
        let (target_url, upstream_task) = spawn_mock_upstream(upstream_resp).await;

        let broker = LivePreviewBroker::new();
        assert!(!broker.has_active_sessions());

        let grant = broker
            .issue_grant(IssuePreviewGrantInput {
                target_url,
                device_id: Some("dev-1".to_owned()),
            })
            .expect("valid loopback grant");
        assert!(broker.has_active_sessions());

        // 1. First redeem succeeds via tunneled Relay request and returns 302 + scoped HttpOnly cookie.
        let redeem = broker
            .handle_tunneled_request(PreviewProxyRequest {
                request_id: "req-1".to_owned(),
                method: "GET".to_owned(),
                path: grant.redeem_path.expose_secret().to_owned(),
                cookie: None,
                accept: None,
            })
            .await;
        assert_eq!(redeem.status, 302);
        let location = redeem.headers.get("Location").expect("Location header");
        assert!(location.starts_with("/preview/app/"));
        assert!(location.ends_with("/pay?tab=1"));
        let set_cookie = redeem.headers.get("Set-Cookie").expect("Set-Cookie header");
        assert!(set_cookie.contains("HttpOnly; SameSite=Lax; Path=/preview/app/"));
        let cookie_pair = set_cookie.split(';').next().unwrap().to_owned();

        // 2. Replaying the single-use grant fails closed with 403.
        let replay = broker
            .handle_tunneled_request(PreviewProxyRequest {
                request_id: "req-2".to_owned(),
                method: "GET".to_owned(),
                path: grant.redeem_path.expose_secret().to_owned(),
                cookie: None,
                accept: None,
            })
            .await;
        assert_eq!(replay.status, 403);

        // 3. Unauthenticated request to /preview/app/* fails closed with 401.
        let unauth = broker
            .handle_tunneled_request(PreviewProxyRequest {
                request_id: "req-3".to_owned(),
                method: "GET".to_owned(),
                path: location.clone(),
                cookie: None,
                accept: None,
            })
            .await;
        assert_eq!(unauth.status, 401);

        // 4. Authenticated request proxies chunked body and enforces sandbox CSP & strips upstream overrides.
        let proxied = broker
            .handle_tunneled_request(PreviewProxyRequest {
                request_id: "req-4".to_owned(),
                method: "GET".to_owned(),
                path: location.clone(),
                cookie: Some(cookie_pair.clone().into()),
                accept: Some("text/html".to_owned()),
            })
            .await;
        assert_eq!(proxied.status, 200);
        assert_eq!(
            proxied
                .headers
                .get("Content-Security-Policy")
                .map(String::as_str),
            Some(LIVE_PREVIEW_CSP)
        );
        assert_eq!(
            proxied.headers.get("Cache-Control").map(String::as_str),
            Some("no-store")
        );
        assert!(!proxied.headers.contains_key("Set-Cookie"));
        let decoded = BASE64_STANDARD.decode(&proxied.body_base64).unwrap();
        assert_eq!(
            String::from_utf8(decoded).unwrap(),
            "<h1>Preview Ready</h1>"
        );

        // 5. Revoking the device immediately invalidates its active preview session!
        broker.revoke_device("dev-1");
        let after_revoke = broker
            .handle_tunneled_request(PreviewProxyRequest {
                request_id: "req-5".to_owned(),
                method: "GET".to_owned(),
                path: location.clone(),
                cookie: Some(cookie_pair.into()),
                accept: None,
            })
            .await;
        assert_eq!(after_revoke.status, 401);
        assert!(!broker.has_active_sessions());

        broker.close().await;
        upstream_task.abort();
    }

    #[tokio::test]
    async fn isolated_loopback_listener_enforces_host_and_clean_teardown() {
        let upstream_resp =
            b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\n\r\nOK".to_vec();
        let (target_url, upstream_task) = spawn_mock_upstream(upstream_resp).await;

        let broker = LivePreviewBroker::new();
        let origin = broker.start_isolated_server().await.unwrap();
        let port: u16 = origin.rsplit(':').next().unwrap().parse().unwrap();

        let grant = broker
            .issue_grant(IssuePreviewGrantInput {
                target_url,
                device_id: None,
            })
            .unwrap();
        assert_eq!(grant.preview_origin.as_deref(), Some(origin.as_str()));

        // Wrong Host header returns 403 wrong_host.
        let mut bad_sock = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        bad_sock
            .write_all(
                format!(
                    "GET {} HTTP/1.1\r\nHost: evil.example:{port}\r\nConnection: close\r\n\r\n",
                    grant.redeem_path.expose_secret()
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        let mut bad_resp = String::new();
        bad_sock.read_to_string(&mut bad_resp).await.unwrap();
        assert!(bad_resp.starts_with("HTTP/1.1 403"));
        assert!(bad_resp.contains("wrong_host"));

        // Valid Host header redeems the grant with 302.
        let mut ok_sock = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        ok_sock
            .write_all(
                format!(
                    "GET {} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n",
                    grant.redeem_path.expose_secret()
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        let mut ok_resp = String::new();
        ok_sock.read_to_string(&mut ok_resp).await.unwrap();
        assert!(ok_resp.starts_with("HTTP/1.1 302"));
        assert!(ok_resp.contains("Set-Cookie: sigo_preview_"));

        broker.close().await;
        assert!(broker.isolated_origin().is_none());
        assert!(!broker.has_active_sessions());
        upstream_task.abort();
    }

    const MINUTE_MS: i64 = 60_000;
    const PHONE: &str = "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899";
    const OTHER: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    struct OpenSession {
        id: String,
        location: String,
        cookie: String,
    }

    async fn open_session(
        broker: &LivePreviewBroker,
        target_url: &str,
        device_id: Option<&str>,
    ) -> OpenSession {
        let grant = broker
            .issue_grant(IssuePreviewGrantInput {
                target_url: target_url.to_owned(),
                device_id: device_id.map(str::to_owned),
            })
            .expect("valid loopback grant");
        let redeemed = broker
            .process_request("GET", grant.redeem_path.expose_secret(), None, None, 1024)
            .await;
        assert_eq!(redeemed.status, 302);
        let location = redeemed.headers["Location"].clone();
        let id = location.split('/').nth(3).unwrap().to_owned();
        let cookie = redeemed.headers["Set-Cookie"].clone();
        // The browser must keep the cookie for as long as the broker keeps the session.
        assert!(!cookie.contains("Max-Age") && !cookie.contains("Expires"));
        OpenSession {
            id,
            location,
            cookie: cookie.split(';').next().unwrap().to_owned(),
        }
    }

    async fn page_status(broker: &LivePreviewBroker, session: &OpenSession) -> u16 {
        broker
            .process_request("GET", &session.location, Some(&session.cookie), None, 1024)
            .await
            .status
    }

    fn ok_page() -> Vec<u8> {
        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nOK".to_vec()
    }

    #[tokio::test]
    async fn renewed_session_outlives_fifteen_minutes_and_an_unrenewed_one_does_not() {
        let (target_url, upstream) = spawn_mock_upstream(ok_page()).await;
        let clock = Arc::new(FakeClock::new(UnixMs(1_000_000)));
        let broker = LivePreviewBroker::with_dependencies(None, Arc::<FakeClock>::clone(&clock));
        let renewed = open_session(&broker, &target_url, None).await;
        let left = open_session(&broker, &target_url, None).await;

        clock.set(UnixMs(1_000_000 + 14 * MINUTE_MS));
        assert_eq!(
            broker.renew(&renewed.id, None),
            Some(1_000_000 + 29 * MINUTE_MS)
        );

        clock.set(UnixMs(1_000_000 + 28 * MINUTE_MS));
        assert_eq!(page_status(&broker, &renewed).await, 200);
        assert_eq!(page_status(&broker, &left).await, 401);
        assert_eq!(broker.renew(&left.id, None), None);

        clock.set(UnixMs(1_000_000 + 29 * MINUTE_MS));
        assert_eq!(page_status(&broker, &renewed).await, 401);
        upstream.abort();
    }

    #[tokio::test]
    async fn only_the_caller_that_opened_a_session_can_renew_or_end_it() {
        let (target_url, upstream) = spawn_mock_upstream(ok_page()).await;
        let broker = LivePreviewBroker::new();
        let phone = open_session(&broker, &target_url, Some(PHONE)).await;
        let local = open_session(&broker, &target_url, None).await;

        for (session, stranger) in [(&phone, Some(OTHER)), (&phone, None), (&local, Some(PHONE))] {
            assert_eq!(broker.renew(&session.id, stranger), None);
            broker.end(&session.id, stranger);
            assert_eq!(page_status(&broker, session).await, 200);
        }
        assert!(broker.renew(&phone.id, Some(PHONE)).is_some());

        broker.end(&phone.id, Some(PHONE));
        assert_eq!(page_status(&broker, &phone).await, 401);
        assert_eq!(broker.renew(&phone.id, Some(PHONE)), None);
        assert_eq!(page_status(&broker, &local).await, 200);
        upstream.abort();
    }

    #[tokio::test]
    async fn a_device_that_lost_trust_cannot_renew_its_session() {
        let (target_url, upstream) = spawn_mock_upstream(ok_page()).await;
        let state_dir = std::env::temp_dir().join(format!(
            "sigo-live-preview-trust-{}-{}",
            std::process::id(),
            random_hex(4).unwrap()
        ));
        std::fs::create_dir_all(&state_dir).unwrap();
        let access = crate::access_ports::daemon_access(&state_dir);
        let phone_id = sigo_types::id::DeviceId::try_from(PHONE.to_owned()).unwrap();
        let code = access.issue_add_device_code().unwrap().code;
        access.redeem_channel_ticket(&phone_id, &code, None);
        let broker = LivePreviewBroker::with_access(access.clone());
        let phone = open_session(&broker, &target_url, Some(PHONE)).await;
        assert!(broker.renew(&phone.id, Some(PHONE)).is_some());

        access.revoke_device(&phone_id).unwrap();
        assert_eq!(broker.renew(&phone.id, Some(PHONE)), None);
        assert!(!broker.has_active_sessions());
        upstream.abort();
        let _ = std::fs::remove_dir_all(&state_dir);
    }
}
