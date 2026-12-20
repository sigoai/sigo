//! Isolated protocol fixture for Desktop startup recovery. Answers a real Unix Mux/RPC Hello
//! with the same version-negotiation trailer emitted by the daemon.

use std::collections::HashMap;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_host_core::{ensure_private_socket_dir, resolve_socket_endpoint};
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
    let _header = decode_open_header(&call.options().metadata)?;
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
    let state_dir = PathBuf::from(first);
    let update_desktop = args.next().ok_or("update direction required")? == "desktop";
    // Hold the same live instance lock as the real daemon so Desktop can establish ownership
    // without relying on a compatible Hello response.
    let host = std::env::var("SIGO_DAEMON_HOST").unwrap_or_else(|_| String::from("cli"));
    let sigo_store::AcquireOutcome::Acquired(_instance) =
        sigo_store::InstanceLock::acquire(&state_dir, &host)?
    else {
        return Err("state directory already has a live instance".into());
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
