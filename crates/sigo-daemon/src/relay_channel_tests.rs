//! Integration tests for Relay v2 Noise NK + mux termination,
//! certified channel-key refresh, fast wake/network-change reconnect (p95 <= 1.5 s),
//! and remote Account unlink detection against real local Miniflare Workers.
//!
//! Run the real Miniflare Service + Relay test + benchmark with:
//! `cargo test --locked -p sigo-daemon --test integration relay_channel_and_reconnect:: -- --ignored --nocapture`

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use crate::account_link::AccountLinker;
use crate::core_probe::CoreConfig;
use crate::daemon::{DaemonOptions, DaemonRestartOutcome, start_daemon};
use crate::relay_channel_keys::load_or_rotate_channel_keys;
use crate::relay_link::{RelayState, read_environment_snapshot};
use crate::relay_responder::relay_data_channel_to_carrier;
use serde::Deserialize;
use sigo_channel::crypto::AwsLcDeviceSigner;
use sigo_channel::error::{HandshakeError, MuxError};
use sigo_channel::handshake::{EnvironmentKey, InitiatorConfig};
use sigo_channel::session::{MuxSession, SessionOptions};
use sigo_daemon_client::LocalDaemonClient;
use sigo_environment_store::{EnvironmentStore, OriginHost};
use sigo_host_state::ensure_private_socket_dir;
use sigo_protocol::environment::v1::environment_service;
use sigo_protocol::environment::v1::{
    CoreManagementServiceClient, CoreSourceKind, HelloRequest, HelloResponse, LinkAccountRequest,
    PingRequest, PingResponse, RelayHealthState, StatusRequest, StatusResponse,
};
use sigo_rpc::RpcClient;
use sigo_rpc::{RpcCallOptions, RpcError};
use sigo_service_client::environment_origin::{
    EnvironmentOrigin, ReportedEnvironmentOrigin, environment_link_message,
};
use sigo_service_client::environments::{EnvironmentLinkOutcome, EnvironmentLinkRequest};
use sigo_service_client::relay::RelayDataChannel;
use sigo_service_client::signing::EnvironmentSigner;
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_types::error::codes;
use sigo_types::id::{AccountId, EnvironmentId};
use sigo_types::time::{Clock, SystemClock};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::time::timeout;
use uuid::Uuid;

fn temp_state_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        Uuid::new_v4()
    ));
    ensure_private_socket_dir(&dir).unwrap();
    dir
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TestServiceFixture {
    service_origin: String,
    relay_origin: String,
    account_id: AccountId,
    account_name: String,
    pat: String,
}

struct RunningWorker {
    fixture: TestServiceFixture,
    stdin: Option<ChildStdin>,
    child: Child,
}

impl Drop for RunningWorker {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
    }
}

