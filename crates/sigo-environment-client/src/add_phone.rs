//! Add phone coordination between the Account Service and this Computer's Access authority.

use std::{path::PathBuf, sync::Arc, time::Duration};

use qrcodegen::{QrCode, QrCodeEcc};
use sigo_daemon_client::{HOST_TIMEOUT, IssuedAddDeviceCode, LocalHost, OwnerAddDeviceStatus};
use sigo_service_client::{AddDeviceLogin, ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::{
    BoxFuture,
    id::{AccountId, DeviceId, EnvironmentId},
    secret::SecretString,
    time::{Clock, SystemClock, UnixMs},
};
use tokio::sync::{Notify, mpsc, oneshot, watch};
use tokio_util::sync::CancellationToken;
use unicode_general_category::{GeneralCategory, get_general_category};

#[cfg(test)]
mod tests;

#[derive(Clone, PartialEq)]
pub struct PhonePairingTarget {
    pub account: String,
    pub service: String,
    pub computer: String,
}

#[derive(Clone, Default, PartialEq)]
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
        device_id: DeviceId,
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

/// Account state and the current local Host directory, read again after each external decision.
pub struct PairingAccount {
    pub id: AccountId,
    pub origin: ServiceOrigin,
    pub provider: String,
}

pub trait PairingPort: Send + Sync {
    fn account(&self) -> Option<PairingAccount>;
    fn state_dir(&self) -> PathBuf;
    fn session_bearer(&self) -> BoxFuture<'_, Option<SecretString>>;
    fn confirm(&self, id: AccountId, origin: ServiceOrigin) -> BoxFuture<'_, bool>;
}

const MAX_AUTOMATIC_STATUS_FAILURES: u8 = 3;
const OWNER_TICKET_RETENTION_MS: i64 = 60 * 60 * 1_000;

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
    host: LocalHost,
}

#[derive(Clone, Copy, Default)]
struct Demand {
    views: usize,
    generation: u64,
}

enum Intent {
    Refresh,
    Link,
    Create,
}

struct Review {
    device_id: DeviceId,
    code: String,
    expires_at_ms: i64,
}

impl Review {
    fn matches(&self, view: &PhonePairingSnapshot) -> bool {
        matches!(view, PhonePairingSnapshot::Pending { device_id, code, expires_at_ms, .. }
            if device_id == &self.device_id && code == &self.code
                && *expires_at_ms == self.expires_at_ms && UnixMs(*expires_at_ms) > SystemClock.now())
    }
}

enum Command {
    Start(Intent),
    Retry,
    Approve(Review, oneshot::Sender<bool>),
}

/// Only the actor owns attempts. Demand is a latest-value input so a full command queue
/// cannot lose the last close. A rapid close/reopen still invalidates the old generation.
#[derive(Clone)]
pub struct PhonePairing {
    demand: watch::Sender<Demand>,
    commands: mpsc::Sender<(u64, Command)>,
    updates: watch::Receiver<PhonePairingSnapshot>,
}

impl PhonePairing {
    pub fn new(
        port: Arc<dyn PairingPort>,
        shutdown: CancellationToken,
    ) -> (Self, impl Future<Output = ()> + Send + 'static) {
        let (commands, requests) = mpsc::channel(16);
        let (demand, views) = watch::channel(Demand::default());
        let (updates, snapshots) = watch::channel(PhonePairingSnapshot::Checking);
        let (progress, events) = watch::channel(None);
        let actor = Actor {
            port,
            updates,
            progress,
            scope: None,
            generation: 0,
            stop: CancellationToken::new(),
            retry: Arc::new(Notify::new()),
            active: None,
            next: None,
            approval: None,
        };
        (
            Self {
                commands,
                demand,
                updates: snapshots,
            },
            actor.run(requests, views, events, shutdown),
        )
    }

    pub fn subscribe(&self) -> watch::Receiver<PhonePairingSnapshot> {
        self.updates.clone()
    }

    pub fn open(&self) {
        self.demand.send_modify(|d| d.views += 1);
    }

    pub fn close(&self) {
        self.demand.send_if_modified(|d| {
            if d.views == 0 {
                return false;
            }
            d.views -= 1;
            if d.views == 0 {
                d.generation += 1;
            }
            true
        });
    }

    // These are repeatable UI intents. If all 16 slots are busy the current snapshot
    // remains authoritative and the user can retry. Approval uses backpressure below.
    fn request(&self, command: Command) {
        let demand = *self.demand.borrow();
        if demand.views > 0 {
            let _ = self.commands.try_send((demand.generation, command));
        }
    }

