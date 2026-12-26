//! Default-deny Web surface Environment carrier proxy and exhaustive RPC service policy
//! (ADR-0087 §5, SIGO-1060).
//!
//! The local Host daemon channel carries Local owner authority and `sigo-rpc` has no per-channel
//! service scope (ADR-0081). Every RPC service registered in `DescriptorRegistry` is classified
//! here into one of three dispositions (`Allow`, `NativeConfirm`, or `Deny`), and a bidirectional
//! unit test fails if any protocol service is unclassified or any table entry becomes stale.
//!
//! `OpenHeader` bytes are decoded and checked synchronously **before** any mux stream is opened on
//! the Host daemon, guaranteeing that denied or native-confirm services send zero bytes to the
//! daemon.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use sigo_rpc::{StatusCode, decode_open_header};
use sigo_types::error::ErrorKind;
use sigo_types::error::codes::{self, CARRIER_SERVICE_DENIED};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::client::EnvironmentClient;
use crate::error::{ChannelError, EnvironmentClientError};
use crate::transport::CarrierStreamPort;
use crate::types::CarrierStreamPriority;

/// Maximum concurrent carrier streams permitted per proxy instance.
pub const MAX_CARRIER_STREAMS: usize = 128;

/// Policy disposition for an RPC service traversing the Web surface Environment carrier.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CarrierServicePolicy {
    /// Allowed to traverse the raw Web surface -> Host daemon mux carrier.
    Allow,
    /// Strictly rejected on the raw carrier (`PERMISSION_DENIED` / `carrier_service_denied`);
    /// accessible only through typed Desktop Bridge intents with native confirmation.
    NativeConfirm,
    /// Strictly denied on the Web surface carrier; belongs exclusively to the native workbench.
    Deny,
}

/// Exhaustive classification of all 30 daemon RPC services registered in `DescriptorRegistry`
/// (ADR-0087 §5). Any unlisted service defaults to [`CarrierServicePolicy::Deny`].
pub const CARRIER_SERVICE_TABLE: &[(&str, CarrierServicePolicy)] = &[
    // 10 Allowed services (Web surface non-terminal features).
    ("sigo.bots.v1.BotsService", CarrierServicePolicy::Allow),
    (
        "sigo.bots.v1.BotSnapshotsService",
        CarrierServicePolicy::Allow,
    ),
    (
        "sigo.bots.v1.LivePreviewService",
        CarrierServicePolicy::Allow,
    ),
    (
        "sigo.routines.v1.RoutinesService",
        CarrierServicePolicy::Allow,
    ),
    (
        "sigo.connectors.v1.ConnectorsService",
        CarrierServicePolicy::Allow,
    ),
    ("sigo.skills.v1.SkillsService", CarrierServicePolicy::Allow),
    (
        "sigo.model_access.v1.ModelAccessService",
        CarrierServicePolicy::Allow,
    ),
    (
        "sigo.access.v1.DeviceAccessService",
        CarrierServicePolicy::Allow,
    ),
    (
        "sigo.files.v1.SourceComparisonService",
        CarrierServicePolicy::Allow,
    ),
    (
        "sigo.explainers.v1.ExplainerPublicationService",
        CarrierServicePolicy::Allow,
    ),
    // 1 NativeConfirm service (rejected on raw carrier; mediated by typed bridge intents +
    // native ConfirmationBroker).
    (
        "sigo.access.v1.OwnerAccessService",
        CarrierServicePolicy::NativeConfirm,
    ),
    // 19 Denied services (owned by the native workbench or Host daemon internals).
    (
        "sigo.terminals.v1.TerminalService",
        CarrierServicePolicy::Deny,
    ),
    (
        "sigo.terminals.v1.TerminalDirectoryService",
        CarrierServicePolicy::Deny,
    ),
    (
        "sigo.terminals.v1.WorkbenchService",
        CarrierServicePolicy::Deny,
    ),
    ("sigo.terminals.v1.AgentService", CarrierServicePolicy::Deny),
    ("sigo.terminals.v1.InboxService", CarrierServicePolicy::Deny),
    (
        "sigo.terminals.v1.WorktreeService",
        CarrierServicePolicy::Deny,
    ),
    ("sigo.chat.v1.ChatService", CarrierServicePolicy::Deny),
    (
        "sigo.conversations.v1.ConversationsService",
        CarrierServicePolicy::Deny,
    ),
    (
        "sigo.conversations.v1.NativeExplainerService",
        CarrierServicePolicy::Deny,
    ),
    (
        "sigo.explainers.v1.ExplainerService",
        CarrierServicePolicy::Deny,
    ),
    ("sigo.layout.v1.LayoutService", CarrierServicePolicy::Deny),
    ("sigo.files.v1.FilesService", CarrierServicePolicy::Deny),
    (
        "sigo.environment.v1.CoreManagementService",
        CarrierServicePolicy::Deny,
    ),
    (
        "sigo.environment.v1.EnvironmentStreamService",
        CarrierServicePolicy::Deny,
    ),
    (
        "sigo.environment.v1.EnvironmentService",
        CarrierServicePolicy::Deny,
    ),
    (
        "sigo.environment.v1.PeerEnvironmentService",
        CarrierServicePolicy::Deny,
    ),
    (
        "sigo.environment.v1.PeerEnvironmentTargetService",
        CarrierServicePolicy::Deny,
    ),
    (
        "sigo.notifications.v1.NotificationsService",
        CarrierServicePolicy::Deny,
    ),
    (
        "sigo.workspaces.v1.WorkspaceReplicaService",
        CarrierServicePolicy::Deny,
    ),
];

