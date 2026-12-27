//! Local Unix socket transport adapter (ADR-0087 section 3).

use std::path::{Path, PathBuf};
use std::time::Duration;

use sigo_daemon_client::LocalDaemonClient;
use sigo_host_state::{SocketEndpoint, default_state_dir, resolve_socket_endpoint};

use super::mux::MuxConnection;
use super::{BoxFuture, EnvironmentConnectionPort, EnvironmentConnector};
use crate::error::{ChannelError, EnvironmentClientError};
use crate::proto_edge::map_local_error;
use crate::types::TransportTarget;

/// Resolves the canonical local Host daemon state directory (`SIGO_STATE_DIR` or `~/.sigo-host`).
#[must_use]
pub fn default_local_state_dir() -> PathBuf {
    default_state_dir()
}

/// Resolves the Unix socket endpoint for `state_dir`, automatically using the short private
/// fallback socket when `state_dir` exceeds the OS `sun_path` ceiling (`sigo-host-state`).
pub fn resolve_local_socket_endpoint(
    state_dir: &Path,
) -> Result<SocketEndpoint, EnvironmentClientError> {
    resolve_socket_endpoint(state_dir)
        .map_err(|err| EnvironmentClientError::Channel(ChannelError::Unreachable(err.to_string())))
}

/// Production connector opening local Host daemon sessions over `LocalDaemonClient`.
#[derive(Debug, Default, Clone, Copy)]
pub struct LocalUnixConnector;

impl EnvironmentConnector for LocalUnixConnector {
    fn connect<'a>(
        &'a self,
        target: &'a TransportTarget,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>> {
        Box::pin(async move {
            let TransportTarget::Local { state_dir } = target else {
                return Err(ChannelError::Unreachable(String::from(
                    "LocalUnixConnector only supports local Unix targets",
                )));
            };
            let client = LocalDaemonClient::connect(state_dir, timeout)
                .await
                .map_err(map_local_error)?;
            Ok::<Box<dyn EnvironmentConnectionPort>, _>(Box::new(MuxConnection::local(client)))
        })
    }
}

#[cfg(test)]
mod tests {
    use crate::types::TerminalStreamPriority;
    use std::os::unix::fs::PermissionsExt;
    use std::time::Duration;

    use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
    use sigo_rpc::{StatusCode, Trailer, encode_trailer_frame};
    use sigo_types::error::ErrorKind;
    use tokio::net::UnixListener;

    use super::*;
    use crate::transport::ChannelClose;

    #[tokio::test]
    async fn local_wait_closed_resolves_when_daemon_socket_session_closes() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            PathBuf::from("/tmp").join(format!("sigo-local-close-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        let socket = dir.join("daemon.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600)).unwrap();
        let (close_tx, close_rx) = tokio::sync::oneshot::channel::<()>();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let session = MuxSession::open_local_unix(
                stream,
                SessionRole::Responder,
                SessionOptions::default(),
            )
            .unwrap();
            let _ = close_rx.await;
            session.close("daemon shutting down");
            tokio::time::sleep(Duration::from_millis(50)).await;
        });

        let connector = LocalUnixConnector;
        let target = TransportTarget::Local {
            state_dir: dir.clone(),
        };
        let conn = connector
            .connect(&target, Duration::from_secs(2))
            .await
            .unwrap();
        let _ = close_tx.send(());
        let reason = tokio::time::timeout(Duration::from_secs(2), conn.wait_closed())
            .await
            .expect("wait_closed must resolve on session close")
            .expect("closed session reports a reason");
        assert!(matches!(reason, ChannelClose::Lost(text) if !text.is_empty()));
        server.await.unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A draining Host daemon answers a records stream with an RPC trailer. Read as records, its
    /// first four bytes are a length far over the limit ("Terminal record too_large: record").
    #[tokio::test]
    async fn a_refused_records_stream_reports_the_refusal_and_not_record_bytes() {
        let dir = PathBuf::from("/tmp").join(format!("sigo-refused-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        let socket = dir.join("daemon.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600)).unwrap();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let session = MuxSession::open_local_unix(
                stream,
                SessionRole::Responder,
                SessionOptions::default(),
            )
            .unwrap();
            let refused = session.accept_stream().await.unwrap();
            let trailer = Trailer::error(
                StatusCode::Unavailable,
                "unavailable",
                "Host daemon is draining.",
            );
            refused.send(encode_trailer_frame(&trailer)).await.unwrap();
            refused.close_and_flush().await;
            let served = session.accept_stream().await.unwrap();
            // A hello record, then a record whose own first byte is the trailer tag.
            for bytes in [vec![7, 0, 0, 0, 0x41], vec![1, 0, 0, 0, 0x4b]] {
                served.send(bytes).await.unwrap();
            }
            session.closed().await;
        });

        let target = TransportTarget::Local {
            state_dir: dir.clone(),
        };
        let conn = LocalUnixConnector
            .connect(&target, Duration::from_secs(2))
            .await
            .unwrap();
        let refused = conn
            .open_terminal_records_stream(TerminalStreamPriority::Interactive)
            .unwrap();
        let Err(EnvironmentClientError::Call(err)) = refused.recv().await else {
            panic!("the refusal must reach the caller as a call error");
        };
        assert_eq!(err.domain.kind, ErrorKind::Unavailable);
        assert!(
            err.to_string().contains("Host daemon is draining."),
            "{err}"
        );

        let served = conn
            .open_terminal_records_stream(TerminalStreamPriority::Background)
            .unwrap();
        assert_eq!(
            served.recv().await.unwrap(),
            Some(vec![7, 0, 0, 0, 0x41]),
            "records pass unchanged"
        );
        assert_eq!(served.recv().await.unwrap(), Some(vec![1, 0, 0, 0, 0x4b]));
        conn.close();
        server.await.unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
