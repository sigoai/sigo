//! Isolated acceptance Host daemon of another protocol version: linked to the Relay as any other,
//! it refuses this build in `Hello`. Takes `daemon run` like `sigo`, and the protocol version from
//! `SIGO_FIXTURE_PROTOCOL_VERSION`. Bots need `sigo` built beside it.

use std::os::unix::process::CommandExt;
use std::path::PathBuf;

use sigo_daemon::{CoreConfig, DaemonOptions, DaemonRestartOutcome, start_daemon_speaking};

#[tokio::main]
async fn main() {
    const NEWER: u32 = sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS[0] + 1;

    // A daemon starts its Bot Runtime by running its own executable, and only `sigo` has a Runtime.
    if std::env::args().nth(1).as_deref() == Some("--internal-runtime") {
        let own = std::env::current_exe().unwrap();
        let sigo = own.ancestors().nth(2).unwrap().join("sigo");
        let error = std::process::Command::new(sigo)
            .args(std::env::args_os().skip(1))
            .exec();
        panic!("Could not run the Bot Runtime of sigo: {error}");
    }
    let version: u32 = std::env::var("SIGO_FIXTURE_PROTOCOL_VERSION")
        .unwrap()
        .parse()
        .unwrap();
    let (protocol_versions, app_version): (&'static [u32], _) = match version {
        3 => (&[3], "0.0.1"),
        7 => (&[7], "0.0.1"),
        NEWER => (&[NEWER], "99.0.0"),
        other => panic!("SIGO_FIXTURE_PROTOCOL_VERSION must be 3, 7 or {NEWER}, not {other}"),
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
            remote_updater: None,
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
