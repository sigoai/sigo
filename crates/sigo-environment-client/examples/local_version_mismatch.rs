//! Isolated protocol fixture for Desktop startup recovery. Answers a real Unix Mux/RPC Hello
//! with the same version-negotiation trailer emitted by the daemon.

use std::collections::HashMap;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_host_core::{ensure_private_socket_dir, resolve_socket_endpoint};
use sigo_protocol::environment::v1::environment_service;
use sigo_rpc::{StatusCode, Trailer, decode_open_header, encode_trailer_frame};
use sigo_types::error::codes;

async fn listen(
    state_dir: &Path,
) -> Result<(tokio::net::UnixListener, PathBuf), Box<dyn std::error::Error>> {
    let socket = resolve_socket_endpoint(state_dir)?.path;
    let parent = socket.parent().ok_or("socket parent missing")?;
    ensure_private_socket_dir(parent)?;
    let listener = tokio::net::UnixListener::bind(&socket)?;
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600))?;
    Ok((listener, socket))
}

async fn answer(
    listener: &tokio::net::UnixListener,
    update_desktop: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let (stream, _) = listener.accept().await?;
    let session =
        MuxSession::open_local_unix(stream, SessionRole::Responder, SessionOptions::default())?;
    let call = session.accept_stream().await.ok_or("missing Hello")?;
    let header = decode_open_header(&call.options().metadata)?;
    if header.method != environment_service::methods::HELLO {
        return Err("expected Hello".into());
    }
    let _request = call.recv().await?;
    let (code, version) = if update_desktop {
        (codes::UPDATE_CLIENT, "99.0.0")
    } else {
        (codes::UPDATE_DAEMON, "0.0.1")
    };
    let trailer = Trailer::error(
        StatusCode::FailedPrecondition,
        code,
        "Incompatible protocol",
    )
    .with_details(HashMap::from([(
        "daemon_version".to_owned(),
        version.to_owned(),
    )]));
    call.send(encode_trailer_frame(&trailer)).await?;
    call.close();
    Ok(())
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    let first = args.next().ok_or("state directory required")?;
    // Also act as the first launch of a managed service, with the replacement being the real daemon.
    let (state_dir, update_desktop) = if first == "daemon" {
        use std::os::unix::process::CommandExt;
        let state_dir =
            PathBuf::from(std::env::var_os("SIGO_STATE_DIR").ok_or("state directory required")?);
        let replacement = std::env::var_os("SIGO_FIXTURE_REPLACEMENT_DAEMON")
            .ok_or("replacement daemon required")?;
        let marker = state_dir.join("mismatch-fixture-started");
        if marker.exists() {
            let socket = resolve_socket_endpoint(&state_dir)?.path;
            let _ = std::fs::remove_file(socket);
            return Err(std::process::Command::new(replacement)
                .args(["daemon", "run"])
                .exec()
                .into());
        }
        std::fs::write(marker, "started")?;
        (state_dir, false)
    } else {
        (
            PathBuf::from(first),
            args.next().ok_or("update direction required")? == "desktop",
        )
    };
    let (listener, _socket) = listen(&state_dir).await?;
    loop {
        answer(&listener, update_desktop).await?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_environment_client::{
        EnvironmentClient, EnvironmentClientError, EnvironmentClientOptions,
    };

    #[tokio::test]
    async fn local_hello_exposes_both_version_mismatch_directions() {
        let root = std::env::temp_dir().join(format!("sigo-mismatch-{}", std::process::id()));
        for (update_desktop, version) in [(true, "99.0.0"), (false, "0.0.1")] {
            let state_dir = root.join(version);
            let (listener, socket) = listen(&state_dir).await.unwrap();
            let (result, served) = tokio::join!(
                EnvironmentClient::connect_local(state_dir, EnvironmentClientOptions::default()),
                answer(&listener, update_desktop),
            );
            assert!(served.is_ok());
            assert!(
                matches!(result, Err(EnvironmentClientError::LocalProtocolMismatch { update_desktop: direction, daemon_version: Some(report) }) if direction == update_desktop && report == version)
            );
            std::fs::remove_file(socket).unwrap();
        }
        std::fs::remove_dir_all(root).unwrap();
    }
}