impl RunningWorker {
    async fn start() -> Self {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let workspace_root = manifest_dir
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root");
        let script =
            workspace_root.join("crates/sigo-service-client/tests/support/start-test-service.mjs");

        assert!(
            workspace_root.join("apps/server/dist/index.js").exists(),
            "apps/server/dist/index.js must be built before running Miniflare integration tests"
        );
        assert!(
            workspace_root.join("apps/relay/dist/index.js").exists(),
            "apps/relay/dist/index.js must be built before running Miniflare integration tests"
        );

        let mut child = Command::new("node")
            .arg("--conditions=@sigo/source")
            .arg(&script)
            .current_dir(workspace_root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("failed to spawn Miniflare worker helper");

        let stdin = child.stdin.take().expect("stdin piped");
        let stdout = child.stdout.take().expect("stdout piped");
        let mut lines = BufReader::new(stdout).lines();
        let line = timeout(Duration::from_secs(30), lines.next_line())
            .await
            .expect("timed out waiting for Miniflare startup")
            .expect("failed reading worker stdout")
            .expect("worker helper exited before printing JSON");
        let fixture: TestServiceFixture =
            serde_json::from_str(&line).expect("invalid worker startup JSON");

        Self {
            fixture,
            stdin: Some(stdin),
            child,
        }
    }

    async fn stop(mut self) {
        drop(self.stdin.take());
        let _ = timeout(Duration::from_secs(10), self.child.wait()).await;
    }
}

async fn seed_linked_environment_db(
    state_dir: &Path,
    environment_id: &EnvironmentId,
    service_origin: &str,
    account_id: &AccountId,
    account_name: &str,
    signer: &EnvironmentSigner,
) {
    let env_store = EnvironmentStore::new(state_dir);
    env_store.set_environment_id(environment_id).await.unwrap();
    env_store.save_relay_identity(signer).await.unwrap();
    env_store
        .save_account_link_at(
            service_origin,
            account_id,
            SystemClock.now().0,
            None,
            Some(account_name),
        )
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires built apps/server and apps/relay Worker bundles"]
async fn real_miniflare_relay_registration_noise_nk_mux_fast_reconnect_and_remote_unlink() {
    let worker = RunningWorker::start().await;
    let service_origin = ServiceOrigin::parse(&worker.fixture.service_origin).unwrap();
    let relay_origin = ServiceOrigin::parse(&worker.fixture.relay_origin).unwrap();
    let client = ServiceClient::new(service_origin.clone()).unwrap();

    let state_dir = temp_state_dir("sigo-relay-e2e");
    let env_id: EnvironmentId = Uuid::new_v4().to_string().parse().unwrap();
    let signer = EnvironmentSigner::generate().unwrap();
    seed_linked_environment_db(
        &state_dir,
        &env_id,
        service_origin.as_str(),
        &worker.fixture.account_id,
        &worker.fixture.account_name,
        &signer,
    )
    .await;
    let keys = load_or_rotate_channel_keys(&state_dir, &env_id, &signer)
        .await
        .unwrap();

    // 1. Link Environment to Account on real Miniflare Service.
    let reported = ReportedEnvironmentOrigin::Installed {
        host_key: "h".repeat(43),
    };
    let proof_msg = environment_link_message(
        service_origin.as_str(),
        &worker.fixture.account_id,
        &env_id,
        &reported,
    );
    let proof = signer.sign_b64u(proof_msg.as_bytes()).unwrap();
    let outcome = client
        .link_environment(
            &worker.fixture.pat,
            &EnvironmentLinkRequest {
                environment_id: env_id.clone(),
                public_key: signer.public_key_b64u().to_owned(),
                name: "Rust Relay Test Box".to_owned(),
                proof,
                origin: reported,
                channel_key_certificate: Some(keys.current.certificate.clone()),
                replaces: None,
            },
        )
        .await
        .unwrap();
    assert!(matches!(outcome, EnvironmentLinkOutcome::Linked { .. }));

    // 2. Start Rust Host daemon and wait for Relay registration (`RelayHealthState::Connected`).
    let DaemonRestartOutcome::Started(daemon) = start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
        app_version: "0.1.0".to_owned(),
        host: "cli".to_owned(),
        managed: true,
        core_config: CoreConfig {
            source: CoreSourceKind::Explicit,
            sockets: vec![state_dir.join("missing.sock")],
        },
        handoff_path: None,
        inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
        replica_credential_reader: None,
        remote_updater: None,
    })
    .await
    else {
        panic!("expected daemon to start")
    };

