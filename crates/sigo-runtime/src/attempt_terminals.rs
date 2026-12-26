//! The terminals of Attempts through the Host daemon's own socket (ADR-0104).

use std::path::PathBuf;
use std::time::Duration;

use sigo_bots::{AttemptTerminalsPort, TerminalCallError, TerminalCallFuture};
use sigo_host_core::LocalDaemonClient;
use sigo_protocol::bots::v1::LentTerminalRef;
use sigo_protocol::chat::v1::{ChatQuestionAnswer, ChatRefusal, ChatStatus};
use sigo_protocol::runtime::v1::{
    AgentTerminal, AnswerAttemptRequest, AttemptRecord, AttemptTerminal,
    AttemptTerminalServiceClient, ExamineTerminalRequest, ExamineTerminalResponse,
    ListAgentTerminalsRequest, LookAtAttemptRequest, ReadAttemptRecordRequest,
    SendToAttemptRequest, WatchAttemptRequest,
    read_attempt_record_response::Result as RecordResult,
};
use sigo_rpc::{RpcCallOptions, RpcError, StatusCode};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const LOOK_TIMEOUT_MS: u64 = 5_000;
/// A long conversation takes a while to read back.
const RECORD_TIMEOUT_MS: u64 = 10_000;
/// Longer than the daemon waits for core and for the agent to react.
const TYPE_TIMEOUT_MS: u64 = 60_000;
/// A watcher that reads slowly holds the daemon back, which then leaves out what it missed.
const WATCH_BUFFER: usize = 1;

pub(crate) struct DaemonAttemptTerminals {
    pub state_dir: PathBuf,
    pub tracker: TaskTracker,
    pub stop: CancellationToken,
}

impl DaemonAttemptTerminals {
    // shortcut: every call opens a connection of its own; keep one open when a Bot looks often.
    async fn connect(&self) -> Result<LocalDaemonClient, TerminalCallError> {
        LocalDaemonClient::connect(&self.state_dir, CONNECT_TIMEOUT)
            .await
            .map_err(|error| TerminalCallError::Unavailable(error.to_string()))
    }
}

fn within(deadline_ms: u64) -> RpcCallOptions {
    RpcCallOptions {
        deadline_ms,
        ..RpcCallOptions::default()
    }
}

/// Of a call that changes nothing.
fn read_failure(error: RpcError) -> TerminalCallError {
    match error {
        RpcError::Status { status, .. } if status == StatusCode::NotFound as i32 => {
            TerminalCallError::Gone
        }
        other => TerminalCallError::Unavailable(other.to_string()),
    }
}

/// Of a call that types. Without an answer of the daemon the text may be in the terminal.
fn write_failure(error: RpcError) -> TerminalCallError {
    match error {
        RpcError::Status { status, .. }
            if [
                StatusCode::NotFound,
                StatusCode::Unavailable,
                StatusCode::PermissionDenied,
                StatusCode::InvalidArgument,
            ]
            .iter()
            .any(|known| *known as i32 == status) =>
        {
            read_failure(error)
        }
        _ => TerminalCallError::Unknown,
    }
}

fn typed(refusal: Option<ChatRefusal>) -> Result<(), TerminalCallError> {
    refusal.map_or(Ok(()), |refusal| Err(TerminalCallError::Refused(refusal)))
}

