//! Isolated acceptance Host with a synthetic credential from standard input.

use std::io::{self, BufRead as _};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Deserialize;
use sigo_daemon::CoreConfig;
use sigo_daemon::{DaemonOptions, DaemonRestartOutcome, ReplicaCredentialProvider, start_daemon};
use sigo_service_client::ServiceOrigin;
use sigo_workspace_replica::StoredReplicaCredential;

#[derive(Deserialize)]
struct FixtureAccount {
    service: String,
    account: String,
    bearer: String,
}

#[tokio::main]
async fn main() {
    let line = io::stdin().lock().lines().next().unwrap().unwrap();
    let fixture: FixtureAccount = serde_json::from_str(&line).unwrap();
    assert_eq!(
        ServiceOrigin::parse(&fixture.service)
            .unwrap()
            .url()
            .host_str(),
        Some("127.0.0.1")
    );

    let state = PathBuf::from(std::env::var_os("SIGO_STATE_DIR").unwrap());
    let socket = PathBuf::from(std::env::var_os("HC_SOCKET").unwrap());
    let root = state
        .parent()
        .and_then(Path::parent)
        .unwrap()
        .canonicalize()
        .unwrap();
    assert!(
        root.parent() == Some(Path::new("/tmp"))
            || root.parent() == Some(Path::new("/private/tmp"))
    );
    assert!(
        root.file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("sigo-remote-")
    );
    assert!(socket.canonicalize().unwrap().starts_with(&root));

    let credential = ReplicaCredentialProvider(Arc::new(move |origin| {
        let saved = (origin == fixture.service).then(|| StoredReplicaCredential {
            receipt_id: Some("explainer-delivery-fixture".parse().unwrap()),
            bearer: fixture.bearer.clone().into(),
            account_id: fixture.account.parse().unwrap(),
        });
        Box::pin(async move { saved })
    }));
    let mut term =
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
    let running = start_daemon(DaemonOptions {
        state_dir: state,
        app_version: env!("CARGO_PKG_VERSION").to_owned(),
        host: "cli".into(),
        managed: false,
        core_config: CoreConfig::from_env(Some(vec![socket])),
        handoff_path: None,
        inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
        replica_credential_reader: Some(credential),
        remote_updater: None,
    })
    .await;
    let DaemonRestartOutcome::Started(daemon) = running else {
        panic!("Could not start the isolated delivery Host");
    };
    println!("Listening on {}", daemon.socket_path.display());
    term.recv().await;
    daemon.stop().await;
}