    pub fn refresh(&self) {
        self.request(Command::Start(Intent::Refresh));
    }
    pub fn retry_status(&self) {
        self.request(Command::Retry);
    }
    pub fn link(&self) {
        self.request(Command::Start(Intent::Link));
    }
    pub fn create(&self) {
        self.request(Command::Start(Intent::Create));
    }

    pub async fn approve(&self, device_id: DeviceId, code: String, expires_at_ms: i64) -> bool {
        let demand = *self.demand.borrow();
        if demand.views == 0 {
            return false;
        }
        let (reply, result) = oneshot::channel();
        let review = Review {
            device_id,
            code,
            expires_at_ms,
        };
        if self
            .commands
            .send((demand.generation, Command::Approve(review, reply)))
            .await
            .is_err()
        {
            return false;
        }
        result.await.unwrap_or(false)
    }
}

struct Progress {
    generation: u64,
    snapshot: PhonePairingSnapshot,
    scope: Option<Scope>,
}

struct Actor {
    port: Arc<dyn PairingPort>,
    updates: watch::Sender<PhonePairingSnapshot>,
    progress: watch::Sender<Option<Progress>>,
    scope: Option<Scope>,
    generation: u64,
    stop: CancellationToken,
    retry: Arc<Notify>,
    active: Option<BoxFuture<'static, ()>>,
    next: Option<BoxFuture<'static, ()>>,
    approval: Option<BoxFuture<'static, ()>>,
}

async fn poll_work(work: &mut Option<BoxFuture<'static, ()>>) {
    if let Some(task) = work {
        task.await;
    } else {
        std::future::pending::<()>().await;
    }
}

impl Actor {
    async fn run(
        mut self,
        mut commands: mpsc::Receiver<(u64, Command)>,
        mut demand: watch::Receiver<Demand>,
        mut events: watch::Receiver<Option<Progress>>,
        shutdown: CancellationToken,
    ) {
        let mut current = Demand::default();
        loop {
            tokio::select! {
                biased;
                () = shutdown.cancelled() => break,
                changed = demand.changed() => {
                    if changed.is_err() { break; }
                    let latest = *demand.borrow_and_update();
                    if latest.generation != current.generation {
                        self.reset();
                    }
                    if latest.views > 0 && (current.views == 0 || latest.generation != current.generation) {
                        self.start(Intent::Refresh);
                    }
                    current = latest;
                }
                changed = events.changed() => {
                    if changed.is_err() { break; }
                    if let Some(event) = events.borrow_and_update().as_ref()
                        && event.generation == self.generation && !self.stop.is_cancelled()
                    {
                        self.scope = event.scope.clone();
                        self.updates.send_replace(event.snapshot.clone());
                    }
                }
                request = commands.recv() => {
                    let Some((generation, command)) = request else { break; };
                    if generation == current.generation && current.views > 0 {
                        self.handle(command);
                    }
                }
                () = poll_work(&mut self.active) => {
                    self.active = self.next.take();
                }
                () = poll_work(&mut self.approval) => {
                    self.approval = None;
                }
            }
        }
        self.reset();
        // Finish cancellation of credentials already issued by the original authority.
        if let Some(active) = self.active {
            active.await;
        }
    }

    fn reset(&mut self) {
        self.stop.cancel();
        self.next = None;
        self.scope = None;
        self.approval = None;
        self.updates.send_replace(PhonePairingSnapshot::Checking);
    }

    fn handle(&mut self, command: Command) {
        match command {
            Command::Start(intent) => self.start(intent),
            Command::Retry => {
                if matches!(
                    *self.updates.borrow(),
                    PhonePairingSnapshot::Reconnecting {
                        retry_available: true,
                        ..
                    }
                ) {
                    self.retry.notify_one();
                }
            }
            Command::Approve(review, reply) => {
                let Some(scope) = self.scope.clone() else {
                    return;
                };
                if self.approval.is_some() || !review.matches(&self.updates.borrow()) {
                    return;
                }
                let port = Arc::clone(&self.port);
                let snapshots = self.updates.subscribe();
                let stop = self.stop.clone();
                self.approval = Some(Box::pin(async move {
                    let approved = tokio::select! {
                        () = stop.cancelled() => false,
                        result = approve(port.as_ref(), &scope, &snapshots, review) => result,
                    };
                    let _ = reply.send(approved);
                }));
            }
        }
    }

