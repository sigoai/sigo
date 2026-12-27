//! Relay credentials, channel lifetimes and connection status for Desktop.

use crate::{
    ChannelError, EnvironmentClient, EnvironmentClientOptions, EnvironmentConnectionSnapshot,
    RelayAccessInfo, RelayCredentialPort, RelayTarget,
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use sigo_service_client::{
    AccountEnvironment, DeviceKeyJwk, EnvironmentSigner, ServiceClient, ServiceError, ServiceOrigin,
};
use sigo_types::{BoxFuture, id::EnvironmentId, secret::SecretString};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

const DEVICE_IDENTITY_KEY_PREFIX: &str = "desktop-device-identity:";

/// Account secrets never leave the injected store except for the active channel.
pub trait RelayAccountPort: Send + Sync {
    fn service_origin(&self) -> ServiceOrigin;
    fn account_jwt_secret(
        &self,
        force_refresh: bool,
    ) -> BoxFuture<'_, Result<SecretString, ChannelError>>;
    fn session_bearer(&self) -> BoxFuture<'_, Result<SecretString, ChannelError>>;
    fn get_secret(&self, name: &str) -> Option<SecretString>;
    fn set_secret(&self, name: &str, value: &str) -> Result<(), ChannelError>;
    fn delete_secret(&self, name: &str);
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RemoteAccess {
    Online,
    Connecting,
    Offline,
    PendingApproval {
        verification_code: String,
        expires_at_ms: i64,
    },
    Refused,
    UpdateApp,
    UpdateComputer,
}

impl RemoteAccess {
    #[must_use]
    pub fn observe(snapshot: &EnvironmentConnectionSnapshot, service_online: bool) -> Self {
        if snapshot.connected {
            return Self::Online;
        }
        if let Some(mismatch) = &snapshot.version_mismatch {
            return if mismatch.update_desktop {
                Self::UpdateApp
            } else {
                Self::UpdateComputer
            };
        }
        match &snapshot.relay_access {
            RelayAccessInfo::Revoked => Self::Refused,
            RelayAccessInfo::ApprovalPending {
                verification_code,
                expires_at_ms,
            } => Self::PendingApproval {
                verification_code: verification_code.clone(),
                expires_at_ms: *expires_at_ms,
            },
            RelayAccessInfo::Offline => Self::Offline,
            _ if !service_online => Self::Offline,
            RelayAccessInfo::Clear => Self::Connecting,
        }
    }
}

impl DesktopRelay {
    #[must_use]
    pub fn connect(
        self: &Arc<Self>,
        env: &AccountEnvironment,
        origin: &ServiceOrigin,
    ) -> EnvironmentClient {
        let credentials: Arc<DesktopRelay> = Arc::clone(self);
        EnvironmentClient::start_relay(
            relay_target(env, origin),
            credentials,
            remote_client_options(),
        )
    }
}

/// A watcher expires on window closure or when its owner releases the channel.
/// Deliver the first snapshot even when the client has not connected yet.
pub async fn watch_relay(
    client: &EnvironmentClient,
    shutdown: &CancellationToken,
    window: &CancellationToken,
    mut observe: impl FnMut(EnvironmentConnectionSnapshot) -> BoxFuture<'static, bool>,
) {
    let mut rx = client.subscribe();
    loop {
        let state = rx.borrow_and_update().clone();
        tokio::select! {
            () = shutdown.cancelled() => return,
            () = window.cancelled() => return,
            current = observe(state) => if !current { return },
        }
        tokio::select! {
            () = shutdown.cancelled() => return,
            () = window.cancelled() => return,
            changed = rx.changed() => if changed.is_err() { return },
        }
    }
}

/// Consumer-owned `RelayCredentialPort` adapter wired in `sigo-native` to `Arc<dyn RelayAccountPort>`
/// and `DesktopKeychain` (ADR-0087 §3).
pub struct DesktopRelay {
    account: Arc<dyn RelayAccountPort>,
    device_name: String,
    signer_cache: Mutex<Option<(String, Arc<EnvironmentSigner>)>>,
}

impl DesktopRelay {
    #[must_use]
    pub fn new(account: Arc<dyn RelayAccountPort>, device_name: String) -> Self {
        Self {
            account,
            device_name,
            signer_cache: Mutex::new(None),
        }
    }

    fn identity_key_name(&self) -> String {
        format!(
            "{DEVICE_IDENTITY_KEY_PREFIX}{}",
            self.account.service_origin().as_str()
        )
    }

    /// Whether this Desktop holds a device key, without creating one.
    #[must_use]
    pub fn has_identity(&self) -> bool {
        self.account.get_secret(&self.identity_key_name()).is_some()
    }

    pub fn clear_identity(&self) {
        *self
            .signer_cache
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
        self.account.delete_secret(&self.identity_key_name());
    }

    pub fn invalidate_cache(&self) {
        *self
            .signer_cache
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
    }
}

impl RelayCredentialPort for DesktopRelay {
    fn account_jwt(
        &self,
        force_refresh: bool,
    ) -> BoxFuture<'_, Result<SecretString, ChannelError>> {
        Box::pin(async move { self.account.account_jwt_secret(force_refresh).await })
    }

    fn bootstrap_grant<'a>(
        &'a self,
        environment_id: &'a EnvironmentId,
        device_key: &'a DeviceKeyJwk,
    ) -> BoxFuture<'a, Result<SecretString, ChannelError>> {
        let env_id = environment_id.to_owned();
        let key = device_key.clone();
        Box::pin(async move {
            let bearer = self
                .account
                .session_bearer()
                .await
                .map_err(|_| ChannelError::SignInRequired)?;
            let service_origin = self.account.service_origin();
            let client = ServiceClient::new(service_origin)
                .map_err(|err| ChannelError::Unreachable(err.to_string()))?;
            client
                .request_bootstrap_grant(bearer.expose_secret(), &env_id, &key)
                .await
                .map_err(|err| match err {
                    ServiceError::Unauthorized => ChannelError::SignInRequired,
                    ServiceError::NotFound | ServiceError::PreconditionFailed => {
                        ChannelError::LinkChanged(err.to_string())
                    }
                    other => ChannelError::Unreachable(other.to_string()),
                })
        })
    }

    fn device_signer(&self) -> Result<Arc<EnvironmentSigner>, ChannelError> {
        let key_name = self.identity_key_name();
        let mut guard = self
            .signer_cache
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some((cached_key, existing)) = guard.as_ref()
            && cached_key == &key_name
        {
            return Ok(Arc::clone(existing));
        }

        if let Some(raw) = self.account.get_secret(&key_name)
            && let Ok(pkcs8) = URL_SAFE_NO_PAD.decode(raw.expose_secret().as_bytes())
            && let Ok(restored) = EnvironmentSigner::from_pkcs8(&pkcs8)
        {
            let arc = Arc::new(restored);
            *guard = Some((key_name, Arc::clone(&arc)));
            return Ok(arc);
        }

        let created = EnvironmentSigner::generate()
            .map_err(|err| ChannelError::Unreachable(err.to_string()))?;
        let encoded = URL_SAFE_NO_PAD.encode(created.pkcs8_der().expose_secret());
        self.account.set_secret(&key_name, &encoded)?;
        let arc = Arc::new(created);
        *guard = Some((key_name, Arc::clone(&arc)));
        Ok(arc)
    }

    fn device_label_name(&self) -> String {
        self.device_name.clone()
    }
}

