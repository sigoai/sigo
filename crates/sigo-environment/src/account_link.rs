//! Local-owner Environment identity and Account linking for `CoreManagementService`
//! (ADR-0014, ADR-0072, SIGO-840).
//!
//! Shares the exact `environment.sqlite` schema (`environment`, `relay_identity`,
//! `relay_channel_keys`, `account_link`) and `account-link.lock` used by `sigo computer link`
//! and `relay_link.rs`.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use sigo_environment_store::{
    EnvironmentStore, EnvironmentStoreError, OriginHost, default_environment_name_on,
    resolve_environment_origin_on,
};
use sigo_service_client::DeviceTokenPoll;
use sigo_service_client::{EnvironmentLinkOutcome, EnvironmentLinkRequest, EnvironmentTakenReason};
use sigo_service_client::{ReportedEnvironmentOrigin, environment_link_message};
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_types::id::{AccountId, EnvironmentId};

use sigo_types::time::{Clock, SystemClock};
use tokio::sync::watch;
use tokio_util::task::TaskTracker;
#[cfg(test)]
#[cfg(test)]
use uuid::Uuid;

use sigo_relay_host::RelayState;

const ACCOUNT_LINK_LOCK_TIMEOUT: Duration = Duration::from_secs(12);
const LINK_TIMEOUT: Duration = Duration::from_secs(10);

/// Reads the persisted `environment.id` from `environment.sqlite` without creating files.
#[cfg(test)]
pub(crate) async fn read_environment_id_if_exists(state_dir: &Path) -> Option<EnvironmentId> {
    EnvironmentStore::new(state_dir)
        .read_environment_id()
        .await
        .ok()
        .flatten()
}

/// Loads or creates the canonical `environment.id` in `environment.sqlite`.
pub async fn load_or_create_environment_id(
    state_dir: &Path,
) -> Result<EnvironmentId, EnvironmentStoreError> {
    EnvironmentStore::new(state_dir)
        .load_or_create_environment_id()
        .await
}

#[derive(Clone, Debug)]
struct ActiveComputer {
    id: EnvironmentId,
    name: String,
    generation: String,
}

#[derive(Clone, Debug)]
struct LinkedAccountInfo {
    service: String,
    account_id: AccountId,
    account_name: Option<String>,
}

#[derive(Clone, Debug)]
struct AccountLinkLogin {
    state: String,
    service: String,
    user_code: Option<String>,
    verification_uri: Option<String>,
    expires_at_ms: Option<i64>,
    quota: Option<u32>,
    reason: Option<String>,
    computer: Option<ActiveComputer>,
}

#[derive(Debug)]
pub(crate) struct LinkStatus {
    linked: Option<LinkedAccountInfo>,
    login: Option<AccountLinkLogin>,
}

mod rpc;

async fn read_active_linked_info(state_dir: &Path) -> Option<LinkedAccountInfo> {
    let link = EnvironmentStore::new(state_dir)
        .read_active_account_link()
        .await
        .ok()
        .flatten()?;
    Some(LinkedAccountInfo {
        service: link.service,
        account_id: link.account_id,
        account_name: link.account_name,
    })
}

#[derive(Debug, Clone)]
enum RegistrationResult {
    Linked,
    QuotaReached(u32),
    EnvironmentTaken(Option<String>),
    ComputerActive(ActiveComputer),
    Failed,
}

fn finished_login(service: &str, result: RegistrationResult) -> AccountLinkLogin {
    match result {
        RegistrationResult::Linked => login_in_state(service, "linked"),
        RegistrationResult::QuotaReached(quota) => AccountLinkLogin {
            quota: Some(quota),
            ..login_in_state(service, "quota_reached")
        },
        RegistrationResult::EnvironmentTaken(reason) => AccountLinkLogin {
            reason,
            ..login_in_state(service, "environment_taken")
        },
        RegistrationResult::ComputerActive(computer) => AccountLinkLogin {
            computer: Some(computer),
            ..login_in_state(service, "computer_active")
        },
        RegistrationResult::Failed => login_in_state(service, "failed"),
    }
}

