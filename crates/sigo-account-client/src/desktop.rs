//! Desktop account composition. The session client owns credentials, the confirmation
//! broker owns the active request, and service changes run in submission order.

use crate::self_host::{clear_service_override, probe_self_hosted_service, write_service_override};
use crate::{
    AccountClient, AccountClientPorts, AccountError, AccountViewModel, ConfirmationBroker,
    ConfirmationDecision, ConfirmationPort, ExternalBrowserPort, HttpServiceAccountPort,
    KeychainPort, LinkedAccountNotice, PendingConfirmation, SensitiveAction, ServiceAccountPort,
    build_confirmation_prompt,
};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_types::BoxFuture;
use sigo_types::id::AccountId;
use sigo_types::time::SystemClock;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::{mpsc, oneshot, watch};

/// The local Host is the only authority for its CLI link.
pub trait LinkedNoticePort: Send + Sync {
    fn linked_notice<'a>(
        &'a self,
        origin: &'a ServiceOrigin,
    ) -> BoxFuture<'a, Option<LinkedAccountNotice>>;
}

pub struct DesktopAccountPorts {
    pub origin: ServiceOrigin,
    pub official_origin: ServiceOrigin,
    pub service_origin_file: PathBuf,
    pub service: Arc<dyn ServiceAccountPort>,
    pub browser: Arc<dyn ExternalBrowserPort>,
    pub keychain: Arc<dyn KeychainPort>,
    pub computer_name: Option<String>,
    pub linked_notice: Arc<dyn LinkedNoticePort>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DesktopAccountSnapshot {
    pub view: AccountViewModel,
    pub pending: Option<PendingConfirmation>,
    pub service_switch_error: Option<String>,
    pub relay_origin: Option<ServiceOrigin>,
}

#[derive(Default, Clone)]
struct ServiceState {
    error: Option<String>,
    relay: Option<ServiceOrigin>,
}

enum Switch {
    Probe(String),
    Official,
}

enum Command {
    Switch(Switch, oneshot::Sender<Result<(), AccountError>>),
    ClearError,
}

#[derive(Clone)]
pub struct DesktopAccount {
    client: Arc<AccountClient>,
    confirmation: ConfirmationBroker,
    linked_notice: Arc<dyn LinkedNoticePort>,
    service_origin_file: PathBuf,
    switches: mpsc::Sender<Command>,
    service: watch::Receiver<ServiceState>,
    #[cfg(feature = "automation")]
    sign_out_events: watch::Receiver<Vec<crate::SignOutEvent>>,
}

#[cfg(feature = "automation")]
struct SignOutHistory(watch::Sender<Vec<crate::SignOutEvent>>);

#[cfg(feature = "automation")]
impl crate::SignOutListenerPort for SignOutHistory {
    fn on_signed_out(&self, event: crate::SignOutEvent) {
        self.0.send_modify(|events| events.push(event));
    }
}

impl DesktopAccount {
    pub fn new(ports: DesktopAccountPorts) -> (Self, impl Future<Output = ()> + Send + 'static) {
        let (confirmation, broker) = ConfirmationBroker::new();
        #[cfg(feature = "automation")]
        let (history, sign_out_events) = watch::channel(Vec::new());
        let client = Arc::new(AccountClient::new(AccountClientPorts {
            official: ports.origin == ports.official_origin,
            service_origin: ports.origin,
            service: ports.service,
            browser: ports.browser,
            keychain: ports.keychain,
            computer_name: ports.computer_name,
            clock: Arc::new(SystemClock),
            confirmation: Arc::new(confirmation.clone()),
            #[cfg(feature = "automation")]
            sign_out_listener: Arc::new(SignOutHistory(history)),
            #[cfg(not(feature = "automation"))]
            sign_out_listener: AccountClientPorts::noop_sign_out_listener(),
        }));
        let (switches, incoming) = mpsc::channel(8);
        let (updates, service) = watch::channel(ServiceState::default());
        let owner = ServiceOwner {
            client: Arc::clone(&client),
            official: ports.official_origin,
            path: ports.service_origin_file.clone(),
            updates,
        };
        let account = Self {
            client,
            confirmation,
            linked_notice: ports.linked_notice,
            service_origin_file: ports.service_origin_file,
            switches,
            service,
            #[cfg(feature = "automation")]
            sign_out_events,
        };
        (account, async move {
            tokio::join!(broker, owner.run(incoming));
        })
    }

    pub fn client(&self) -> &AccountClient {
        &self.client
    }

    pub fn confirmation(&self) -> &ConfirmationBroker {
        &self.confirmation
    }

    pub fn service_origin_file(&self) -> &Path {
        &self.service_origin_file
    }

    #[cfg(feature = "automation")]
    pub fn sign_out_events(&self) -> Vec<crate::SignOutEvent> {
        self.sign_out_events.borrow().clone()
    }

    pub fn snapshot(&self) -> DesktopAccountSnapshot {
        let service = self.service.borrow();
        DesktopAccountSnapshot {
            view: self.client.view_model(),
            pending: self.confirmation.pending(),
            service_switch_error: service.error.clone(),
            relay_origin: service.relay.clone(),
        }
    }