    let deadline = Instant::now() + Duration::from_secs(10);
    while daemon.relay_health() != RelayHealthState::Connected {
        assert!(
            Instant::now() < deadline,
            "timed out waiting for Relay Connected"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    // Confirm local Diagnostics RPC reports Connected.
    let local_rpc = LocalDaemonClient::connect(&state_dir, Duration::from_secs(2))
        .await
        .unwrap();
    let diag =
        sigo_protocol::environment::v1::EnvironmentServiceClient::new(local_rpc.rpc().clone())
            .diagnostics(
                &sigo_protocol::environment::v1::DiagnosticsRequest {},
                sigo_rpc::RpcCallOptions {
                    deadline_ms: 2_000,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
    assert_eq!(diag.relay, RelayHealthState::Connected as i32);
    local_rpc.close();

    // Confirm Service directory reports online: true.
    let listed = client.list_environments(&worker.fixture.pat).await.unwrap();
    let env_entry = listed
        .environments
        .iter()
        .find(|e| e.id == env_id)
        .expect("environment listed");
    assert!(env_entry.online, "environment should be online on Relay");
    let generation = env_entry.generation.clone().expect("generation present");

    // The daemon replaced the origin that the link was made with, using only its identity key.
    let expected_label = state_dir.file_name().unwrap().to_str().unwrap();
    let origin_deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let listed = client.list_environments(&worker.fixture.pat).await.unwrap();
        let origin = listed
            .environments
            .into_iter()
            .find(|e| e.id == env_id)
            .and_then(|e| e.origin);
        if let Some(EnvironmentOrigin::Development { label, .. }) = &origin {
            assert_eq!(label, expected_label);
            break;
        }
        assert!(
            Instant::now() < origin_deadline,
            "the daemon did not report its origin: {origin:?}"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    // 3. Open a real remote Noise NK + mux session through Miniflare Relay!
    let account_jwt = client
        .mint_account_token(&worker.fixture.pat)
        .await
        .unwrap();
    let web_origin = client
        .discover()
        .await
        .unwrap()
        .web
        .unwrap_or_else(|| "http://127.0.0.1:1".to_owned());

    // 3a. Verify certified channel-key refresh when initiator presents an unknown static key.
    {
        let mut stale_data = RelayDataChannel::connect_client(
            &relay_origin,
            &env_id,
            account_jwt.expose_secret(),
            &web_origin,
        )
        .await
        .unwrap();
        stale_data
            .wait_paired(Some(Duration::from_secs(5)))
            .await
            .unwrap();
        let stale_carrier = relay_data_channel_to_carrier(stale_data).unwrap();
        let wrong_static = EnvironmentSigner::generate().unwrap();
        let wrong_pub: [u8; 65] = wrong_static.public_key_bytes().try_into().unwrap();
        let device = AwsLcDeviceSigner::generate().unwrap();
        let mut cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: env_id.clone(),
                public_key: wrong_pub,
            },
            device,
        );
        cfg.request_certificate_refresh = true;
        let err = MuxSession::open_initiator(stale_carrier, cfg, SessionOptions::default())
            .await
            .err()
            .expect("stale key should trigger ChannelKeyRefresh");
        match err {
            MuxError::Transport(HandshakeError::ChannelKeyRefresh(cert_bytes)) => {
                let refreshed: serde_json::Value = serde_json::from_slice(&cert_bytes).unwrap();
                assert_eq!(
                    refreshed["publicKey"].as_str(),
                    Some(keys.current.certificate.public_key.as_str())
                );
            }
            other => panic!("expected ChannelKeyRefresh, got {other:?}"),
        }
    }

    // 3b. Valid Noise NK handshake over Relay -> `Ping`, `Hello`, and untrusted `Status` rejection.
    {
        let mut data_ch = RelayDataChannel::connect_client(
            &relay_origin,
            &env_id,
            account_jwt.expose_secret(),
            &web_origin,
        )
        .await
        .unwrap();
        data_ch
            .wait_paired(Some(Duration::from_secs(5)))
            .await
            .unwrap();
        let carrier = relay_data_channel_to_carrier(data_ch).unwrap();
        let device = AwsLcDeviceSigner::generate().unwrap();
        let mut cfg = InitiatorConfig::new(
            EnvironmentKey {
                environment_id: env_id.clone(),
                public_key: keys.current.static_key.public_key,
            },
            device,
        );
        cfg.request_certificate_refresh = true;
        let session = MuxSession::open_initiator(carrier, cfg, SessionOptions::default())
            .await
            .unwrap();
        assert_eq!(session.reply(), br#"{"status":"untrusted"}"#);

        // Protobuf Ping & Hello over Noise NK + Relay
        let rpc = RpcClient::new(session.clone());
        let _ping: PingResponse = rpc
            .unary(
                environment_service::methods::PING,
                &PingRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        let hello: HelloResponse = rpc
            .unary(
                environment_service::methods::HELLO,
                &HelloRequest {
                    protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
                    app_version: "0.1.0".to_owned(),
                    features: vec!["diagnostics".to_owned()],
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert_eq!(
            hello.protocol_version,
            sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS[0]
        );

        // Privileged RPC rejected for untrusted device
        let status_err = rpc
            .unary::<StatusRequest, StatusResponse>(
                environment_service::methods::STATUS,
                &StatusRequest {},
                RpcCallOptions::default(),
            )
            .await
            .unwrap_err();
        assert!(matches!(
            status_err,
            RpcError::Status { ref domain_code, .. } if domain_code == codes::OWNER_ONLY
        ));
        session.close("done");
    }

    // 4. Fast reconnect benchmark (15 rounds of forced Relay disconnect simulating network drop / sleep wake).
    //    Gate: p95 <= 1500 ms.
    let mut samples_ms: Vec<f64> = Vec::with_capacity(15);
    for _ in 0..15 {
        let before_count = daemon.relay_reconnect_count();
        let start = Instant::now();
        // Force Relay to drop our current Host daemon socket (simulating network change / sleep tear-down)
        // by superseding it with a brief probe host connection that immediately closes.
        let disruptor = sigo_service_client::relay::RelayHostConnection::connect(
            &relay_origin,
            &env_id,
            &signer,
            false,
        )
        .await
        .unwrap();
        let _ = disruptor.close().await;

        let wait_deadline = Instant::now() + Duration::from_secs(5);
        while daemon.relay_reconnect_count() <= before_count
            || daemon.relay_health() != RelayHealthState::Connected
        {
            assert!(
                Instant::now() < wait_deadline,
                "Relay reconnect timed out during benchmark"
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        samples_ms.push(start.elapsed().as_secs_f64() * 1000.0);
    }
    samples_ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let p50 = samples_ms[samples_ms.len() / 2];
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        clippy::cast_precision_loss,
        reason = "nearest-rank percentile over a few thousand latency samples"
    )]
    let p95_idx = ((samples_ms.len() as f64) * 0.95).ceil() as usize - 1;
    let p95 = samples_ms[p95_idx.min(samples_ms.len() - 1)];
    let max = *samples_ms.last().unwrap();
    eprintln!(
        "RELAY_RECONNECT_BENCHMARK samples={} p50_ms={:.2} p95_ms={:.2} max_ms={:.2}",
        samples_ms.len(),
        p50,
        p95,
        max
    );
    assert!(
        p95 <= 1500.0,
        "Relay fast reconnect p95 ({p95:.2} ms) exceeded 1500 ms gate!"
    );

    // 5. Remote unlink detection: unlink via Service API -> daemon detects unlinked and becomes Unconfigured.
    client
        .unlink_environment(&worker.fixture.pat, &env_id, &generation)
        .await
        .unwrap();
    let unlink_deadline = Instant::now() + Duration::from_secs(10);
    while daemon.relay_health() != RelayHealthState::Unconfigured {
        assert!(
            Instant::now() < unlink_deadline,
            "daemon did not transition to Unconfigured after remote unlink"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let snap = read_environment_snapshot(&state_dir)
        .await
        .unwrap()
        .unwrap();
    assert!(
        snap.ended.is_some(),
        "local account_link should be marked unlinked"
    );

    daemon.stop().await;
    worker.stop().await;
    let _ = fs::remove_dir_all(&state_dir);
}

/// A state directory whose origin is `development` with the label `label`.
struct Checkout(PathBuf);

impl Checkout {
    fn new(label: &str) -> Self {
        let dir = temp_state_dir("sigo-replace").join(label);
        ensure_private_socket_dir(&dir).unwrap();
        Self(dir)
    }

    async fn start(&self) -> Box<crate::daemon::RunningDaemon> {
        let outcome = start_daemon(DaemonOptions {
            state_dir: self.0.clone(),
            app_version: "0.1.0".to_owned(),
            host: "cli".to_owned(),
            managed: true,
            core_config: CoreConfig {
                source: CoreSourceKind::Explicit,
                sockets: vec![self.0.join("missing.sock")],
            },
            handoff_path: None,
            inbox_snooze_ms: sigo_inbox::DEFAULT_SNOOZE_MS,
            replica_credential_reader: None,
            remote_updater: None,
        })
        .await;
        let DaemonRestartOutcome::Started(daemon) = outcome else {
            panic!("expected daemon to start")
        };
        daemon
    }

    async fn link(
        &self,
        fixture: &TestServiceFixture,
        replaces: Option<&str>,
    ) -> sigo_protocol::environment::v1::AccountLinkLogin {
        let client = LocalDaemonClient::connect(&self.0, Duration::from_secs(2))
            .await
            .unwrap();
        let response = CoreManagementServiceClient::new(client.rpc().clone())
            .link_account(
                &LinkAccountRequest {
                    service: fixture.service_origin.clone(),
                    bearer: Some(fixture.pat.clone()),
                    replaces: replaces.map(str::to_owned),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        client.close();
        response.login.unwrap()
    }

    /// Asks the daemon over the local socket, as Desktop and the CLI do.
    async fn link_state(&self) -> String {
        let client = LocalDaemonClient::connect(&self.0, Duration::from_secs(2))
            .await
            .unwrap();
        let status =
            sigo_protocol::environment::v1::EnvironmentServiceClient::new(client.rpc().clone())
                .status(
                    &sigo_protocol::environment::v1::StatusRequest {},
                    sigo_rpc::RpcCallOptions {
                        deadline_ms: 2_000,
                        ..Default::default()
                    },
                )
                .await
                .unwrap();
        client.close();
        status.link_state
    }

    async fn wait_for_link_state(&self, expected: &str) {
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let state = self.link_state().await;
            if state == expected {
                return;
            }
            assert!(Instant::now() < deadline, "still {state}, not {expected}");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    async fn environment_id(&self) -> String {
        EnvironmentStore::new(&self.0)
            .read_environment_id()
            .await
            .unwrap()
            .unwrap()
            .into_inner()
    }
}

impl Drop for Checkout {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(self.0.parent().unwrap());
    }
}

async fn wait_for_connection(daemon: &crate::daemon::RunningDaemon) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while daemon.relay_health() != RelayHealthState::Connected {
        assert!(Instant::now() < deadline, "the daemon did not connect");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

async fn listed_ids(client: &ServiceClient, fixture: &TestServiceFixture) -> Vec<String> {
    let listed = client.list_environments(&fixture.pat).await.unwrap();
    listed
        .environments
        .into_iter()
        .map(|e| e.id.into_inner())
        .collect()
}

#[tokio::test]
#[ignore = "requires built apps/server and apps/relay Worker bundles"]
async fn real_miniflare_replaced_daemon_stops_and_stays_stopped_after_a_restart() {
    let worker = RunningWorker::start().await;
    let fixture = &worker.fixture;
    let client =
        ServiceClient::new(ServiceOrigin::parse(&fixture.service_origin).unwrap()).unwrap();
    let old = Checkout::new("studio");
    let next = Checkout::new("studio");
    let old_daemon = old.start().await;
    let next_daemon = next.start().await;

    assert_eq!(old.link(fixture, None).await.state, "linked");
    wait_for_connection(&old_daemon).await;

    // Both run: nothing changes until the user names the link to replace.
    let conflict = next.link(fixture, None).await;
    assert_eq!(conflict.state, "computer_active");
    let active = conflict.computer.unwrap();
    assert_eq!(active.id, old.environment_id().await);
    assert_eq!(next.link_state().await, "not_linked");
    assert_eq!(old_daemon.relay_health(), RelayHealthState::Connected);

    let replaced = next.link(fixture, Some(&active.generation)).await;
    assert_eq!(replaced.state, "linked");
    wait_for_connection(&next_daemon).await;
    assert_eq!(
        listed_ids(&client, fixture).await,
        [next.environment_id().await]
    );

    // The old daemon stops trying, and still answers on this computer.
    old.wait_for_link_state("superseded").await;
    let connections = old_daemon.relay_reconnect_count();
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(old_daemon.relay_reconnect_count(), connections);
    assert_eq!(old_daemon.relay_health(), RelayHealthState::Unconfigured);

    old_daemon.stop().await;
    let old_daemon = old.start().await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(old.link_state().await, "superseded");
    assert_eq!(old_daemon.relay_reconnect_count(), 0);
    assert_eq!(
        listed_ids(&client, fixture).await,
        [next.environment_id().await]
    );
    assert_eq!(next_daemon.relay_health(), RelayHealthState::Connected);

    // Signing in on it again asks first, and an old answer does not count.
    let again = old.link(fixture, Some(&active.generation)).await;
    assert_eq!(again.state, "computer_active");
    assert_eq!(again.computer.unwrap().id, next.environment_id().await);
    assert_eq!(old.link_state().await, "superseded");

    // With the other one stopped, the same sign-in takes the place without a question.
    next_daemon.stop().await;
    let deadline = Instant::now() + Duration::from_secs(10);
    while old.link(fixture, None).await.state != "linked" {
        assert!(
            Instant::now() < deadline,
            "the stopped computer kept the place"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    wait_for_connection(&old_daemon).await;
    assert_eq!(
        listed_ids(&client, fixture).await,
        [old.environment_id().await]
    );

    old_daemon.stop().await;
    worker.stop().await;
}

/// ADR-0100: without a readable platform ID, a random secret in the state directory stands in for it.
#[tokio::test]
#[ignore = "requires built apps/server and apps/relay Worker bundles"]
async fn real_miniflare_links_a_computer_without_a_readable_platform_id() {
    let worker = RunningWorker::start().await;
    let fixture = &worker.fixture;
    let client =
        ServiceClient::new(ServiceOrigin::parse(&fixture.service_origin).unwrap()).unwrap();
    let link = async |state_dir: &Path| {
        let (_shutdown, shutdown) = tokio::sync::watch::channel(false);
        let linker =
            AccountLinker::on_host(state_dir.to_path_buf(), RelayState::new(), shutdown, || {
                Ok(OriginHost {
                    platform_id: None,
                    name_override: Some("studio".to_owned()),
                    ..OriginHost::current()?
                })
            });
        let response = linker
            .link(&fixture.service_origin, Some(&fixture.pat), None)
            .await
            .unwrap();
        assert_eq!(response.login.unwrap().state, "linked");
        let listed = client.list_environments(&fixture.pat).await.unwrap();
        let id = EnvironmentStore::new(state_dir)
            .read_environment_id()
            .await
            .unwrap()
            .unwrap();
        listed
            .environments
            .into_iter()
            .find(|e| e.id == id)
            .and_then(|e| e.origin)
            .unwrap()
    };

    let kept = Checkout::new("studio");
    let first = link(&kept.0).await;
    let EnvironmentOrigin::Development { label, .. } = &first else {
        panic!("unexpected origin {first:?}")
    };
    assert_eq!(label, "studio");
    // The same state directory keeps its key, so linking again changes nothing.
    assert_eq!(link(&kept.0).await, first);
    assert_eq!(listed_ids(&client, fixture).await.len(), 1);
    // A reset also loses the secret. The new link is a second row, not a wrong replacement.
    let reset = Checkout::new("studio");
    link(&reset.0).await;
    assert_eq!(listed_ids(&client, fixture).await.len(), 2);

    worker.stop().await;
}
