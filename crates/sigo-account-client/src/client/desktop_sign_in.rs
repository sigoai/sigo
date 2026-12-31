use sigo_types::id::SignInRequestId;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sigo_service_client::ServiceClient;
use sigo_service_client::{DesktopSignInAction, DesktopSignInResult};

use super::{
    AccountClient, AccountError, AccountLifecycle, AccountProfile, AccountState, CredentialSource,
    KeychainPort, SecretString, ServiceError, ServiceOrigin, SignInFailure, StoredDesktopSession,
    generate_pkce,
};
use crate::lifecycle::sanitize_computer_name;
use crate::ports::{PendingDesktopConfirmation, serialize_pending_confirmation};

const HTTP_TIMEOUT: Duration = Duration::from_secs(3);
const POLL_INTERVAL: Duration = Duration::from_millis(650);
const REQUEST_LIFETIME: Duration = Duration::from_secs(300);
const CONFIRMATION_RETRY_WINDOW: Duration = Duration::from_secs(3600);

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ActiveRequest {
    origin: String,
    #[serde(serialize_with = "serialize_pending_confirmation")]
    proof: PendingDesktopConfirmation,
    browser_url: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RetiredRequest {
    origin: String,
    #[serde(serialize_with = "serialize_pending_confirmation")]
    proof: PendingDesktopConfirmation,
    #[serde(serialize_with = "serialize_optional_secret")]
    bearer: Option<SecretString>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SignInRecord {
    active: Option<ActiveRequest>,
    retired: Vec<RetiredRequest>,
}

#[expect(
    clippy::ref_option,
    reason = "serde `serialize_with` passes the field by reference"
)]
fn serialize_optional_secret<S>(
    secret: &Option<SecretString>,
    serializer: S,
) -> Result<S::Ok, S::Error>
where
    S: serde::Serializer,
{
    secret
        .as_ref()
        .map(SecretString::expose_secret)
        .serialize(serializer)
}

impl SignInRecord {
    fn load(keychain: &dyn KeychainPort) -> Result<Self, AccountError> {
        match keychain.load_desktop_sign_in()? {
            Some(raw) => serde_json::from_str(raw.expose_secret()).map_err(|err| {
                AccountError::Keychain(format!("corrupt Desktop sign-in record: {err}"))
            }),
            None => Ok(Self::default()),
        }
    }

    fn save(&self, keychain: &dyn KeychainPort) -> Result<(), AccountError> {
        if self.active.is_none() && self.retired.is_empty() {
            return keychain.clear_desktop_sign_in();
        }
        let raw = serde_json::to_string(self).map_err(|err| {
            AccountError::Keychain(format!("serialize Desktop sign-in record: {err}"))
        })?;
        keychain.save_desktop_sign_in(&SecretString::new(raw))
    }
}

pub(super) fn restore_browser_request(
    keychain: &dyn KeychainPort,
    origin: &ServiceOrigin,
    state: &mut AccountState,
) -> Result<(), AccountError> {
    let record = SignInRecord::load(keychain)?;

    if let AccountLifecycle::BrowserRequest {
        pending,
        browser_url,
        ..
    } = &mut state.lifecycle
    {
        if record.retired.iter().any(|retired| {
            retired.origin == origin.as_str() && retired.proof.request_id == pending.request_id
        }) {
            state.lifecycle = AccountLifecycle::SignedOut {
                linked_notice: state.linked_notice.clone(),
            };
        } else if let Some(active) = &record.active
            && active.origin == origin.as_str()
            && active.proof.request_id == pending.request_id
        {
            *browser_url = Some(active.browser_url.clone());
        }
    }
    if matches!(state.lifecycle, AccountLifecycle::SignedOut { .. })
        && let Some(active) = record.active
        && active.origin == origin.as_str()
    {
        state.lifecycle = AccountLifecycle::BrowserRequest {
            pending: active.proof,
            browser_url: Some(active.browser_url),
            staged: None,
            retire_requested: false,
            failure: None,
            linked_notice: state.linked_notice.clone(),
        };
    }
    Ok(())
}

