//! Start the isolated Runtime with only its private inherited socket.

use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_platform::fd::InheritableFd;
use sigo_types::id::EnvironmentId;
use std::{io, process::Stdio};
use tokio::net::UnixStream;
use tokio::process::{Child, Command};

use crate::RuntimeSupervisorConfig;

#[derive(Debug, thiserror::Error)]
pub enum LaunchError {
    #[error("Could not locate sigo executable: {0}")]
    Executable(#[source] io::Error),
    #[error("Could not create Runtime socketpair: {0}")]
    SocketPair(#[source] io::Error),
    #[error("Could not configure Runtime socket: {0}")]
    Socket(#[source] io::Error),
    #[error("Could not prepare Runtime channel fd: {0}")]
    Inherit(#[source] io::Error),
    #[error("Failed to spawn Runtime process '{path}': {source}")]
    Spawn {
        path: std::path::PathBuf,
        source: io::Error,
    },
    #[error("Could not attach Runtime socket: {0}")]
    Attach(#[source] io::Error),
    #[error("Could not start Runtime mux: {0}")]
    Mux(#[source] sigo_channel::MuxError),
}

pub fn launch(
    config: &RuntimeSupervisorConfig,
    environment: &EnvironmentId,
) -> Result<(Child, MuxSession), LaunchError> {
    let executable = match &config.executable {
        Some(path) => path.clone(),
        None => sigo_platform::process::current_executable().map_err(LaunchError::Executable)?,
    };
    let (parent, child) =
        std::os::unix::net::UnixStream::pair().map_err(LaunchError::SocketPair)?;
    parent.set_nonblocking(true).map_err(LaunchError::Socket)?;
    let inherited = InheritableFd::duplicate(&child).map_err(LaunchError::Inherit)?;
    drop(child);
    let parent = UnixStream::from_std(parent).map_err(LaunchError::Attach)?;
    let mut child = Command::new(&executable)
        .arg("--internal-runtime")
        .arg("--state-dir")
        .arg(&config.state_dir)
        .arg("--environment-id")
        .arg(environment.as_str())
        .arg("--fd")
        .arg(inherited.number().to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|source| LaunchError::Spawn {
            path: executable,
            source,
        })?;
    drop(inherited);
    let session =
        MuxSession::open_local_unix(parent, SessionRole::Initiator, SessionOptions::default())
            .map_err(|source| {
                let _ = child.start_kill();
                LaunchError::Mux(source)
            })?;
    Ok((child, session))
}
