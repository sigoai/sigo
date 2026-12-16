//! Local-owner Environment identity and Account linking for `CoreManagementService`
//! (ADR-0014, ADR-0072, SIGO-840).
//!
//! Shares the exact `environment.sqlite` schema (`environment`, `relay_identity`,
//! `relay_channel_keys`, `account_link`) and `account-link.lock` used by `sigo computer link`
//! and `relay_link.rs`.

use sigo_types::secret::SecretBytes;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::unix::fs::DirBuilderExt;

use rusqlite::{Connection, ErrorCode as SqliteErrorCode, params};
use sigo_protocol::environment::v1::{
    AccountLinkLogin, GetAccountLinkStatusResponse, GetLocalEnvironmentResponse,
    LinkAccountResponse, LinkedAccountInfo,
};
use sigo_service_client::account::DeviceTokenPoll;
use sigo_service_client::environments::{
    EnvironmentLinkOutcome, EnvironmentLinkRequest, EnvironmentTakenReason,
};
use sigo_service_client::signing::{
    CHANNEL_KEY_CERTIFICATE_LIFETIME_MS, ChannelKeyCertificate, EnvironmentSigner,
    environment_link_message,
};
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_store::open_query_only_existing;
use tokio::sync::watch;
use uuid::Uuid;

use crate::relay_link::RelayState;

const ENVIRONMENT_DB_FILE: &str = "environment.sqlite";
const ACCOUNT_LINK_LOCK_FILE: &str = "account-link.lock";
const LOCAL_ENV_ID_FILE: &str = "local-environment-id";
const COMPUTER_NAME_MAX_LEN: usize = 64;
const ROTATE_BEFORE_MS: i64 = 86_400_000;
const LINK_TIMEOUT: Duration = Duration::from_secs(10);

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn ensure_state_dir(state_dir: &Path) -> Result<(), String> {
    if state_dir.exists() {
        return Ok(());
    }
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o700);
    builder
        .create(state_dir)
        .map_err(|err| format!("failed to create state directory: {err}"))
}

fn open_environment_db_rw(state_dir: &Path) -> Result<Connection, String> {
    ensure_state_dir(state_dir)?;
    let conn = Connection::open(state_dir.join(ENVIRONMENT_DB_FILE))
        .map_err(|err| format!("failed to open environment.sqlite: {err}"))?;
    let _ = conn.busy_timeout(Duration::from_secs(5));
    Ok(conn)
}

/// Resolves this Computer's display name: valid `SIGO_COMPUTER_NAME` override, else normalized hostname.
pub fn resolve_environment_name() -> String {
    if let Ok(raw) = std::env::var("SIGO_COMPUTER_NAME") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && !trimmed.bytes().any(|b| b <= 0x1f || b == 0x7f) {
            return trimmed.chars().take(COMPUTER_NAME_MAX_LEN).collect();
        }
    }
    let raw_host = read_hostname();
    let normalized: String = raw_host
        .trim()
        .chars()
        .take(COMPUTER_NAME_MAX_LEN)
        .collect();
    if normalized.is_empty() {
        "Sigo".to_owned()
    } else {
        normalized
    }
}

fn read_hostname() -> String {
    #[cfg(unix)]
    {
        let mut buf = [0u8; 256];
        // SAFETY: `buf` is a valid writable buffer of `buf.len()` bytes.
        let rc = unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) };
        if rc == 0 {
            let len = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
            if let Ok(s) = std::str::from_utf8(&buf[..len])
                && !s.trim().is_empty()
            {
                return s.trim().to_owned();
            }
        }
    }
    std::env::var("HOSTNAME").unwrap_or_else(|_| "Sigo".to_owned())
}

/// Reads the persisted `environment.id` from `environment.sqlite` without creating files.
pub fn read_environment_id_if_exists(state_dir: &Path) -> Option<String> {
    let db_path = state_dir.join(ENVIRONMENT_DB_FILE);
    if !db_path.exists() {
        return None;
    }
    let conn = open_query_only_existing(&db_path, -1024, Duration::from_secs(2)).ok()?;
    conn.query_row(
        "SELECT id FROM environment WHERE singleton = 1",
        [],
        |row| row.get(0),
    )
    .ok()
}

