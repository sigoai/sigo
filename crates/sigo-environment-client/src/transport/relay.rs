//! Relay v2 + Noise NK transport adapter reusing the shared Layer 2 `sigo-relay-initiator`
//! crate (ADR-0066, ADR-0082, ADR-0087).
//!
//! Maintains one Secure channel (`MuxSession`) per app instance and remote Environment, obtaining
//! short-lived Account JWTs and BootstrapGrants exclusively through the consumer-owned
//! [`RelayCredentialPort`] trait wired in `sigo-native` (zero Cargo edge to `sigo-account-client`).

use sigo_types::id::EnvironmentId;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_channel::session::MuxSession;
use sigo_relay_initiator::{
    ApprovalPollOutcome, BootstrapGrantProvider, DESKTOP_WORKBENCH_ORIGIN, InitiatorOutcome,
    InitiatorTarget, RelayCarrierOpener, RelayInitiatorError, WebsocketRelayCarrierOpener,
    connect_and_enroll, poll_approval_status, sanitize_computer_label,
};
use sigo_rpc::RpcClient;
use sigo_service_client::{DeviceKeyJwk, EnvironmentSigner};
use sigo_types::BoxFuture;
use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, SystemClock};

use super::mux::MuxConnection;
use super::{EnvironmentConnectionPort, EnvironmentConnector};
use crate::error::ChannelError;
use crate::types::TransportTarget;

/// Consumer-owned credential port for [`RelayConnector`].
///
/// Wired in `sigo-native` to `sigo-account-client` and the app instance's persistent P-256 device
/// identity so `sigo-environment-client` never depends on `sigo-account-client` (ADR-0087 §3).
pub trait RelayCredentialPort: Send + Sync {
    /// Returns a valid short-lived Account JWT for Relay WebSocket admission.
    fn account_jwt(&self, force_refresh: bool)
    -> BoxFuture<'_, Result<SecretString, ChannelError>>;

    /// Requests a 60-second BootstrapGrant JWT from Service for enrolling `device_key` on
    /// `environment_id`.
    fn bootstrap_grant<'a>(
        &'a self,
        environment_id: &'a EnvironmentId,
        device_key: &'a DeviceKeyJwk,
    ) -> BoxFuture<'a, Result<SecretString, ChannelError>>;

    /// Returns this Desktop app instance's persistent P-256 device identity signer.
    fn device_signer(&self) -> Result<Arc<EnvironmentSigner>, ChannelError>;

    /// Returns the human-readable Computer name reported in `DeviceLabel` during enrollment.
    fn device_label_name(&self) -> String;
}

struct PortGrantProvider {
    credentials: Arc<dyn RelayCredentialPort>,
}

impl BootstrapGrantProvider for PortGrantProvider {
    fn request_bootstrap_grant<'a>(
        &'a self,
        environment_id: &'a EnvironmentId,
        device_key: &'a DeviceKeyJwk,
    ) -> BoxFuture<'a, Result<SecretString, RelayInitiatorError>> {
        Box::pin(async move {
            self.credentials
                .bootstrap_grant(environment_id, device_key)
                .await
                .map_err(|err| match err {
                    ChannelError::SignInRequired => RelayInitiatorError::SignInRequired,
                    ChannelError::DeviceRevoked => RelayInitiatorError::DeviceRevoked,
                    ChannelError::ComputerOffline(msg) => RelayInitiatorError::ComputerOffline(msg),
                    other => RelayInitiatorError::Failed(other.to_string()),
                })
        })
    }
}

struct PendingRelaySession {
    session: MuxSession,
    rpc: RpcClient,
    verification_code: String,
}

/// Connector opening one Relay v2 + Noise NK Secure channel per Environment (ADR-0066).
pub struct RelayConnector {
    credentials: Arc<dyn RelayCredentialPort>,
    carrier_opener: Arc<dyn RelayCarrierOpener>,
    clock: Arc<dyn Clock>,
    pending: Mutex<HashMap<EnvironmentId, PendingRelaySession>>,
}

impl RelayConnector {
    /// Creates a production `RelayConnector` using WebSocket Relay v2 carriers and `SystemClock`.
    #[must_use]
    pub fn new(credentials: Arc<dyn RelayCredentialPort>) -> Self {
        Self::with_ports(
            credentials,
            Arc::new(WebsocketRelayCarrierOpener),
            Arc::new(SystemClock),
        )
    }

    /// Creates a `RelayConnector` with injected carrier opener and clock (S2 in-memory Noise NK
    /// testing seam).
    #[must_use]
    pub fn with_ports(
        credentials: Arc<dyn RelayCredentialPort>,
        carrier_opener: Arc<dyn RelayCarrierOpener>,
        clock: Arc<dyn Clock>,
    ) -> Self {
        Self {
            credentials,
            carrier_opener,
            clock,
            pending: Mutex::new(HashMap::new()),
        }
    }

    /// Drops and closes any open pending-approval session for `environment_id`.
    pub fn clear_pending(&self, environment_id: &EnvironmentId) {
        let removed = self
            .pending
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(environment_id);
        if let Some(pending) = removed {
            pending.session.close("pending approval cleared");
        }
    }
}