impl AccountClient {
    /// Starts an HTTPS Desktop sign-in request and opens the system browser.
    /// Returns the reference for the caller's tracked polling task.
    pub async fn begin_desktop_sign_in_request(
        &self,
    ) -> Result<Option<SignInRequestId>, AccountError> {
        let pkce = generate_pkce()?;
        let service = {
            let mut state = self.state.lock().await;
            if self.retry_account_restore(&mut state)?
                && let AccountLifecycle::BrowserRequest {
                    pending,
                    browser_url,
                    failure,
                    ..
                } = &mut state.lifecycle
            {
                if let Some(url) = browser_url {
                    *failure = self
                        .browser
                        .open_external(url)
                        .err()
                        .map(|_| SignInFailure::BrowserUnavailable);
                }
                let request_id = pending.request_id.clone();
                self.publish(&state);
                return Ok(Some(request_id));
            }
            if matches!(
                state.lifecycle,
                AccountLifecycle::SignedIn { .. } | AccountLifecycle::StartingBrowserRequest { .. }
            ) {
                return Ok(None);
            }
            let service = ServiceClient::with_timeout(self.service_origin(), HTTP_TIMEOUT)?;
            if let Err(error) = self.cancel_browser_request(&mut state) {
                self.publish(&state);
                return Err(error);
            }
            state.lifecycle = AccountLifecycle::StartingBrowserRequest {
                attempt: pkce.state.clone(),
                linked_notice: state.linked_notice.clone(),
            };
            self.publish(&state);
            service
        };
        let computer = self
            .computer_name
            .as_deref()
            .and_then(sanitize_computer_name);
        let response = service
            .start_desktop_sign_in(&pkce.code_challenge, computer.as_deref())
            .await;
        let mut state = self.state.lock().await;
        let is_current = matches!(&state.lifecycle,
            AccountLifecycle::StartingBrowserRequest { attempt, .. } if *attempt == pkce.state
        ) && self.service_origin() == *service.origin();
        let response = match response {
            _ if !is_current => {
                if let Ok(response) = response {
                    let mut record = SignInRecord::load(self.keychain.as_ref())?;
                    record.retired.push(RetiredRequest {
                        origin: service.origin().as_str().into(),
                        proof: PendingDesktopConfirmation {
                            request_id: response.request_id,
                            verifier: pkce.code_verifier,
                            expires_at: response.expires_at,
                        },
                        bearer: None,
                    });
                    record.save(self.keychain.as_ref())?;
                    self.desktop_sign_in_cleanup.notify_one();
                }
                return Ok(None);
            }
            Ok(response) => response,
            Err(error) => {
                let failure = match &error {
                    ServiceError::Status { code, .. }
                        if code.as_deref() == Some("service_update_required") =>
                    {
                        SignInFailure::ServiceUpdateRequired
                    }
                    ServiceError::Status { code, .. }
                        if code.as_deref() == Some("desktop_update_required") =>
                    {
                        SignInFailure::DesktopUpdateRequired
                    }
                    ServiceError::Http(error) if error.status().is_none() => {
                        SignInFailure::ServiceUnreachable
                    }
                    _ => SignInFailure::SignInFailed,
                };
                state.lifecycle = AccountLifecycle::Failed {
                    failure,
                    linked_notice: state.linked_notice.clone(),
                };
                self.publish(&state);
                return Err(error.into());
            }
        };
        let pending = PendingDesktopConfirmation {
            request_id: response.request_id.clone(),
            verifier: pkce.code_verifier,
            expires_at: response
                .expires_at
                .min(self.clock.now().saturating_add(REQUEST_LIFETIME).0),
        };
        let saved = SignInRecord::load(self.keychain.as_ref()).and_then(|mut record| {
            record.active = Some(ActiveRequest {
                origin: service.origin().as_str().into(),
                proof: pending.clone(),
                browser_url: response.browser_url.clone(),
            });
            record.save(self.keychain.as_ref())
        });
        if let Err(error) = saved {
            state.lifecycle = AccountLifecycle::Failed {
                failure: SignInFailure::KeychainDenied,
                linked_notice: state.linked_notice.clone(),
            };
            self.publish(&state);
            return Err(error);
        }
        let failure = self
            .browser
            .open_external(response.browser_url.as_str())
            .err()
            .map(|_| SignInFailure::BrowserUnavailable);
        state.lifecycle = AccountLifecycle::BrowserRequest {
            pending,
            browser_url: Some(response.browser_url),
            staged: None,
            retire_requested: false,
            failure,
            linked_notice: state.linked_notice.clone(),
        };
        self.publish(&state);
        Ok(Some(response.request_id))
    }