/// Loads or creates the canonical `environment.id` in `environment.sqlite`.
/// If `local-environment-id` already holds a valid UUID from an earlier unlinked run, adopts it so
/// the local workbench Environment ID stays stable across linking.
pub fn load_or_create_environment_id(state_dir: &Path) -> Result<String, String> {
    if let Some(existing) = read_environment_id_if_exists(state_dir)
        && !existing.is_empty()
    {
        return Ok(existing);
    }

    let seed = fs::read_to_string(state_dir.join(LOCAL_ENV_ID_FILE))
        .ok()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| Uuid::parse_str(s).is_ok())
        .unwrap_or_else(|| Uuid::new_v4().to_string());

    let conn = open_environment_db_rw(state_dir)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS environment (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            id TEXT NOT NULL
        );",
    )
    .map_err(|err| err.to_string())?;
    conn.execute(
        "INSERT OR IGNORE INTO environment (singleton, id) VALUES (1, ?1)",
        params![seed],
    )
    .map_err(|err| err.to_string())?;
    conn.query_row(
        "SELECT id FROM environment WHERE singleton = 1",
        [],
        |row| row.get(0),
    )
    .map_err(|err| err.to_string())
}

fn load_or_create_relay_identity(state_dir: &Path) -> Result<EnvironmentSigner, String> {
    let conn = open_environment_db_rw(state_dir)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS relay_identity (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            secret BLOB NOT NULL,
            public TEXT NOT NULL
        );",
    )
    .map_err(|err| err.to_string())?;

    let existing = conn
        .query_row(
            "SELECT secret FROM relay_identity WHERE singleton = 1",
            [],
            |row| row.get(0).map(SecretBytes::new),
        )
        .ok();
    if let Some(secret) = existing {
        return EnvironmentSigner::from_pkcs8(secret.expose_secret())
            .map_err(|err| err.to_string());
    }

    let generated = EnvironmentSigner::generate().map_err(|err| err.to_string())?;
    conn.execute(
        "INSERT OR IGNORE INTO relay_identity (singleton, secret, public) VALUES (1, ?1, ?2)",
        params![
            generated.pkcs8_der().expose_secret(),
            generated.public_key_b64u()
        ],
    )
    .map_err(|err| err.to_string())?;

    let stored_secret = conn
        .query_row(
            "SELECT secret FROM relay_identity WHERE singleton = 1",
            [],
            |row| row.get(0).map(SecretBytes::new),
        )
        .map_err(|err| err.to_string())?;
    EnvironmentSigner::from_pkcs8(stored_secret.expose_secret()).map_err(|err| err.to_string())
}

fn load_or_create_channel_key_certificate(
    state_dir: &Path,
    environment_id: &str,
    identity: &EnvironmentSigner,
) -> Result<ChannelKeyCertificate, String> {
    let conn = open_environment_db_rw(state_dir)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS relay_channel_keys (
            identity_pin TEXT NOT NULL,
            not_after INTEGER NOT NULL,
            secret BLOB NOT NULL,
            certificate TEXT NOT NULL,
            PRIMARY KEY (identity_pin, not_after)
        );",
    )
    .map_err(|err| err.to_string())?;

    let now = now_unix_ms();
    let pin = identity.public_key_b64u();
    let rotate_at = now + ROTATE_BEFORE_MS;
    let _ = conn.execute(
        "DELETE FROM relay_channel_keys WHERE not_after <= ?1",
        params![now],
    );

    let existing: Option<(i64, String)> = conn
        .query_row(
            "SELECT not_after, certificate FROM relay_channel_keys
             WHERE identity_pin = ?1 AND not_after > ?2
             ORDER BY not_after DESC LIMIT 1",
            params![pin, now],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok();

    if let Some((not_after, cert_json)) = existing
        && not_after > rotate_at
        && let Ok(cert) = serde_json::from_str::<ChannelKeyCertificate>(&cert_json)
    {
        return Ok(cert);
    }

    let channel_key = EnvironmentSigner::generate().map_err(|err| err.to_string())?;
    let cert = ChannelKeyCertificate::sign(
        identity,
        environment_id,
        channel_key.public_key_b64u(),
        now + CHANNEL_KEY_CERTIFICATE_LIFETIME_MS,
    )
    .map_err(|err| err.to_string())?;
    let cert_json = serde_json::to_string(&cert).map_err(|err| err.to_string())?;
    conn.execute(
        "INSERT INTO relay_channel_keys (identity_pin, not_after, secret, certificate)
         SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (
             SELECT 1 FROM relay_channel_keys WHERE identity_pin = ?1 AND not_after > ?5
         )",
        params![
            pin,
            cert.not_after,
            channel_key.pkcs8_der().expose_secret(),
            cert_json,
            rotate_at
        ],
    )
    .map_err(|err| err.to_string())?;

    let latest_json: String = conn
        .query_row(
            "SELECT certificate FROM relay_channel_keys
             WHERE identity_pin = ?1 AND not_after > ?2
             ORDER BY not_after DESC LIMIT 1",
            params![pin, now],
            |row| row.get(0),
        )
        .map_err(|err| err.to_string())?;
    serde_json::from_str(&latest_json).map_err(|err| err.to_string())
}