/// A login in `state` without any detail.
fn login_in_state(service: &str, state: &str) -> AccountLinkLogin {
    AccountLinkLogin {
        state: state.to_owned(),
        service: service.to_owned(),
        user_code: None,
        verification_uri: None,
        expires_at_ms: None,
        quota: None,
        reason: None,
        computer: None,
    }
}

#[derive(Debug, Clone)]
pub enum AccountLinkError {
    InvalidRequest(String),
}

struct RoundState {
    round_id: u64,
    login: Option<AccountLinkLogin>,
    cancel_tx: Option<watch::Sender<bool>>,
}

struct AccountLinkerInner {
    state_dir: PathBuf,
    relay_state: RelayState,
    shutdown: watch::Receiver<bool>,
    round: tokio::sync::Mutex<RoundState>,
    tasks: TaskTracker,
    origin_host: fn() -> Result<OriginHost, EnvironmentStoreError>,
}

/// Local-owner Account linker supporting both Desktop bearer registration and Local workbench
/// device-code flows (at most one active round at a time).
#[derive(Clone)]
pub struct AccountLinker {
    inner: Arc<AccountLinkerInner>,
}

impl AccountLinker {
    pub fn new(
        state_dir: PathBuf,
        relay_state: RelayState,
        shutdown: watch::Receiver<bool>,
    ) -> Self {
        Self::on_host(state_dir, relay_state, shutdown, OriginHost::current)
    }

    /// [`AccountLinker::new`] on a computer that the caller describes.
    pub fn on_host(
        state_dir: PathBuf,
        relay_state: RelayState,
        shutdown: watch::Receiver<bool>,
        origin_host: fn() -> Result<OriginHost, EnvironmentStoreError>,
    ) -> Self {
        Self {
            inner: Arc::new(AccountLinkerInner {
                state_dir,
                relay_state,
                shutdown,
                round: tokio::sync::Mutex::new(RoundState {
                    round_id: 0,
                    login: None,
                    cancel_tx: None,
                }),
                tasks: TaskTracker::new(),
                origin_host,
            }),
        }
    }

    pub async fn local_environment(&self) -> sigo_workbench::LocalEnvironment {
        let id = load_or_create_environment_id(&self.inner.state_dir)
            .await
            .unwrap_or_else(|_| sigo_environment_store::new_environment_id());
        let name = EnvironmentStore::new(&self.inner.state_dir)
            .computer_name()
            .await;
        sigo_workbench::LocalEnvironment { id, name }
    }

    pub(crate) async fn reported_environment_origin(
        &self,
        service: &ServiceOrigin,
        account_id: &AccountId,
    ) -> Result<ReportedEnvironmentOrigin, EnvironmentStoreError> {
        let store = EnvironmentStore::new(&self.inner.state_dir);
        let host = (self.inner.origin_host)()?;
        resolve_environment_origin_on(&store, service.as_str(), account_id, &host).await
    }

    async fn current_status(&self) -> LinkStatus {
        // Hold the round lock while reading the persisted account_link row so callers never
        // observe a torn snapshot where SQLite reflects a newly linked account while `login`
        // is still `pending`.
        let guard = self.inner.round.lock().await;
        let linked = read_active_linked_info(&self.inner.state_dir).await;
        let login = guard.login.clone();
        drop(guard);
        LinkStatus { linked, login }
    }

    async fn begin_round(&self, service: &str) -> (u64, watch::Receiver<bool>) {
        let mut guard = self.inner.round.lock().await;
        if let Some(prev) = guard.cancel_tx.take() {
            let _ = prev.send(true);
        }
        guard.round_id = guard.round_id.saturating_add(1);
        let round_id = guard.round_id;
        let (tx, rx) = watch::channel(false);
        guard.cancel_tx = Some(tx);
        guard.login = Some(login_in_state(service, "pending"));
        (round_id, rx)
    }

    async fn set_login_if_current(&self, round_id: u64, next: AccountLinkLogin) {
        let mut guard = self.inner.round.lock().await;
        if guard.round_id == round_id {
            guard.login = Some(next);
        }
    }

