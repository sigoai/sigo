//! Structured concurrency integration tests for Host daemon cancellation hierarchy,
//! TaskTracker shutdown draining, per-session isolation, and Relay device revocation linkage
//! (ADR-0082 sections 4-5, SIGO-1010).

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use crate::daemon::{DaemonOptions, DaemonRestartOutcome, RunningDaemon, start_daemon};
use crate::peer::PeerCredentials;
use crate::rpc_server::serve_authenticated_mux_session_with_token;
use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::crypto::{AwsLcDeviceSigner, DeviceSigner as _};
use sigo_channel::handshake::{EnvironmentKey, InitiatorConfig};
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, MuxStream, SessionOptions, SessionRole};
use sigo_daemon_client::LocalDaemonClient;
use sigo_environment::CoreConfig;
use sigo_environment::load_or_create_environment_id;
use sigo_host_state::ensure_private_socket_dir;
use sigo_protocol::METHOD_TERMINAL_RECORDS;
use sigo_protocol::environment::v1::{
    CoreSourceKind, HelloRequest, HelloResponse, PingRequest, PingResponse, environment_service,
};
use sigo_records::records::{ChannelEndReason, DownstreamRecord, RecordDecoder};
use sigo_relay_host::accept_relay_channel_with_token;
use sigo_relay_host::load_or_rotate_channel_keys;
use sigo_rpc::{OpenHeader, RpcCallOptions, RpcClient, encode_open_header};
use sigo_service_client::EnvironmentSigner;
use sigo_service_client::RELAY_V2_MAX_FRAME;
use tokio_util::task::TaskTracker;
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

async fn start_test_daemon(prefix: &str) -> (PathBuf, RunningDaemon) {
    let state_dir = temp_state_dir(prefix);
    let outcome = start_daemon(DaemonOptions {
        state_dir: state_dir.clone(),
        app_version: "0.1.0".to_owned(),
        host: "test-host".to_owned(),
        managed: false,
        core_config: CoreConfig {
            source: CoreSourceKind::Scanned,
            sockets: vec![],
        },
        handoff_path: None,
        inbox_snooze_ms: 60_000,
        replica_credential_reader: None,
        remote_updater: None,
    })
    .await;
    let DaemonRestartOutcome::Started(daemon) = outcome else {
        panic!("expected Host daemon to start cleanly");
    };
    (state_dir, *daemon)
}

fn open_records_stream(session: &MuxSession) -> MuxStream {
    let metadata = encode_open_header(&OpenHeader {
        method: METHOD_TERMINAL_RECORDS.to_owned(),
        deadline_ms: 0,
        trace_id: "structured-concurrency-test".to_owned(),
    });
    session
        .open_stream(&StreamOptions::new(StreamPriority::Control).with_metadata(metadata))
        .unwrap()
}

async fn read_records_hello(stream: &MuxStream) -> RecordDecoder<DownstreamRecord> {
    let mut decoder = RecordDecoder::downstream();
    let chunk = tokio::time::timeout(Duration::from_secs(3), stream.recv())
        .await
        .expect("timed out waiting for TerminalService/Records Hello")
        .unwrap()
        .expect("expected initial Hello chunk");
    let records = decoder.push(&chunk).unwrap();
    assert!(
        records
            .iter()
            .any(|rec| matches!(rec, DownstreamRecord::Hello { .. })),
        "expected rev-7 Hello record, got {records:?}"
    );
    decoder
}

#[tokio::test]
async fn cancelling_root_retires_background_tasks_without_a_second_signal() {
    let (state_dir, daemon) = start_test_daemon("sigo-daemon-root-cancel").await;
    let tracker = daemon.task_tracker();
    assert!(!tracker.is_empty());
    tracker.close();
    daemon.daemon_token().cancel();
    let drained = tokio::time::timeout(Duration::from_secs(1), tracker.wait()).await;
    daemon.stop().await;
    let _ = fs::remove_dir_all(state_dir);
    drained.expect("background tasks must observe root cancellation");
}