    /// Reference of the pending sign-in request restored from Keychain.
    pub async fn pending_desktop_sign_in(&self) -> Option<SignInRequestId> {
        let state = self.state.lock().await;
        match &state.lifecycle {
            AccountLifecycle::BrowserRequest {
                pending,
                retire_requested: false,
                ..
            } => Some(pending.request_id.clone()),
            _ => None,
        }
    }

    /// Polls one attempt until it completes, expires, or is replaced.
    pub async fn complete_desktop_sign_in_request(&self, request_id: &SignInRequestId) {
        let origin = {
            let state = self.state.lock().await;
            if !matches!(&state.lifecycle, AccountLifecycle::BrowserRequest { pending, .. } if &pending.request_id == request_id)
            {
                return;
            }
            self.service_origin()
        };
        let Ok(service) = ServiceClient::with_timeout(origin, HTTP_TIMEOUT) else {
            return;
        };
        while self.poll_desktop_sign_in(&service, request_id).await {
            tokio::time::sleep(POLL_INTERVAL).await;
        }
    }

    async fn poll_desktop_sign_in(
        &self,
        service: &ServiceClient,
        request_id: &SignInRequestId,
    ) -> bool {
        let mut changes = self.subscribe();
        let (pending, staged_bearer) = {
            let state = self.state.lock().await;
            let AccountLifecycle::BrowserRequest {
                pending,
                staged,
                retire_requested: false,
                ..
            } = &state.lifecycle
            else {
                return false;
            };
            if &pending.request_id != request_id || service.origin() != &self.service_origin() {
                return false;
            }
            (
                pending.clone(),
                staged.as_ref().map(|session| session.bearer.clone()),
            )
        };
        let has_staged = staged_bearer.is_some();
        let now = self.clock.now();
        let deadline = sigo_types::time::UnixMs(pending.expires_at).saturating_add(if has_staged {
            CONFIRMATION_RETRY_WINDOW
        } else {
            Duration::ZERO
        });
        let result = tokio::select! {
            result = Self::observe_desktop_sign_in(service, &pending, staged_bearer.as_ref(), now < deadline) => result,
            () = async {
                while changes.changed().await.is_ok() {
                    if !matches!(&self.state.lock().await.lifecycle,
                        AccountLifecycle::BrowserRequest { pending, retire_requested: false, .. } if &pending.request_id == request_id)
                    {
                        break;
                    }
                }
            } => return false,
        };

        let mut state = self.state.lock().await;
        let AccountLifecycle::BrowserRequest {
            pending,
            staged,
            failure,
            retire_requested: false,
            ..
        } = &mut state.lifecycle
        else {
            return false;
        };
        if &pending.request_id != request_id || service.origin() != &self.service_origin() {
            return false;
        }
        let result = if !has_staged && self.clock.now() >= deadline {
            None
        } else {
            result
        };
        match result {
            Some(Ok(DesktopSignInResult::Waiting | DesktopSignInResult::Approved)) => {
                if *failure == Some(SignInFailure::ServiceUnreachable) {
                    *failure = None;
                    self.publish(&state);
                }
                return true;
            }
            Some(Ok(DesktopSignInResult::Claimed { bearer, account })) => {
                if staged.is_some() {
                    return true;
                }
                let credential = Box::new(StoredDesktopSession {
                    service_origin: service.origin().as_str().into(),
                    bearer,
                    account: AccountProfile::from(account),
                    credential_source: CredentialSource::InteractiveSession,
                    pending_confirmation: Some(pending.clone()),
                });
                if self.keychain.save_session(&credential).is_ok() {
                    *staged = Some(credential);
                    *failure = None;
                } else {
                    *failure = Some(SignInFailure::KeychainDenied);
                }
                self.publish(&state);
                return true;
            }
            Some(Ok(DesktopSignInResult::Complete)) => {
                if let Some(mut active) = staged.take() {
                    active.pending_confirmation = None;
                    // Confirmation already activated the durable bearer. Persisting that fact
                    // only avoids a Service check on the next startup.
                    let _ = self.keychain.save_session(&active);
                    let _ = self.clear_browser_request_record(service.origin());
                    state.bearer = Some(std::sync::Arc::new(active.bearer));
                    state.cached_jwt = None;
                    state.lifecycle = AccountLifecycle::SignedIn {
                        account: active.account,
                        service_origin: active.service_origin,
                        credential_source: active.credential_source,
                    };
                    self.publish(&state);
                    return false;
                }
            }
            Some(Err(ServiceError::Http(error)))
                if error
                    .status()
                    .is_none_or(|status| status.is_server_error() || status.as_u16() == 429) =>
            {
                if failure.is_none() {
                    *failure = Some(SignInFailure::ServiceUnreachable);
                    self.publish(&state);
                }
                return true;
            }
            Some(Err(
                ServiceError::Status {
                    status: 500..=599, ..
                }
                | ServiceError::RateLimited,
            )) => {
                if failure.is_none() {
                    *failure = Some(SignInFailure::ServiceUnreachable);
                    self.publish(&state);
                }
                return true;
            }
            _ => {}
        }
        let reason = match result {
            None
            | Some(
                Ok(DesktopSignInResult::Expired | DesktopSignInResult::Canceled)
                | Err(ServiceError::NotFound),
            ) => SignInFailure::RequestExpired,
            _ => SignInFailure::SignInFailed,
        };
        if self.cancel_browser_request(&mut state).is_err() {
            self.publish(&state);
            return false;
        }
        state.lifecycle = AccountLifecycle::Failed {
            failure: reason,
            linked_notice: state.linked_notice.clone(),
        };
        self.publish(&state);
        false
    }

