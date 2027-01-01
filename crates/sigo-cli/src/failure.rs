//! The only projection of `DomainError` onto CLI error text and exit codes (ADR-0063, ADR-0079).
//!
//! Errors from the Host daemon, the Service, and the operating system first become a
//! [`DomainError`]. [`CliError::from_domain`] then picks the code, message, and next step. The same
//! failure reads differently in different commands, so the caller names its [`FailureContext`].

use std::io;

use sigo_daemon_client::LocalClientError;
use sigo_host_state::SocketPermissionError;
use sigo_os_service::ServiceError as DaemonServiceError;
use sigo_platform::keychain::KeychainError;
use sigo_rpc::{RpcError, StatusCode};
use sigo_service_client::DETAIL_REQUIRED_VERSION;
use sigo_service_client::{GUEST_REFUSAL_MESSAGE, ServiceError};
use sigo_types::error::{DomainError, ErrorKind, codes};
use sigo_types::id::{DocumentId, EnvironmentId, WorkspaceMutationId};

use crate::api::API_HELP;
use crate::codes::ErrorCode;
use crate::credential_store::CredentialKind;
use crate::output::{CliError, RequestId};
use crate::workspace::sanitize_display;

// Codes for failures that happen on this side of the local daemon connection. The prefix keeps them
// apart from the codes a daemon sends.
const LOCAL_SOCKET_MISSING: &str = "local_socket_missing";
const LOCAL_SOCKET_UNSAFE: &str = "local_socket_unsafe";
const LOCAL_CONNECT_FAILED: &str = "local_connect_failed";
const LOCAL_CLIENT_OUTDATED: &str = "local_client_outdated";
const LOCAL_DAEMON_OUTDATED: &str = "local_daemon_outdated";
const LOCAL_PERMISSION_DENIED: &str = "local_permission_denied";
const LOCAL_RPC_FAILED: &str = "local_rpc_failed";
const RPC_DEADLINE_EXCEEDED: &str = "rpc_deadline_exceeded";
const RPC_CONNECTION_FAILED: &str = "rpc_connection_failed";
const KEYCHAIN_ACCESS_DENIED: &str = "keychain_access_denied";
const KEYCHAIN_UNAVAILABLE: &str = "keychain_unavailable";
const DAEMON_SERVICE_FAILED: &str = "daemon_service_failed";

pub(crate) const DETAIL_REQUEST_ID: &str = "request_id";
const DETAIL_NEXT: &str = "next";
const DETAIL_SERVICE_CODE: &str = "service_code";
const DETAIL_SERVICE_MESSAGE: &str = "service_message";
const DETAIL_HTTP_STATUS: &str = "http_status";

const UPDATE_LOCAL_SERVICE: &str = "Update Sigo and restart the local Computer service.";