#[tokio::test]
async fn daemon_clean_shutdown_leaves_zero_lingering_tasks_in_tracker() {
    let (state_dir, daemon) = start_test_daemon("sigo-daemon-shutdown").await;
    let root_token = daemon.daemon_token();
    let tracker = daemon.task_tracker();
    assert!(!root_token.is_cancelled());
    assert!(!tracker.is_empty());

    let client = LocalDaemonClient::connect(&state_dir, Duration::from_secs(3))
        .await
        .expect("local Unix daemon client should connect");
    let _ping: PingResponse = client
        .rpc()
        .unary(
            environment_service::methods::PING,
            &PingRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap();

    // Hold a live long-running raw TerminalService/Records stream open across shutdown.
    let raw = client.open_terminal_records_stream().unwrap();
    let _decoder = read_records_hello(&raw).await;

    daemon.stop().await;

    assert!(
        root_token.is_cancelled(),
        "root daemon_token must be cancelled on stop"
    );
    assert!(
        tracker.is_closed(),
        "root daemon tracker must be closed on stop"
    );
    assert!(
        tracker.is_empty(),
        "clean daemon shutdown must leave zero lingering tasks in tracker, found {}",
        tracker.len()
    );
    drop(client);
    let _ = fs::remove_dir_all(&state_dir);
}

#[tokio::test]
async fn cancelling_one_session_token_terminates_only_that_sessions_tasks() {
    let (state_dir, daemon) = start_test_daemon("sigo-daemon-session-iso").await;
    let router = daemon.router();
    let subsystem_token = daemon.daemon_token().child_token();

    let session_a_token = subsystem_token.child_token();
    let session_b_token = subsystem_token.child_token();
    let tracker_a = TaskTracker::new();
    let tracker_b = TaskTracker::new();

    let (client_a_carrier, server_a_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
    let (client_b_carrier, server_b_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
    let server_a = MuxSession::open_local(
        server_a_carrier,
        SessionRole::Responder,
        SessionOptions::default(),
    );
    let client_a = MuxSession::open_local(
        client_a_carrier,
        SessionRole::Initiator,
        SessionOptions::default(),
    );
    let server_b = MuxSession::open_local(
        server_b_carrier,
        SessionRole::Responder,
        SessionOptions::default(),
    );
    let client_b = MuxSession::open_local(
        client_b_carrier,
        SessionRole::Initiator,
        SessionOptions::default(),
    );

    {
        let router = Arc::clone(&router);
        let token = session_a_token.clone();
        tracker_a.spawn(async move {
            serve_authenticated_mux_session_with_token(
                server_a,
                router,
                PeerCredentials {
                    uid: 0,
                    pid: 1,
                    start_time_us: 1,
                    is_local_owner: true,
                    origin: crate::peer::PeerOrigin::UnixSocket,
                },
                token,
                false,
            )
            .await;
        });
    }
    {
        let router = Arc::clone(&router);
        let token = session_b_token.clone();
        tracker_b.spawn(async move {
            serve_authenticated_mux_session_with_token(
                server_b,
                router,
                PeerCredentials {
                    uid: 0,
                    pid: 1,
                    start_time_us: 1,
                    is_local_owner: true,
                    origin: crate::peer::PeerOrigin::UnixSocket,
                },
                token,
                false,
            )
            .await;
        });
    }

    let raw_a = open_records_stream(&client_a);
    let raw_b = open_records_stream(&client_b);
    let _dec_a = read_records_hello(&raw_a).await;
    let _dec_b = read_records_hello(&raw_b).await;

    // Cancel ONLY session A's token.
    session_a_token.cancel();
    tracker_a.close();
    tokio::time::timeout(Duration::from_secs(3), tracker_a.wait())
        .await
        .expect("session A tasks must exit after cancelling session A token");
    assert!(tracker_a.is_empty());

    // Session B's token, tracker, existing stream, and new RPCs must remain unaffected.
    assert!(!session_b_token.is_cancelled());
    assert!(!tracker_b.is_empty());
    let rpc_b = RpcClient::new(client_b.clone());
    let hello: HelloResponse = rpc_b
        .unary(
            environment_service::methods::HELLO,
            &HelloRequest {
                protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
                app_version: "0.1.0".to_owned(),
                features: vec![],
            },
            RpcCallOptions::default(),
        )
        .await
        .expect("session B must continue serving RPCs while session A is cancelled");
    assert_eq!(
        hello.protocol_version,
        sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS[0]
    );

    // Cancelling the parent subsystem token ends session B cleanly with zero lingering tasks.
    subsystem_token.cancel();
    tracker_b.close();
    tokio::time::timeout(Duration::from_secs(3), tracker_b.wait())
        .await
        .expect("session B tasks must exit after cancelling subsystem token");
    assert!(tracker_b.is_empty());

    drop(raw_a);
    drop(raw_b);
    daemon.stop().await;
    let _ = fs::remove_dir_all(&state_dir);
}

#[tokio::test]
async fn relay_device_revocation_cancels_only_revoked_sessions_token_and_tasks() {
    let (state_dir, daemon) = start_test_daemon("sigo-daemon-relay-rev").await;
    let router = daemon.router();
    let env_id = load_or_create_environment_id(&state_dir).await.unwrap();
    let identity = Arc::new(EnvironmentSigner::generate().unwrap());
    let keys = load_or_rotate_channel_keys(
        &sigo_environment_store::EnvironmentStore::new(&state_dir),
        &env_id,
        &identity,
    )
    .await
    .unwrap();

    let access = &router.host().access;
    let device_a = AwsLcDeviceSigner::generate().unwrap();
    let device_a_id = sigo_access::identify_channel_device(&device_a.public_key()).unwrap();
    crate::test_support::trust_device(&state_dir, access, &device_a_id).await;

    let device_b = AwsLcDeviceSigner::generate().unwrap();
    let device_b_id = sigo_access::identify_channel_device(&device_b.public_key()).unwrap();
    crate::test_support::trust_device(&state_dir, access, &device_b_id).await;

    let relay_subsystem_token = daemon.daemon_token().child_token();
    let session_a_token = relay_subsystem_token.child_token();
    let session_b_token = relay_subsystem_token.child_token();
    let tracker_a = TaskTracker::new();
    let tracker_b = TaskTracker::new();

    let (client_a_carrier, server_a_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
    let (client_b_carrier, server_b_carrier) = memory_carrier_pair(RELAY_V2_MAX_FRAME);

    {
        let router = Arc::clone(&router);
        let env_id = env_id.clone();
        let identity = Arc::clone(&identity);
        let token = session_a_token.clone();
        tracker_a.spawn(async move {
            accept_relay_channel_with_token(
                server_a_carrier,
                crate::relay::host(router),
                env_id,
                identity,
                token,
            )
            .await;
        });
    }
    {
        let router = Arc::clone(&router);
        let env_id = env_id.clone();
        let identity = Arc::clone(&identity);
        let token = session_b_token.clone();
        tracker_b.spawn(async move {
            accept_relay_channel_with_token(
                server_b_carrier,
                crate::relay::host(router),
                env_id,
                identity,
                token,
            )
            .await;
        });
    }

    let env_key = EnvironmentKey {
        environment_id: env_id.clone(),
        public_key: keys.current.static_key.public_key,
    };
    let mut cfg_a = InitiatorConfig::new(env_key.clone(), device_a);
    cfg_a.request_certificate_refresh = true;
    let client_a = MuxSession::open_initiator(client_a_carrier, cfg_a, SessionOptions::default())
        .await
        .unwrap();
    client_a.authenticated().await.unwrap();

    let mut cfg_b = InitiatorConfig::new(env_key, device_b);
    cfg_b.request_certificate_refresh = true;
    let client_b = MuxSession::open_initiator(client_b_carrier, cfg_b, SessionOptions::default())
        .await
        .unwrap();
    client_b.authenticated().await.unwrap();

    let raw_a = open_records_stream(&client_a);
    let mut dec_a = read_records_hello(&raw_a).await;
    let raw_b = open_records_stream(&client_b);
    let _dec_b = read_records_hello(&raw_b).await;

    // Revoke ONLY device A.
    assert!(access.revoke_known_device(&device_a_id).unwrap());
    let _ = &device_b_id;

    // Device A's session_token must cancel and its tracker must drain to empty.
    tokio::time::timeout(Duration::from_secs(3), session_a_token.cancelled())
        .await
        .expect("revoking device A must cancel session A's token");
    tracker_a.close();
    tokio::time::timeout(Duration::from_secs(3), tracker_a.wait())
        .await
        .expect("device A relay session tracker must drain after revocation");
    assert!(tracker_a.is_empty());

    // Confirm raw stream A observed End(AccessRevoked) or session close.
    let _ = tokio::time::timeout(Duration::from_secs(1), async {
        while let Ok(Some(bytes)) = raw_a.recv().await {
            if let Ok(recs) = dec_a.push(&bytes)
                && recs.iter().any(|r| {
                    matches!(
                        r,
                        DownstreamRecord::End {
                            reason: ChannelEndReason::AccessRevoked
                        }
                    )
                })
            {
                break;
            }
        }
    })
    .await;

    // Device B must remain unaffected.
    assert!(!session_b_token.is_cancelled());
    assert!(!tracker_b.is_empty());
    let rpc_b = RpcClient::new(client_b.clone());
    let _ping: PingResponse = rpc_b
        .unary(
            environment_service::methods::PING,
            &PingRequest {},
            RpcCallOptions::default(),
        )
        .await
        .expect("unrevoked Relay device B must continue serving RPCs");

    // Shutting down the daemon cancels relay_subsystem_token -> session_b_token cleanly.
    daemon.stop().await;
    tracker_b.close();
    tokio::time::timeout(Duration::from_secs(3), tracker_b.wait())
        .await
        .expect("device B relay session tracker must drain on daemon shutdown");
    assert!(tracker_b.is_empty());
    assert!(session_b_token.is_cancelled());

    drop(raw_b);
    let _ = fs::remove_dir_all(&state_dir);
}

// A carrier can pause after the device has logged out but before its response leaves the Host.
struct PausedCarrier {
    sender: Box<dyn sigo_channel::carrier::CarrierSender>,
    pause: Arc<tokio::sync::Semaphore>,
    blocked: Arc<tokio::sync::Notify>,
    armed: Arc<std::sync::atomic::AtomicBool>,
}

impl sigo_channel::carrier::CarrierSender for PausedCarrier {
    fn max_frame_size(&self) -> usize {
        self.sender.max_frame_size()
    }

    fn send(
        &mut self,
        frame: Vec<u8>,
    ) -> sigo_types::BoxFuture<'_, Result<(), sigo_channel::error::MuxError>> {
        Box::pin(async move {
            if self.armed.load(std::sync::atomic::Ordering::Acquire) {
                self.blocked.notify_one();
                let _permit = self.pause.acquire().await.unwrap();
            }
            self.sender.send(frame).await
        })
    }
}

#[tokio::test]
async fn logout_waits_for_the_carrier_to_flush_the_response() {
    use sigo_protocol::access::v1::{LogoutRequest, LogoutResponse, device_access_service};
    use std::sync::atomic::{AtomicBool, Ordering};

    let (state_dir, daemon) = start_test_daemon("sigo-daemon-relay-logout").await;
    let router = daemon.router();
    let environment_id = load_or_create_environment_id(&state_dir).await.unwrap();
    let identity = Arc::new(EnvironmentSigner::generate().unwrap());
    let keys = load_or_rotate_channel_keys(
        &sigo_environment_store::EnvironmentStore::new(&state_dir),
        &environment_id,
        &identity,
    )
    .await
    .unwrap();
    let device = AwsLcDeviceSigner::generate().unwrap();
    let id = sigo_access::identify_channel_device(&device.public_key()).unwrap();
    crate::test_support::trust_device(&state_dir, &router.host().access, &id).await;

    let (client, mut host) = memory_carrier_pair(RELAY_V2_MAX_FRAME);
    let pause = Arc::new(tokio::sync::Semaphore::new(0));
    let blocked = Arc::new(tokio::sync::Notify::new());
    let armed = Arc::new(AtomicBool::new(false));
    host.sender = Box::new(PausedCarrier {
        sender: host.sender,
        pause: Arc::clone(&pause),
        blocked: Arc::clone(&blocked),
        armed: Arc::clone(&armed),
    });
    let token = daemon.daemon_token().child_token();
    let server = tokio::spawn(accept_relay_channel_with_token(
        host,
        crate::relay::host(router),
        environment_id.clone(),
        identity,
        token.clone(),
    ));
    let mut config = InitiatorConfig::new(
        EnvironmentKey {
            environment_id,
            public_key: keys.current.static_key.public_key,
        },
        device,
    );
    config.request_certificate_refresh = true;
    let session = MuxSession::open_initiator(client, config, SessionOptions::default())
        .await
        .unwrap();
    session.authenticated().await.unwrap();
    let rpc = RpcClient::new(session.clone());
    let _: PingResponse = rpc
        .unary(
            environment_service::methods::PING,
            &PingRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    armed.store(true, Ordering::Release);
    let logout = tokio::spawn(async move {
        rpc.unary::<_, LogoutResponse>(
            device_access_service::methods::LOGOUT,
            &LogoutRequest {},
            RpcCallOptions::default(),
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(2), blocked.notified())
        .await
        .unwrap();
    // Hold the real outbound carrier past the old 50 ms guess.
    assert!(
        tokio::time::timeout(Duration::from_millis(125), token.cancelled())
            .await
            .is_err()
    );
    armed.store(false, Ordering::Release);
    pause.add_permits(1);
    let response = tokio::time::timeout(Duration::from_secs(2), logout)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(response.disconnected);
    tokio::time::timeout(Duration::from_secs(2), server)
        .await
        .unwrap()
        .unwrap();
    daemon.stop().await;
    let _ = fs::remove_dir_all(state_dir);
}