    /// Handles `CoreManagementService/LinkAccount` (`/api/account/link`):
    /// - When `bearer` is provided (Desktop PKCE session): registers synchronously and returns final status.
    /// - When `bearer` is absent (Local workbench): requests a device code, returns immediately with
    ///   `user_code` + `verification_uri`, and polls in the background.
    ///
    /// When another running Environment has the place of this computer, nothing changes and the
    /// login ends as `computer_active`. `replaces` names the generation that the user agreed to
    /// replace; the daemon never sends one by itself.
    async fn register(
        &self,
        service_raw: &str,
        bearer: Option<&str>,
        replaces: Option<&str>,
    ) -> Result<LinkStatus, AccountLinkError> {
        let origin = ServiceOrigin::parse(service_raw)
            .map_err(|_| AccountLinkError::InvalidRequest("Invalid account service.".to_owned()))?;
        if let Some(b) = bearer
            && (b.is_empty() || b.len() > 4096)
        {
            return Err(AccountLinkError::InvalidRequest(
                "Invalid bearer token.".to_owned(),
            ));
        }

        let service_str = origin.as_str().to_owned();
        if let Some(token) = bearer {
            let (round_id, cancel_rx) = self.begin_round(&service_str).await;
            let result = self
                .register_with_bearer(round_id, &origin, token, replaces, cancel_rx)
                .await;
            let is_linked = matches!(result, RegistrationResult::Linked);
            self.set_login_if_current(round_id, finished_login(&service_str, result))
                .await;
            if is_linked {
                self.inner.relay_state.notify_link_changed();
            }
            return Ok(self.current_status().await);
        }

        // Device-code flow (Local workbench): obtain user_code first, then poll in background.
        let (round_id, mut cancel_rx) = self.begin_round(&service_str).await;
        let Ok(client) = ServiceClient::with_timeout(origin.clone(), LINK_TIMEOUT) else {
            self.set_login_if_current(round_id, login_in_state(&service_str, "failed"))
                .await;
            return Ok(self.current_status().await);
        };

        let Ok(code) = client.request_device_code().await else {
            self.set_login_if_current(round_id, login_in_state(&service_str, "failed"))
                .await;
            return Ok(self.current_status().await);
        };

        let expires_at_ms = SystemClock
            .now()
            .0
            .saturating_add_unsigned(code.expires_in.saturating_mul(1_000));
        let verification_uri = if code.verification_uri_complete.is_empty() {
            code.verification_uri.clone()
        } else {
            code.verification_uri_complete.clone()
        };
        self.set_login_if_current(
            round_id,
            AccountLinkLogin {
                user_code: Some(code.user_code.clone()),
                verification_uri: Some(verification_uri),
                expires_at_ms: Some(expires_at_ms),
                ..login_in_state(&service_str, "pending")
            },
        )
        .await;

        let linker = self.clone();
        let mut shutdown_rx = self.inner.shutdown.clone();
        let device_code = code.device_code;
        let replaces = replaces.map(str::to_owned);
        let initial_interval = code.interval.max(1);
        self.inner.tasks.spawn(async move {
            let mut interval_secs = initial_interval;
            let deadline = Instant::now() + Duration::from_secs(code.expires_in.max(1));
            loop {
                if Instant::now() >= deadline {
                    linker
                        .set_login_if_current(round_id, login_in_state(&service_str, "expired"))
                        .await;
                    return;
                }
                tokio::select! {
                    () = tokio::time::sleep(Duration::from_secs(interval_secs)) => {}
                    _ = cancel_rx.wait_for(|&c| c) => return,
                    _ = shutdown_rx.wait_for(|&s| s) => return,
                }
                if *cancel_rx.borrow() || *shutdown_rx.borrow() {
                    return;
                }
                match client.poll_device_token(device_code.expose_secret()).await {
                    Ok(DeviceTokenPoll::AuthorizationPending) => {}
                    Ok(DeviceTokenPoll::SlowDown) => {
                        interval_secs = interval_secs.saturating_add(5).min(30);
                    }
                    Ok(DeviceTokenPoll::RateLimited { retry_after_ms }) => {
                        if let Some(ms) = retry_after_ms {
                            interval_secs = ms.div_ceil(1_000).clamp(1, 30);
                        } else {
                            interval_secs = interval_secs.saturating_add(5).min(30);
                        }
                    }
                    Ok(DeviceTokenPoll::AccessDenied) => {
                        linker
                            .set_login_if_current(round_id, login_in_state(&service_str, "denied"))
                            .await;
                        return;
                    }
                    Ok(DeviceTokenPoll::ExpiredToken) => {
                        linker
                            .set_login_if_current(round_id, login_in_state(&service_str, "expired"))
                            .await;
                        return;
                    }
                    Ok(DeviceTokenPoll::Token(access_token)) => {
                        let result = linker
                            .register_with_bearer(
                                round_id,
                                &origin,
                                access_token.expose_secret(),
                                replaces.as_deref(),
                                cancel_rx.clone(),
                            )
                            .await;
                        if !*cancel_rx.borrow() && !*shutdown_rx.borrow() {
                            let is_linked = matches!(result, RegistrationResult::Linked);
                            linker
                                .set_login_if_current(
                                    round_id,
                                    finished_login(&service_str, result),
                                )
                                .await;
                            if is_linked {
                                linker.inner.relay_state.notify_link_changed();
                            }
                        }
                        let _ = client.sign_out(access_token.expose_secret()).await;
                        return;
                    }
                    Err(_) => {
                        linker
                            .set_login_if_current(round_id, login_in_state(&service_str, "failed"))
                            .await;
                        return;
                    }
                }
            }
        });

        Ok(self.current_status().await)
    }

