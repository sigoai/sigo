use std::time::Duration;

use sigo_service_client::ServiceClient;
use sigo_service_client::desktop_sign_in::{DesktopSignInAction, DesktopSignInResult};

use super::*;
use crate::lifecycle::sanitize_computer_name;
use crate::ports::PendingDesktopConfirmation;

const HTTP_TIMEOUT: Duration = Duration::from_secs(3);
const POLL_INTERVAL: Duration = Duration::from_millis(650);
const REQUEST_LIFETIME: Duration = Duration::from_secs(300);
const CONFIRMATION_RETRY_WINDOW: Duration = Duration::from_secs(3600);

impl AccountClient {
    /// Starts an HTTPS Desktop sign-in request and opens the system browser.
    /// Returns the reference for the caller's tracked polling task.
    pub async fn begin_desktop_sign_in_request(&self) -> Result<Option<String>, AccountError> {
        let mut state = self.state.lock().await;
        if matches!(
            &state.lifecycle,
            AccountLifecycle::SignedIn { .. } | AccountLifecycle::BrowserRequest { .. }
        ) {
            return Ok(None);
        }
        let pkce = generate_pkce()?;
        let service = ServiceClient::with_timeout(self.service_origin(), HTTP_TIMEOUT)?;
        let computer = self
            .computer_name
            .as_deref()
            .and_then(sanitize_computer_name);
        let response = match service
            .start_desktop_sign_in(&pkce.code_challenge, computer.as_deref())
            .await
        {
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
        let failure = self
            .browser
            .open_external(response.browser_url.as_str())
            .err()
            .map(|_| SignInFailure::BrowserUnavailable);
        state.lifecycle = AccountLifecycle::BrowserRequest {
            pending: PendingDesktopConfirmation {
                request_id: response.request_id.clone(),
                verifier: pkce.code_verifier,
                expires_at: response
                    .expires_at
                    .min(self.clock.now().saturating_add(REQUEST_LIFETIME).0),
            },
            browser_url: Some(response.browser_url),
            staged: None,
            failure,
            linked_notice: state.linked_notice.clone(),
        };
        self.publish(&state);
        Ok(Some(response.request_id))
    }

    /// Reference of a staged credential loaded from Keychain at startup.
    pub async fn pending_desktop_sign_in(&self) -> Option<String> {
        let state = self.state.lock().await;
        match &state.lifecycle {
            AccountLifecycle::BrowserRequest { pending, .. } => Some(pending.request_id.clone()),
            _ => None,
        }
    }

    /// Polls one attempt until it completes, expires, or is replaced.
    pub async fn complete_desktop_sign_in_request(&self, request_id: &str) {
        let Ok(service) = ServiceClient::with_timeout(self.service_origin(), HTTP_TIMEOUT) else {
            return;
        };
        while self.poll_desktop_sign_in(&service, request_id).await {
            tokio::time::sleep(POLL_INTERVAL).await;
        }
    }

    async fn poll_desktop_sign_in(&self, service: &ServiceClient, request_id: &str) -> bool {
        let mut state = self.state.lock().await;
        let AccountLifecycle::BrowserRequest {
            pending,
            staged,
            failure,
            ..
        } = &mut state.lifecycle
        else {
            return false;
        };
        if pending.request_id != request_id || service.origin() != &self.service_origin() {
            return false;
        }
        let confirmed = staged.is_some();
        let action = if confirmed {
            DesktopSignInAction::Confirm
        } else {
            DesktopSignInAction::Claim
        };
        let result = service
            .desktop_sign_in(request_id, &pending.verifier, action)
            .await;
        match result {
            Ok(DesktopSignInResult::Waiting | DesktopSignInResult::Approved) => return true,
            Ok(DesktopSignInResult::Claimed { bearer, account }) if !confirmed => {
                let credential = Box::new(StoredDesktopSession {
                    service_origin: service.origin().as_str().into(),
                    bearer,
                    account: AccountProfile::from(account),
                    credential_source: CredentialSource::InteractiveSession,
                    pending_confirmation: Some(pending.clone()),
                });
                match self.keychain.save_session(&credential) {
                    Ok(()) => {
                        *staged = Some(credential);
                        *failure = None;
                        self.publish(&state);
                        return true;
                    }
                    Err(_) => {
                        *failure = Some(SignInFailure::KeychainDenied);
                        self.publish(&state);
                        return true;
                    }
                }
            }
            Ok(DesktopSignInResult::Complete) => {
                if let Some(session) = staged.as_ref() {
                    let mut active = session.as_ref().clone();
                    active.pending_confirmation = None;
                    // The credential is already durable. If metadata cleanup fails, startup
                    // reconciles the staged record against the committed Service result again.
                    let _ = self.keychain.save_session(&active);
                    state.bearer = Some(active.bearer);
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
            Err(ServiceError::Http(_))
                if self.clock.now()
                    < sigo_types::time::UnixMs(pending.expires_at).saturating_add(
                        if confirmed {
                            CONFIRMATION_RETRY_WINDOW
                        } else {
                            Duration::ZERO
                        },
                    ) =>
            {
                return true;
            }
            _ => {}
        }
        if staged.is_some()
            && self
                .keychain
                .clear_session(service.origin().as_str())
                .is_err()
        {
            *failure = Some(SignInFailure::KeychainDenied);
            self.publish(&state);
            return true;
        }
        state.lifecycle = AccountLifecycle::Failed {
            failure: SignInFailure::RequestExpired,
            linked_notice: state.linked_notice.clone(),
        };
        self.publish(&state);
        false
    }

    pub(super) async fn cancel_browser_request(
        &self,
        state: &mut AccountState,
    ) -> Result<(), AccountError> {
        let AccountLifecycle::BrowserRequest {
            pending, staged, ..
        } = &state.lifecycle
        else {
            return Ok(());
        };
        let origin = self.service_origin();
        let service = ServiceClient::with_timeout(origin.clone(), HTTP_TIMEOUT)?;
        if staged.is_some() {
            self.keychain.clear_session(origin.as_str())?;
        }
        let canceled = service
            .desktop_sign_in(
                &pending.request_id,
                &pending.verifier,
                DesktopSignInAction::Cancel,
            )
            .await;
        if !matches!(
            canceled,
            Ok(DesktopSignInResult::Canceled | DesktopSignInResult::Expired)
        ) && let Some(session) = staged
        {
            let _ = service.sign_out(session.bearer.expose_secret()).await;
        }
        state.lifecycle = AccountLifecycle::SignedOut {
            linked_notice: state.linked_notice.clone(),
        };
        Ok(())
    }
}