fn save_local_account_link(
    state_dir: &Path,
    service: &str,
    account_id: &str,
    account_name: Option<&str>,
) -> Result<(), String> {
    let conn = open_environment_db_rw(state_dir)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS account_link (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            service TEXT NOT NULL,
            account_id TEXT NOT NULL,
            linked_at INTEGER NOT NULL,
            unlinked_at INTEGER,
            account_name TEXT
        );",
    )
    .map_err(|err| err.to_string())?;
    let trimmed_name = account_name.map(str::trim).filter(|s| !s.is_empty());
    conn.execute(
        "INSERT INTO account_link (singleton, service, account_id, linked_at, unlinked_at, account_name)
         VALUES (1, ?1, ?2, ?3, NULL, ?4)
         ON CONFLICT (singleton) DO UPDATE SET
           service = excluded.service,
           account_id = excluded.account_id,
           linked_at = max(account_link.linked_at + 1, excluded.linked_at),
           unlinked_at = NULL,
           account_name = excluded.account_name",
        params![service, account_id, now_unix_ms(), trimmed_name],
    )
    .map_err(|err| err.to_string())?;
    Ok(())
}

fn acquire_account_link_lock(state_dir: &Path) -> Result<Connection, String> {
    ensure_state_dir(state_dir)?;
    let conn = Connection::open(state_dir.join(ACCOUNT_LINK_LOCK_FILE))
        .map_err(|err| format!("failed to open account-link.lock: {err}"))?;
    let _ = conn.busy_timeout(Duration::from_millis(0));
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
        match conn.execute_batch("BEGIN IMMEDIATE") {
            Ok(()) => return Ok(conn),
            Err(rusqlite::Error::SqliteFailure(err, _))
                if err.code == SqliteErrorCode::DatabaseBusy && Instant::now() < deadline =>
            {
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(err) => return Err(format!("failed to acquire account link lock: {err}")),
        }
    }
}

fn read_active_linked_info(state_dir: &Path) -> Option<LinkedAccountInfo> {
    let db_path = state_dir.join(ENVIRONMENT_DB_FILE);
    if !db_path.exists() {
        return None;
    }
    let conn = open_query_only_existing(&db_path, -1024, Duration::from_secs(2)).ok()?;
    let has_table: bool = conn
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'account_link'",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !has_table {
        return None;
    }
    let mut has_account_name = false;
    if let Ok(mut stmt) = conn.prepare("PRAGMA table_info(account_link)")
        && let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(1))
    {
        for col in rows.flatten() {
            if col == "account_name" {
                has_account_name = true;
            }
        }
    }
    let sql = if has_account_name {
        "SELECT service, account_id, unlinked_at, account_name FROM account_link WHERE singleton = 1"
    } else {
        "SELECT service, account_id, unlinked_at, NULL FROM account_link WHERE singleton = 1"
    };
    let (service, account_id, unlinked_at, account_name): (
        String,
        String,
        Option<i64>,
        Option<String>,
    ) = conn
        .query_row(sql, [], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .ok()?;
    if unlinked_at.is_some() {
        return None;
    }
    Some(LinkedAccountInfo {
        service,
        account_id,
        account_name: account_name.filter(|s| !s.is_empty()),
    })
}