    async fn register_with_bearer(
        &self,
        round_id: u64,
        origin: &ServiceOrigin,
        bearer: &str,
        replaces: Option<&str>,
        cancel_rx: watch::Receiver<bool>,
    ) -> RegistrationResult {
        if *cancel_rx.borrow() || *self.inner.shutdown.borrow() {
            return RegistrationResult::Failed;
        }
        let Ok(client) = ServiceClient::with_timeout(origin.clone(), LINK_TIMEOUT) else {
            return RegistrationResult::Failed;
        };
        let account = match client.get_session(bearer).await {
            Ok(Some(session)) => session.user,
            _ => return RegistrationResult::Failed,
        };

        let store = EnvironmentStore::new(&self.inner.state_dir);
        let Ok(environment_id) = store.load_or_create_environment_id().await else {
            return RegistrationResult::Failed;
        };
        let Ok(identity) = store.load_or_create_relay_identity().await else {
            return RegistrationResult::Failed;
        };
        let Ok(host) = (self.inner.origin_host)() else {
            return RegistrationResult::Failed;
        };
        let account_id = account.id.clone();
        let Ok(environment_origin) =
            resolve_environment_origin_on(&store, origin.as_str(), &account_id, &host).await
        else {
            return RegistrationResult::Failed;
        };
        let proof_msg = environment_link_message(
            origin.as_str(),
            &account.id,
            &environment_id,
            &environment_origin,
        );
        let Ok(proof) = identity.sign_b64u(proof_msg.as_bytes()) else {
            return RegistrationResult::Failed;
        };

        let lock_store = store.clone();
        let Ok(_lock) = lock_store
            .acquire_account_link_lock(ACCOUNT_LINK_LOCK_TIMEOUT)
            .await
        else {
            return RegistrationResult::Failed;
        };

        let Ok(cert) = store
            .load_or_create_channel_key_certificate(&environment_id, &identity)
            .await
        else {
            return RegistrationResult::Failed;
        };

        let Ok(outcome) = client
            .link_environment(
                bearer,
                &EnvironmentLinkRequest {
                    environment_id: environment_id.clone(),
                    public_key: identity.public_key_b64u().to_owned(),
                    name: default_environment_name_on(&self.inner.state_dir, &host),
                    proof,
                    origin: environment_origin,
                    channel_key_certificate: Some(cert),
                    replaces: replaces.map(str::to_owned),
                },
            )
            .await
        else {
            return RegistrationResult::Failed;
        };

        match outcome {
            EnvironmentLinkOutcome::Linked { .. } => {
                let display_name = if account.name.trim().is_empty() {
                    account.email.as_str()
                } else {
                    account.name.as_str()
                };
                let mut guard = self.inner.round.lock().await;
                if store
                    .save_account_link(origin.as_str(), &account_id, Some(display_name))
                    .await
                    .is_err()
                {
                    return RegistrationResult::Failed;
                }
                if guard.round_id == round_id {
                    guard.login = Some(finished_login(origin.as_str(), RegistrationResult::Linked));
                }
                drop(guard);
                RegistrationResult::Linked
            }
            EnvironmentLinkOutcome::QuotaReached { quota } => {
                RegistrationResult::QuotaReached(u32::try_from(quota).unwrap_or(u32::MAX))
            }
            EnvironmentLinkOutcome::EnvironmentTaken { reason } => {
                let reason_str = reason.map(|r| match r {
                    EnvironmentTakenReason::OtherAccount => "other_account".to_owned(),
                    EnvironmentTakenReason::KeyChanged => "key_changed".to_owned(),
                });
                RegistrationResult::EnvironmentTaken(reason_str)
            }
            EnvironmentLinkOutcome::ComputerActive { computer } => {
                RegistrationResult::ComputerActive(ActiveComputer {
                    id: computer.id,
                    name: computer.name,
                    generation: computer.generation,
                })
            }
            EnvironmentLinkOutcome::UnlinkPending | EnvironmentLinkOutcome::LinkPending => {
                RegistrationResult::Failed
            }
        }
    }
}