impl AttemptTerminalsPort for DaemonAttemptTerminals {
    fn watch(
        &self,
        terminal: AttemptTerminal,
    ) -> TerminalCallFuture<'_, mpsc::Receiver<ChatStatus>> {
        Box::pin(async move {
            let daemon = self.connect().await?;
            let service = AttemptTerminalServiceClient::new(daemon.rpc().clone());
            let request = WatchAttemptRequest {
                terminal: Some(terminal),
            };
            let mut statuses = service
                .watch_attempt(&request, RpcCallOptions::default())
                .await
                .map_err(read_failure)?;
            let (seen, watcher) = mpsc::channel(WATCH_BUFFER);
            let stop = self.stop.clone();
            self.tracker.spawn(async move {
                let relay = async {
                    while let Ok(Some(next)) = statuses.recv().await {
                        let Some(status) = next.status else {
                            continue;
                        };
                        if seen.send(status).await.is_err() {
                            break;
                        }
                    }
                };
                tokio::select! {
                    () = relay => {}
                    () = seen.closed() => {}
                    () = stop.cancelled() => {}
                }
                daemon.close();
            });
            Ok(watcher)
        })
    }

    fn look(&self, terminal: AttemptTerminal) -> TerminalCallFuture<'_, ChatStatus> {
        Box::pin(async move {
            let daemon = self.connect().await?;
            let service = AttemptTerminalServiceClient::new(daemon.rpc().clone());
            let request = LookAtAttemptRequest {
                terminal: Some(terminal),
            };
            let looked = service
                .look_at_attempt(&request, within(LOOK_TIMEOUT_MS))
                .await;
            daemon.close();
            Ok(looked.map_err(read_failure)?.status.unwrap_or_default())
        })
    }

    fn record(
        &self,
        terminal: AttemptTerminal,
        since: i64,
    ) -> TerminalCallFuture<'_, AttemptRecord> {
        Box::pin(async move {
            let daemon = self.connect().await?;
            let service = AttemptTerminalServiceClient::new(daemon.rpc().clone());
            let request = ReadAttemptRecordRequest {
                terminal: Some(terminal),
                since,
            };
            let read = service
                .read_attempt_record(&request, within(RECORD_TIMEOUT_MS))
                .await;
            daemon.close();
            match read.map_err(read_failure)?.result {
                Some(RecordResult::Record(record)) => Ok(record),
                Some(RecordResult::Unreadable(why)) => Err(TerminalCallError::Unreadable(why)),
                None => Err(TerminalCallError::Unavailable(
                    "It sent no record".to_owned(),
                )),
            }
        })
    }

    fn send(
        &self,
        terminal: AttemptTerminal,
        send_id: String,
        text: String,
    ) -> TerminalCallFuture<'_, ()> {
        Box::pin(async move {
            let daemon = self.connect().await?;
            let service = AttemptTerminalServiceClient::new(daemon.rpc().clone());
            let request = SendToAttemptRequest {
                terminal: Some(terminal),
                send_id,
                text,
            };
            let sent = service
                .send_to_attempt(&request, within(TYPE_TIMEOUT_MS))
                .await;
            daemon.close();
            typed(sent.map_err(write_failure)?.refusal)
        })
    }

    fn answer(
        &self,
        terminal: AttemptTerminal,
        request_id: String,
        answers: Vec<ChatQuestionAnswer>,
    ) -> TerminalCallFuture<'_, ()> {
        Box::pin(async move {
            let daemon = self.connect().await?;
            let service = AttemptTerminalServiceClient::new(daemon.rpc().clone());
            let request = AnswerAttemptRequest {
                terminal: Some(terminal),
                request_id,
                answers,
            };
            let answered = service
                .answer_attempt(&request, within(TYPE_TIMEOUT_MS))
                .await;
            daemon.close();
            typed(answered.map_err(write_failure)?.refusal)
        })
    }

    fn examine(
        &self,
        terminal: LentTerminalRef,
    ) -> TerminalCallFuture<'_, ExamineTerminalResponse> {
        Box::pin(async move {
            let daemon = self.connect().await?;
            let service = AttemptTerminalServiceClient::new(daemon.rpc().clone());
            let request = ExamineTerminalRequest {
                terminal: Some(terminal),
            };
            let examined = service
                .examine_terminal(&request, within(RECORD_TIMEOUT_MS))
                .await;
            daemon.close();
            examined.map_err(read_failure)
        })
    }

    fn agents(&self) -> TerminalCallFuture<'_, Vec<AgentTerminal>> {
        Box::pin(async move {
            let daemon = self.connect().await?;
            let service = AttemptTerminalServiceClient::new(daemon.rpc().clone());
            let listed = service
                .list_agent_terminals(&ListAgentTerminalsRequest {}, within(RECORD_TIMEOUT_MS))
                .await;
            daemon.close();
            Ok(listed.map_err(read_failure)?.terminals)
        })
    }
}