#[derive(Debug, Clone)]
enum RegistrationResult {
    Linked,
    QuotaReached(u32),
    EnvironmentTaken(Option<String>),
    Failed,
}

fn finished_login(service: &str, result: RegistrationResult) -> AccountLinkLogin {
    match result {
        RegistrationResult::Linked => AccountLinkLogin {
            state: "linked".to_owned(),
            service: service.to_owned(),
            user_code: None,
            verification_uri: None,
            expires_at_ms: None,
            quota: None,
            reason: None,
        },
        RegistrationResult::QuotaReached(quota) => AccountLinkLogin {
            state: "quota_reached".to_owned(),
            service: service.to_owned(),
            user_code: None,
            verification_uri: None,
            expires_at_ms: None,
            quota: Some(quota),
            reason: None,
        },
        RegistrationResult::EnvironmentTaken(reason) => AccountLinkLogin {
            state: "environment_taken".to_owned(),
            service: service.to_owned(),
            user_code: None,
            verification_uri: None,
            expires_at_ms: None,
            quota: None,
            reason,
        },
        RegistrationResult::Failed => AccountLinkLogin {
            state: "failed".to_owned(),
            service: service.to_owned(),
            user_code: None,
            verification_uri: None,
            expires_at_ms: None,
            quota: None,
            reason: None,
        },
    }
}