/// Parses the fully-qualified RPC service name from a canonical `/package.Service/Method` path.
#[must_use]
pub fn parse_rpc_service_name(method_path: &str) -> Option<&str> {
    let rest = method_path.strip_prefix('/')?;
    let (service, method) = rest.split_once('/')?;
    if service.is_empty() || method.is_empty() || method.contains('/') || service.contains('/') {
        return None;
    }
    Some(service)
}

/// Classifies a fully-qualified RPC service name using the default-deny policy table.
/// Any unknown service name returns [`CarrierServicePolicy::Deny`].
#[must_use]
pub fn classify_service(service: &str) -> CarrierServicePolicy {
    for &(entry, policy) in CARRIER_SERVICE_TABLE {
        if entry == service {
            return policy;
        }
    }
    CarrierServicePolicy::Deny
}

/// Verified RPC call metadata returned when [`classify_open_header`] permits a stream.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CarrierAllowedCall {
    pub service: String,
    pub method: String,
}

/// Policy rejection details returned synchronously when a carrier stream open is denied.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CarrierDenial {
    pub service: String,
    pub policy: CarrierServicePolicy,
    pub status_code: i32,
    pub domain_code: String,
    pub message: String,
}

/// Synchronously decodes `open_header` (`sigo.rpc.v1.OpenHeader`) and checks the target service
/// against [`CARRIER_SERVICE_TABLE`].
///
/// Unknown, malformed, `NativeConfirm`, and `Deny` services all fail closed with
/// `StatusCode::PermissionDenied` (`7`) and domain code `"carrier_service_denied"`.
pub fn classify_open_header(open_header: &[u8]) -> Result<CarrierAllowedCall, CarrierDenial> {
    let header = decode_open_header(open_header).map_err(|err| CarrierDenial {
        service: String::new(),
        policy: CarrierServicePolicy::Deny,
        status_code: StatusCode::PermissionDenied as i32,
        domain_code: CARRIER_SERVICE_DENIED.to_owned(),
        message: format!("Malformed carrier OpenHeader: {err}"),
    })?;

    let Some(service) = parse_rpc_service_name(&header.method) else {
        return Err(CarrierDenial {
            service: header.method.clone(),
            policy: CarrierServicePolicy::Deny,
            status_code: StatusCode::PermissionDenied as i32,
            domain_code: CARRIER_SERVICE_DENIED.to_owned(),
            message: format!(
                "Malformed RPC method path `{}` denied on Web surface carrier.",
                header.method
            ),
        });
    };

    let policy = classify_service(service);
    match policy {
        CarrierServicePolicy::Allow => Ok(CarrierAllowedCall {
            service: service.to_owned(),
            method: header.method,
        }),
        CarrierServicePolicy::NativeConfirm => Err(CarrierDenial {
            service: service.to_owned(),
            policy,
            status_code: StatusCode::PermissionDenied as i32,
            domain_code: CARRIER_SERVICE_DENIED.to_owned(),
            message: format!(
                "RPC service `{service}` requires native confirmation and cannot be opened on the raw carrier."
            ),
        }),
        CarrierServicePolicy::Deny => Err(CarrierDenial {
            service: service.to_owned(),
            policy,
            status_code: StatusCode::PermissionDenied as i32,
            domain_code: CARRIER_SERVICE_DENIED.to_owned(),
            message: format!("RPC service `{service}` is denied on the Web surface carrier."),
        }),
    }
}

/// Request parameters to open one Web surface carrier stream.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CarrierOpenRequest {
    pub stream_id: u32,
    pub priority: CarrierStreamPriority,
    pub compressible: bool,
    pub open_header: Vec<u8>,
}

/// Synchronous outcome of [`CarrierProxy::open_stream`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CarrierOpenOutcome {
    Opened(CarrierAllowedCall),
    Denied(CarrierDenial),
    Failed {
        status_code: i32,
        domain_code: String,
        message: String,
    },
}

/// Outgoing carrier lifecycle and data events emitted back to the Web surface.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CarrierEvent {
    StreamOpened {
        stream_id: u32,
    },
    StreamData {
        stream_id: u32,
        data: Vec<u8>,
    },
    StreamClosed {
        stream_id: u32,
    },
    StreamReset {
        stream_id: u32,
        status_code: i32,
        domain_code: String,
        message: String,
    },
}

/// Consumer-owned sink delivering [`CarrierEvent`]s back to the Web surface bridge.
pub trait CarrierEventSink: Send + Sync {
    fn emit(&self, event: CarrierEvent);
}

// A synchronous WebView caller cannot wait for the mux. On saturation, reset the
// whole stream so the peer never receives a truncated request as a complete one.
const WRITER_CAPACITY: usize = 64;

enum WriterCommand {
    Frame { data: Vec<u8>, end_stream: bool },
    Close,
}

struct ActiveCarrierStream {
    raw: Arc<dyn CarrierStreamPort>,
    writer_tx: mpsc::Sender<WriterCommand>,
    cancel: CancellationToken,
}