impl sigo_workbench::EnvironmentScopePort for AccountLinker {
    fn local_environment(&self) -> sigo_types::BoxFuture<'_, sigo_workbench::LocalEnvironment> {
        Box::pin(self.local_environment())
    }

    fn environment_id(&self) -> sigo_types::BoxFuture<'_, EnvironmentId> {
        Box::pin(sigo_terminal_streams::resolve_local_environment_id(
            &self.inner.state_dir,
        ))
    }
}

#[cfg(test)]
mod tests {
    use sigo_types::sync::MutexExt;
    use std::fs;
    use std::sync::Mutex;

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    use super::*;
    use sigo_environment_store::resolve_environment_origin;
    use sigo_host_state::ensure_private_socket_dir;

    const LOCAL_ENV_ID_FILE: &str = "local-environment-id";

    fn temp_dir(prefix: &str) -> PathBuf {
        let dir = PathBuf::from("/tmp").join(format!(
            "{prefix}-{}-{}",
            std::process::id(),
            Uuid::new_v4()
        ));
        ensure_private_socket_dir(&dir).unwrap();
        dir
    }

    async fn spawn_mock_service(
        link_status: &'static str,
        link_body: &'static str,
    ) -> (String, tokio::task::JoinHandle<()>) {
        let (origin, _, handle) = spawn_recording_service(link_status, link_body).await;
        (origin, handle)
    }