fn map_initiator_error(err: RelayInitiatorError) -> ChannelError {
    match err {
        RelayInitiatorError::ComputerOffline(msg) => ChannelError::ComputerOffline(msg),
        RelayInitiatorError::DeviceRevoked => ChannelError::DeviceRevoked,
        RelayInitiatorError::SignInRequired => ChannelError::SignInRequired,
        RelayInitiatorError::UpdateDaemon(_) => ChannelError::VersionMismatch {
            update_desktop: false,
            daemon_version: None,
        },
        RelayInitiatorError::ComputerVersionUnknown
        | RelayInitiatorError::KeyEncoding(_)
        | RelayInitiatorError::KeyLength
        | RelayInitiatorError::KeyCompressed
        | RelayInitiatorError::MetadataMismatch
        | RelayInitiatorError::Expired
        | RelayInitiatorError::SignatureEncoding(_)
        | RelayInitiatorError::Signature(_) => ChannelError::ProtocolMismatch(err.to_string()),
        RelayInitiatorError::LinkChanged => ChannelError::LinkChanged(err.to_string()),
        RelayInitiatorError::Signer | RelayInitiatorError::Failed(_) => {
            ChannelError::Unreachable(err.to_string())
        }
    }
}

impl EnvironmentConnector for RelayConnector {
    fn connect<'a>(
        &'a self,
        target: &'a TransportTarget,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>> {
        Box::pin(async move {
            let TransportTarget::Relay(relay_target) = target else {
                return Err(ChannelError::Unreachable(String::from(
                    "RelayConnector only supports Relay targets",
                )));
            };

            // Reuse an existing pending-approval Noise NK session so the verification code stays
            // stable and approval promotes this exact Secure channel without reopening (ADR-0066).
            let existing_pending = self
                .pending
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(&relay_target.environment_id);
            if let Some(pending) = existing_pending {
                match poll_approval_status(&pending.rpc, timeout).await {
                    Ok(ApprovalPollOutcome::Approved) => {
                        return Ok::<Box<dyn EnvironmentConnectionPort>, _>(Box::new(
                            MuxConnection::relay(pending.session),
                        ));
                    }
                    Ok(ApprovalPollOutcome::Pending { expires_at_ms }) => {
                        let code = pending.verification_code.clone();
                        self.pending
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner)
                            .insert(relay_target.environment_id.clone(), pending);
                        return Err(ChannelError::ApprovalPending {
                            verification_code: code,
                            expires_at_ms,
                        });
                    }
                    Ok(ApprovalPollOutcome::Denied) => {
                        pending.session.close("approval denied");
                        return Err(ChannelError::DeviceRevoked);
                    }
                    Ok(ApprovalPollOutcome::Expired) | Err(_) => {
                        pending.session.close("pending session expired or lost");
                    }
                }
            }

            let account_jwt = self.credentials.account_jwt(false).await?;
            let signer = self.credentials.device_signer()?;
            let device_name = sanitize_computer_label(&self.credentials.device_label_name());
            let grant_provider = PortGrantProvider {
                credentials: Arc::clone(&self.credentials),
            };
            let initiator_target = InitiatorTarget {
                environment_id: relay_target.environment_id.clone(),
                public_key: relay_target.public_key.clone(),
                channel_key_certificate: relay_target.channel_key_certificate.clone(),
                device_name,
                device_kind: "computer".to_owned(),
            };

            match connect_and_enroll(
                self.carrier_opener.as_ref(),
                &grant_provider,
                &relay_target.relay_origin,
                &initiator_target,
                account_jwt.expose_secret(),
                DESKTOP_WORKBENCH_ORIGIN,
                signer,
                timeout,
                self.clock.as_ref(),
            )
            .await
            {
                Ok(InitiatorOutcome::Trusted { session, .. }) => {
                    Ok(Box::new(MuxConnection::relay(session)))
                }
                Ok(InitiatorOutcome::PendingApproval {
                    session,
                    verification_code,
                    expires_at_ms,
                }) => {
                    let rpc = RpcClient::new(session.clone());
                    self.pending
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .insert(
                            relay_target.environment_id.clone(),
                            PendingRelaySession {
                                session,
                                rpc,
                                verification_code: verification_code.clone(),
                            },
                        );
                    Err(ChannelError::ApprovalPending {
                        verification_code,
                        expires_at_ms,
                    })
                }
                Err(err) => Err(map_initiator_error(err)),
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use base64::Engine as _;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use sigo_channel::carrier::{CarrierParts, memory_carrier_pair};
    use sigo_channel::crypto::{AwsLcCryptoProvider, CryptoProvider};
    use sigo_channel::handshake::{
        DeviceAdmission, ResponderConfig, ResponderKeySelector, StaticEnvironmentKey,
    };
    use sigo_channel::limits::{MAX_SECURE_CHANNEL_FRAME, POINT_SIZE};
    use sigo_channel::session::SessionOptions;
    use sigo_environment_machine::BackoffConfig;
    use sigo_protocol::access::v1::{
        ApprovalState, DeviceAccessService, DeviceAccessServiceServer, GetApprovalStatusRequest,
        GetApprovalStatusResponse, RedeemAddDeviceCodeRequest, RedeemAddDeviceCodeResponse,
        RedeemGrantOutcome, RedeemGrantRequest, RedeemGrantResponse,
    };
    use sigo_protocol::environment::v1::{
        DaemonDescriptor, DiagnosticsRequest, DiagnosticsResponse, EnvironmentService,
        EnvironmentServiceServer, HelloRequest, HelloResponse, MutateEnvironmentRequest,
        MutateEnvironmentResponse, PingRequest, PingResponse, PrepareRestartRequest,
        PrepareRestartResponse, RefreshLinkRequest, RefreshLinkResponse, ReportUpdateRequest,
        ReportUpdateResponse, RequestUpdateRequest, RequestUpdateResponse, StatusRequest,
        StatusResponse, WatchActivityRequest, WatchActivityResponse, WatchUpdateRequestsRequest,
        WatchUpdateRequestsResponse,
    };
    use sigo_protocol::terminals::v1::{
        CatalogTarget, CatalogTerminal, EnvironmentCatalog as ProtoCatalog, GetCatalogRequest,
        GetCatalogResponse, ReadScreenRequest, ReadScreenResponse, WorkbenchService,
        WorkbenchServiceServer,
    };
    use sigo_relay_initiator::CHANNEL_ENROLLMENT_INTENT;
    use sigo_rpc::{RpcAuthorizer, RpcCapability, RpcContext, RpcRouter, StatusCode, Trailer};
    use sigo_service_client::ServiceOrigin;
    use sigo_service_client::{
        CHANNEL_KEY_PROTOCOL_VERSION, ChannelKeyCertificate, channel_key_certificate_message,
    };
    use sigo_types::error::codes;
    use sigo_types::secret::SecretKey32;
    use sigo_types::time::{FakeClock, UnixMs};
    use tokio_util::sync::CancellationToken;

    use super::*;
    use crate::types::{EnvironmentConnectionSnapshot, RelayAccessInfo, VersionMismatchInfo};
    use crate::{EnvironmentClient, EnvironmentClientOptions, RelayTarget};
    use sigo_protocol::access::v1::{
        ApproveDeviceRequest, DenyDeviceRequest, ListDevicesRequest, RevokeDeviceRequest,
    };

    struct FakeCredentials {
        signer: Arc<EnvironmentSigner>,
        label: String,
    }

    impl RelayCredentialPort for FakeCredentials {
        fn account_jwt(
            &self,
            _force_refresh: bool,
        ) -> BoxFuture<'_, Result<SecretString, ChannelError>> {
            Box::pin(async { Ok(SecretString::new("fake-account-jwt".to_owned())) })
        }

        fn bootstrap_grant<'a>(
            &'a self,
            _environment_id: &'a EnvironmentId,
            _device_key: &'a DeviceKeyJwk,
        ) -> BoxFuture<'a, Result<SecretString, ChannelError>> {
            Box::pin(async { Ok(SecretString::new("fake-bootstrap-grant".to_owned())) })
        }