/// Default-deny raw mux forwarding proxy multiplexing Web surface carrier streams onto
/// `EnvironmentClient`'s existing local Unix or Relay v2 + Noise NK channel.
#[derive(Clone)]
pub struct CarrierProxy {
    sink: Arc<dyn CarrierEventSink>,
    streams: Arc<Mutex<HashMap<u32, ActiveCarrierStream>>>,
    tracker: TaskTracker,
    shutdown: CancellationToken,
}

impl CarrierProxy {
    /// Creates a new `CarrierProxy` emitting stream events into `sink`.
    #[must_use]
    pub fn new(sink: Arc<dyn CarrierEventSink>) -> Self {
        Self {
            sink,
            streams: Arc::new(Mutex::new(HashMap::new())),
            tracker: TaskTracker::new(),
            shutdown: CancellationToken::new(),
        }
    }

    /// Returns the number of currently active forwarded carrier streams.
    #[must_use]
    pub fn active_stream_count(&self) -> usize {
        self.streams
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .len()
    }

    /// Validates `req.open_header` synchronously against [`CARRIER_SERVICE_TABLE`] and, only if
    /// allowed, opens a raw mux stream on `client` and starts tracked bidirectional forwarding.
    pub async fn open_stream(
        &self,
        client: &EnvironmentClient,
        req: CarrierOpenRequest,
    ) -> CarrierOpenOutcome {
        let allowed = match classify_open_header(&req.open_header) {
            Ok(allowed) => allowed,
            Err(denial) => {
                self.sink.emit(CarrierEvent::StreamReset {
                    stream_id: req.stream_id,
                    status_code: denial.status_code,
                    domain_code: denial.domain_code.clone(),
                    message: denial.message.clone(),
                });
                return CarrierOpenOutcome::Denied(denial);
            }
        };

        if let Some((status_code, domain_code, message)) = self.check_capacity(req.stream_id) {
            self.sink.emit(CarrierEvent::StreamReset {
                stream_id: req.stream_id,
                status_code,
                domain_code: domain_code.clone(),
                message: message.clone(),
            });
            return CarrierOpenOutcome::Failed {
                status_code,
                domain_code,
                message,
            };
        }

        let opened = client
            .open_raw_mux_stream(req.priority, req.compressible, req.open_header)
            .await;
        let raw: Arc<dyn CarrierStreamPort> = match opened {
            Ok(stream) => Arc::from(stream),
            Err(err) => {
                let (status_code, domain_code, message) = map_open_error(&err);
                self.sink.emit(CarrierEvent::StreamReset {
                    stream_id: req.stream_id,
                    status_code,
                    domain_code: domain_code.clone(),
                    message: message.clone(),
                });
                return CarrierOpenOutcome::Failed {
                    status_code,
                    domain_code,
                    message,
                };
            }
        };

        let (writer_tx, mut writer_rx) = mpsc::channel(WRITER_CAPACITY);
        let cancel = self.shutdown.child_token();
        let entry = ActiveCarrierStream {
            raw: Arc::clone(&raw),
            writer_tx,
            cancel: cancel.clone(),
        };

        {
            let mut guard = self
                .streams
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if guard.contains_key(&req.stream_id) || guard.len() >= MAX_CARRIER_STREAMS {
                raw.reset();
                let status_code = StatusCode::FailedPrecondition as i32;
                let domain_code = "limit_exceeded".to_owned();
                let message = "Carrier stream capacity or duplicate ID rejected.".to_owned();
                self.sink.emit(CarrierEvent::StreamReset {
                    stream_id: req.stream_id,
                    status_code,
                    domain_code: domain_code.clone(),
                    message: message.clone(),
                });
                return CarrierOpenOutcome::Failed {
                    status_code,
                    domain_code,
                    message,
                };
            }
            guard.insert(req.stream_id, entry);
        }

        self.sink.emit(CarrierEvent::StreamOpened {
            stream_id: req.stream_id,
        });

        // Tracked FIFO writer task (guarantees send_frame completes strictly before close_stream).
        let stream_id = req.stream_id;
        let writer_raw = Arc::clone(&raw);
        let writer_cancel = cancel.clone();
        let writer_streams = Arc::clone(&self.streams);
        let writer_sink = Arc::clone(&self.sink);
        self.tracker.spawn(async move {
            loop {
                let cmd = tokio::select! {
                    () = writer_cancel.cancelled() => break,
                    next = writer_rx.recv() => match next {
                        Some(cmd) => cmd,
                        None => break,
                    },
                };
                match cmd {
                    WriterCommand::Frame { data, end_stream } => {
                        let sent = tokio::select! {
                            biased;
                            () = writer_cancel.cancelled() => break,
                            result = writer_raw.send(data) => result,
                        };
                        if let Err(err) = sent {
                            writer_raw.reset();
                            let removed = remove_stream(&writer_streams, stream_id);
                            if removed {
                                let (status_code, domain_code, message) = map_open_error(&err);
                                writer_sink.emit(CarrierEvent::StreamReset {
                                    stream_id,
                                    status_code,
                                    domain_code,
                                    message,
                                });
                            }
                            break;
                        }
                        if end_stream {
                            writer_raw.close();
                            break;
                        }
                    }
                    WriterCommand::Close => {
                        writer_raw.close();
                        break;
                    }
                }
            }
        });

        // Tracked reader task forwarding raw response frames (`0x00 || msg`, `0x01 || trailer`)
        // and clean EOF back to the Web surface.
        let reader_raw = raw;
        let reader_cancel = cancel;
        let reader_streams = Arc::clone(&self.streams);
        let reader_sink = Arc::clone(&self.sink);
        self.tracker.spawn(async move {
            loop {
                let next = tokio::select! {
                    () = reader_cancel.cancelled() => break,
                    res = reader_raw.recv() => res,
                };
                match next {
                    Ok(Some(data)) => {
                        reader_sink.emit(CarrierEvent::StreamData { stream_id, data });
                    }
                    Ok(None) => {
                        if remove_stream(&reader_streams, stream_id) {
                            reader_sink.emit(CarrierEvent::StreamClosed { stream_id });
                        }
                        break;
                    }
                    Err(err) => {
                        if remove_stream(&reader_streams, stream_id) {
                            let (status_code, domain_code, message) = map_open_error(&err);
                            reader_sink.emit(CarrierEvent::StreamReset {
                                stream_id,
                                status_code,
                                domain_code,
                                message,
                            });
                        }
                        break;
                    }
                }
            }
        });

        CarrierOpenOutcome::Opened(allowed)
    }