    async fn observe_desktop_sign_in(
        service: &ServiceClient,
        pending: &PendingDesktopConfirmation,
        bearer: Option<&SecretString>,
        within_retry_window: bool,
    ) -> Option<Result<DesktopSignInResult, ServiceError>> {
        let action = if bearer.is_some() {
            DesktopSignInAction::Confirm
        } else {
            DesktopSignInAction::Claim
        };
        let result = if within_retry_window {
            Some(
                service
                    .desktop_sign_in(&pending.request_id, &pending.verifier, action)
                    .await,
            )
        } else {
            None
        };
        if let Some(bearer) = bearer
            && matches!(
                result,
                None | Some(Err(ServiceError::NotFound) | Ok(DesktopSignInResult::Expired))
            )
        {
            // A completed request may already have been pruned, but an activated session
            // remains valid until it expires or is revoked.
            return match service.get_session(bearer.expose_secret()).await {
                Ok(Some(_)) => Some(Ok(DesktopSignInResult::Complete)),
                Ok(None) | Err(ServiceError::Unauthorized) => result,
                Err(error) => Some(Err(error)),
            };
        }
        result
    }

    pub(super) fn clear_browser_request_record(
        &self,
        origin: &ServiceOrigin,
    ) -> Result<(), AccountError> {
        let mut record = SignInRecord::load(self.keychain.as_ref())?;
        if record
            .active
            .as_ref()
            .is_some_and(|active| active.origin == origin.as_str())
        {
            record.active = None;
            record.save(self.keychain.as_ref())?;
        }
        Ok(())
    }