    fn start(&mut self, intent: Intent) {
        use PhonePairingSnapshot as View;
        let confirmed = match (&intent, &*self.updates.borrow()) {
            (
                Intent::Create,
                View::Ready { target }
                | View::Expired { target }
                | View::Denied { target }
                | View::Cancelled { target }
                | View::Revoked { target },
            ) => {
                let Some(scope) = self.scope.take() else {
                    return;
                };
                Some((scope, target.clone()))
            }
            (Intent::Link, View::LinkRequired) | (Intent::Refresh, _) => None,
            _ => return,
        };
        self.reset();
        self.generation += 1;
        self.stop = CancellationToken::new();
        self.retry = Arc::new(Notify::new());
        if let Some((_, target)) = &confirmed {
            self.updates.send_replace(View::Creating {
                target: target.clone(),
            });
        }
        let attempt = Attempt {
            port: Arc::clone(&self.port),
            generation: self.generation,
            stop: self.stop.clone(),
            retry: Arc::clone(&self.retry),
            progress: self.progress.clone(),
        };
        let work = Box::pin(async move { attempt.run(intent, confirmed).await });
        // At most one attempt is issuing or cleaning up credentials; only the newest replacement waits.
        if self.active.is_some() {
            self.next = Some(work);
        } else {
            self.active = Some(work);
        }
    }
}

async fn approve(
    port: &dyn PairingPort,
    scope: &Scope,
    snapshots: &watch::Receiver<PhonePairingSnapshot>,
    review: Review,
) -> bool {
    let Ok(context) = context(port, false).await else {
        return false;
    };
    if context.scope != *scope
        || !review.matches(&snapshots.borrow())
        || !matches!(&*snapshots.borrow(), PhonePairingSnapshot::Pending { target, .. } if *target == context.target)
    {
        return false;
    }
    context
        .host
        .client
        .approve_reviewed_device(
            &review.device_id,
            review.code,
            review.expires_at_ms,
            HOST_TIMEOUT,
        )
        .await
        .unwrap_or(false)
}

struct Attempt {
    port: Arc<dyn PairingPort>,
    generation: u64,
    stop: CancellationToken,
    retry: Arc<Notify>,
    progress: watch::Sender<Option<Progress>>,
}

impl Attempt {
    async fn run(&self, intent: Intent, confirmed: Option<(Scope, PhonePairingTarget)>) {
        let result = tokio::select! {
            biased;
            () = self.stop.cancelled() => return,
            result = context(self.port.as_ref(), matches!(intent, Intent::Link)) => result,
        };
        match (result, confirmed) {
            (Ok(context), Some((scope, target)))
                if context.scope == scope && context.target == target =>
            {
                self.issue(context).await;
            }
            (Ok(context), _) => self.ready(&context),
            (Err(failure), _) => self.publish(failure.into(), None),
        }
    }

    fn publish(&self, snapshot: PhonePairingSnapshot, scope: Option<Scope>) {
        if !self.stop.is_cancelled() {
            self.progress.send_replace(Some(Progress {
                generation: self.generation,
                snapshot,
                scope,
            }));
        }
    }

    fn ready(&self, context: &PairingContext) {
        self.publish(
            PhonePairingSnapshot::Ready {
                target: context.target.clone(),
            },
            Some(context.scope.clone()),
        );
    }