    /// Like [`spawn_mock_service`], and keeps the text of every request.
    async fn spawn_recording_service(
        link_status: &'static str,
        link_body: &'static str,
    ) -> (String, Arc<Mutex<Vec<String>>>, tokio::task::JoinHandle<()>) {
        let requests = Arc::new(Mutex::new(Vec::new()));
        let recorded = Arc::clone(&requests);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            for _ in 0..8 {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let req = read_request(&mut stream).await;
                recorded.lock_unpoisoned().push(req.clone());
                let first = req.lines().next().unwrap_or("");
                let (status, body) = if first.contains("/api/auth/get-session") {
                    (
                        "200 OK",
                        r#"{"session":{"expiresAt":"2099-01-01T00:00:00Z"},"user":{"id":"acct-1","name":"Ada Lovelace","email":"ada@example.com"}}"#,
                    )
                } else if first.contains("/v1/account/environments") {
                    (link_status, link_body)
                } else if first.contains("/api/auth/device/code") {
                    (
                        "200 OK",
                        r#"{"device_code":"dev-1","user_code":"ABCD-EFGH","verification_uri":"http://127.0.0.1/device","verification_uri_complete":"http://127.0.0.1/device?code=ABCD-EFGH","expires_in":300,"interval":1}"#,
                    )
                } else if first.contains("/api/auth/device/token") {
                    (
                        "200 OK",
                        r#"{"access_token":"tok-1","token_type":"Bearer"}"#,
                    )
                } else {
                    ("200 OK", r#"{"ok":true}"#)
                };
                let reply = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(reply.as_bytes()).await;
            }
        });
        (
            format!("http://127.0.0.1:{}", addr.port()),
            requests,
            handle,
        )
    }

    /// Reads the headers and the whole `Content-Length` body, which may arrive in several parts.
    async fn read_request(stream: &mut TcpStream) -> String {
        let mut received = Vec::new();
        let mut part = vec![0u8; 8192];
        loop {
            let n = stream.read(&mut part).await.unwrap_or(0);
            received.extend_from_slice(&part[..n]);
            let text = String::from_utf8_lossy(&received).into_owned();
            let complete = text.split_once("\r\n\r\n").is_some_and(|(head, body)| {
                let length = head
                    .lines()
                    .filter_map(|line| line.split_once(':'))
                    .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
                    .and_then(|(_, value)| value.trim().parse::<usize>().ok());
                body.len() >= length.unwrap_or(0)
            });
            if n == 0 || complete {
                return text;
            }
        }
    }

    /// Origin in the JSON body of a recorded request.
    fn origin_in(request: &str) -> serde_json::Value {
        let (_, body) = request.split_once("\r\n\r\n").unwrap();
        serde_json::from_str::<serde_json::Value>(body).unwrap()["origin"].clone()
    }

    #[tokio::test]
    async fn a_development_environment_links_with_its_worktree_in_its_name() {
        let root = temp_dir("sigo-acct-worktree");
        let state_dir = root.join("feat-1293/.scratch/dev/state");
        fs::create_dir_all(&state_dir).unwrap();
        fs::write(root.join("feat-1293/.git"), "gitdir: elsewhere").unwrap();
        let (service, requests, server) =
            spawn_recording_service("200 OK", r#"{"environmentId":"env-1"}"#).await;
        let (_shutdown_tx, shutdown_rx) = watch::channel(false);
        let linker = AccountLinker::on_host(state_dir, RelayState::new(), shutdown_rx, || {
            Ok(OriginHost {
                computer_name: "MacBook Pro".to_owned(),
                name_override: None,
                ..OriginHost::current()?
            })
        });
        // The recording Service signs no channel key, so only the request counts.
        let _ = linker.link(&service, Some("token"), None).await;
        server.abort();

        let requests = requests.lock_unpoisoned();
        let request = requests
            .iter()
            .find(|request| {
                request.contains(r#""environmentId""#) && request.contains(r#""origin""#)
            })
            .expect("a link request");
        let (_, body) = request.split_once("\r\n\r\n").unwrap();
        let body: serde_json::Value = serde_json::from_str(body).unwrap();
        assert_eq!(body["name"], "MacBook Pro (feat-1293)");
        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn the_daemon_uses_the_name_that_the_service_lists() {
        let dir = temp_dir("sigo-acct-name");
        let (origin, requests, server) =
            spawn_recording_service("200 OK", r#"{"name":"Studio 2"}"#).await;
        let service = ServiceOrigin::parse(&origin).unwrap();
        let store = EnvironmentStore::new(&dir);
        store.load_or_create_environment_id().await.unwrap();
        let signer = store.load_or_create_relay_identity().await.unwrap();
        store
            .save_account_link(&origin, &"acct-1".parse().unwrap(), None)
            .await
            .unwrap();
        let snapshot = EnvironmentStore::new(&dir)
            .read_link_snapshot()
            .await
            .unwrap()
            .unwrap();
        let id = snapshot.environment_id.clone();

        let relay_state = RelayState::new();
        let stop = tokio_util::sync::CancellationToken::new();
        let follower = tokio::spawn(sigo_relay_host::follow_listed_name(
            EnvironmentStore::new(&dir),
            snapshot,
            Arc::new(signer),
            ServiceClient::with_timeout(service, LINK_TIMEOUT).unwrap(),
            relay_state.link_generation(),
            stop.clone(),
        ));
        let (_shutdown_tx, shutdown_rx) = watch::channel(false);
        let linker = AccountLinker::new(dir.clone(), relay_state.clone(), shutdown_rx);
        let wait = async |ready: &dyn Fn() -> bool| {
            tokio::time::timeout(Duration::from_secs(5), async {
                while !ready() {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
        };
        tokio::time::timeout(Duration::from_secs(5), async {
            while linker.local_environment().await.name != "Studio 2" {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        // A rename through this daemon is read at once, not after the next interval.
        assert_eq!(requests.lock_unpoisoned().len(), 1);
        relay_state.notify_link_changed();
        wait(&|| requests.lock_unpoisoned().len() == 2).await;
        stop.cancel();
        follower.await.unwrap();
        server.abort();

        for request in requests.lock_unpoisoned().iter() {
            assert!(request.starts_with(&format!("GET /v1/account/environments/{id}/name ")));
            assert!(!request.to_ascii_lowercase().contains("bearer"));
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn linking_and_reporting_send_the_same_origin_and_never_the_platform_id() {
        let dir = temp_dir("sigo-acct-origin");
        let (origin, requests, server) = spawn_recording_service("204 No Content", r"").await;
        let service = ServiceOrigin::parse(&origin).unwrap();
        let store = EnvironmentStore::new(&dir);
        store.load_or_create_environment_id().await.unwrap();
        let signer = store.load_or_create_relay_identity().await.unwrap();
        store
            .save_account_link(&origin, &"acct-1".parse().unwrap(), None)
            .await
            .unwrap();
        let snapshot = EnvironmentStore::new(&dir)
            .read_link_snapshot()
            .await
            .unwrap()
            .unwrap();
        let id = snapshot.environment_id.clone();

        // A computer that was linked before origins: it reports with its identity key alone.
        sigo_relay_host::report_origin(
            EnvironmentStore::new(&dir),
            service.clone(),
            snapshot,
            Arc::new(signer),
            ServiceClient::with_timeout(service, LINK_TIMEOUT).unwrap(),
            tokio_util::sync::CancellationToken::new(),
        )
        .await;
        server.abort();

        let sent = requests.lock_unpoisoned().clone();
        let [report] = sent.as_slice() else {
            panic!("expected one report, got {}", sent.len());
        };
        assert!(report.starts_with(&format!("PUT /v1/account/environments/{id}/origin ")));
        assert!(
            report
                .to_ascii_lowercase()
                .contains("authorization: sigo-environment ")
        );
        assert!(!report.to_ascii_lowercase().contains("bearer"));
        let reported = origin_in(report);
        assert_eq!(reported["kind"], "development");
        assert_eq!(
            reported["label"],
            dir.file_name().unwrap().to_str().unwrap()
        );

        // Linking again on the same Service address states the same origin.
        let linked = resolve_environment_origin(&store, &origin, &"acct-1".parse().unwrap())
            .await
            .unwrap();
        assert_eq!(serde_json::to_value(&linked).unwrap(), reported);

        let (link_service, link_requests, server) =
            spawn_recording_service("200 OK", r#"{"environmentId":"env-1"}"#).await;
        let (_tx, shutdown_rx) = watch::channel(false);
        let linker = AccountLinker::new(dir.clone(), RelayState::new(), shutdown_rx);
        let linked = linker
            .link(&link_service, Some("session"), None)
            .await
            .unwrap();
        assert!(linked.linked.is_some());
        server.abort();
        let link_requests = link_requests.lock_unpoisoned().clone();
        let registration = link_requests
            .iter()
            .find(|request| request.starts_with("POST /v1/account/environments "))
            .unwrap();
        assert_eq!(origin_in(registration)["kind"], "development");

        if let Some(platform_id) = sigo_platform::host::platform_id() {
            let platform_id = platform_id.expose_secret().to_ascii_lowercase();
            let compact = platform_id.replace('-', "");
            for request in sent.iter().chain(&link_requests) {
                let request = request.to_ascii_lowercase();
                // No values in the message: the ID must not reach a test log either.
                assert!(
                    !request.contains(&platform_id) && !request.contains(&compact),
                    "a request contains the platform ID"
                );
            }
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn local_environment_adopts_existing_local_env_id_and_links_with_bearer() {
        let dir = temp_dir("sigo-acct-link");
        let existing_id = Uuid::new_v4().to_string();
        fs::write(dir.join(LOCAL_ENV_ID_FILE), &existing_id).unwrap();

        let (origin, server) =
            spawn_mock_service("200 OK", r#"{"environmentId":"ignored-by-local"}"#).await;
        let relay_state = RelayState::new();
        let (_tx, shutdown_rx) = watch::channel(false);
        let linker = AccountLinker::new(dir.clone(), relay_state, shutdown_rx);

        let local = linker.local_environment().await;
        assert_eq!(local.id.as_str(), existing_id);
        assert_ne!(local.name, "");

        let before = linker.status().await;
        assert!(before.linked.is_none());
        assert!(before.login.is_none());

        let linked = linker
            .link(&origin, Some("session-bearer"), None)
            .await
            .unwrap();
        assert_eq!(
            linked.linked.as_ref().map(|l| l.account_id.as_str()),
            Some("acct-1")
        );
        assert_eq!(
            linked
                .linked
                .as_ref()
                .and_then(|l| l.account_name.as_deref()),
            Some("Ada Lovelace")
        );
        assert_eq!(
            linked.login.as_ref().map(|l| l.state.as_str()),
            Some("linked")
        );

        // Persisted environment_id matches the original unlinked id.
        assert_eq!(
            read_environment_id_if_exists(&dir).await,
            Some(existing_id.parse().unwrap())
        );

        server.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn link_surfaces_quota_reached_and_rejects_invalid_service() {
        let dir = temp_dir("sigo-acct-quota");
        let (origin, server) =
            spawn_mock_service("409 Conflict", r#"{"error":"quota_reached","quota":3}"#).await;
        let (_tx, shutdown_rx) = watch::channel(false);
        let linker = AccountLinker::new(dir.clone(), RelayState::new(), shutdown_rx);

        assert!(linker.link("not a url", Some("tok"), None).await.is_err());

        let res = linker
            .link(&origin, Some("session-bearer"), None)
            .await
            .unwrap();
        assert!(res.linked.is_none());
        assert_eq!(
            res.login.as_ref().map(|l| l.state.as_str()),
            Some("quota_reached")
        );
        assert_eq!(res.login.as_ref().and_then(|l| l.quota), Some(3));

        server.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn device_code_link_returns_user_code_and_completes_in_background() {
        let dir = temp_dir("sigo-acct-devcode");
        let (origin, server) = spawn_mock_service("200 OK", r#"{"environmentId":"env-1"}"#).await;
        let (_tx, shutdown_rx) = watch::channel(false);
        let linker = AccountLinker::new(dir.clone(), RelayState::new(), shutdown_rx);

        let started = linker.link(&origin, None, None).await.unwrap();
        assert_eq!(
            started.login.as_ref().map(|l| l.state.as_str()),
            Some("pending")
        );
        assert_eq!(
            started.login.as_ref().and_then(|l| l.user_code.as_deref()),
            Some("ABCD-EFGH")
        );

        // Background poller completes the link within ~1.5s.
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let cur = linker.status().await;
            if cur.linked.is_some() {
                assert_eq!(cur.login.as_ref().map(|l| l.state.as_str()), Some("linked"));
                break;
            }
            assert!(Instant::now() < deadline, "device code link did not finish");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }

        server.abort();
        let _ = fs::remove_dir_all(&dir);
    }
}