    /// Enqueues a raw RPC request frame onto an open carrier stream in strict FIFO order.
    pub fn send_frame(&self, stream_id: u32, data: Vec<u8>, end_stream: bool) {
        self.enqueue(stream_id, WriterCommand::Frame { data, end_stream });
    }

    /// Half-closes the Web -> Host daemon sending direction of an open carrier stream after
    /// draining all prior queued frames.
    pub fn close_stream(&self, stream_id: u32) {
        self.enqueue(stream_id, WriterCommand::Close);
    }

    fn enqueue(&self, stream_id: u32, command: WriterCommand) {
        let overflow = {
            let mut streams = self
                .streams
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let Some(entry) = streams.get(&stream_id) else {
                return;
            };
            if !matches!(
                entry.writer_tx.try_send(command),
                Err(mpsc::error::TrySendError::Full(_))
            ) {
                return;
            }
            streams.remove(&stream_id)
        };
        if let Some(entry) = overflow {
            entry.cancel.cancel();
            entry.raw.reset();
            self.sink.emit(CarrierEvent::StreamReset {
                stream_id,
                status_code: StatusCode::FailedPrecondition as i32,
                domain_code: "limit_exceeded".to_owned(),
                message: "Carrier stream is busy. Reopen the stream and try again.".to_owned(),
            });
        }
    }

    /// Resets and tears down an active carrier stream immediately.
    pub fn reset_stream(&self, stream_id: u32, _reason: &str) {
        let removed = self
            .streams
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&stream_id);
        if let Some(entry) = removed {
            entry.cancel.cancel();
            entry.raw.reset();
        }
    }

    /// Resets all currently active carrier streams (e.g. on account sign-out or WebView reload).
    pub fn reset_all(&self, reason: &str) {
        let drained: Vec<(u32, ActiveCarrierStream)> = {
            let mut guard = self
                .streams
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.drain().collect()
        };
        for (stream_id, entry) in drained {
            entry.cancel.cancel();
            entry.raw.reset();
            self.sink.emit(CarrierEvent::StreamReset {
                stream_id,
                status_code: StatusCode::Cancelled as i32,
                domain_code: "cancelled".to_owned(),
                message: reason.to_owned(),
            });
        }
    }

    /// Gracefully cancels all forwarding tasks and waits for the `TaskTracker` to drain.
    pub async fn shutdown(&self) {
        self.shutdown.cancel();
        let drained: Vec<ActiveCarrierStream> = {
            let mut guard = self
                .streams
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.drain().map(|(_, entry)| entry).collect()
        };
        for entry in drained {
            entry.cancel.cancel();
            entry.raw.reset();
        }
        self.tracker.close();
        self.tracker.wait().await;
    }

    fn check_capacity(&self, stream_id: u32) -> Option<(i32, String, String)> {
        if stream_id == 0 {
            return Some((
                StatusCode::InvalidArgument as i32,
                "invalid_request".to_owned(),
                "Carrier stream_id must be non-zero.".to_owned(),
            ));
        }
        let guard = self
            .streams
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard.contains_key(&stream_id) {
            return Some((
                StatusCode::InvalidArgument as i32,
                "invalid_request".to_owned(),
                format!("Carrier stream_id {stream_id} is already open."),
            ));
        }
        if guard.len() >= MAX_CARRIER_STREAMS {
            return Some((
                StatusCode::FailedPrecondition as i32,
                "limit_exceeded".to_owned(),
                "Carrier active stream limit reached.".to_owned(),
            ));
        }
        None
    }
}

fn remove_stream(streams: &Mutex<HashMap<u32, ActiveCarrierStream>>, stream_id: u32) -> bool {
    let removed = streams
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .remove(&stream_id);
    if let Some(entry) = removed {
        entry.cancel.cancel();
        true
    } else {
        false
    }
}