    async fn issue(&self, context: PairingContext) {
        use PhonePairingSnapshot as View;
        let confirmed = tokio::select! {
            () = self.stop.cancelled() => return,
            confirmed = self.port.confirm(context.scope.account_id.clone(), context.scope.origin.clone()) => confirmed,
        };
        if !confirmed {
            if is_current(self.port.as_ref(), &context.scope) {
                self.ready(&context);
            } else {
                self.publish(View::Failed, None);
            }
            return;
        }

        // Revalidate the confirmed scope after waiting for the native confirmation sheet.
        let fresh = tokio::select! {
            () = self.stop.cancelled() => return,
            result = self::context(self.port.as_ref(), false) => result,
        };
        let context = match fresh {
            Ok(fresh) if fresh.scope == context.scope && fresh.target == context.target => fresh,
            Ok(fresh) => {
                self.ready(&fresh);
                return;
            }
            Err(failure) => {
                self.publish(failure.into(), None);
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
                self.publish(account_failure(&error).into(), None);
                return;
            }
        };
        if !self.stop.is_cancelled()
            && is_current(self.port.as_ref(), &context.scope)
            && UnixMs(login.expires_at) > SystemClock.now()
        {
            match context
                .host
                .client
                .issue_add_device_code(HOST_TIMEOUT)
                .await
            {
                Ok(ticket) => {
                    let result = self.wait_for_access(&context, &login, &ticket).await;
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
                        self.publish(result, scope);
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
                Err(_) => self.publish(View::HostUnavailable, None),
            }
        } else if !self.stop.is_cancelled() {
            self.publish(View::Failed, None);
        }
        let _ = session
            .client
            .cancel_add_device_login(session.bearer.expose_secret(), login.token.expose_secret())
            .await;
    }

    async fn wait_for_access(
        &self,
        context: &PairingContext,
        login: &AddDeviceLogin,
        ticket: &IssuedAddDeviceCode,
    ) -> Option<PhonePairingSnapshot> {
        use PhonePairingSnapshot as View;
        let expires = UnixMs(login.expires_at.min(ticket.expires_at_ms));
        if self.stop.is_cancelled() {
            return None;
        }
        if !is_current(self.port.as_ref(), &context.scope) {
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
        let retain_until = UnixMs(
            ticket
                .expires_at_ms
                .saturating_add(OWNER_TICKET_RETENTION_MS),
        );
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
                () = self.stop.cancelled() => return None,
                () = tokio::time::sleep(remaining) => {
                    return Some(View::OutcomeUnavailable { target: context.target.clone() });
                }
                () = self.retry.notified(), if retry_available => failures = 1,
                () = tokio::time::sleep(next_poll), if !retry_available => {}
            }
            if !is_current(self.port.as_ref(), &context.scope) {
                return Some(View::Failed);
            }
            let status = tokio::select! {
                () = self.stop.cancelled() => return None,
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
            if !is_current(self.port.as_ref(), &context.scope) {
                return Some(View::Failed);
            }
            let Some(status) = status else {
                failures += 1;
                self.publish(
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
                        device_name: display_label(&device_name, "Your phone"),
                    });
                }
                OwnerAddDeviceStatus::Pending(approval) => {
                    if UnixMs(approval.expires_at_ms) <= SystemClock.now() {
                        return Some(View::Expired {
                            target: context.target.clone(),
                        });
                    }
                    awaiting_review = true;
                    self.publish(
                        View::Pending {
                            target: context.target.clone(),
                            device_id: approval.device_id,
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
                    if recovered || awaiting_review {
                        awaiting_review = false;
                        self.publish(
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

async fn session(
    port: &dyn PairingPort,
    state_dir: &std::path::Path,
) -> Result<AccountSession, PairingFailure> {
    let snapshot = port.account().ok_or(PairingFailure::SignedOut)?;
    let origin = snapshot.origin;
    let bearer = port
        .session_bearer()
        .await
        .ok_or(PairingFailure::SessionExpired)?;
    if !account_current(port, &snapshot.id, &origin, state_dir) {
        return Err(PairingFailure::SessionExpired);
    }
    let client =
        ServiceClient::new(origin.clone()).map_err(|_| PairingFailure::ServiceUnavailable)?;
    let signed_in = client
        .get_session(bearer.expose_secret())
        .await
        .map_err(|error| account_failure(&error))?
        .filter(|session| session.user.id == snapshot.id)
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

async fn context(port: &dyn PairingPort, link: bool) -> Result<PairingContext, PairingFailure> {
    let state_dir = port.state_dir();
    let session = session(port, &state_dir).await?;
    let check = || account_current(port, &session.id, &session.origin, &state_dir);
    if !check() {
        return Err(PairingFailure::SessionExpired);
    }
    let host = LocalHost::connect(&state_dir)
        .await
        .map_err(|_| PairingFailure::HostUnavailable)?;
    if !check() {
        return Err(PairingFailure::SessionExpired);
    }
    let local = host
        .client
        .local_computer_identity(HOST_TIMEOUT)
        .await
        .map_err(|_| PairingFailure::HostUnavailable)?;
    if !check() {
        return Err(PairingFailure::SessionExpired);
    }
    let link_status = host
        .client
        .local_account_link(HOST_TIMEOUT)
        .await
        .map_err(|_| PairingFailure::HostUnavailable)?;
    if !check() {
        return Err(PairingFailure::SessionExpired);
    }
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
    if !is_current(port, &scope) {
        return Err(PairingFailure::Failed);
    }
    Ok(PairingContext {
        scope,
        target,
        session,
        host,
    })
}

fn account_current(
    port: &dyn PairingPort,
    id: &AccountId,
    origin: &ServiceOrigin,
    state_dir: &std::path::Path,
) -> bool {
    port.account()
        .is_some_and(|active| active.id == *id && active.origin == *origin)
        && port.state_dir() == state_dir
}

fn is_current(port: &dyn PairingPort, scope: &Scope) -> bool {
    account_current(port, &scope.account_id, &scope.origin, &scope.state_dir)
}

async fn reconnect_host(scope: &Scope) -> Option<LocalHost> {
    let host = LocalHost::connect(&scope.state_dir).await.ok()?;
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