    /// Transform updates on the tracked runtime. The binding supplies only its view conversion.
    pub fn observe<T: Clone + PartialEq + Send + Sync + 'static>(
        &self,
        project: impl Fn(DesktopAccountSnapshot) -> T + Send + 'static,
    ) -> (
        watch::Receiver<T>,
        impl Future<Output = ()> + Send + 'static,
    ) {
        let account = self.clone();
        let mut session = self.client.subscribe();
        let mut pending = self.confirmation.subscribe();
        let mut service = self.service.clone();
        let (tx, rx) = watch::channel(project(self.snapshot()));
        (rx, async move {
            loop {
                let changed = tokio::select! {
                    changed = session.changed() => changed,
                    changed = pending.changed() => changed,
                    changed = service.changed() => changed,
                    () = tx.closed() => break,
                };
                if changed.is_err() {
                    break;
                }
                tx.send_if_modified(|current| {
                    let next = project(account.snapshot());
                    if *current == next {
                        return false;
                    }
                    *current = next;
                    true
                });
            }
        })
    }

    async fn switch(&self, target: Switch) -> Result<DesktopAccountSnapshot, AccountError> {
        let (reply, result) = oneshot::channel();
        self.switches
            .send(Command::Switch(target, reply))
            .await
            .map_err(|_| AccountError::ActionCancelled)?;
        result.await.map_err(|_| AccountError::ActionCancelled)??;
        Ok(self.snapshot())
    }

    pub async fn switch_service_origin(
        &self,
        raw_address: &str,
    ) -> Result<DesktopAccountSnapshot, AccountError> {
        self.switch(Switch::Probe(raw_address.to_owned())).await
    }

    pub async fn use_official_service(&self) -> Result<DesktopAccountSnapshot, AccountError> {
        self.switch(Switch::Official).await
    }

    /// A synchronous Settings action must never wait for an in-flight network probe.
    pub fn clear_service_switch_error(&self) -> Result<DesktopAccountSnapshot, AccountError> {
        self.switches.try_send(Command::ClearError).map_err(|_| {
            AccountError::InvalidRequest("The server address is busy. Try again.".into())
        })?;
        Ok(DesktopAccountSnapshot {
            service_switch_error: None,
            ..self.snapshot()
        })
    }

    pub async fn refresh_linked_notice(&self) {
        let origin = self.client.service_origin();
        let notice = self.linked_notice.linked_notice(&origin).await;
        self.client.set_linked_notice(&origin, notice).await;
    }

    pub async fn confirm_phone_pairing(
        &self,
        expected_account: &AccountId,
        origin: &ServiceOrigin,
    ) -> bool {
        let view = self.client.view_model();
        let Some(account) = view
            .account
            .filter(|account| &account.id == expected_account)
        else {
            return false;
        };
        if view.service_origin != origin.as_str() {
            return false;
        }
        let prompt = build_confirmation_prompt(
            &SensitiveAction::IssueAddDeviceLogin {
                cancel: false,
                token: None,
            },
            &account,
            origin.host(),
        );
        matches!(
            self.confirmation.confirm(prompt).await,
            Ok(ConfirmationDecision::Confirmed)
        )
    }

    pub async fn dispatch_bridge_frame_b64(
        &self,
        frame: &str,
        on_sign_in_started: impl FnOnce(sigo_types::id::SignInRequestId),
    ) -> Result<String, AccountError> {
        let raw = BASE64_STD.decode(frame).map_err(|err| {
            AccountError::InvalidRequest(format!("invalid base64 bridge frame: {err}"))
        })?;
        let reply = self
            .client
            .handle_desktop_bridge_frame(&raw, on_sign_in_started)
            .await
            .map_err(|err| AccountError::InvalidRequest(err.to_string()))?;
        Ok(BASE64_STD.encode(reply))
    }

    pub async fn account_jwt_push_frame_b64(
        &self,
        force_refresh: bool,
    ) -> Result<String, AccountError> {
        let jwt = self.client.account_jwt(force_refresh).await?;
        Ok(BASE64_STD.encode(AccountClient::encode_account_token_push_frame(&jwt)))
    }
}

struct ServiceOwner {
    client: Arc<AccountClient>,
    official: ServiceOrigin,
    path: PathBuf,
    updates: watch::Sender<ServiceState>,
}

impl ServiceOwner {
    async fn run(self, mut incoming: mpsc::Receiver<Command>) {
        while let Some(command) = incoming.recv().await {
            match command {
                Command::Switch(target, reply) => {
                    let result = self.switch(target).await;
                    let _ = reply.send(result);
                }
                Command::ClearError => self.updates.send_modify(|state| state.error = None),
            }
        }
    }

    async fn switch(&self, target: Switch) -> Result<(), AccountError> {
        let (origin, relay) = match target {
            Switch::Probe(raw) => match probe_self_hosted_service(&raw).await {
                Ok(probed) => (probed.origin, Some(probed.relay_origin)),
                Err(error) => {
                    self.updates
                        .send_modify(|state| state.error = Some(error.to_string()));
                    return Err(AccountError::InvalidRequest(error.to_string()));
                }
            },
            Switch::Official => {
                let client = ServiceClient::new(self.official.clone())?;
                let relay = client
                    .discover()
                    .await
                    .ok()
                    .and_then(|meta| meta.relay_origin().ok());
                (self.official.clone(), relay)
            }
        };
        let official = origin == self.official;
        let service = ServiceClient::new(origin.clone())?;
        self.client
            .switch_service_origin(
                origin.clone(),
                Arc::new(HttpServiceAccountPort::new(service)),
                official,
                || {
                    if official {
                        clear_service_override(&self.path)
                    } else {
                        write_service_override(&self.path, &origin)
                    }
                    .map_err(|err| AccountError::InvalidRequest(err.to_string()))
                },
            )
            .await?;
        self.updates
            .send_replace(ServiceState { relay, error: None });
        Ok(())
    }
}