    pub(super) fn cancel_browser_request(
        &self,
        state: &mut AccountState,
    ) -> Result<(), AccountError> {
        if matches!(state.lifecycle, AccountLifecycle::SignedIn { .. }) {
            return Ok(());
        }
        let origin = self.service_origin();
        let retired_in_memory = match &mut state.lifecycle {
            AccountLifecycle::BrowserRequest {
                pending,
                staged,
                failure,
                retire_requested,
                ..
            } => {
                *retire_requested = true;
                *failure = Some(SignInFailure::KeychainDenied);
                Some(RetiredRequest {
                    origin: origin.as_str().into(),
                    proof: pending.clone(),
                    bearer: staged.as_ref().map(|session| session.bearer.clone()),
                })
            }
            _ => None,
        };
        let mut record = SignInRecord::load(self.keychain.as_ref())?;
        let durable = record
            .active
            .take_if(|active| active.origin == origin.as_str());
        let retired = match (retired_in_memory, durable) {
            (Some(retired), _) => retired,
            (None, Some(active)) => RetiredRequest {
                origin: active.origin,
                bearer: self
                    .keychain
                    .load_session(origin.as_str())?
                    .filter(|session| {
                        session
                            .pending_confirmation
                            .as_ref()
                            .is_some_and(|pending| pending.request_id == active.proof.request_id)
                    })
                    .map(|session| session.bearer),
                proof: active.proof,
            },
            (None, None) => return Ok(()),
        };
        record.retired.push(retired);
        record.save(self.keychain.as_ref())?;
        state.lifecycle = AccountLifecycle::SignedOut {
            linked_notice: state.linked_notice.clone(),
        };
        self.desktop_sign_in_cleanup.notify_one();
        Ok(())
    }

    /// Reconciles retired requests against the Service. The runtime cancels this worker on shutdown.
    pub async fn reconcile_retired_desktop_sign_ins(&self) {
        loop {
            let retired = {
                let _state = self.state.lock().await;
                match SignInRecord::load(self.keychain.as_ref()) {
                    Ok(record) => Some(record.retired),
                    Err(_) => None,
                }
            };
            match retired {
                Some(retired) if retired.is_empty() => {
                    self.desktop_sign_in_cleanup.notified().await;
                }
                Some(retired) => {
                    for request in retired {
                        if Self::reconcile_retired_request(&request).await {
                            let _state = self.state.lock().await;
                            let _ = self.forget_retired_request(&request);
                        }
                    }
                    tokio::time::sleep(Duration::from_secs(5)).await;
                }
                None => tokio::time::sleep(Duration::from_secs(5)).await,
            }
        }
    }

    async fn reconcile_retired_request(retired: &RetiredRequest) -> bool {
        let Ok(service) = ServiceOrigin::parse(&retired.origin)
            .and_then(|origin| ServiceClient::with_timeout(origin, HTTP_TIMEOUT))
        else {
            return false;
        };
        let result = service
            .desktop_sign_in(
                &retired.proof.request_id,
                &retired.proof.verifier,
                DesktopSignInAction::Cancel,
            )
            .await;
        match result {
            Ok(DesktopSignInResult::Canceled | DesktopSignInResult::Expired) => true,
            Ok(DesktopSignInResult::Complete) | Err(ServiceError::NotFound) => {
                match &retired.bearer {
                    Some(bearer) => matches!(
                        service.sign_out(bearer.expose_secret()).await,
                        Ok(()) | Err(ServiceError::Unauthorized)
                    ),
                    None => true,
                }
            }
            _ => false,
        }
    }

    fn forget_retired_request(&self, retired: &RetiredRequest) -> Result<(), AccountError> {
        if self
            .keychain
            .load_session(&retired.origin)?
            .is_some_and(|session| {
                session
                    .pending_confirmation
                    .is_some_and(|pending| pending.request_id == retired.proof.request_id)
            })
        {
            self.keychain.clear_session(&retired.origin)?;
        }
        let mut record = SignInRecord::load(self.keychain.as_ref())?;
        record.retired.retain(|request| {
            request.proof.request_id != retired.proof.request_id || request.origin != retired.origin
        });
        record.save(self.keychain.as_ref())
    }
}