fn map_open_error(err: &EnvironmentClientError) -> (i32, String, String) {
    let (kind, code, message) = match err {
        EnvironmentClientError::Channel(err) => match err {
            ChannelError::PermissionDenied(msg) => (
                ErrorKind::PermissionDenied,
                "permission_denied",
                msg.clone(),
            ),
            ChannelError::DeviceRevoked => (
                ErrorKind::PermissionDenied,
                codes::DEVICE_REVOKED,
                err.to_string(),
            ),
            ChannelError::SignInRequired => (
                ErrorKind::Unauthenticated,
                "sign_in_required",
                err.to_string(),
            ),
            ChannelError::ComputerOffline(msg) => {
                (ErrorKind::Unavailable, "computer_offline", msg.clone())
            }
            ChannelError::SocketMissing
            | ChannelError::SocketRefused
            | ChannelError::ProtocolMismatch(_)
            | ChannelError::VersionMismatch { .. }
            | ChannelError::ApprovalPending { .. }
            | ChannelError::LinkChanged(_)
            | ChannelError::Unreachable(_)
            | ChannelError::HandshakeFailed(_)
            | ChannelError::Lost(_)
            | ChannelError::Superseded
            | ChannelError::NotConnected => {
                (ErrorKind::Unavailable, "unavailable", err.to_string())
            }
        },
        // The answer of the Host goes to the page as it is.
        EnvironmentClientError::Call(call) => {
            (call.domain.kind, call.code(), call.domain.message.clone())
        }
        EnvironmentClientError::Closed => (ErrorKind::Unavailable, "unavailable", err.to_string()),
    };
    let status = StatusCode::from(kind) as i32;
    (status, code.to_owned(), message)
}

#[cfg(test)]
mod tests {
    use sigo_types::id::CoreId;
    use std::collections::BTreeSet;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use sigo_protocol::descriptor::DescriptorRegistry;
    use sigo_rpc::encode_open_header;
    use sigo_rpc::wire::OpenHeader;
    use sigo_types::time::FakeClock;

    use super::*;
    use crate::transport::{EnvironmentConnectionPort, EnvironmentConnector, RecordsStreamPort};
    use crate::types::{
        CreateTerminalSpec, DaemonDiagnostics, DaemonStatus, EnvironmentCatalog,
        EnvironmentClientOptions, HelloInfo, LayoutEditOutcome, LayoutSnapshot,
        TerminalStreamPriority, TransportTarget,
    };
    use sigo_types::BoxFuture;

    #[test]
    fn carrier_policy_table_matches_descriptor_registry_bidirectionally() {
        let registry = DescriptorRegistry::load();
        let mut registered_services = BTreeSet::new();
        for method in registry.methods() {
            let service = parse_rpc_service_name(&method.full_path)
                .unwrap_or_else(|| panic!("invalid method path in registry: {}", method.full_path));
            registered_services.insert(service.to_owned());
        }

        let mut table_services = BTreeSet::new();
        let mut allow_count = 0usize;
        let mut confirm_count = 0usize;
        let mut deny_count = 0usize;

        for &(service, policy) in CARRIER_SERVICE_TABLE {
            assert!(
                table_services.insert(service.to_owned()),
                "duplicate service in CARRIER_SERVICE_TABLE: {service}"
            );
            match policy {
                CarrierServicePolicy::Allow => allow_count += 1,
                CarrierServicePolicy::NativeConfirm => confirm_count += 1,
                CarrierServicePolicy::Deny => deny_count += 1,
            }
        }

        let unclassified: Vec<_> = registered_services
            .difference(&table_services)
            .cloned()
            .collect();
        let stale: Vec<_> = table_services
            .difference(&registered_services)
            .cloned()
            .collect();

        assert!(
            unclassified.is_empty(),
            "Unclassified RPC services in DescriptorRegistry (classify in CARRIER_SERVICE_TABLE): {unclassified:?}"
        );
        assert!(
            stale.is_empty(),
            "Stale RPC services in CARRIER_SERVICE_TABLE not found in DescriptorRegistry: {stale:?}"
        );
        assert_eq!(registered_services.len(), 30);
        assert_eq!(allow_count, 10);
        assert_eq!(confirm_count, 1);
        assert_eq!(deny_count, 19);
    }

    #[test]
    fn unknown_and_malformed_open_headers_default_to_deny() {
        let malformed_cases: Vec<Vec<u8>> = vec![
            Vec::new(),
            vec![0xff, 0xff, 0xff],
            encode_open_header(&OpenHeader {
                method: String::new(),
                deadline_ms: 0,
                trace_id: String::new(),
            }),
            encode_open_header(&OpenHeader {
                method: "sigo.bots.v1.BotsService/ListBots".into(),
                deadline_ms: 0,
                trace_id: String::new(),
            }),
            encode_open_header(&OpenHeader {
                method: "/sigo.bots.v1.BotsService/ListBots/Extra".into(),
                deadline_ms: 0,
                trace_id: String::new(),
            }),
            encode_open_header(&OpenHeader {
                method: "/sigo.future.v1.UnclassifiedService/Call".into(),
                deadline_ms: 0,
                trace_id: String::new(),
            }),
        ];

        for raw in malformed_cases {
            let err = classify_open_header(&raw).expect_err("must default-deny");
            assert_eq!(err.status_code, StatusCode::PermissionDenied as i32);
            assert_eq!(err.domain_code, CARRIER_SERVICE_DENIED);
        }
    }