/// What the CLI was doing when a [`DomainError`] reached it.
#[derive(Debug, Clone, Copy)]
pub enum FailureContext<'a> {
    /// A command that needs the local Host daemon.
    LocalDaemon,
    /// `sigo status` while a Host daemon holds the state directory.
    LocalStatus,
    /// A change to this Computer's trusted devices.
    LocalDevices,
    /// A change to this Computer's account link or name.
    LocalComputer,
    /// The local Host daemon as the path to another Computer.
    RemotePath,
    /// A private Explainer command.
    Explainer,
    /// A request to publish an Explainer.
    ExplainerPublication,
    /// A reply or stop whose outcome is unknown when the call fails.
    AgentWrite,
    /// A connection or typed call made by a scoped `sigo api` procedure.
    ApiConnection,
    /// A `sigo api` procedure call.
    ApiCall,
    /// The current screen of a Terminal.
    TerminalScreen,
    /// A request to take control of an attached Terminal.
    TerminalControl,
    /// An error code in a Terminal write reply.
    TerminalWrite,
    /// An error code in an agent reply.
    Agent,
    /// An error code reported for access to another Computer.
    RemoteComputer { computer_id: &'a EnvironmentId },
    /// An error code reported for a rename or unlink of another Computer.
    RemoteMutation { computer_id: &'a EnvironmentId },
    /// The daemon's Workspace replica. `mutation_id` is set once a write may have been applied.
    WorkspaceReplica {
        project_write: bool,
        mutation_id: Option<&'a WorkspaceMutationId>,
    },
    /// A Workspace read from the Service.
    WorkspaceRead,
    /// A Workspace write sent to the Service.
    WorkspaceWrite {
        project_write: bool,
        mutation_id: &'a WorkspaceMutationId,
    },
    /// Opening (`saving: false`) or saving a Document.
    DocumentEditor {
        document_id: &'a DocumentId,
        saving: bool,
    },
    /// The account behind a credential.
    AccountIdentity { credential: CredentialKind },
    /// The account's Computers.
    ComputerCatalog,
    /// A rename of this Computer sent straight to the Service.
    ComputerRename,
    /// A link of this Computer to an account. `computer` is the noun as the step spells it.
    ComputerLink { computer: &'a str },
    /// A request to wake a Cloud Computer.
    CloudWake,
    /// The stored account credential.
    CredentialStore,
    /// The operating system service that runs the Host daemon.
    DaemonService,
    /// An update of the Sigo runtime on this Computer.
    Update,
    /// A failure whose own message is shown unchanged with a fixed next step.
    Verbatim { next: &'a str },
}

impl CliError {
    /// Maps a failure to its user-visible text and, through [`ErrorCode`], to the exit code.
    pub fn from_domain(error: DomainError, context: FailureContext<'_>) -> Self {
        use FailureContext as Context;
        // Every command that reads or writes a Workspace needs the same next step.
        if error.code == codes::SYNC_CONTRACT_MISMATCH {
            return sync_contract_mismatch(&error);
        }
        match context {
            Context::LocalDaemon
            | Context::LocalStatus
            | Context::LocalDevices
            | Context::LocalComputer
            | Context::RemotePath
            | Context::Explainer
            | Context::AgentWrite
            | Context::ApiConnection
            | Context::TerminalControl => local_daemon(&error, context),
            Context::ExplainerPublication => explainer_publication(error),
            Context::ApiCall => api_call(error),
            Context::TerminalScreen => terminal_screen(&error),
            Context::TerminalWrite => terminal_write(&error),
            Context::Agent => agent(&error),
            Context::RemoteComputer { computer_id } => remote_computer(&error, computer_id),
            Context::RemoteMutation { computer_id } => remote_mutation(&error, computer_id),
            Context::WorkspaceReplica {
                project_write,
                mutation_id,
            } => workspace_replica(&error, project_write, mutation_id),
            Context::WorkspaceRead => workspace_read(&error),
            Context::WorkspaceWrite {
                project_write,
                mutation_id,
            } => workspace_write(&error, project_write, mutation_id),
            Context::DocumentEditor {
                document_id,
                saving,
            } => document_editor(&error, document_id, saving),
            Context::AccountIdentity { credential } => account_identity(&error, credential),
            Context::ComputerCatalog => computer_catalog(&error),
            Context::ComputerRename => {
                if error.code == "service_conflict" || service_code(&error) == Some("link_changed")
                {
                    link_changed()
                } else {
                    computer_catalog(&error)
                }
            }
            Context::ComputerLink { computer } => computer_link(&error, computer),
            Context::CloudWake => cloud_wake(&error),
            Context::CredentialStore => credential_store(&error),
            Context::DaemonService => daemon_service(error),
            Context::Update => update(error),
            Context::Verbatim { next } => failed(error.message, next),
        }
    }
}

// ---- Foreign errors to `DomainError` ----

/// A sandbox can deny access while inspecting the socket or while connecting to it.
/// A permission error returned by the daemon itself is a separate failure.
pub(crate) fn sandbox_blocked(error: &LocalClientError, prefix: &str) -> Option<CliError> {
    let (LocalClientError::Connect(io_error)
    | LocalClientError::Permissions(SocketPermissionError::Unreadable(io_error))) = error
    else {
        return None;
    };
    (io_error.kind() == io::ErrorKind::PermissionDenied).then(|| {
        failed(
            format!("{prefix}A sandbox blocked the connection to Sigo."),
            "Ask for permission to run the same command again outside the sandbox.",
        )
    })
}

/// Projects a local Host daemon client error.
pub fn local_client_failure(error: LocalClientError) -> DomainError {
    let message = error.to_string();
    let (kind, code) = match error {
        LocalClientError::Domain { code, details, .. } => {
            let mut failure = DomainError::new(ErrorKind::FailedPrecondition, code, message);
            for (key, value) in [
                (
                    DETAIL_REQUEST_ID,
                    details.request_id.map(|id| id.to_string()),
                ),
                (DETAIL_REQUIRED_VERSION, details.required_version),
                (DETAIL_NEXT, details.next),
            ] {
                if let Some(value) = value {
                    failure = failure.with_detail(key, value);
                }
            }
            return failure;
        }
        LocalClientError::Permissions(SocketPermissionError::Missing) => {
            (ErrorKind::Unavailable, LOCAL_SOCKET_MISSING)
        }
        LocalClientError::Permissions(_) => (ErrorKind::FailedPrecondition, LOCAL_SOCKET_UNSAFE),
        LocalClientError::Connect(_) => (ErrorKind::Unavailable, LOCAL_CONNECT_FAILED),
        LocalClientError::UpdateClient { .. } => {
            (ErrorKind::FailedPrecondition, LOCAL_CLIENT_OUTDATED)
        }
        LocalClientError::UpdateDaemon { .. } => {
            (ErrorKind::FailedPrecondition, LOCAL_DAEMON_OUTDATED)
        }
        LocalClientError::PermissionDenied => {
            (ErrorKind::PermissionDenied, LOCAL_PERMISSION_DENIED)
        }
        LocalClientError::Rpc(_)
        | LocalClientError::RpcFailure(_)
        | LocalClientError::Transport(_)
        | LocalClientError::InvalidId(_) => (ErrorKind::Unavailable, LOCAL_RPC_FAILED),
    };
    DomainError::new(kind, code, message)
}

/// Projects an RPC error, keeping the peer's code, message, and details.
pub fn rpc_failure(error: RpcError) -> DomainError {
    let (kind, code) = match error {
        RpcError::Status {
            status,
            domain_code,
            message,
            details,
        } => {
            let mut failure = DomainError::new(status_kind(status), domain_code, message);
            failure.details.extend(details);
            return failure;
        }
        RpcError::DeadlineExceeded => (ErrorKind::DeadlineExceeded, RPC_DEADLINE_EXCEEDED),
        RpcError::Cancelled | RpcError::Protocol(_) | RpcError::Decode(_) | RpcError::Mux(_) => {
            (ErrorKind::Unavailable, RPC_CONNECTION_FAILED)
        }
    };
    DomainError::new(kind, code, error.to_string())
}

fn status_kind(status: i32) -> ErrorKind {
    match StatusCode::try_from(status).unwrap_or(StatusCode::Unspecified) {
        StatusCode::Cancelled => ErrorKind::Cancelled,
        StatusCode::InvalidArgument => ErrorKind::InvalidArgument,
        StatusCode::DeadlineExceeded => ErrorKind::DeadlineExceeded,
        StatusCode::NotFound => ErrorKind::NotFound,
        StatusCode::AlreadyExists => ErrorKind::AlreadyExists,
        StatusCode::PermissionDenied => ErrorKind::PermissionDenied,
        StatusCode::Unauthenticated => ErrorKind::Unauthenticated,
        StatusCode::FailedPrecondition => ErrorKind::FailedPrecondition,
        StatusCode::Conflict => ErrorKind::Conflict,
        StatusCode::Unimplemented => ErrorKind::Unimplemented,
        StatusCode::Unavailable => ErrorKind::Unavailable,
        // An error trailer never carries `Ok`; treat it like a status this CLI does not know.
        StatusCode::Internal | StatusCode::Unspecified | StatusCode::Ok => ErrorKind::Internal,
    }
}

/// Projects an error code that a daemon returned inside a successful reply.
pub fn reported_failure(code: &str) -> DomainError {
    DomainError::new(ErrorKind::FailedPrecondition, code.to_owned(), "")
}

/// Projects a Service error together with what the Service said about it.
pub fn service_failure(error: ServiceError) -> DomainError {
    let (status, code, message) = match &error {
        ServiceError::Forbidden { code } => (None, code.clone(), None),
        ServiceError::Status {
            status,
            code,
            message,
        } => (Some(status.to_string()), code.clone(), message.clone()),
        _ => (None, None, None),
    };
    let mut failure = DomainError::from(error);
    let details = [
        (DETAIL_HTTP_STATUS, status),
        (DETAIL_SERVICE_CODE, code),
        (DETAIL_SERVICE_MESSAGE, message),
    ];
    for (key, value) in details {
        if let Some(value) = value {
            failure.details.insert(key.to_owned(), value);
        }
    }
    failure
}

/// Projects a credential store error. The message is the operating system's own detail.
pub fn keychain_failure(error: KeychainError) -> DomainError {
    match error {
        KeychainError::AccessDenied(detail) => {
            DomainError::new(ErrorKind::PermissionDenied, KEYCHAIN_ACCESS_DENIED, detail)
        }
        KeychainError::Unavailable(detail) | KeychainError::Other(detail) => {
            DomainError::new(ErrorKind::Unavailable, KEYCHAIN_UNAVAILABLE, detail)
        }
    }
}

/// Projects an error from the operating system service that runs the Host daemon.
pub fn daemon_service_failure(error: &DaemonServiceError) -> DomainError {
    let kind = if error.is_usage() {
        ErrorKind::InvalidArgument
    } else {
        ErrorKind::FailedPrecondition
    };
    let code = match error {
        DaemonServiceError::Blocked => codes::SERVICE_BLOCKED,
        _ => DAEMON_SERVICE_FAILED,
    };
    DomainError::new(kind, code, error.to_string()).with_detail(DETAIL_NEXT, error.next())
}

// ---- `DomainError` to CLI text ----

fn failed(message: impl Into<String>, next: impl Into<String>) -> CliError {
    CliError::new(ErrorCode::Failed, message, next)
}

fn usage(message: impl Into<String>, next: impl Into<String>) -> CliError {
    CliError::new(ErrorCode::Usage, message, next)
}

fn offline(message: impl Into<String>, next: impl Into<String>) -> CliError {
    CliError::new(ErrorCode::ComputerOffline, message, next)
}

fn sign_in() -> CliError {
    CliError::new(
        ErrorCode::SignInRequired,
        "Sign in to your Sigo account.",
        "sigo login",
    )
}

fn sync_contract_mismatch(error: &DomainError) -> CliError {
    let mut mapped = CliError::new(
        ErrorCode::SyncContractMismatch,
        "This Sigo build is out of date. Run `sigo update`.",
        "sigo update",
    );
    mapped.required_version = error
        .details
        .get(DETAIL_REQUIRED_VERSION)
        .and_then(|version| version.parse().ok());
    mapped
}

fn remote_writes_disabled() -> CliError {
    CliError::new(
        ErrorCode::RemoteWriteDisabled,
        "Cross-Computer writes are disabled by a Computer service.",
        "Run sigo update on the selected Computer.",
    )
}

fn link_changed() -> CliError {
    failed(
        "The Computer's account link changed before the operation completed.",
        "Run sigo computer list and confirm the current link.",
    )
}

/// Approval outcomes read the same in every command that goes through the local daemon.
fn approval(error: &DomainError) -> Option<CliError> {
    match error.code.as_ref() {
        "approval_required" => {
            let mut mapped = CliError::new(
                ErrorCode::ApprovalRequired,
                "The operation requires approval in Inbox.",
                "Open Inbox to review the Request.",
            );
            mapped.request_id = error
                .details
                .get(DETAIL_REQUEST_ID)
                .and_then(|value| value.parse().ok())
                .map(RequestId::Approval);
            Some(mapped)
        }
        "caller_identity_unavailable" => Some(failed(
            "The Computer service could not verify the calling process.",
            "Check the local core and try again from an ordinary shell.",
        )),
        "approval_unavailable" => Some(failed(
            "The Computer service could not create an approval Request.",
            "Resolve pending Requests in Inbox and try again.",
        )),
        "remote_write_disabled" => Some(remote_writes_disabled()),
        _ => None,
    }
}

/// Whether the CLI, not the daemon, detected the failure.
fn is_local(error: &DomainError) -> bool {
    matches!(
        error.code.as_ref(),
        LOCAL_SOCKET_MISSING
            | LOCAL_SOCKET_UNSAFE
            | LOCAL_CONNECT_FAILED
            | LOCAL_CLIENT_OUTDATED
            | LOCAL_DAEMON_OUTDATED
            | LOCAL_PERMISSION_DENIED
            | LOCAL_RPC_FAILED
    )
}

fn local_daemon(error: &DomainError, context: FailureContext<'_>) -> CliError {
    use FailureContext as Context;
    let code = error.code.as_ref();
    if matches!(context, Context::LocalStatus) {
        return local_status(code);
    }
    if let Some(mapped) = approval(error) {
        return mapped;
    }
    match context {
        Context::AgentWrite => return agent(&reported_failure("outcome_unknown")),
        Context::TerminalControl => {
            return failed("Could not take control of the Terminal.", "sigo status");
        }
        _ => {}
    }
    if !is_local(error) {
        let next = match context {
            Context::LocalDevices => "sigo device list",
            Context::LocalComputer => "sigo computer list",
            Context::Explainer => "Check the Explainer and try again.",
            _ => "sigo status",
        };
        return failed(error.message.as_str(), next);
    }
    match context {
        Context::Explainer => failed("Could not reach the Computer service.", "sigo status"),
        Context::LocalDevices if code == LOCAL_PERMISSION_DENIED => failed(
            "Permission denied by local Computer service.",
            "sigo status",
        ),
        Context::LocalDevices => failed(error.message.as_str(), "sigo device list"),
        Context::LocalComputer | Context::RemotePath => match code {
            LOCAL_CLIENT_OUTDATED => failed(
                "The local Computer service and this Sigo CLI could not negotiate remote Computer access.",
                "sigo update",
            ),
            LOCAL_DAEMON_OUTDATED => failed(
                "The local Computer service and this Sigo CLI could not negotiate remote Computer access.",
                UPDATE_LOCAL_SERVICE,
            ),
            _ => local_service_unconfirmed(),
        },
        Context::ApiConnection if matches!(code, LOCAL_SOCKET_MISSING | LOCAL_CONNECT_FAILED) => {
            offline("The Computer service is not running.", "sigo daemon run")
        }
        _ => match code {
            LOCAL_CLIENT_OUTDATED => failed(
                "The local Computer service requires a newer Sigo CLI.",
                "sigo update",
            ),
            LOCAL_DAEMON_OUTDATED => failed(
                "The local Computer service and this Sigo CLI could not negotiate Terminal access.",
                UPDATE_LOCAL_SERVICE,
            ),
            LOCAL_PERMISSION_DENIED => failed(
                "Permission denied by the local Computer service.",
                "sigo doctor",
            ),
            _ => offline("Could not reach the Computer service.", "sigo daemon run"),
        },
    }
}

pub(crate) fn local_service_unconfirmed() -> CliError {
    offline(
        "Could not confirm the request with the local Computer service.",
        "sigo status",
    )
}

fn local_status(code: &str) -> CliError {
    const UPDATE_AND_RESTART: &str =
        "Update Sigo on this computer and restart the Computer service.";
    match code {
        LOCAL_CLIENT_OUTDATED => failed(
            "Update the CLI to negotiate with the Host daemon.",
            "Install the latest Sigo CLI.",
        ),
        LOCAL_DAEMON_OUTDATED => failed(
            "Update the Host daemon to negotiate with the CLI.",
            UPDATE_AND_RESTART,
        ),
        LOCAL_SOCKET_MISSING => failed(
            "The running Computer service does not support this Sigo CLI. Update the Computer service.",
            UPDATE_AND_RESTART,
        ),
        _ => offline(
            "Could not reach the Computer service.",
            "Check the Computer service and retry sigo status.",
        ),
    }
}

fn explainer_publication(error: DomainError) -> CliError {
    const HELP: &str = crate::explainer::HELP;
    match error.code.as_ref() {
        "source_manifest_invalid" => usage(error.message, HELP),
        "computer_link_required" => CliError::new(
            ErrorCode::SignInRequired,
            "Link this Computer before publishing Explainers.",
            "sigo computer link",
        ),
        "explainer_publication_failed" => failed(error.message, HELP),
        _ => crate::explainer::unconfirmed(),
    }
}

fn api_call(mut error: DomainError) -> CliError {
    const NEGOTIATION: (ErrorCode, &str, &str) = (
        ErrorCode::Failed,
        "The CLI and Computer service could not negotiate the procedure.",
        "Update Sigo and restart the Computer service.",
    );
    const PERMISSION: (ErrorCode, &str, &str) = (
        ErrorCode::Failed,
        "Permission denied by the local Computer service.",
        "sigo doctor",
    );
    const INPUT: (ErrorCode, &str, &str) = (
        ErrorCode::Usage,
        "JSON input does not match the procedure contract.",
        API_HELP,
    );
    const SIGN_IN: (ErrorCode, &str, &str) = (
        ErrorCode::SignInRequired,
        "Sign in to call this procedure.",
        "sigo login",
    );
    const CONFLICT: (ErrorCode, &str, &str) = (
        ErrorCode::DocumentConflict,
        "The resource changed concurrently.",
        "Refresh and retry.",
    );
    const TIMEOUT: (ErrorCode, &str, &str) = (
        ErrorCode::WaitTimeout,
        "Timed out waiting for the procedure.",
        "Retry the command.",
    );

    let (code, default_message, default_next) = match error.code.as_ref() {
        RPC_DEADLINE_EXCEEDED => {
            return CliError::new(
                ErrorCode::WaitTimeout,
                "Timed out waiting for the procedure.",
                "Check the Computer service with sigo status.",
            );
        }
        RPC_CONNECTION_FAILED => {
            return failed(
                "Could not confirm a valid procedure reply.",
                "Check the Computer service with sigo status.",
            );
        }
        "approval_required" => (
            ErrorCode::ApprovalRequired,
            "The operation requires approval in Inbox.",
            "Open Inbox to review the Request.",
        ),
        "caller_identity_unavailable" => (
            ErrorCode::Failed,
            "The Computer service could not verify the calling process.",
            "Check the local core and try again from an ordinary shell.",
        ),
        "approval_unavailable" => (
            ErrorCode::Failed,
            "The Computer service could not create an approval Request.",
            "Resolve pending Requests in Inbox and try again.",
        ),
        "sign_in_required" | "unauthenticated" => SIGN_IN,
        "account_mismatch" => (
            ErrorCode::AccountMismatch,
            "This computer is linked to a different account.",
            "sigo status",
        ),
        "computer_offline" | "core_unavailable" | "runtime_unavailable" => (
            ErrorCode::ComputerOffline,
            "The selected Computer or service is unavailable.",
            "sigo status",
        ),
        "remote_write_disabled" => (
            ErrorCode::RemoteWriteDisabled,
            "Remote writes are disabled on this Computer.",
            "Enable remote writes and retry.",
        ),
        "document_conflict" => CONFLICT,
        "wait_timeout" => TIMEOUT,
        "cloud_wake_failed" => (
            ErrorCode::CloudWakeFailed,
            "Could not wake the cloud Computer.",
            "sigo status",
        ),
        "usage" | "invalid_argument" | "invalid_input" => INPUT,
        "update_client" => (
            ErrorCode::Failed,
            "The local Computer service requires a newer Sigo CLI.",
            "sigo update",
        ),
        "update_daemon" => NEGOTIATION,
        "permission_denied" | "owner_only" => PERMISSION,
        _ => match error.kind {
            ErrorKind::InvalidArgument => INPUT,
            ErrorKind::Unauthenticated => SIGN_IN,
            ErrorKind::Unavailable => (
                ErrorCode::ComputerOffline,
                "The Computer service or backing core is unavailable.",
                "sigo status",
            ),
            ErrorKind::DeadlineExceeded => TIMEOUT,
            ErrorKind::Conflict | ErrorKind::AlreadyExists => CONFLICT,
            ErrorKind::Unimplemented => NEGOTIATION,
            ErrorKind::PermissionDenied => PERMISSION,
            ErrorKind::Cancelled
            | ErrorKind::NotFound
            | ErrorKind::FailedPrecondition
            | ErrorKind::Internal => (
                ErrorCode::Failed,
                "The procedure call failed.",
                "Check the Computer service with sigo status.",
            ),
        },
    };

    let mut detail = |key: &str| error.details.remove(key).filter(|value| !value.is_empty());
    let next = detail(DETAIL_NEXT).unwrap_or_else(|| default_next.to_owned());
    let request_id = detail(DETAIL_REQUEST_ID).or_else(|| detail("requestId"));
    let message = if error.message.trim().is_empty() {
        default_message.to_owned()
    } else {
        error.message
    };
    let mut mapped = CliError::new(code, message, next);
    mapped.request_id = request_id
        .and_then(|value| value.parse().ok())
        .map(RequestId::Approval);
    mapped
}

fn terminal_screen(error: &DomainError) -> CliError {
    match (error.code.as_ref(), error.kind) {
        (RPC_DEADLINE_EXCEEDED | RPC_CONNECTION_FAILED, _) => {
            offline("Could not reach the Computer service.", "sigo daemon run")
        }
        ("core_unavailable", _) | (_, ErrorKind::Unavailable) => {
            offline("The selected core is unavailable.", "sigo status")
        }
        ("terminal_unavailable", _) | (_, ErrorKind::NotFound) => failed(
            "The selected Terminal is unavailable.",
            "sigo terminal list",
        ),
        _ => failed(
            "Could not read the selected Terminal screen.",
            "sigo terminal list",
        ),
    }
}

fn terminal_write(error: &DomainError) -> CliError {
    const LIST: &str = "sigo terminal list";
    match error.code.as_ref() {
        "core_unavailable" => offline("The selected core is unavailable.", "sigo status"),
        "terminal_unavailable" => failed("The selected Terminal is unavailable.", LIST),
        "unsupported" => failed(
            "The selected Terminal does not support this operation.",
            LIST,
        ),
        "control_conflict" => failed(
            "The selected Terminal's input control changed.",
            "Inspect the selected Terminal before sending input.",
        ),
        "outcome_unknown" => failed(
            "The Terminal write could not be confirmed.",
            "Inspect the selected Terminal before issuing another write.",
        ),
        "exec_failed" => failed(
            "The selected Computer could not start the program.",
            "Check the executable and the Terminal's working directory.",
        ),
        _ => failed("Could not complete the Terminal write.", LIST),
    }
}

fn agent(error: &DomainError) -> CliError {
    match error.code.as_ref() {
        "core_unavailable" => offline("The agent's core is unavailable.", "sigo status"),
        "agent_gone" => failed(
            "The selected agent is no longer available.",
            "sigo agent list",
        ),
        "agent_changed" => failed(
            "The selected agent changed before it could be stopped.",
            "sigo agent list",
        ),
        "not_stopped" => failed(
            "The agent did not confirm that its turn stopped.",
            "sigo agent view",
        ),
        "outcome_unknown" => failed(
            "The Computer could not confirm the outcome.",
            "Check the agent before attempting another reply or stop.",
        ),
        "wait_timeout" => CliError::new(
            ErrorCode::WaitTimeout,
            "Timed out waiting for the agent to finish.",
            "sigo agent view",
        ),
        "invalid_input" => usage(
            "Provide one line of reply text or one supported key.",
            "sigo agent reply --help",
        ),
        _ => failed("Could not complete the agent operation.", "sigo status"),
    }
}

/// Codes that mean the same for access to another Computer and for a change to it.
fn remote_shared(code: &str) -> Option<CliError> {
    match code {
        "account_mismatch" => Some(CliError::new(
            ErrorCode::AccountMismatch,
            "Both Computers must be linked to the same Sigo account and Service.",
            "sigo computer link",
        )),
        "sign_in_required" => Some(sign_in()),
        "link_changed" => Some(link_changed()),
        "computer_offline" => Some(offline(
            "The selected Computer is offline.",
            "sigo computer list",
        )),
        "remote_write_disabled" => Some(remote_writes_disabled()),
        _ => None,
    }
}

fn remote_access_unconfirmed() -> CliError {
    failed(
        "Could not confirm access to the selected Computer.",
        "sigo computer list",
    )
}

fn remote_computer(error: &DomainError, computer_id: &EnvironmentId) -> CliError {
    let code = error.code.as_ref();
    if let Some(mapped) = remote_shared(code) {
        return mapped;
    }
    match code {
        "device_revoked" => failed(
            "This Computer's access was revoked or denied by the selected Computer.",
            "On the selected Computer, find this device with sigo device list, run sigo device restore <device>, then connect again.",
        ),
        "update_client" => failed(
            "This Sigo CLI is too old for the selected Computer service.",
            "sigo update",
        ),
        "update_daemon" => failed(
            "Update this computer. The selected Computer service is too old to connect.",
            "Run sigo update on that Computer and restart its Host daemon. If it still runs the old version, install the latest signed Sigo package locally and start the service again.",
        ),
        "computer_version_unknown" => failed(
            "Could not verify the selected Computer's channel identity or version.",
            format!(
                "Wait for the Computer to finish connecting, then retry sigo computer connect {computer_id}."
            ),
        ),
        "update_unavailable" => failed(
            "The selected Computer service has no compatible signed remote updater.",
            "Run sigo update on the selected Computer.",
        ),
        "unconfirmed" => failed(
            "Could not confirm whether the selected Computer started its signed update.",
            format!("Run sigo computer connect {computer_id} to check its version."),
        ),
        _ => remote_access_unconfirmed(),
    }
}

fn remote_mutation(error: &DomainError, computer_id: &EnvironmentId) -> CliError {
    let code = error.code.as_ref();
    if let Some(mapped) = remote_shared(code) {
        return mapped;
    }
    match code {
        "unlink_pending" => failed(
            "The Service is still disconnecting this Computer from the Relay.",
            format!("sigo computer unlink {computer_id} --yes"),
        ),
        "unconfirmed" => failed(
            "Could not confirm the change to the selected Computer.",
            "Run sigo computer list to check the current account link.",
        ),
        _ => remote_access_unconfirmed(),
    }
}

fn workspace_replica(
    error: &DomainError,
    project_write: bool,
    mutation_id: Option<&WorkspaceMutationId>,
) -> CliError {
    if is_local(error) {
        return match mutation_id {
            Some(id) => unconfirmed_write(
                "Could not confirm the local Workspace write. Check current data before retrying.",
                id,
            ),
            None => failed("Could not read the local Workspace replica.", "sigo status"),
        };
    }
    let (code, next) = match error.code.as_ref() {
        "sign_in_required" => (ErrorCode::SignInRequired, "sigo login"),
        "account_mismatch" => (ErrorCode::AccountMismatch, "sigo unlink"),
        "usage" if project_write => (ErrorCode::Usage, "sigo project list"),
        "usage" => (ErrorCode::Usage, "sigo workspace list"),
        _ => (
            ErrorCode::Failed,
            error
                .details
                .get(DETAIL_NEXT)
                .map_or("sigo workspace list", String::as_str),
        ),
    };
    CliError::new(code, sanitize_display(&error.message), next)
}

fn unconfirmed_write(message: &str, mutation_id: &WorkspaceMutationId) -> CliError {
    let mut mapped = failed(message, "sigo task list");
    mapped.request_id = Some(RequestId::Mutation(mutation_id.clone()));
    mapped
}

pub(crate) fn unconfirmed_service_write(mutation_id: &WorkspaceMutationId) -> CliError {
    unconfirmed_write(
        "Could not confirm the Workspace write. Check current data before retrying.",
        mutation_id,
    )
}

fn workspace_read(error: &DomainError) -> CliError {
    match error.kind {
        ErrorKind::Unauthenticated => sign_in(),
        _ => failed(
            "Could not read your Workspace from the Service.",
            "sigo workspace list",
        ),
    }
}

fn service_code(error: &DomainError) -> Option<&str> {
    error.details.get(DETAIL_SERVICE_CODE).map(String::as_str)
}

fn workspace_write(
    error: &DomainError,
    project_write: bool,
    mutation_id: &WorkspaceMutationId,
) -> CliError {
    const REJECTED: &str =
        "The Service rejected the Workspace write. Check the inputs and current data.";
    let next = if project_write {
        "sigo project list"
    } else {
        "sigo task list"
    };
    let rejected = match error.code.as_ref() {
        "service_unauthorized" => return sign_in(),
        "service_forbidden" | "service_not_found" => true,
        _ => {
            matches!(
                service_code(error),
                Some(
                    "GUEST_READ_ONLY"
                        | "INVALID_MUTATION"
                        | "CONFLICT"
                        | "NOT_FOUND"
                        | "FORBIDDEN"
                        | "BAD_REQUEST"
                )
            ) || matches!(
                error.details.get(DETAIL_HTTP_STATUS).map(String::as_str),
                Some("400" | "403" | "404" | "409")
            )
        }
    };
    if !rejected {
        return unconfirmed_service_write(mutation_id);
    }
    if service_code(error) == Some("GUEST_READ_ONLY") {
        return usage(GUEST_REFUSAL_MESSAGE, next);
    }
    // Rules such as a duplicate Project name, a deleted Task or a circle of blockers are only known to
    // the Service, so its own words say why it refused.
    let reason = error
        .details
        .get(DETAIL_SERVICE_MESSAGE)
        .map(|message| sanitize_display(message))
        .filter(|message| !message.trim().is_empty());
    usage(reason.unwrap_or_else(|| REJECTED.to_owned()), next)
}

fn document_editor(error: &DomainError, document_id: &DocumentId, saving: bool) -> CliError {
    let view = format!("sigo document view {document_id}");
    match error.code.as_ref() {
        "service_unauthorized" => sign_in(),
        "service_forbidden" => usage("You do not have permission to edit this Document.", view),
        "service_not_found" => usage("The Document is no longer available.", "sigo document list"),
        "service_response_invalid" if saving => {
            failed("The Service could not save the Document.", view)
        }
        "service_response_invalid" => {
            failed("The Service did not return a Document editor base.", view)
        }
        _ if saving => failed("Could not confirm the Document save.", view),
        _ => failed("Could not open the Document editor.", view),
    }
}

fn account_identity(error: &DomainError, credential: CredentialKind) -> CliError {
    match (error.code.as_ref(), credential) {
        ("service_unauthorized", CredentialKind::PersonalAccessToken) => CliError::new(
            ErrorCode::SignInRequired,
            "This personal access token is expired, revoked, or was not issued by this Service. Create a new token in Settings.",
            "sigo login",
        ),
        ("service_unauthorized", CredentialKind::Session) => CliError::new(
            ErrorCode::SignInRequired,
            "Your account session expired. Sign in again.",
            "sigo login",
        ),
        ("service_rate_limited", _) => failed(
            "The Service is rate limiting sign-in attempts. Retry in a minute.",
            "sigo whoami",
        ),
        _ => failed(
            "Could not verify the account. Check that the Service is reachable.",
            "sigo whoami",
        ),
    }
}

fn computer_catalog(error: &DomainError) -> CliError {
    match error.kind {
        ErrorKind::Unauthenticated => sign_in(),
        _ => failed(
            "The Service could not complete the Computer request.",
            "sigo computer list",
        ),
    }
}

fn computer_link(error: &DomainError, computer: &str) -> CliError {
    match error.code.as_ref() {
        "service_unauthorized" => CliError::new(
            ErrorCode::SignInRequired,
            "This personal access token is expired, revoked, or was not issued by this service. Create a new token in Settings > Personal access tokens.",
            "sigo computer link --token",
        ),
        "service_rate_limited" => failed(
            "The service is rate limiting sign-in attempts from this address after too many invalid tokens; retry in a minute.",
            "sigo computer link",
        ),
        _ => failed(
            format!("Could not link this {computer}. Check that the Service is reachable."),
            "sigo computer link",
        ),
    }
}

fn cloud_wake(error: &DomainError) -> CliError {
    let (message, next) = if error.code == "service_conflict" {
        (
            "The selected Cloud Computer link changed before it could wake.",
            "Check the current link with sigo computer list, then retry attach.",
        )
    } else {
        (
            "The Service could not wake the selected Cloud Computer.",
            "Check your Cloud plan and the Computer in the Workbench, then retry attach.",
        )
    };
    CliError::new(ErrorCode::CloudWakeFailed, message, next)
}

fn credential_store(error: &DomainError) -> CliError {
    let detail = if error.code == KEYCHAIN_ACCESS_DENIED {
        format!(" ({})", error.message)
    } else {
        String::new()
    };
    failed(
        format!(
            "Could not access the account credential store{detail}. Check your keychain and state directory permissions."
        ),
        "sigo whoami",
    )
}

fn daemon_service(mut error: DomainError) -> CliError {
    let next = error.details.remove(DETAIL_NEXT).unwrap_or_default();
    match (&*error.code, error.kind) {
        (codes::SERVICE_BLOCKED, _) => {
            CliError::new(ErrorCode::ServiceBlocked, error.message, next)
        }
        (_, ErrorKind::InvalidArgument) => usage(error.message, next),
        _ => failed(error.message, next),
    }
}

fn update(mut error: DomainError) -> CliError {
    let next = error
        .details
        .remove(DETAIL_NEXT)
        .unwrap_or_else(|| "sigo update".to_owned());
    let code = match &*error.code {
        codes::SERVICE_BLOCKED => ErrorCode::ServiceBlocked,
        codes::UPDATE_ROLLED_BACK => ErrorCode::UpdateRolledBack,
        _ => ErrorCode::Failed,
    };
    CliError::new(code, error.message, next)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::codes::ExitCode;

    fn map_trailer(
        status: StatusCode,
        code: &str,
        message: &str,
        details: &HashMap<String, String>,
    ) -> CliError {
        let error = RpcError::Status {
            status: status as i32,
            domain_code: code.to_owned(),
            message: message.to_owned(),
            details: details.clone(),
        };
        CliError::from_domain(rpc_failure(error), FailureContext::ApiCall)
    }

    #[test]
    fn maps_structured_trailers_to_stable_adr0063_exit_codes() {
        let mut details = HashMap::new();
        details.insert("request_id".to_owned(), "req-123".to_owned());

        let approval = map_trailer(
            StatusCode::PermissionDenied,
            "approval_required",
            "Approval needed",
            &details,
        );
        assert_eq!(approval.code, ErrorCode::ApprovalRequired);
        assert_eq!(approval.code.exit_code(), ExitCode::ApprovalRequired);
        assert_eq!(
            serde_json::to_value(&approval)
                .unwrap()
                .get("requestId")
                .and_then(serde_json::Value::as_str),
            Some("req-123")
        );

        let offline = map_trailer(
            StatusCode::Unavailable,
            "core_unavailable",
            "",
            &HashMap::new(),
        );
        assert_eq!(offline.code, ErrorCode::ComputerOffline);
        assert_eq!(offline.code.exit_code(), ExitCode::ComputerOffline);

        let usage = map_trailer(StatusCode::InvalidArgument, "", "Bad arg", &HashMap::new());
        assert_eq!(usage.code, ErrorCode::Usage);
        assert_eq!(usage.code.exit_code(), ExitCode::Usage);

        let timeout = map_trailer(StatusCode::DeadlineExceeded, "", "", &HashMap::new());
        assert_eq!(timeout.code, ErrorCode::WaitTimeout);
        assert_eq!(timeout.code.exit_code(), ExitCode::WaitTimeout);

        let conflict = map_trailer(StatusCode::Conflict, "", "", &HashMap::new());
        assert_eq!(conflict.code, ErrorCode::DocumentConflict);
        assert_eq!(conflict.code.exit_code(), ExitCode::DocumentConflict);

        let sign_in = map_trailer(StatusCode::Unauthenticated, "", "", &HashMap::new());
        assert_eq!(sign_in.code, ErrorCode::SignInRequired);
        assert_eq!(sign_in.code.exit_code(), ExitCode::SignInRequired);
    }

    #[test]
    fn an_unknown_status_is_a_general_error() {
        let error = RpcError::Status {
            status: 999,
            domain_code: String::new(),
            message: String::new(),
            details: HashMap::new(),
        };
        let mapped = CliError::from_domain(rpc_failure(error), FailureContext::ApiCall);
        assert_eq!(mapped.code.exit_code(), ExitCode::Failed);
        assert_eq!(mapped.message, "The procedure call failed.");
    }

    #[test]
    fn a_denied_keychain_keeps_the_system_detail() {
        let map =
            |error| CliError::from_domain(keychain_failure(error), FailureContext::CredentialStore);
        assert_eq!(
            map(KeychainError::AccessDenied("keyring locked".to_owned())).message,
            "Could not access the account credential store (keyring locked). Check your keychain and state directory permissions."
        );
        assert_eq!(
            map(KeychainError::Other("secret detail".to_owned())).message,
            "Could not access the account credential store. Check your keychain and state directory permissions."
        );
    }
}
