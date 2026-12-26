//! Rust-owned coordination between the Account Service and this Computer's Access authority.

use crate::binding_id::JsId;
use sigo_types::id::{AccountId, DeviceId, EnvironmentId};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use nsh_core::prelude::JsObject;
use qrcodegen::{QrCode, QrCodeEcc};
use sigo_daemon_client::{IssuedAddDeviceCode, LocalDaemonClient, OwnerAddDeviceStatus};
use sigo_service_client::account::AddDeviceLogin;
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, SystemClock, UnixMs};
use tokio::sync::{Notify, watch};
use tokio_util::sync::CancellationToken;
use unicode_general_category::{GeneralCategory, get_general_category};

use crate::{AccountController, ShellRuntime, WorkbenchManager};

const HOST_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_AUTOMATIC_STATUS_FAILURES: u8 = 3;
const OWNER_TICKET_RETENTION_MS: i64 = 60 * 60 * 1_000;

#[derive(Clone, PartialEq, JsObject)]
pub struct PhonePairingTarget {
    pub account: String,
    pub service: String,
    pub computer: String,
}

#[derive(Clone, Default, PartialEq, JsObject)]
#[prop(tag = "phase")]
pub enum PhonePairingSnapshot {
    #[default]
    Checking,
    SignedOut,
    SessionExpired,
    LinkRequired,
    AccountMismatch,
    HostUnavailable,
    Reconnecting {
        target: PhonePairingTarget,
        approval_pending: bool,
        retry_available: bool,
    },
    OutcomeUnavailable {
        target: PhonePairingTarget,
    },
    ServiceUnavailable,
    UpdateRequired,
    Failed,
    Expired {
        target: PhonePairingTarget,
    },
    Denied {
        target: PhonePairingTarget,
    },
    Cancelled {
        target: PhonePairingTarget,
    },
    Revoked {
        target: PhonePairingTarget,
    },
    Pending {
        target: PhonePairingTarget,
        device_id: JsId<DeviceId>,
        device_name: String,
        code: String,
        expires_at_ms: i64,
    },
    Ready {
        target: PhonePairingTarget,
    },
    Creating {
        target: PhonePairingTarget,
    },
    Waiting {
        target: PhonePairingTarget,
        modules: Vec<String>,
        expires_at_ms: i64,
    },
    Added {
        target: PhonePairingTarget,
        device_name: String,
    },
}

enum PairingFailure {
    SignedOut,
    SessionExpired,
    LinkRequired,
    AccountMismatch,
    HostUnavailable,
    ServiceUnavailable,
    Failed,
}

impl From<PairingFailure> for PhonePairingSnapshot {
    fn from(failure: PairingFailure) -> Self {
        match failure {
            PairingFailure::SignedOut => Self::SignedOut,
            PairingFailure::SessionExpired => Self::SessionExpired,
            PairingFailure::LinkRequired => Self::LinkRequired,
            PairingFailure::AccountMismatch => Self::AccountMismatch,
            PairingFailure::HostUnavailable => Self::HostUnavailable,
            PairingFailure::ServiceUnavailable => Self::ServiceUnavailable,
            PairingFailure::Failed => Self::Failed,
        }
    }
}

#[derive(Clone, PartialEq, Eq)]
struct Scope {
    account_id: AccountId,
    origin: ServiceOrigin,
    state_dir: PathBuf,
    environment_id: EnvironmentId,
}

struct AccountSession {
    id: AccountId,
    name: String,
    provider: String,
    origin: ServiceOrigin,
    client: ServiceClient,
    bearer: SecretString,
}

struct PairingContext {
    scope: Scope,
    target: PhonePairingTarget,
    session: AccountSession,
    host: PairingHost,
}

// This flow owns its socket. Even a cancelled prerequisite check must retire the session.
pub(crate) struct PairingHost {
    pub client: LocalDaemonClient,
}

impl PairingHost {
    pub(crate) async fn connect(
        state_dir: &std::path::Path,
    ) -> Result<Self, sigo_daemon_client::LocalClientError> {
        let host = Self {
            client: LocalDaemonClient::connect(state_dir, HOST_TIMEOUT).await?,
        };
        host.client
            .hello(env!("CARGO_PKG_VERSION"), Vec::new(), HOST_TIMEOUT)
            .await?;
        Ok(host)
    }
}

