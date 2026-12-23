//! Isolated acceptance Host daemon of another protocol version: linked to the Relay as any other,
//! it refuses this build in `Hello`. Takes `daemon run` like `sigo`, and the protocol version from
//! `SIGO_FIXTURE_PROTOCOL_VERSION`.

use std::path::PathBuf;

use sigo_daemon::{CoreConfig, DaemonOptions, DaemonRestartOutcome, start_daemon_speaking};

#[tokio::main]
async fn main() {
    let version = std::env::var("SIGO_FIXTURE_PROTOCOL_VERSION").unwrap();
    // This build speaks 1, so 0 is an older computer and 2 is a newer one.
    let (protocol_versions, app_version): (&'static [u32], _) = match version.as_str() {
        "0" => (&[0], "0.0.1"),
        "2" => (&[2], "99.0.0"),
        other => panic!("SIGO_FIXTURE_PROTOCOL_VERSION must be 0 or 2, not {other}"),
    };
    let state = PathBuf::from(std::env::var_os("SIGO_STATE_DIR").unwrap());
    let socket = PathBuf::from(std::env::var_os("HC_SOCKET").unwrap());
    let mut term =
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
    let outcome = start_daemon_speaking(
        DaemonOptions {
            state_dir: state,
            app_version: app_version.to_owned(),
            host: "cli".into(),
            managed: false,
            core_config: CoreConfig::from_env(Some(vec![socket])),
            handoff_path: None,
            inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
            replica_credential_reader: None,
        },
        protocol_versions,
    )
    .await;
    let DaemonRestartOutcome::Started(daemon) = outcome else {
        panic!("Could not start the incompatible Host daemon");
    };
    println!("Listening on {}", daemon.socket_path.display());
    term.recv().await;
    daemon.stop().await;
}
