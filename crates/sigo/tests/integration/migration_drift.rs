//! Migration drift of one store against the compiled `sigo`: the daemon keeps serving terminals and
//! the other capabilities, and an update is not blocked (SIGO-1157).

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use rusqlite::Connection;
use sigo_access::{AccessPolicy, Config, OfflineAccess};
use sigo_cli::daemon_rpc::CliDaemonClient;
use sigo_environment_store::EnvironmentStore;
use sigo_protocol::access::v1::{ListOwnerDevicesRequest, OwnerAccessServiceClient};
use sigo_protocol::bots::v1::{BotsServiceClient, ListBotsRequest};
use sigo_protocol::skills::v1::{ListSkillsRequest, SkillsServiceClient};
use sigo_records::{
    ClientInstanceId, DownstreamRecord, MountMode, RecordDecoder, TerminalGrid, TerminalReference,
    UpstreamRecord, encode_upstream,
};
use sigo_rpc::{RpcCallOptions, RpcError};
use sigo_store::ensure_private_dir;
use sigo_updater::INTERNAL_MIGRATE_ARGUMENT;

use crate::runtime_host::{SpawnedDaemon, find_hc_binary, sigo_bin, temp_dir};

const DRIFT_CODE: &str = "store_migration_drift";

fn drift(state_dir: &Path, database: &str, namespace: &str) {
    let changed = Connection::open(state_dir.join(database))
        .unwrap()
        .execute(
            "UPDATE schema_migrations SET checksum = 'other' WHERE namespace = ?1",
            [namespace],
        )
        .unwrap();
    assert!(changed > 0, "{namespace} has no ledger in {database}");
}

fn repair(state_dir: &Path, database: &str, namespace: &str) {
    Connection::open(state_dir.join(database))
        .unwrap()
        .execute(
            "UPDATE schema_migrations SET checksum = NULL WHERE namespace = ?1",
            [namespace],
        )
        .unwrap();
}

/// Takes the routines out of the file, so that every migration of them is pending again.
fn forget_routines(bots: &Path) {
    let conn = Connection::open(bots).unwrap();
    let tables: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name GLOB 'routine_*'")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_ne!(tables, Vec::<String>::new());
    conn.execute_batch("PRAGMA foreign_keys = OFF;").unwrap();
    for table in tables {
        conn.execute_batch(&format!("DROP TABLE {table};")).unwrap();
    }
    conn.execute_batch("DELETE FROM schema_migrations WHERE namespace = 'routines';")
        .unwrap();
}

struct Core {
    hc: PathBuf,
    dir: PathBuf,
}

impl Core {
    fn start(root: &Path) -> Option<Self> {
        let dir = root.join("core");
        ensure_private_dir(&dir).unwrap();
        let core = Self {
            hc: find_hc_binary()?,
            dir,
        };
        core.run(&["server", "start"]);
        let script = "while :; do echo TICK; sleep 0.1; done";
        core.run(&[
            "run", "--bg", "--name", "ticker", "--", "/bin/sh", "-c", script,
        ]);
        Some(core)
    }

    fn socket(&self) -> PathBuf {
        self.dir.join("herdr.sock")
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(&self.hc);
        command
            .args(args)
            .env("HC_SOCKET", self.socket())
            .env("HOME", &self.dir)
            .env("XDG_RUNTIME_DIR", &self.dir)
            .env("XDG_CONFIG_HOME", &self.dir);
        command
    }

    fn run(&self, args: &[&str]) {
        let out = self.command(args).output().expect("run hc");
        assert!(out.status.success(), "hc {args:?} failed: {out:?}");
    }
}

impl Drop for Core {
    fn drop(&mut self) {
        let _ = self.command(&["server", "stop"]).output();
    }
}

/// Mounts the ticking terminal and waits for its live output.
async fn assert_terminal_streams(client: &CliDaemonClient) {
    let catalog = client
        .get_workbench_catalog(Duration::from_secs(3))
        .await
        .unwrap()
        .catalog
        .unwrap();
    let (core_id, address) = catalog
        .targets
        .iter()
        .find_map(|target| {
            let terminal = target.terminals.iter().find(|t| t.name == "ticker")?;
            Some((target.id.clone().into(), terminal.terminal_id.clone()))
        })
        .expect("ticker in the catalog");
    let stream = client.open_terminal_records_stream().unwrap();
    let mount = UpstreamRecord::Mount {
        mount_id: 1,
        client: ClientInstanceId([1; 16]),
        visible: true,
        screen_only: false,
        reference: TerminalReference {
            environment_id: catalog.environment_id.clone().into(),
            core_id,
            address: address.into(),
        },
        grid: TerminalGrid {
            cols: 100,
            rows: 30,
        },
        mode: MountMode::Resume(None),
    };
    stream.send(encode_upstream(&mount).unwrap()).await.unwrap();
    let mut decoder = RecordDecoder::downstream();
    let mut output = Vec::new();
    tokio::time::timeout(Duration::from_secs(10), async {
        while !String::from_utf8_lossy(&output).contains("TICK") {
            let bytes = stream.recv().await.unwrap().expect("terminal records");
            for record in decoder.push(&bytes).unwrap() {
                if let DownstreamRecord::Output { data, .. } = record {
                    output.extend_from_slice(&data);
                }
            }
        }
    })
    .await
    .expect("terminal output");
}

fn assert_drift<T: std::fmt::Debug>(result: &Result<T, RpcError>, namespace: &str) {
    let Err(RpcError::Status {
        domain_code,
        details,
        ..
    }) = result
    else {
        panic!("expected drift, got {result:?}")
    };
    assert_eq!(domain_code, DRIFT_CODE, "{result:?}");
    assert_eq!(details["namespace"], namespace);
    assert!(details["recovery_action"].starts_with("sigo daemon stop && "));
}