        fn device_signer(&self) -> Result<Arc<EnvironmentSigner>, ChannelError> {
            Ok(Arc::clone(&self.signer))
        }

        fn device_label_name(&self) -> String {
            self.label.clone()
        }
    }

    enum ScriptedCarrier {
        Ready(CarrierParts),
        Offline(&'static str),
        TooOld(&'static str),
    }

    struct ScriptedOpener {
        steps: Mutex<VecDeque<ScriptedCarrier>>,
    }

    impl ScriptedOpener {
        fn new(steps: Vec<ScriptedCarrier>) -> Self {
            Self {
                steps: Mutex::new(steps.into()),
            }
        }
    }

    impl ScriptedOpener {
        fn remaining(&self) -> usize {
            self.steps.lock().unwrap().len()
        }
    }

    impl RelayCarrierOpener for ScriptedOpener {
        fn open_carrier<'a>(
            &'a self,
            _relay_origin: &'a ServiceOrigin,
            _target_environment_id: &'a EnvironmentId,
            _account_jwt: &'a str,
            _origin_header: &'a str,
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<CarrierParts, RelayInitiatorError>> {
            let next = self.steps.lock().unwrap().pop_front();
            Box::pin(async move {
                match next {
                    Some(ScriptedCarrier::Ready(carrier)) => Ok(carrier),
                    Some(ScriptedCarrier::Offline(reason)) => {
                        Err(RelayInitiatorError::ComputerOffline(reason.to_owned()))
                    }
                    Some(ScriptedCarrier::TooOld(reason)) => {
                        Err(RelayInitiatorError::UpdateDaemon(reason.to_owned()))
                    }
                    None => Err(RelayInitiatorError::ComputerOffline(
                        "relay closed (4404): environment_offline".to_owned(),
                    )),
                }
            })
        }
    }

    #[derive(Clone)]
    struct TestCaller;
    struct TestCap;
    impl RpcCapability for TestCap {
        fn revalidate(&self) -> Result<(), Trailer> {
            Ok(())
        }
    }
    #[derive(Clone)]
    struct TestAuth;
    impl RpcAuthorizer for TestAuth {
        type Caller = TestCaller;
        type PublicCtx = TestCap;
        type LocalOwnerCtx = TestCap;
        type RelayDeviceCtx = TestCap;
        type TrustedRelayCtx = TestCap;
        type WorkbenchCtx = TestCap;
        type RuntimeInternalCtx = TestCap;

        fn caller_kind(&self, _: &Self::Caller) -> &'static str {
            "test"
        }
        fn authorize_public(&self, _: &Self::Caller, _: RpcContext) -> Result<TestCap, Trailer> {
            Ok(TestCap)
        }
        fn authorize_local_owner(
            &self,
            _: &Self::Caller,
            _: RpcContext,
        ) -> Result<TestCap, Trailer> {
            Ok(TestCap)
        }
        fn authorize_relay_device(
            &self,
            _: &Self::Caller,
            _: RpcContext,
        ) -> Result<TestCap, Trailer> {
            Ok(TestCap)
        }
        fn authorize_trusted_relay(
            &self,
            _: &Self::Caller,
            _: RpcContext,
        ) -> Result<TestCap, Trailer> {
            Ok(TestCap)
        }
        fn authorize_workbench(&self, _: &Self::Caller, _: RpcContext) -> Result<TestCap, Trailer> {
            Ok(TestCap)
        }
        fn authorize_runtime_internal(
            &self,
            _: &Self::Caller,
            _: RpcContext,
        ) -> Result<TestCap, Trailer> {
            Ok(TestCap)
        }
        fn authorize_remote_write(&self, _: &Self::Caller) -> Result<(), Trailer> {
            Ok(())
        }
    }

    #[derive(Clone)]
    struct FakeRemoteDaemon {
        env_id: String,
        approval_state: Arc<Mutex<ApprovalState>>,
        revoked: Arc<Mutex<Vec<String>>>,
        /// Domain code and daemon version of a Hello refused for its version.
        refuses_hello: Option<(&'static str, &'static str)>,
        /// Ends the daemon and its Secure channel, as an update does.
        stopped: CancellationToken,
    }

    impl FakeRemoteDaemon {
        fn new(env_id: &str, approval_state: ApprovalState) -> Self {
            Self {
                env_id: env_id.to_owned(),
                approval_state: Arc::new(Mutex::new(approval_state)),
                revoked: Arc::default(),
                refuses_hello: None,
                stopped: CancellationToken::new(),
            }
        }
    }

    impl EnvironmentService<TestAuth> for FakeRemoteDaemon {
        fn hello(
            &self,
            _caller: TestCap,
            _request: HelloRequest,
        ) -> impl Future<Output = Result<HelloResponse, Trailer>> + Send {
            if let Some((code, version)) = self.refuses_hello {
                return std::future::ready(Err(Trailer::error(
                    StatusCode::FailedPrecondition,
                    code,
                    "incompatible",
                )
                .with_details(HashMap::from([(
                    "daemon_version".to_owned(),
                    version.to_owned(),
                )]))));
            }
            std::future::ready(Ok(HelloResponse {
                protocol_version: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS[0],
                app_version: "0.1.0".to_owned(),
                features: vec!["diagnostics".to_owned()],
                daemon: Some(DaemonDescriptor {
                    environment_id: self.env_id.parse().unwrap(),
                    app_version: "0.1.0".to_owned(),
                    protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
                    features: vec![],
                    pid: 4242,
                    started_at_ms: 1_000,
                    host: "cli".to_owned(),
                }),
                degraded: vec![],
            }))
        }

        fn ping(
            &self,
            _caller: TestCap,
            _request: PingRequest,
        ) -> impl Future<Output = Result<PingResponse, Trailer>> + Send {
            std::future::ready(Ok(PingResponse {}))
        }

        fn status(
            &self,
            _caller: TestCap,
            _request: StatusRequest,
        ) -> impl Future<Output = Result<StatusResponse, Trailer>> + Send {
            std::future::ready(Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::OWNER_ONLY,
                "owner only",
            )))
        }

        fn watch_activity(
            &self,
            _caller: TestCap,
            _request: WatchActivityRequest,
            _responses: sigo_rpc::ResponseSink<WatchActivityResponse>,
        ) -> impl Future<Output = Result<(), Trailer>> + Send {
            std::future::ready(Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::OWNER_ONLY,
                "owner only",
            )))
        }

        fn request_update(
            &self,
            _caller: TestCap,
            _request: RequestUpdateRequest,
            _responses: sigo_rpc::ResponseSink<RequestUpdateResponse>,
        ) -> impl Future<Output = Result<(), Trailer>> + Send {
            std::future::ready(Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::OWNER_ONLY,
                "owner only",
            )))
        }

        fn watch_update_requests(
            &self,
            _caller: TestCap,
            _request: WatchUpdateRequestsRequest,
            _responses: sigo_rpc::ResponseSink<WatchUpdateRequestsResponse>,
        ) -> impl Future<Output = Result<(), Trailer>> + Send {
            std::future::ready(Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::OWNER_ONLY,
                "owner only",
            )))
        }

        fn report_update(
            &self,
            _caller: TestCap,
            _request: ReportUpdateRequest,
        ) -> impl Future<Output = Result<ReportUpdateResponse, Trailer>> + Send {
            std::future::ready(Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::OWNER_ONLY,
                "owner only",
            )))
        }

        fn diagnostics(
            &self,
            _caller: TestCap,
            _request: DiagnosticsRequest,
        ) -> impl Future<Output = Result<DiagnosticsResponse, Trailer>> + Send {
            std::future::ready(Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::OWNER_ONLY,
                "owner only",
            )))
        }

        fn prepare_restart(
            &self,
            _caller: TestCap,
            _request: PrepareRestartRequest,
        ) -> impl Future<Output = Result<PrepareRestartResponse, Trailer>> + Send {
            std::future::ready(Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::OWNER_ONLY,
                "owner only",
            )))
        }

        fn mutate_environment(
            &self,
            _caller: TestCap,
            _request: MutateEnvironmentRequest,
        ) -> impl Future<Output = Result<MutateEnvironmentResponse, Trailer>> + Send {
            std::future::ready(Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::OWNER_ONLY,
                "owner only",
            )))
        }

        fn refresh_link(
            &self,
            _caller: TestCap,
            _request: RefreshLinkRequest,
        ) -> impl Future<Output = Result<RefreshLinkResponse, Trailer>> + Send {
            std::future::ready(Err(Trailer::error(
                StatusCode::PermissionDenied,
                codes::OWNER_ONLY,
                "owner only",
            )))
        }
    }

    impl WorkbenchService<TestAuth> for FakeRemoteDaemon {
        fn get_catalog(
            &self,
            _caller: TestCap,
            _request: GetCatalogRequest,
        ) -> impl Future<Output = Result<GetCatalogResponse, Trailer>> + Send {
            std::future::ready(Ok(GetCatalogResponse {
                catalog: Some(ProtoCatalog {
                    environment_id: self.env_id.parse().unwrap(),
                    name: "vps-tokyo".to_owned(),
                    targets: vec![CatalogTarget {
                        id: "core-remote".to_owned(),
                        name: "default".to_owned(),
                        socket_path: "/tmp/remote.sock".to_owned(),
                        status: "ready".to_owned(),
                        spaces: vec![],
                        terminals: vec![CatalogTerminal {
                            terminal_id: "t9".to_owned(),
                            name: "beta-agent".to_owned(),
                            title: "beta-agent".to_owned(),
                            state: "live".to_owned(),
                        }],
                    }],
                }),
            }))
        }

        fn read_screen(
            &self,
            _caller: TestCap,
            _request: ReadScreenRequest,
        ) -> impl Future<Output = Result<ReadScreenResponse, Trailer>> + Send {
            std::future::ready(Ok(ReadScreenResponse {
                text: String::new(),
            }))
        }
    }

    impl DeviceAccessService<TestAuth> for FakeRemoteDaemon {
        fn redeem_grant(
            &self,
            _caller: TestCap,
            _request: RedeemGrantRequest,
        ) -> impl Future<Output = Result<RedeemGrantResponse, Trailer>> + Send {
            std::future::ready(Ok(RedeemGrantResponse {
                outcome: RedeemGrantOutcome::Pending as i32,
                pending_expires_at_ms: 88_000,
            }))
        }

        fn redeem_add_device_code(
            &self,
            _caller: TestCap,
            _request: RedeemAddDeviceCodeRequest,
        ) -> impl Future<Output = Result<RedeemAddDeviceCodeResponse, Trailer>> + Send {
            std::future::ready(Err(Trailer::error(
                StatusCode::Unimplemented,
                codes::FAILED,
                "unused",
            )))
        }

        fn get_approval_status(
            &self,
            _caller: TestCap,
            _request: GetApprovalStatusRequest,
        ) -> impl Future<Output = Result<GetApprovalStatusResponse, Trailer>> + Send {
            std::future::ready({
                let st = *self.approval_state.lock().unwrap();
                Ok(GetApprovalStatusResponse {
                    state: st as i32,
                    expires_at_ms: 88_000,
                    ..Default::default()
                })
            })
        }

        fn list_devices(
            &self,
            _caller: TestCap,
            _request: ListDevicesRequest,
        ) -> impl Future<Output = Result<sigo_protocol::access::v1::ListDevicesResponse, Trailer>> + Send
        {
            std::future::ready(Ok(sigo_protocol::access::v1::ListDevicesResponse {
                current_device_id: "a".repeat(64),
                ..Default::default()
            }))
        }

        fn set_policy(
            &self,
            _caller: TestCap,
            _request: sigo_protocol::access::v1::SetPolicyRequest,
        ) -> impl Future<Output = Result<sigo_protocol::access::v1::SetPolicyResponse, Trailer>> + Send
        {
            std::future::ready(Err(Trailer::error(
                StatusCode::Unimplemented,
                codes::FAILED,
                "unused",
            )))
        }

        fn approve_device(
            &self,
            _caller: TestCap,
            _request: ApproveDeviceRequest,
        ) -> impl Future<Output = Result<sigo_protocol::access::v1::ApproveDeviceResponse, Trailer>> + Send
        {
            std::future::ready(Err(Trailer::error(
                StatusCode::Unimplemented,
                codes::FAILED,
                "unused",
            )))
        }

        fn deny_device(
            &self,
            _caller: TestCap,
            _request: DenyDeviceRequest,
        ) -> impl Future<Output = Result<sigo_protocol::access::v1::DenyDeviceResponse, Trailer>> + Send
        {
            std::future::ready(Err(Trailer::error(
                StatusCode::Unimplemented,
                codes::FAILED,
                "unused",
            )))
        }

        fn confirm_device(
            &self,
            _caller: TestCap,
            _request: sigo_protocol::access::v1::ConfirmDeviceRequest,
        ) -> impl Future<Output = Result<sigo_protocol::access::v1::ConfirmDeviceResponse, Trailer>> + Send
        {
            std::future::ready(Err(Trailer::error(
                StatusCode::Unimplemented,
                codes::FAILED,
                "unused",
            )))
        }

        fn revoke_device(
            &self,
            _caller: TestCap,
            request: RevokeDeviceRequest,
        ) -> impl Future<Output = Result<sigo_protocol::access::v1::RevokeDeviceResponse, Trailer>> + Send
        {
            self.revoked.lock().unwrap().push(request.device_id);
            std::future::ready(Ok(sigo_protocol::access::v1::RevokeDeviceResponse {
                revoked: true,
            }))
        }

        fn logout(
            &self,
            _caller: TestCap,
            _request: sigo_protocol::access::v1::LogoutRequest,
        ) -> impl Future<Output = Result<sigo_protocol::access::v1::LogoutResponse, Trailer>> + Send
        {
            std::future::ready(Err(Trailer::error(
                StatusCode::Unimplemented,
                codes::FAILED,
                "unused",
            )))
        }
    }

    fn sign_cert(
        env_signer: &EnvironmentSigner,
        env_id: &str,
        channel_pub: &[u8; POINT_SIZE],
    ) -> ChannelKeyCertificate {
        let pub_b64 = URL_SAFE_NO_PAD.encode(channel_pub);
        let msg = channel_key_certificate_message(
            &EnvironmentId::try_from(env_id).unwrap(),
            CHANNEL_KEY_PROTOCOL_VERSION,
            &pub_b64,
            999_999,
        );
        let sig = env_signer.sign_raw(msg.as_bytes()).unwrap();
        ChannelKeyCertificate {
            environment_id: env_id.parse().unwrap(),
            protocol_version: CHANNEL_KEY_PROTOCOL_VERSION,
            public_key: pub_b64,
            not_after: 999_999,
            signature: URL_SAFE_NO_PAD.encode(sig),
        }
    }

    fn spawn_responder(
        carrier: CarrierParts,
        env_id: String,
        priv_scalar: [u8; 32],
        pub_point: [u8; POINT_SIZE],
        admission: DeviceAdmission,
        reply: Vec<u8>,
        daemon: FakeRemoteDaemon,
    ) {
        tokio::spawn(async move {
            let static_key = StaticEnvironmentKey {
                environment_id: env_id.parse().unwrap(),
                public_key: pub_point,
                private_scalar: SecretKey32::new(priv_scalar),
            };
            let mut cfg = ResponderConfig::new(
                ResponderKeySelector::Select(Box::new(move |_| {
                    sigo_channel::handshake::KeySelection::EnvironmentKey(static_key.clone())
                })),
                Box::new(move |_| admission),
            );
            cfg.early_operations.insert(
                CHANNEL_ENROLLMENT_INTENT.to_owned(),
                Box::new(|_| Some(Vec::new())),
            );
            cfg.reply_to_device = Some(Box::new(move |_, _, _| Some(reply.clone())));
            let Ok(session) =
                MuxSession::accept_responder(carrier, cfg, SessionOptions::default()).await
            else {
                return;
            };
            let stopped = daemon.stopped.clone();
            let router = Arc::new(
                RpcRouter::new(TestAuth)
                    .with_service(EnvironmentServiceServer::new(daemon.clone()))
                    .with_service(WorkbenchServiceServer::new(daemon.clone()))
                    .with_service(DeviceAccessServiceServer::new(daemon)),
            );
            loop {
                let stream = tokio::select! {
                    () = stopped.cancelled() => {
                        session.close("daemon stopped");
                        return;
                    }
                    stream = session.accept_stream() => stream,
                };
                let Some(stream) = stream else { return };
                let r = Arc::clone(&router);
                tokio::spawn(async move {
                    r.dispatch_stream(stream, &TestCaller).await;
                });
            }
        });
    }

    #[tokio::test]
    async fn relay_transport_handles_offline_auto_reconnect_approval_and_revoked_retry() {
        let env_signer = EnvironmentSigner::generate().unwrap();
        let device_signer = Arc::new(EnvironmentSigner::generate().unwrap());
        let env_id = "env-tokyo".to_owned();
        let priv_scalar = [11u8; 32];
        let pub_point = AwsLcCryptoProvider
            .public_point_from_scalar(&priv_scalar)
            .unwrap();
        let cert = sign_cert(&env_signer, &env_id, &pub_point);
        let relay_origin = ServiceOrigin::parse("https://relay.example.test").unwrap();
        let daemon = FakeRemoteDaemon::new(&env_id, ApprovalState::Pending);
        let approval_state = Arc::clone(&daemon.approval_state);
        let revoked = Arc::clone(&daemon.revoked);

        let (c_enroll1_i, c_enroll1_r) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
        let (c_enroll2_i, c_enroll2_r) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
        spawn_responder(
            c_enroll1_r,
            env_id.clone(),
            priv_scalar,
            pub_point,
            DeviceAdmission::Untrusted,
            br#"{"status":"untrusted"}"#.to_vec(),
            daemon.clone(),
        );
        spawn_responder(
            c_enroll2_r,
            env_id.clone(),
            priv_scalar,
            pub_point,
            DeviceAdmission::Untrusted,
            br#"{"status":"untrusted","challenge":"chal-1"}"#.to_vec(),
            daemon.clone(),
        );

        let opener = Arc::new(ScriptedOpener::new(vec![
            ScriptedCarrier::Offline("relay closed (4404): environment_offline"),
            ScriptedCarrier::Ready(c_enroll1_i),
            ScriptedCarrier::Ready(c_enroll2_i),
        ]));
        let creds = Arc::new(FakeCredentials {
            signer: Arc::clone(&device_signer),
            label: "Studio MacBook".to_owned(),
        });
        let clock = Arc::new(FakeClock::new(UnixMs(10_000)));
        let connector = Arc::new(RelayConnector::with_ports(
            creds,
            opener,
            Arc::<FakeClock>::clone(&clock),
        ));

        let target = TransportTarget::Relay(Box::new(RelayTarget {
            environment_id: env_id.parse().unwrap(),
            environment_name: "vps-tokyo".to_owned(),
            relay_origin: relay_origin.clone(),
            public_key: env_signer.public_key_b64u().to_owned(),
            channel_key_certificate: Some(cert.clone()),
        }));
        let options = EnvironmentClientOptions {
            backoff: BackoffConfig {
                initial_ms: 20,
                max_ms: 50,
                max_jitter_percent: 0,
            },
            ..Default::default()
        };

        // Start against an initially offline remote -> transitions to offline -> reconnects ->
        // enters pending approval with verification code -> approves -> promotes SAME channel!
        let client = EnvironmentClient::start_with_ports(
            target,
            connector,
            Arc::<FakeClock>::clone(&clock),
            options.clone(),
        );

        let mut rx = client.subscribe();
        tokio::time::timeout(Duration::from_secs(5), async {
            while !matches!(
                rx.borrow().relay_access,
                RelayAccessInfo::ApprovalPending { .. }
            ) {
                rx.changed().await.unwrap();
            }
        })
        .await
        .unwrap();
        let pending_snap = client.snapshot();
        assert!(!pending_snap.connected);
        assert!(matches!(
            pending_snap.relay_access,
            RelayAccessInfo::ApprovalPending {
                expires_at_ms: 88_000,
                ..
            }
        ));

        // Approve on remote -> next poll upgrades existing Noise NK channel to Connected!
        *approval_state.lock().unwrap() = ApprovalState::Approved;
        client.request_reconnect();
        tokio::time::timeout(Duration::from_secs(5), async {
            while !rx.borrow().connected {
                rx.changed().await.unwrap();
            }
        })
        .await
        .unwrap();
        let connected_snap = client.snapshot();
        assert!(connected_snap.connected);
        assert_eq!(
            connected_snap
                .environment_id
                .as_ref()
                .map(EnvironmentId::as_str),
            Some(env_id.as_str())
        );
        assert_eq!(connected_snap.relay_access, RelayAccessInfo::Clear);

        let catalog = client.get_catalog().await.unwrap();
        assert_eq!(catalog.name, "vps-tokyo");
        assert_eq!(catalog.targets[0].terminals[0].name, "beta-agent");

        client.shutdown().await;

        // Revoked path: stops auto-polling until explicit retry_connect() after restore.
        let (rev_i, rev_r) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
        let (restored_i, restored_r) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
        spawn_responder(
            rev_r,
            env_id.clone(),
            priv_scalar,
            pub_point,
            DeviceAdmission::Untrusted,
            br#"{"status":"revoked"}"#.to_vec(),
            daemon.clone(),
        );
        spawn_responder(
            restored_r,
            env_id.clone(),
            priv_scalar,
            pub_point,
            DeviceAdmission::Trusted,
            br#"{"status":"trusted"}"#.to_vec(),
            daemon,
        );
        let opener2 = Arc::new(ScriptedOpener::new(vec![
            ScriptedCarrier::Ready(rev_i),
            ScriptedCarrier::Ready(restored_i),
        ]));
        let creds2 = Arc::new(FakeCredentials {
            signer: device_signer,
            label: "Studio MacBook".to_owned(),
        });
        let connector2 = Arc::new(RelayConnector::with_ports(
            creds2,
            opener2,
            Arc::<FakeClock>::clone(&clock),
        ));
        let client2 = EnvironmentClient::start_with_ports(
            TransportTarget::Relay(Box::new(RelayTarget {
                environment_id: env_id.parse().unwrap(),
                environment_name: "vps-tokyo".to_owned(),
                relay_origin,
                public_key: env_signer.public_key_b64u().to_owned(),
                channel_key_certificate: Some(cert),
            })),
            connector2,
            clock,
            options,
        );
        let mut rx2 = client2.subscribe();
        tokio::time::timeout(Duration::from_secs(5), async {
            while rx2.borrow().relay_access != RelayAccessInfo::Revoked {
                rx2.changed().await.unwrap();
            }
        })
        .await
        .unwrap();
        // Verify revoked state does NOT auto-recover even after 150ms (> 3x backoff).
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(client2.snapshot().relay_access, RelayAccessInfo::Revoked);
        assert!(!client2.snapshot().connected);
        // Explicit Retry reconnects immediately once restored!
        client2.retry_connect().await.unwrap();
        assert!(client2.snapshot().connected);
        assert_eq!(client2.snapshot().relay_access, RelayAccessInfo::Clear);

        // Signing out asks the Environment to revoke the device it sees, not one this side names.
        client2.end_own_trust().await.unwrap();
        assert_eq!(*revoked.lock().unwrap(), ["a".repeat(64)]);
        client2.shutdown().await;
    }

    /// A remote computer that trusts this device and is reachable once per scripted carrier.
    struct TrustedRemote {
        env_signer: EnvironmentSigner,
        channel_point: [u8; POINT_SIZE],
    }

    const TRUSTED_ENV: &str = "env-tokyo";
    const TRUSTED_SCALAR: [u8; 32] = [11; 32];

    impl TrustedRemote {
        fn new() -> Self {
            Self {
                env_signer: EnvironmentSigner::generate().unwrap(),
                channel_point: AwsLcCryptoProvider
                    .public_point_from_scalar(&TRUSTED_SCALAR)
                    .unwrap(),
            }
        }

        fn serve(&self, daemon: &FakeRemoteDaemon) -> ScriptedCarrier {
            let (initiator, responder) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
            spawn_responder(
                responder,
                TRUSTED_ENV.to_owned(),
                TRUSTED_SCALAR,
                self.channel_point,
                DeviceAdmission::Trusted,
                br#"{"status":"trusted"}"#.to_vec(),
                daemon.clone(),
            );
            ScriptedCarrier::Ready(initiator)
        }

        fn connect(&self, opener: &Arc<ScriptedOpener>) -> EnvironmentClient {
            let clock = Arc::new(FakeClock::new(UnixMs(10_000)));
            let connector = RelayConnector::with_ports(
                Arc::new(FakeCredentials {
                    signer: Arc::new(EnvironmentSigner::generate().unwrap()),
                    label: "Studio MacBook".to_owned(),
                }),
                Arc::<ScriptedOpener>::clone(opener),
                Arc::<FakeClock>::clone(&clock),
            );
            EnvironmentClient::start_with_ports(
                TransportTarget::Relay(Box::new(RelayTarget {
                    environment_id: EnvironmentId::from_static(TRUSTED_ENV),
                    environment_name: "vps-tokyo".to_owned(),
                    relay_origin: ServiceOrigin::parse("https://relay.example.test").unwrap(),
                    public_key: self.env_signer.public_key_b64u().to_owned(),
                    channel_key_certificate: Some(sign_cert(
                        &self.env_signer,
                        TRUSTED_ENV,
                        &self.channel_point,
                    )),
                })),
                Arc::new(connector),
                clock,
                EnvironmentClientOptions {
                    backoff: BackoffConfig {
                        initial_ms: 20,
                        max_ms: 50,
                        max_jitter_percent: 0,
                    },
                    ..Default::default()
                },
            )
        }
    }

    async fn wait_for(
        client: &EnvironmentClient,
        ready: impl FnMut(&EnvironmentConnectionSnapshot) -> bool,
    ) -> EnvironmentConnectionSnapshot {
        let mut snapshots = client.subscribe();
        tokio::time::timeout(Duration::from_secs(5), snapshots.wait_for(ready))
            .await
            .unwrap()
            .unwrap()
            .clone()
    }

    #[tokio::test]
    async fn an_incompatible_remote_says_which_side_to_update_and_connects_after_its_update() {
        for (code, version, update_desktop) in [
            (codes::UPDATE_DAEMON, "0.0.1", false),
            (codes::UPDATE_CLIENT, "99.0.0", true),
        ] {
            let remote = TrustedRemote::new();
            let mut old = FakeRemoteDaemon::new(TRUSTED_ENV, ApprovalState::Approved);
            old.refuses_hello = Some((code, version));
            let updated = FakeRemoteDaemon::new(TRUSTED_ENV, ApprovalState::Approved);
            let opener = Arc::new(ScriptedOpener::new(vec![
                ScriptedCarrier::Offline("relay closed (4404): environment_offline"),
                remote.serve(&old),
                ScriptedCarrier::Offline("relay closed (4404): environment_offline"),
                remote.serve(&updated),
            ]));
            let client = remote.connect(&opener);

            let refused = wait_for(&client, |snap| snap.version_mismatch.is_some()).await;
            assert_eq!(refused.state_label, "failed");
            // It was offline before, and it is not now.
            assert_eq!(refused.relay_access, RelayAccessInfo::Clear);
            assert_eq!(
                refused.version_mismatch,
                Some(VersionMismatchInfo {
                    update_desktop,
                    daemon_version: Some(version.to_owned()),
                })
            );

            // More than three times the longest backoff, and a refresh of My computers.
            client.request_reconnect();
            tokio::time::sleep(Duration::from_millis(200)).await;
            assert_eq!(opener.remaining(), 2, "no attempt while incompatible");
            assert_eq!(client.snapshot(), refused);

            old.stopped.cancel();
            assert!(
                wait_for(&client, |snap| snap.connected)
                    .await
                    .version_mismatch
                    .is_none()
            );
            client.shutdown().await;
        }
    }

    #[tokio::test]
    async fn a_remote_too_old_for_the_relay_needs_an_update_until_retry() {
        let remote = TrustedRemote::new();
        let updated = FakeRemoteDaemon::new(TRUSTED_ENV, ApprovalState::Approved);
        let opener = Arc::new(ScriptedOpener::new(vec![
            ScriptedCarrier::TooOld("relay closed (4406): environment_update_required"),
            remote.serve(&updated),
        ]));
        let client = remote.connect(&opener);
        let refused = wait_for(&client, |snap| snap.version_mismatch.is_some()).await;
        assert_eq!(
            refused.version_mismatch,
            Some(VersionMismatchInfo {
                update_desktop: false,
                daemon_version: None,
            })
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(opener.remaining(), 1);
        client.retry_connect().await.unwrap();
        assert!(client.snapshot().connected);
        client.shutdown().await;
    }
}