fn terminal_login(service: &str, state: &str) -> AccountLinkLogin {
    AccountLinkLogin {
        state: state.to_owned(),
        service: service.to_owned(),
        user_code: None,
        verification_uri: None,
        expires_at_ms: None,
        quota: None,
        reason: None,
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
    round: Mutex<RoundState>,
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
        Self {
            inner: Arc::new(AccountLinkerInner {
                state_dir,
                relay_state,
                shutdown,
                round: Mutex::new(RoundState {
                    round_id: 0,
                    login: None,
                    cancel_tx: None,
                }),
            }),
        }
    }

    pub fn local_environment(&self) -> GetLocalEnvironmentResponse {
        let id = load_or_create_environment_id(&self.inner.state_dir)
            .unwrap_or_else(|_| Uuid::new_v4().to_string());
        let name = resolve_environment_name();
        GetLocalEnvironmentResponse { id, name }
    }

    pub fn status(&self) -> GetAccountLinkStatusResponse {
        // Hold the round lock while reading the persisted account_link row so callers never
        // observe a torn snapshot where SQLite reflects a newly linked account while `login`
        // is still `pending`.
        let guard = self.inner.round.lock().expect("account link lock poisoned");
        let linked = read_active_linked_info(&self.inner.state_dir);
        let login = guard.login.clone();
        drop(guard);
        GetAccountLinkStatusResponse { linked, login }
    }

    fn begin_round(&self, service: &str) -> (u64, watch::Receiver<bool>) {
        let mut guard = self.inner.round.lock().expect("account link lock poisoned");
        if let Some(prev) = guard.cancel_tx.take() {
            let _ = prev.send(true);
        }
        guard.round_id = guard.round_id.saturating_add(1);
        let round_id = guard.round_id;
        let (tx, rx) = watch::channel(false);
        guard.cancel_tx = Some(tx);
        guard.login = Some(AccountLinkLogin {
            state: "pending".to_owned(),
            service: service.to_owned(),
            user_code: None,
            verification_uri: None,
            expires_at_ms: None,
            quota: None,
            reason: None,
        });
        (round_id, rx)
    }

    fn set_login_if_current(&self, round_id: u64, next: AccountLinkLogin) {
        let mut guard = self.inner.round.lock().expect("account link lock poisoned");
        if guard.round_id == round_id {
            guard.login = Some(next);
        }
    }

    /// Handles `CoreManagementService/LinkAccount` (`/api/account/link`):
    /// - When `bearer` is provided (Desktop PKCE session): registers synchronously and returns final status.
    /// - When `bearer` is absent (Local workbench): requests a device code, returns immediately with
    ///   `user_code` + `verification_uri`, and polls in the background.
    pub async fn link(
        &self,
        service_raw: &str,
        bearer: Option<&str>,
    ) -> Result<LinkAccountResponse, AccountLinkError> {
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
            let (round_id, cancel_rx) = self.begin_round(&service_str);
            let result = self
                .register_with_bearer(round_id, &origin, token, cancel_rx)
                .await;
            let is_linked = matches!(result, RegistrationResult::Linked);
            self.set_login_if_current(round_id, finished_login(&service_str, result));
            if is_linked {
                self.inner.relay_state.notify_link_changed();
            }
            let status = self.status();
            return Ok(LinkAccountResponse {
                linked: status.linked,
                login: status.login,
            });
        }

        // Device-code flow (Local workbench): obtain user_code first, then poll in background.
        let (round_id, mut cancel_rx) = self.begin_round(&service_str);
        let client = match ServiceClient::with_timeout(origin.clone(), LINK_TIMEOUT) {
            Ok(c) => c,
            Err(_) => {
                self.set_login_if_current(round_id, terminal_login(&service_str, "failed"));
                let status = self.status();
                return Ok(LinkAccountResponse {
                    linked: status.linked,
                    login: status.login,
                });
            }
        };

        let code = match client.request_device_code().await {
            Ok(code) => code,
            Err(_) => {
                self.set_login_if_current(round_id, terminal_login(&service_str, "failed"));
                let status = self.status();
                return Ok(LinkAccountResponse {
                    linked: status.linked,
                    login: status.login,
                });
            }
        };

        let expires_at_ms = now_unix_ms().saturating_add((code.expires_in as i64) * 1_000);
        let verification_uri = if !code.verification_uri_complete.is_empty() {
            code.verification_uri_complete.clone()
        } else {
            code.verification_uri.clone()
        };
        self.set_login_if_current(
            round_id,
            AccountLinkLogin {
                state: "pending".to_owned(),
                service: service_str.clone(),
                user_code: Some(code.user_code.clone()),
                verification_uri: Some(verification_uri),
                expires_at_ms: Some(expires_at_ms),
                quota: None,
                reason: None,
            },
        );

        let linker = self.clone();
        let mut shutdown_rx = self.inner.shutdown.clone();
        let device_code = code.device_code;
        let initial_interval = code.interval.max(1);
        tokio::spawn(async move {
            let mut interval_secs = initial_interval;
            let deadline = Instant::now() + Duration::from_secs(code.expires_in.max(1));
            loop {
                if Instant::now() >= deadline {
                    linker.set_login_if_current(round_id, terminal_login(&service_str, "expired"));
                    return;
                }
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(interval_secs)) => {}
                    _ = cancel_rx.wait_for(|&c| c) => return,
                    _ = shutdown_rx.wait_for(|&s| s) => return,
                }
                if *cancel_rx.borrow() || *shutdown_rx.borrow() {
                    return;
                }
                match client.poll_device_token(device_code.expose_secret()).await {
                    Ok(DeviceTokenPoll::AuthorizationPending) => continue,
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
                            .set_login_if_current(round_id, terminal_login(&service_str, "denied"));
                        return;
                    }
                    Ok(DeviceTokenPoll::ExpiredToken) => {
                        linker.set_login_if_current(
                            round_id,
                            terminal_login(&service_str, "expired"),
                        );
                        return;
                    }
                    Ok(DeviceTokenPoll::Token(access_token)) => {
                        let result = linker
                            .register_with_bearer(
                                round_id,
                                &origin,
                                access_token.expose_secret(),
                                cancel_rx.clone(),
                            )
                            .await;
                        if !*cancel_rx.borrow() && !*shutdown_rx.borrow() {
                            let is_linked = matches!(result, RegistrationResult::Linked);
                            linker.set_login_if_current(
                                round_id,
                                finished_login(&service_str, result),
                            );
                            if is_linked {
                                linker.inner.relay_state.notify_link_changed();
                            }
                        }
                        let _ = client.sign_out(access_token.expose_secret()).await;
                        return;
                    }
                    Err(_) => {
                        linker
                            .set_login_if_current(round_id, terminal_login(&service_str, "failed"));
                        return;
                    }
                }
            }
        });

        let status = self.status();
        Ok(LinkAccountResponse {
            linked: status.linked,
            login: status.login,
        })
    }

    async fn register_with_bearer(
        &self,
        round_id: u64,
        origin: &ServiceOrigin,
        bearer: &str,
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

        let state_dir = self.inner.state_dir.clone();
        let Ok(environment_id) = load_or_create_environment_id(&state_dir) else {
            return RegistrationResult::Failed;
        };
        let Ok(identity) = load_or_create_relay_identity(&state_dir) else {
            return RegistrationResult::Failed;
        };
        let proof_msg = environment_link_message(origin.as_str(), &account.id, &environment_id);
        let Ok(proof) = identity.sign_b64u(proof_msg.as_bytes()) else {
            return RegistrationResult::Failed;
        };

        let lock_dir = state_dir.clone();
        let Ok(Ok(_lock)) =
            tokio::task::spawn_blocking(move || acquire_account_link_lock(&lock_dir)).await
        else {
            return RegistrationResult::Failed;
        };

        let Ok(cert) =
            load_or_create_channel_key_certificate(&state_dir, &environment_id, &identity)
        else {
            return RegistrationResult::Failed;
        };

        let computer_name = resolve_environment_name();
        let outcome = match client
            .link_environment(
                bearer,
                &EnvironmentLinkRequest {
                    environment_id: environment_id.clone(),
                    public_key: identity.public_key_b64u().to_owned(),
                    name: computer_name,
                    proof,
                    channel_key_certificate: Some(cert),
                },
            )
            .await
        {
            Ok(outcome) => outcome,
            Err(_) => return RegistrationResult::Failed,
        };

        match outcome {
            EnvironmentLinkOutcome::Linked { .. } => {
                let display_name = if account.name.trim().is_empty() {
                    account.email.as_str()
                } else {
                    account.name.as_str()
                };
                let mut guard = self.inner.round.lock().expect("account link lock poisoned");
                if save_local_account_link(
                    &state_dir,
                    origin.as_str(),
                    &account.id,
                    Some(display_name),
                )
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
                RegistrationResult::QuotaReached(quota.min(u64::from(u32::MAX)) as u32)
            }
            EnvironmentLinkOutcome::EnvironmentTaken { reason } => {
                let reason_str = reason.map(|r| match r {
                    EnvironmentTakenReason::OtherAccount => "other_account".to_owned(),
                    EnvironmentTakenReason::KeyChanged => "key_changed".to_owned(),
                });
                RegistrationResult::EnvironmentTaken(reason_str)
            }
            EnvironmentLinkOutcome::UnlinkPending | EnvironmentLinkOutcome::LinkPending => {
                RegistrationResult::Failed
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::paths::ensure_private_socket_dir;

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
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            for _ in 0..8 {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = vec![0u8; 8192];
                let n = stream.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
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
        (format!("http://127.0.0.1:{}", addr.port()), handle)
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

        let local = linker.local_environment();
        assert_eq!(local.id, existing_id);
        assert!(!local.name.is_empty());

        let before = linker.status();
        assert!(before.linked.is_none());
        assert!(before.login.is_none());

        let linked = linker.link(&origin, Some("session-bearer")).await.unwrap();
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
        assert_eq!(read_environment_id_if_exists(&dir), Some(existing_id));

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

        assert!(linker.link("not a url", Some("tok")).await.is_err());

        let res = linker.link(&origin, Some("session-bearer")).await.unwrap();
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

        let started = linker.link(&origin, None).await.unwrap();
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
            let cur = linker.status();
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