fn relay_target(env_info: &AccountEnvironment, relay_origin: &ServiceOrigin) -> RelayTarget {
    RelayTarget {
        environment_id: env_info.id.clone(),
        environment_name: env_info.name.clone(),
        relay_origin: relay_origin.clone(),
        public_key: env_info.public_key.clone(),
        channel_key_certificate: env_info.channel_key_certificate.clone(),
    }
}

fn remote_client_options() -> EnvironmentClientOptions {
    EnvironmentClientOptions {
        rpc_timeout: Duration::from_secs(10),
        ..Default::default()
    }
}

/// Uses the device key but never enrolls it: signing out must not create trust.
struct EndTrustCredentials {
    account: Arc<DesktopRelay>,
    untrusted: AtomicBool,
}

impl RelayCredentialPort for EndTrustCredentials {
    fn account_jwt(
        &self,
        force_refresh: bool,
    ) -> BoxFuture<'_, Result<SecretString, ChannelError>> {
        self.account.account_jwt(force_refresh)
    }

    fn bootstrap_grant<'a>(
        &'a self,
        _environment_id: &'a EnvironmentId,
        _device_key: &'a DeviceKeyJwk,
    ) -> BoxFuture<'a, Result<SecretString, ChannelError>> {
        self.untrusted.store(true, Ordering::Release);
        Box::pin(async { Err(ChannelError::DeviceRevoked) })
    }

    fn device_signer(&self) -> Result<Arc<EnvironmentSigner>, ChannelError> {
        self.account.device_signer()
    }

    fn device_label_name(&self) -> String {
        self.account.device_label_name()
    }
}

/// Whether `env` no longer trusts this Desktop.
pub async fn end_trust_on(
    env: &AccountEnvironment,
    relay_origin: &ServiceOrigin,
    account: Arc<DesktopRelay>,
    deadline: Instant,
) -> bool {
    let credentials = Arc::new(EndTrustCredentials {
        account,
        untrusted: AtomicBool::new(false),
    });
    let client = EnvironmentClient::start_relay(
        relay_target(env, relay_origin),
        Arc::<EndTrustCredentials>::clone(&credentials),
        remote_client_options(),
    );
    let ended = tokio::time::timeout_at(deadline, client.end_own_trust()).await;
    client.shutdown().await;
    match ended {
        Ok(Ok(())) => true,
        // It asked this Desktop to enroll, so it holds no trust to end.
        _ if credentials.untrusted.load(Ordering::Acquire) => true,
        Ok(Err(err)) => {
            tracing::warn!(environment_id = %env.id, error = %err, "computer was not told about the sign-out");
            false
        }
        Err(_elapsed) => false,
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_approval_only_belongs_to_the_live_pending_request() {
        let mut connection = EnvironmentConnectionSnapshot {
            relay_access: RelayAccessInfo::ApprovalPending {
                verification_code: "0123".into(),
                expires_at_ms: 1234,
            },
            ..Default::default()
        };
        assert_eq!(
            RemoteAccess::observe(&connection, true),
            RemoteAccess::PendingApproval {
                verification_code: "0123".into(),
                expires_at_ms: 1234,
            }
        );
        connection.relay_access = RelayAccessInfo::Revoked;
        assert_eq!(
            RemoteAccess::observe(&connection, true),
            RemoteAccess::Refused
        );
        connection.relay_access = RelayAccessInfo::Offline;
        assert_eq!(
            RemoteAccess::observe(&connection, true),
            RemoteAccess::Offline
        );
        connection.connected = true;
        assert_eq!(
            RemoteAccess::observe(&connection, true),
            RemoteAccess::Online
        );
    }
}