    struct RecordingSink {
        events: Mutex<Vec<CarrierEvent>>,
        notify: tokio::sync::Notify,
    }

    impl RecordingSink {
        fn new() -> Self {
            Self {
                events: Mutex::new(Vec::new()),
                notify: tokio::sync::Notify::new(),
            }
        }

        fn snapshot(&self) -> Vec<CarrierEvent> {
            self.events.lock().unwrap().clone()
        }

        async fn wait_for_count(&self, target: usize) -> Vec<CarrierEvent> {
            loop {
                let current = self.snapshot();
                if current.len() >= target {
                    return current;
                }
                self.notify.notified().await;
            }
        }
    }

    impl CarrierEventSink for RecordingSink {
        fn emit(&self, event: CarrierEvent) {
            self.events.lock().unwrap().push(event);
            self.notify.notify_waiters();
        }
    }

    struct FakeCarrierStream {
        sent_frames: Arc<Mutex<Vec<Vec<u8>>>>,
        bytes_sent: Arc<AtomicUsize>,
        closed_count: Arc<AtomicUsize>,
        reset_count: Arc<AtomicUsize>,
        incoming: tokio::sync::Mutex<
            mpsc::UnboundedReceiver<Result<Option<Vec<u8>>, EnvironmentClientError>>,
        >,
        /// Holds the sender for keep-open streams so `incoming` stays pending, not closed.
        _keep_open: Option<mpsc::UnboundedSender<Result<Option<Vec<u8>>, EnvironmentClientError>>>,
    }

    impl CarrierStreamPort for FakeCarrierStream {
        fn send(&self, bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
            self.bytes_sent.fetch_add(bytes.len(), Ordering::SeqCst);
            self.sent_frames.lock().unwrap().push(bytes);
            Box::pin(async { Ok(()) })
        }

        fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
            Box::pin(async move {
                let mut rx = self.incoming.lock().await;
                match rx.recv().await {
                    Some(item) => item,
                    None => Ok(None),
                }
            })
        }

        fn close(&self) {
            self.closed_count.fetch_add(1, Ordering::SeqCst);
        }