impl Drop for PairingHost {
    fn drop(&mut self) {
        self.client.close();
    }
}

struct Active {
    views: usize,
    generation: u64,
    stop: CancellationToken,
    ready: Option<Scope>,
    retry_status: Arc<Notify>,
}

#[derive(Clone)]
pub(crate) struct PhonePairing {
    state: Arc<Mutex<Active>>,
    updates: watch::Sender<PhonePairingSnapshot>,
    account: AccountController,
    workbench: WorkbenchManager,
}

enum Intent {
    Refresh,
    Link,
    Create,
}

impl PhonePairing {
    pub(crate) fn new(account: AccountController, workbench: WorkbenchManager) -> Self {
        Self {
            state: Arc::new(Mutex::new(Active {
                views: 0,
                generation: 0,
                stop: CancellationToken::new(),
                ready: None,
                retry_status: Arc::new(Notify::new()),
            })),
            updates: watch::channel(PhonePairingSnapshot::Checking).0,
            account,
            workbench,
        }
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<PhonePairingSnapshot> {
        self.updates.subscribe()
    }

    pub(crate) fn open(&self, runtime: &ShellRuntime) {
        let first = {
            let mut active = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            active.views += 1;
            active.views == 1
        };
        if first {
            self.start(runtime, Intent::Refresh);
        }
    }

    pub(crate) fn close(&self) {
        let mut active = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        active.views = active.views.saturating_sub(1);
        if active.views == 0 {
            active.stop.cancel();
            active.ready = None;
            self.updates.send_replace(PhonePairingSnapshot::Checking);
        }
    }

    pub(crate) fn refresh(&self, runtime: &ShellRuntime) {
        self.start(runtime, Intent::Refresh);
    }

    pub(crate) fn retry_status(&self) {
        let active = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if matches!(
            *self.updates.borrow(),
            PhonePairingSnapshot::Reconnecting {
                retry_available: true,
                ..
            }
        ) {
            active.retry_status.notify_one();
        }
    }

    pub(crate) fn link(&self, runtime: &ShellRuntime) {
        self.start(runtime, Intent::Link);
    }

    pub(crate) fn create(&self, runtime: &ShellRuntime) {
        self.start(runtime, Intent::Create);
    }

    pub(crate) async fn approve(
        &self,
        device_id: DeviceId,
        code: String,
        expires_at_ms: i64,
    ) -> bool {
        let (scope, stop) = {
            let active = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let Some(scope) = active.ready.clone() else {
                return false;
            };
            let snapshot = self.updates.borrow();
            let PhonePairingSnapshot::Pending {
                device_id: current_id,
                code: current_code,
                expires_at_ms: current_expiry,
                ..
            } = &*snapshot
            else {
                return false;
            };
            if current_id.as_ref() != &device_id
                || current_code != &code
                || *current_expiry != expires_at_ms
            {
                return false;
            }
            (scope, active.stop.clone())
        };
        let context = tokio::select! {
            () = stop.cancelled() => return false,
            context = self.context(false) => context,
        };
        let Ok(context) = context else { return false };
        if context.scope != scope || stop.is_cancelled() {
            return false;
        }
        context
            .host
            .client
            .approve_reviewed_device(&device_id, code, expires_at_ms, HOST_TIMEOUT)
            .await
            .is_ok_and(|response| response.done)
    }

    fn start(&self, runtime: &ShellRuntime, intent: Intent) {
        let (generation, stop, retry_status, confirmed) = {
            let mut active = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if active.views == 0 {
                return;
            }
            let confirmed = match (&intent, &*self.updates.borrow()) {
                (
                    Intent::Create,
                    PhonePairingSnapshot::Ready { target }
                    | PhonePairingSnapshot::Expired { target }
                    | PhonePairingSnapshot::Denied { target }
                    | PhonePairingSnapshot::Cancelled { target }
                    | PhonePairingSnapshot::Revoked { target },
                ) => {
                    let Some(scope) = active.ready.take() else {
                        return;
                    };
                    Some((scope, target.clone()))
                }
                (Intent::Link, PhonePairingSnapshot::LinkRequired) | (Intent::Refresh, _) => None,
                (Intent::Create | Intent::Link, _) => return,
            };
            active.stop.cancel();
            active.generation += 1;
            active.stop = CancellationToken::new();
            active.retry_status = Arc::new(Notify::new());
            active.ready = None;
            let snapshot =
                confirmed
                    .as_ref()
                    .map_or(PhonePairingSnapshot::Checking, |(_, target)| {
                        PhonePairingSnapshot::Creating {
                            target: target.clone(),
                        }
                    });
            self.updates.send_replace(snapshot);
            (
                active.generation,
                active.stop.clone(),
                Arc::clone(&active.retry_status),
                confirmed,
            )
        };

        let flow = self.clone();
        runtime.spawn_tracked(async move {
            let result = tokio::select! {
                () = stop.cancelled() => return,
                result = flow.context(matches!(intent, Intent::Link)) => result,
            };
            match (result, confirmed) {
                (Ok(context), Some((scope, target)))
                    if context.scope == scope && context.target == target =>
                {
                    flow.issue(generation, &stop, &retry_status, context).await;
                }
                (Ok(context), _) => flow.ready(generation, &context),
                (Err(failure), _) => flow.publish(generation, failure.into(), None),
            }
        });
    }

    fn publish(&self, generation: u64, snapshot: PhonePairingSnapshot, scope: Option<Scope>) {
        let mut active = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if active.generation == generation && !active.stop.is_cancelled() {
            active.ready = scope;
            self.updates.send_replace(snapshot);
        }
    }

    fn ready(&self, generation: u64, context: &PairingContext) {
        self.publish(
            generation,
            PhonePairingSnapshot::Ready {
                target: context.target.clone(),
            },
            Some(context.scope.clone()),
        );
    }

    async fn session(&self) -> Result<AccountSession, PairingFailure> {
        let snapshot = self.account.snapshot();
        if snapshot.phase != "signedIn" {
            return Err(PairingFailure::SignedOut);
        }
        let origin = ServiceOrigin::parse(&snapshot.service_origin)
            .map_err(|_| PairingFailure::ServiceUnavailable)?;
        let bearer = self
            .account
            .session_bearer()
            .await
            .map_err(|_| PairingFailure::SessionExpired)?;
        let client =
            ServiceClient::new(origin.clone()).map_err(|_| PairingFailure::ServiceUnavailable)?;
        let signed_in = client
            .get_session(bearer.expose_secret())
            .await
            .map_err(|error| account_failure(&error))?
            .filter(|session| Some(&session.user.id) == snapshot.account_id.as_ref())
            .ok_or(PairingFailure::SessionExpired)?;
        Ok(AccountSession {
            id: signed_in.user.id,
            name: signed_in.user.name,
            provider: snapshot.provider,
            origin,
            client,
            bearer,
        })
    }

    async fn context(&self, link: bool) -> Result<PairingContext, PairingFailure> {
        let session = self.session().await?;
        let state_dir = self.workbench.state_dir();
        let host = PairingHost::connect(&state_dir)
            .await
            .map_err(|_| PairingFailure::HostUnavailable)?;
        let local = host
            .client
            .local_computer_identity(HOST_TIMEOUT)
            .await
            .map_err(|_| PairingFailure::HostUnavailable)?;
        let link_status = host
            .client
            .local_account_link(HOST_TIMEOUT)
            .await
            .map_err(|_| PairingFailure::HostUnavailable)?;
        let linked = if link && link_status.is_none() {
            host.client
                .link_local_account(
                    session.origin.as_str(),
                    session.bearer.expose_secret(),
                    Duration::from_secs(25),
                )
                .await
                .map_err(|_| PairingFailure::ServiceUnavailable)?
        } else {
            link_status
        }
        .ok_or(if link {
            PairingFailure::Failed
        } else {
            PairingFailure::LinkRequired
        })?;
        if linked.service != session.origin.as_str() || linked.account_id != session.id {
            return Err(PairingFailure::AccountMismatch);
        }
        let scope = Scope {
            account_id: session.id.clone(),
            origin: session.origin.clone(),
            state_dir,
            environment_id: local.id,
        };
        let target = PhonePairingTarget {
            account: display_label(&session.name, "Sigo account"),
            service: session.origin.host().to_owned(),
            computer: display_label(&local.name, "This computer"),
        };
        if !self.is_current(&scope) {
            return Err(PairingFailure::Failed);
        }
        Ok(PairingContext {
            scope,
            target,
            session,
            host,
        })
    }

    fn is_current(&self, scope: &Scope) -> bool {
        let active = self.account.snapshot();
        active.phase == "signedIn"
            && active.account_id.as_ref() == Some(&scope.account_id)
            && active.service_origin == scope.origin.as_str()
            && self.workbench.state_dir() == scope.state_dir
    }

    async fn issue(
        &self,
        generation: u64,
        stop: &CancellationToken,
        retry_status: &Notify,
        context: PairingContext,
    ) {
        use PhonePairingSnapshot as View;
        let confirmed = tokio::select! {
            () = stop.cancelled() => return,
            confirmed = self.account.confirm_phone_pairing(&context.scope.account_id, &context.scope.origin) => confirmed,
        };
        if !confirmed {
            self.ready(generation, &context);
            return;
        }

        // Revalidate the confirmed scope after waiting for the native confirmation sheet.
        let fresh = tokio::select! {
            () = stop.cancelled() => return,
            result = self.context(false) => result,
        };
        let context = match fresh {
            Ok(fresh) if fresh.scope == context.scope && fresh.target == context.target => fresh,
            Ok(fresh) => {
                self.ready(generation, &fresh);
                return;
            }
            Err(failure) => {
                self.publish(generation, failure.into(), None);
                return;
            }
        };
        let session = &context.session;
        // Once a credential can have been issued, await the responses even after dismissal.
        // Each credential is cancelled using the original client and authority.
        let login = match session
            .client
            .issue_add_device_login(session.bearer.expose_secret())
            .await
        {
            Ok(login) => login,
            Err(error) => {
                self.publish(generation, account_failure(&error).into(), None);
                return;
            }
        };
        if !stop.is_cancelled() && self.is_current(&context.scope) {
            match context
                .host
                .client
                .issue_add_device_code(HOST_TIMEOUT)
                .await
            {
                Ok(ticket) => {
                    let result = self
                        .wait_for_access(generation, stop, retry_status, &context, &login, &ticket)
                        .await;
                    let added = matches!(result, Some(View::Added { .. }));
                    if let Some(result) = result {
                        let scope = matches!(
                            result,
                            View::Expired { .. }
                                | View::Denied { .. }
                                | View::Cancelled { .. }
                                | View::Revoked { .. }
                        )
                        .then(|| context.scope.clone());
                        self.publish(generation, result, scope);
                    }
                    if !added
                        && context
                            .host
                            .client
                            .cancel_add_device_code(&ticket.code, HOST_TIMEOUT)
                            .await
                            .is_err()
                        && let Some(host) = reconnect_host(&context.scope).await
                    {
                        let _ = host
                            .client
                            .cancel_add_device_code(&ticket.code, HOST_TIMEOUT)
                            .await;
                    }
                }
                Err(_) => self.publish(generation, View::HostUnavailable, None),
            }
        } else if !stop.is_cancelled() {
            self.publish(generation, View::Failed, None);
        }
        let _ = session
            .client
            .cancel_add_device_login(session.bearer.expose_secret(), login.token.expose_secret())
            .await;
    }

    async fn wait_for_access(
        &self,
        generation: u64,
        stop: &CancellationToken,
        retry_status: &Notify,
        context: &PairingContext,
        login: &AddDeviceLogin,
        ticket: &IssuedAddDeviceCode,
    ) -> Option<PhonePairingSnapshot> {
        use PhonePairingSnapshot as View;
        let expires = UnixMs(login.expires_at.min(ticket.expires_at_ms));
        if stop.is_cancelled() {
            return None;
        }
        if !self.is_current(&context.scope) {
            return Some(View::Failed);
        }
        if !ticket.policy_enforced {
            return Some(View::UpdateRequired);
        }
        if expires <= SystemClock.now() {
            return Some(View::Expired {
                target: context.target.clone(),
            });
        }
        let Some(modules) = qr_modules(
            &context.scope,
            &context.target,
            &context.session.provider,
            login,
            ticket,
        ) else {
            return Some(View::Failed);
        };
        self.publish(
            generation,
            View::Waiting {
                target: context.target.clone(),
                modules: modules.clone(),
                expires_at_ms: expires.0,
            },
            None,
        );

        let mut awaiting_review = false;
        let mut failures = 0;
        let mut reconnected = None;
        let retain_until = UnixMs(ticket.expires_at_ms + OWNER_TICKET_RETENTION_MS);
        loop {
            let retry_available = failures >= MAX_AUTOMATIC_STATUS_FAILURES;
            let next_poll = if failures > 0 || awaiting_review {
                Duration::from_secs(1)
            } else {
                expires
                    .saturating_duration_since(SystemClock.now())
                    .min(Duration::from_secs(1))
            };
            let remaining = retain_until.saturating_duration_since(SystemClock.now());
            tokio::select! {
                () = stop.cancelled() => return None,
                () = tokio::time::sleep(remaining) => {
                    return Some(View::OutcomeUnavailable { target: context.target.clone() });
                }
                () = retry_status.notified(), if retry_available => failures = 1,
                () = tokio::time::sleep(next_poll), if !retry_available => {}
            }
            if !self.is_current(&context.scope) {
                return Some(View::Failed);
            }
            let status = tokio::select! {
                () = stop.cancelled() => return None,
                status = async {
                    if failures > 0 {
                        reconnected = reconnect_host(&context.scope).await;
                    }
                    let host = if failures == 0 {
                        Some(reconnected.as_ref().unwrap_or(&context.host))
                    } else {
                        reconnected.as_ref()
                    };
                    host?.client.get_add_device_code_status(&ticket.code, HOST_TIMEOUT).await.ok()
                } => status,
            };
            if !self.is_current(&context.scope) {
                return Some(View::Failed);
            }
            let Some(status) = status else {
                failures += 1;
                self.publish(
                    generation,
                    View::Reconnecting {
                        target: context.target.clone(),
                        approval_pending: awaiting_review,
                        retry_available: failures >= MAX_AUTOMATIC_STATUS_FAILURES,
                    },
                    None,
                );
                continue;
            };
            let recovered = failures > 0;
            failures = 0;
            match status {
                OwnerAddDeviceStatus::Redeemed { device_name } => {
                    return Some(View::Added {
                        target: context.target.clone(),
                        device_name,
                    });
                }
                OwnerAddDeviceStatus::Pending(approval) => {
                    let Ok(device_id) = approval.device_id.parse() else {
                        return Some(View::Reconnecting {
                            target: context.target.clone(),
                            approval_pending: true,
                            retry_available: true,
                        });
                    };
                    awaiting_review = true;
                    self.publish(
                        generation,
                        View::Pending {
                            target: context.target.clone(),
                            device_id,
                            device_name: display_label(&approval.name, "Your phone"),
                            code: approval.code,
                            expires_at_ms: approval.expires_at_ms,
                        },
                        Some(context.scope.clone()),
                    );
                }
                OwnerAddDeviceStatus::Denied => {
                    return Some(View::Denied {
                        target: context.target.clone(),
                    });
                }
                OwnerAddDeviceStatus::Cancelled => {
                    return Some(View::Cancelled {
                        target: context.target.clone(),
                    });
                }
                OwnerAddDeviceStatus::Revoked => {
                    return Some(View::Revoked {
                        target: context.target.clone(),
                    });
                }
                OwnerAddDeviceStatus::Waiting if SystemClock.now() < expires => {
                    if recovered {
                        self.publish(
                            generation,
                            View::Waiting {
                                target: context.target.clone(),
                                modules: modules.clone(),
                                expires_at_ms: expires.0,
                            },
                            None,
                        );
                    }
                }
                OwnerAddDeviceStatus::Waiting | OwnerAddDeviceStatus::Expired => {
                    return Some(View::Expired {
                        target: context.target.clone(),
                    });
                }
            }
        }
    }
}

async fn reconnect_host(scope: &Scope) -> Option<PairingHost> {
    let host = PairingHost::connect(&scope.state_dir).await.ok()?;
    let local = host
        .client
        .local_computer_identity(HOST_TIMEOUT)
        .await
        .ok()?;
    let link = host.client.local_account_link(HOST_TIMEOUT).await.ok()??;
    (local.id == scope.environment_id
        && link.service == scope.origin.as_str()
        && link.account_id == scope.account_id)
        .then_some(host)
}

fn account_failure(error: &ServiceError) -> PairingFailure {
    match error {
        ServiceError::Unauthorized => PairingFailure::SessionExpired,
        ServiceError::Http(_)
        | ServiceError::Status {
            status: 500..=599, ..
        } => PairingFailure::ServiceUnavailable,
        _ => PairingFailure::Failed,
    }
}

fn display_label(raw: &str, fallback: &str) -> String {
    let mut length = 0;
    let safe: String = raw
        .chars()
        .filter(|ch| {
            !matches!(
                get_general_category(*ch),
                GeneralCategory::Control | GeneralCategory::Format
            )
        })
        .take_while(|ch| {
            length += ch.len_utf16();
            length <= 64
        })
        .collect();
    let label = safe.trim();
    if label.is_empty() { fallback } else { label }.to_owned()
}

fn qr_modules(
    scope: &Scope,
    target: &PhonePairingTarget,
    provider: &str,
    login: &AddDeviceLogin,
    ticket: &IssuedAddDeviceCode,
) -> Option<Vec<String>> {
    let is_token = |token: &str| {
        token.len() == 43
            && token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    };
    let id = uuid::Uuid::parse_str(ticket.environment_id.as_str()).ok()?;
    if id.to_string() != ticket.environment_id.as_str()
        || ticket.environment_id != scope.environment_id
        || !is_token(&ticket.code)
        || !is_token(&ticket.fingerprint)
        || !is_token(login.token.expose_secret())
    {
        return None;
    }

    let mut link = url::Url::parse("sigo://add").ok()?;
    let mut query = link.query_pairs_mut();
    query.extend_pairs([
        ("s", scope.origin.as_str()),
        ("e", ticket.environment_id.as_str()),
        ("k", &ticket.fingerprint),
        ("t", &ticket.code),
        ("l", login.token.expose_secret()),
        ("a", &target.account),
        ("c", &target.computer),
    ]);
    if matches!(provider, "github" | "google" | "apple") {
        query.append_pair("p", provider);
    }
    drop(query);
    let qr = QrCode::encode_text(link.as_str(), QrCodeEcc::Medium).ok()?;
    Some(
        (0..qr.size())
            .map(|y| {
                (0..qr.size())
                    .map(|x| if qr.get_module(x, y) { '1' } else { '0' })
                    .collect()
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairing_matrix_decodes_to_the_mobile_link_contract() {
        let scope = Scope {
            account_id: AccountId::from_static("account"),
            origin: ServiceOrigin::parse("https://pair.example.com").unwrap(),
            state_dir: PathBuf::new(),
            environment_id: EnvironmentId::from_static("01234567-89ab-cdef-0123-456789abcdef"),
        };
        let target = PhonePairingTarget {
            account: "A & B".into(),
            service: scope.origin.host().into(),
            computer: "\u{5c0f}\u{660e} + Mac".into(),
        };
        let login = AddDeviceLogin {
            token: SecretString::new("c".repeat(43)),
            expires_at: 300_000,
        };
        let mut ticket = IssuedAddDeviceCode {
            code: "a".repeat(43),
            fingerprint: "b".repeat(43),
            policy_enforced: true,
            expires_at_ms: 300_000,
            environment_id: scope.environment_id.clone(),
        };
        let modules = qr_modules(&scope, &target, "github", &login, &ticket).unwrap();
        let scale = 6;
        let quiet = 4;
        let size = (modules.len() + 2 * quiet) * scale;
        let mut pixels = vec![255; size * size];
        for (y, row) in modules.iter().enumerate() {
            for (x, module) in row.bytes().enumerate() {
                if module == b'1' {
                    let top = (y + quiet) * scale;
                    let left = (x + quiet) * scale;
                    for dy in 0..scale {
                        let start = (top + dy) * size + left;
                        pixels[start..start + scale].fill(0);
                    }
                }
            }
        }
        let mut decoder = quircs::Quirc::default();
        let payload = decoder
            .identify(size, size, &pixels)
            .next()
            .unwrap()
            .unwrap()
            .decode()
            .unwrap()
            .payload;
        assert_eq!(
            String::from_utf8(payload).unwrap(),
            format!(
                "sigo://add?s=https%3A%2F%2Fpair.example.com&e=01234567-89ab-cdef-0123-456789abcdef&k={}&t={}&l={}&a=A+%26+B&c=%E5%B0%8F%E6%98%8E+%2B+Mac&p=github",
                "b".repeat(43),
                "a".repeat(43),
                "c".repeat(43),
            ),
        );

        ticket.environment_id = "another-computer".parse().unwrap();
        assert!(qr_modules(&scope, &target, "github", &login, &ticket).is_none());
    }
}