#[tokio::test]
async fn drift_in_one_store_keeps_terminals_and_the_other_capabilities() {
    let root = temp_dir("sigo-drift");
    let state_dir = root.join("state");
    ensure_private_dir(&state_dir).unwrap();
    let Some(core) = Core::start(&root) else {
        eprintln!("skipping migration drift test: hc binary not found");
        return;
    };
    let start = || SpawnedDaemon::start(&root, &state_dir, &core.socket(), &[]);
    let connect = || async {
        CliDaemonClient::connect(&state_dir, Duration::from_secs(3))
            .await
            .unwrap()
    };
    let list_bots = async |client: &CliDaemonClient| {
        BotsServiceClient::new(client.rpc().clone())
            .list_bots(&ListBotsRequest {}, RpcCallOptions::default())
            .await
    };
    let list_skills = async |client: &CliDaemonClient| {
        SkillsServiceClient::new(client.rpc().clone())
            .list_skills(&ListSkillsRequest::default(), RpcCallOptions::default())
            .await
    };
    let list_devices = async |client: &CliDaemonClient| {
        OwnerAccessServiceClient::new(client.rpc().clone())
            .list_owner_devices(&ListOwnerDevicesRequest {}, RpcCallOptions::default())
            .await
    };
    let degraded = async |client: &CliDaemonClient| -> Vec<(String, String)> {
        client
            .hello(env!("CARGO_PKG_VERSION"), vec![], Duration::from_secs(2))
            .await
            .unwrap()
            .degraded
            .into_iter()
            .filter(|item| item.recovery_action.contains(".drift"))
            .map(|item| (item.module, item.recovery_action))
            .collect()
    };

    OfflineAccess::new(Config::new(&state_dir))
        .set_policy(AccessPolicy::Trust)
        .unwrap();
    let daemon = start();
    let client = connect().await;
    // The Runtime makes its stores.
    list_skills(&client).await.unwrap();
    assert_terminal_streams(&client).await;
    assert_eq!(degraded(&client).await, []);
    client.close();
    daemon.stop();

    for (database, namespace, module) in [
        ("bots.sqlite", "bots", "bots_store"),
        ("access.sqlite", "access", "access_store"),
        ("environment.sqlite", "environment", "environment_store"),
    ] {
        drift(&state_dir, database, namespace);
        let daemon = start();
        let client = connect().await;
        assert_terminal_streams(&client).await;
        let reported = degraded(&client).await;
        assert_eq!(reported.len(), 1, "{namespace}: {reported:?}");
        assert_eq!(reported[0].0, module);
        assert!(reported[0].1.contains(database), "{reported:?}");

        match namespace {
            "bots" => {
                assert_drift(&list_bots(&client).await, "bots");
                list_skills(&client).await.unwrap();
                list_devices(&client).await.unwrap();
            }
            "access" => {
                assert_drift(&list_devices(&client).await, "access");
                list_bots(&client).await.unwrap();
            }
            // The Runtime writes the Environment ID into its rows, so it does not start without it.
            _ => {
                assert_drift(&list_bots(&client).await, "environment");
                list_devices(&client).await.unwrap();
                assert!(
                    EnvironmentStore::new(&state_dir)
                        .read_environment_id()
                        .await
                        .is_err()
                );
            }
        }
        client.close();
        daemon.stop();
        repair(&state_dir, database, namespace);
    }

    let daemon = start();
    let client = connect().await;
    list_bots(&client).await.unwrap();
    assert_eq!(degraded(&client).await, []);
    client.close();
    daemon.stop();
    drop(core);
    let _ = fs::remove_dir_all(&root);
}

/// The updater runs this on copies of the stores and does not install a release that fails it.
#[tokio::test]
async fn drift_in_one_namespace_does_not_fail_the_migration_rehearsal_of_an_update() {
    let root = temp_dir("sigo-drift-rehearsal");
    let rehearse = || {
        Command::new(sigo_bin())
            .arg(INTERNAL_MIGRATE_ARGUMENT)
            .arg(&root)
            .output()
            .unwrap()
    };
    let bots = root.join("bots.sqlite");
    assert_eq!(sigo_runtime::rehearse_bots_store(&bots).unwrap(), vec![]);
    OfflineAccess::new(Config::new(&root))
        .set_policy(AccessPolicy::Trust)
        .unwrap();
    EnvironmentStore::new(&root)
        .load_or_create_environment_id()
        .await
        .unwrap();
    assert!(rehearse().status.success());

    for (database, namespace) in [
        ("bots.sqlite", "bots"),
        ("bots.sqlite", "skills"),
        ("access.sqlite", "access"),
        ("environment.sqlite", "environment"),
    ] {
        // A healthy namespace of the same file still gets its pending migrations rehearsed.
        forget_routines(&bots);
        drift(&root, database, namespace);
        let out = rehearse();
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert!(out.status.success(), "{namespace}: {stderr}");
        assert!(stderr.contains(&format!("'{namespace}'")), "{stderr}");
        let routines: i64 = Connection::open(&bots)
            .unwrap()
            .query_row(
                "SELECT count(*) FROM schema_migrations WHERE namespace = 'routines'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(routines > 0, "routines were not rehearsed");
        repair(&root, database, namespace);
    }

    // Anything but drift still stops the update.
    fs::write(&bots, b"not a database").unwrap();
    assert!(!rehearse().status.success());
    let _ = fs::remove_dir_all(&root);
}