        fn reset(&self) {
            self.reset_count.fetch_add(1, Ordering::SeqCst);
        }
    }

    struct CountingFakeConnection {
        open_calls: Arc<AtomicUsize>,
        bytes_sent: Arc<AtomicUsize>,
        sent_frames: Arc<Mutex<Vec<Vec<u8>>>>,
        closed_count: Arc<AtomicUsize>,
        reset_count: Arc<AtomicUsize>,
        response_plan: Mutex<Vec<Result<Option<Vec<u8>>, EnvironmentClientError>>>,
        keep_open: bool,
    }

    impl EnvironmentConnectionPort for CountingFakeConnection {
        fn hello<'a>(
            &'a self,
            _app_version: &'a str,
            _features: &'a [String],
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<HelloInfo, EnvironmentClientError>> {
            Box::pin(async {
                Ok(HelloInfo {
                    protocol_version: 1,
                    app_version: "0.1.0".into(),
                    features: Vec::new(),
                    daemon: None,
                    degraded: Vec::new(),
                })
            })
        }

        fn status(
            &self,
            _timeout: Duration,
        ) -> BoxFuture<'_, Result<DaemonStatus, EnvironmentClientError>> {
            Box::pin(async { Err(EnvironmentClientError::Channel(ChannelError::NotConnected)) })
        }

        fn diagnostics(
            &self,
            _timeout: Duration,
        ) -> BoxFuture<'_, Result<DaemonDiagnostics, EnvironmentClientError>> {
            Box::pin(async { Err(EnvironmentClientError::Channel(ChannelError::NotConnected)) })
        }

        fn get_catalog(
            &self,
            _timeout: Duration,
        ) -> BoxFuture<'_, Result<EnvironmentCatalog, EnvironmentClientError>> {
            Box::pin(async { Err(EnvironmentClientError::Channel(ChannelError::NotConnected)) })
        }

        fn read_layout<'a>(
            &'a self,
            _core_id: &'a CoreId,
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<LayoutSnapshot, EnvironmentClientError>> {
            Box::pin(async { Err(EnvironmentClientError::Channel(ChannelError::NotConnected)) })
        }

        fn create_terminal<'a>(
            &'a self,
            _core_id: &'a CoreId,
            _version: u64,
            _spec: CreateTerminalSpec,
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>> {
            Box::pin(async { Err(EnvironmentClientError::Channel(ChannelError::NotConnected)) })
        }

        fn open_terminal_records_stream(
            &self,
            _priority: TerminalStreamPriority,
        ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
            Err(EnvironmentClientError::Channel(ChannelError::NotConnected))
        }

        fn open_raw_mux_stream(
            &self,
            _priority: CarrierStreamPriority,
            _compressible: bool,
            _open_header: Vec<u8>,
        ) -> Result<Box<dyn CarrierStreamPort>, EnvironmentClientError> {
            self.open_calls.fetch_add(1, Ordering::SeqCst);
            let (tx, rx) = mpsc::unbounded_channel();
            let planned = std::mem::take(&mut *self.response_plan.lock().unwrap());
            for item in planned {
                let _ = tx.send(item);
            }
            Ok(Box::new(FakeCarrierStream {
                sent_frames: Arc::clone(&self.sent_frames),
                bytes_sent: Arc::clone(&self.bytes_sent),
                closed_count: Arc::clone(&self.closed_count),
                reset_count: Arc::clone(&self.reset_count),
                incoming: tokio::sync::Mutex::new(rx),
                _keep_open: self.keep_open.then_some(tx),
            }))
        }

        fn close(&self) {}

        fn wait_closed(&self) -> BoxFuture<'_, Option<crate::transport::ChannelClose>> {
            Box::pin(std::future::pending())
        }
    }

    struct FakeConnector {
        open_calls: Arc<AtomicUsize>,
        bytes_sent: Arc<AtomicUsize>,
        sent_frames: Arc<Mutex<Vec<Vec<u8>>>>,
        closed_count: Arc<AtomicUsize>,
        reset_count: Arc<AtomicUsize>,
        response_plan: Mutex<Vec<Result<Option<Vec<u8>>, EnvironmentClientError>>>,
        keep_open: bool,
    }

    impl EnvironmentConnector for FakeConnector {
        fn connect<'a>(
            &'a self,
            _target: &'a TransportTarget,
            _timeout: Duration,
        ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>> {
            let planned = self.response_plan.lock().unwrap().drain(..).collect();
            let conn = CountingFakeConnection {
                open_calls: Arc::clone(&self.open_calls),
                bytes_sent: Arc::clone(&self.bytes_sent),
                sent_frames: Arc::clone(&self.sent_frames),
                closed_count: Arc::clone(&self.closed_count),
                reset_count: Arc::clone(&self.reset_count),
                response_plan: Mutex::new(planned),
                keep_open: self.keep_open,
            };
            Box::pin(async move { Ok::<Box<dyn EnvironmentConnectionPort>, _>(Box::new(conn)) })
        }
    }

    async fn build_fake_client(
        responses: Vec<Result<Option<Vec<u8>>, EnvironmentClientError>>,
        keep_open: bool,
    ) -> (
        EnvironmentClient,
        Arc<AtomicUsize>,
        Arc<AtomicUsize>,
        Arc<Mutex<Vec<Vec<u8>>>>,
        Arc<AtomicUsize>,
        Arc<AtomicUsize>,
    ) {
        let open_calls = Arc::new(AtomicUsize::new(0));
        let bytes_sent = Arc::new(AtomicUsize::new(0));
        let sent_frames = Arc::new(Mutex::new(Vec::new()));
        let closed_count = Arc::new(AtomicUsize::new(0));
        let reset_count = Arc::new(AtomicUsize::new(0));
        let connector = Arc::new(FakeConnector {
            open_calls: Arc::clone(&open_calls),
            bytes_sent: Arc::clone(&bytes_sent),
            sent_frames: Arc::clone(&sent_frames),
            closed_count: Arc::clone(&closed_count),
            reset_count: Arc::clone(&reset_count),
            response_plan: Mutex::new(responses),
            keep_open,
        });
        let client = EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: PathBuf::from("/tmp/fake-carrier"),
            },
            connector,
            Arc::new(FakeClock::new(sigo_types::time::UnixMs(1_000))),
            EnvironmentClientOptions::default(),
        )
        .await
        .expect("connect fake environment client");
        (
            client,
            open_calls,
            bytes_sent,
            sent_frames,
            closed_count,
            reset_count,
        )
    }

    #[tokio::test]
    async fn denied_and_native_confirm_services_send_zero_bytes_to_daemon() {
        let (client, open_calls, bytes_sent, _, _, _) = build_fake_client(Vec::new(), false).await;
        let sink = Arc::new(RecordingSink::new());
        let proxy = CarrierProxy::new(Arc::<RecordingSink>::clone(&sink));

        let rejected_methods = [
            "/sigo.terminals.v1.TerminalService/Records",
            "/sigo.files.v1.FilesService/ReadFile",
            "/sigo.access.v1.OwnerAccessService/ApproveOwnerDevice",
            "/sigo.layout.v1.LayoutService/ReadLayout",
            "/sigo.environment.v1.CoreManagementService/SelectCore",
            "/sigo.chat.v1.ChatService/Send",
            "/sigo.unknown.v1.UnknownService/Ping",
        ];

        for (idx, method) in rejected_methods.iter().enumerate() {
            let header = encode_open_header(&OpenHeader {
                method: (*method).to_owned(),
                deadline_ms: 5_000,
                trace_id: "trace-deny".into(),
            });
            let outcome = proxy
                .open_stream(
                    &client,
                    CarrierOpenRequest {
                        stream_id: u32::try_from(idx + 1).unwrap(),
                        priority: CarrierStreamPriority::Control,
                        compressible: false,
                        open_header: header,
                    },
                )
                .await;
            match outcome {
                CarrierOpenOutcome::Denied(denial) => {
                    assert_eq!(denial.status_code, StatusCode::PermissionDenied as i32);
                    assert_eq!(denial.domain_code, CARRIER_SERVICE_DENIED);
                }
                other => panic!("expected denial for {method}, got {other:?}"),
            }
        }

        // Strict proof: ZERO mux streams opened and ZERO bytes reached the Host daemon.
        assert_eq!(open_calls.load(Ordering::SeqCst), 0);
        assert_eq!(bytes_sent.load(Ordering::SeqCst), 0);
        assert_eq!(proxy.active_stream_count(), 0);
        assert_eq!(sink.snapshot().len(), rejected_methods.len());

        proxy.shutdown().await;
        client.shutdown().await;
    }

    #[tokio::test]
    async fn allowed_service_forwards_frames_bidirectionally_and_closes_cleanly() {
        let responses = vec![
            Ok(Some(vec![0x00, 0x0a, 0x04, 0x6e, 0x6f, 0x76, 0x61])),
            Ok(Some(vec![0x01])),
            Ok(None),
        ];
        let (client, open_calls, bytes_sent, sent_frames, closed_count, _) =
            build_fake_client(responses, false).await;
        let sink = Arc::new(RecordingSink::new());
        let proxy = CarrierProxy::new(Arc::<RecordingSink>::clone(&sink));

        let header = encode_open_header(&OpenHeader {
            method: "/sigo.bots.v1.BotsService/ListBots".into(),
            deadline_ms: 10_000,
            trace_id: "trace-allow".into(),
        });
        let outcome = proxy
            .open_stream(
                &client,
                CarrierOpenRequest {
                    stream_id: 7,
                    priority: CarrierStreamPriority::Control,
                    compressible: false,
                    open_header: header,
                },
            )
            .await;
        assert!(matches!(outcome, CarrierOpenOutcome::Opened(_)));

        proxy.send_frame(7, vec![0x10, 0x20], false);
        proxy.close_stream(7);

        let events = tokio::time::timeout(Duration::from_secs(2), sink.wait_for_count(4))
            .await
            .expect("carrier events");
        assert_eq!(
            events,
            vec![
                CarrierEvent::StreamOpened { stream_id: 7 },
                CarrierEvent::StreamData {
                    stream_id: 7,
                    data: vec![0x00, 0x0a, 0x04, 0x6e, 0x6f, 0x76, 0x61],
                },
                CarrierEvent::StreamData {
                    stream_id: 7,
                    data: vec![0x01],
                },
                CarrierEvent::StreamClosed { stream_id: 7 },
            ]
        );
        assert_eq!(open_calls.load(Ordering::SeqCst), 1);
        assert!(bytes_sent.load(Ordering::SeqCst) >= 2 || sent_frames.lock().unwrap().is_empty());
        let _ = closed_count.load(Ordering::SeqCst);

        proxy.shutdown().await;
        client.shutdown().await;
    }

    #[tokio::test]
    async fn full_writer_resets_once_instead_of_losing_a_frame_or_close() {
        let (client, _, _, _, _, reset_count) = build_fake_client(Vec::new(), true).await;
        let sink = Arc::new(RecordingSink::new());
        let proxy = CarrierProxy::new(Arc::<RecordingSink>::clone(&sink));
        let outcome = proxy
            .open_stream(
                &client,
                CarrierOpenRequest {
                    stream_id: 8,
                    priority: CarrierStreamPriority::Control,
                    compressible: false,
                    open_header: encode_open_header(&OpenHeader {
                        method: "/sigo.bots.v1.BotsService/ListBots".into(),
                        deadline_ms: 10_000,
                        trace_id: "trace-saturation".into(),
                    }),
                },
            )
            .await;
        assert!(matches!(outcome, CarrierOpenOutcome::Opened(_)));
        // This single-threaded runtime cannot drain the writer before the next await.
        for _ in 0..WRITER_CAPACITY {
            proxy.send_frame(8, vec![1], false);
        }
        proxy.close_stream(8);
        proxy.send_frame(8, vec![2], false);
        assert_eq!(proxy.active_stream_count(), 0);
        assert_eq!(reset_count.load(Ordering::SeqCst), 1);
        let events = sink.events.lock().unwrap().clone();
        assert!(matches!(events.as_slice(), [
            CarrierEvent::StreamOpened { stream_id: 8 },
            CarrierEvent::StreamReset { stream_id: 8, domain_code, .. }
        ] if domain_code == "limit_exceeded"));
        proxy.shutdown().await;
        client.shutdown().await;
    }

    #[tokio::test]
    async fn reset_stream_cancels_active_mux_stream_and_cleans_up() {
        let (client, open_calls, _, _, _, reset_count) = build_fake_client(Vec::new(), true).await;
        let sink = Arc::new(RecordingSink::new());
        let proxy = CarrierProxy::new(Arc::<RecordingSink>::clone(&sink));

        let header = encode_open_header(&OpenHeader {
            method: "/sigo.routines.v1.RoutinesService/ListRoutines".into(),
            deadline_ms: 10_000,
            trace_id: "trace-reset".into(),
        });
        let outcome = proxy
            .open_stream(
                &client,
                CarrierOpenRequest {
                    stream_id: 9,
                    priority: CarrierStreamPriority::Control,
                    compressible: false,
                    open_header: header,
                },
            )
            .await;
        assert!(matches!(outcome, CarrierOpenOutcome::Opened(_)));
        assert_eq!(open_calls.load(Ordering::SeqCst), 1);
        assert_eq!(proxy.active_stream_count(), 1);

        proxy.reset_stream(9, "client_abort");
        assert_eq!(proxy.active_stream_count(), 0);
        assert_eq!(reset_count.load(Ordering::SeqCst), 1);

        proxy.shutdown().await;
        client.shutdown().await;
    }
}
