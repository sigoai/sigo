#![allow(
    dead_code,
    reason = "shared by several test targets; each target uses a different subset"
)]

#[cfg(unix)]
pub(crate) mod connector_bot;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use sigo_bots::TasksRpc;
use sigo_bots::{
    ActivityLease, ActivityPort, AttemptEffect, AttemptExecutor, AttemptTerminalsPort, BotsRpc,
    BotsServiceState, BotsStore, Config, EffectOutcome, ModelAccessPort, Patience, PendingEffect,
    SkillsPort,
};
use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::limits::MAX_SECURE_CHANNEL_FRAME;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_model_access::{ModelReadiness, ModelTargetError, ResolvedModelTarget};
use sigo_protocol::bots::v1::{BotsServiceClient, BotsServiceServer};
use sigo_protocol::tasks::v1::{TasksServiceClient, TasksServiceServer};
use sigo_rpc::{
    RpcAuthorizer, RpcCapability, RpcClient, RpcContext, RpcRouter, StatusCode, Trailer,
    WorkbenchCall,
};
use sigo_types::BoxFuture;
use sigo_types::id::{BotId, CredentialId};
use sigo_types::secret::SecretString;
use sigo_types::time::{FakeClock, SystemClock, UnixMs};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

struct LeaseGuard {
    active: Arc<AtomicUsize>,
}

impl Drop for LeaseGuard {
    fn drop(&mut self) {
        self.active.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Clone)]
pub(crate) struct FakeActivity {
    active: Arc<AtomicUsize>,
}

impl FakeActivity {
    pub(crate) fn new() -> Self {
        Self {
            active: Arc::new(AtomicUsize::new(0)),
        }
    }
}

impl FakeActivity {
    pub(crate) fn leases(&self) -> usize {
        self.active.load(Ordering::SeqCst)
    }
}

impl ActivityPort for FakeActivity {
    fn acquire_lease(&self) -> ActivityLease {
        self.active.fetch_add(1, Ordering::SeqCst);
        Box::new(LeaseGuard {
            active: Arc::clone(&self.active),
        })
    }
}

pub(crate) struct SavedSocket(pub Option<PathBuf>);

impl sigo_bots::SavedCoreSelectionPort for SavedSocket {
    fn saved_core_socket(
        &self,
    ) -> BoxFuture<'_, sigo_service_client::ServiceResult<Option<PathBuf>>> {
        Box::pin(async { Ok(self.0.clone()) })
    }
}

pub(crate) async fn open_state(
    state_dir: &Path,
    environment_id: &str,
    environment_name: Option<&str>,
    activity: &FakeActivity,
    clock: Option<Arc<FakeClock>>,
    saved: SavedSocket,
) -> Arc<BotsServiceState> {
    let config = config(
        state_dir,
        environment_id,
        environment_name,
        activity,
        clock,
        saved,
    )
    .await;
    Arc::new(Box::pin(BotsServiceState::open(config)).await.unwrap())
}

/// Like [`open_state`] for the test bench: with the core there, a Bot brain that the program
/// `executable` plays, and a stand-in for `sigo` that agents report with.
pub(crate) async fn open_state_with_brain(
    state_dir: &Path,
    activity: &FakeActivity,
    executable: PathBuf,
    saved: SavedSocket,
) -> Arc<BotsServiceState> {
    let mut config = config(
        state_dir,
        "env-bench",
        Some("Bench Mac"),
        activity,
        None,
        saved,
    )
    .await
    .with_sigo_program(executable.with_file_name("sigo"))
    .with_model_access(Arc::new(CliModelAccess { executable }))
    // `HOME` is a folder of the bench.
    .with_cli_session_folders(sigo_bots::CliSessionFolders::of_user());
    config.attempt_executor = None;
    Arc::new(Box::pin(BotsServiceState::open(config)).await.unwrap())
}

/// Like [`open_state_with_brain`] with limits of the test's own for the processes that wait for a turn.
pub(crate) async fn open_state_keeping(
    state_dir: &Path,
    activity: &FakeActivity,
    executable: PathBuf,
    keep: sigo_bots::KeepCliProcesses,
) -> Arc<BotsServiceState> {
    let config = config(
        state_dir,
        "env-bench",
        Some("Bench Mac"),
        activity,
        None,
        SavedSocket(None),
    )
    .await
    .with_sigo_program(executable.with_file_name("sigo"))
    .with_model_access(Arc::new(CliModelAccess { executable }))
    .with_cli_session_folders(sigo_bots::CliSessionFolders::of_user())
    .with_kept_cli_processes(keep);
    Arc::new(Box::pin(BotsServiceState::open(config)).await.unwrap())
}

/// Like [`open_state_with_brain`] with Skills of the test's own.
pub(crate) async fn open_state_with_skills(
    state_dir: &Path,
    activity: &FakeActivity,
    executable: PathBuf,
    skills: Arc<dyn SkillsPort>,
) -> Arc<BotsServiceState> {
    let config = config(
        state_dir,
        "env-bench",
        Some("Bench Mac"),
        activity,
        None,
        SavedSocket(None),
    )
    .await
    .with_sigo_program(executable.with_file_name("sigo"))
    .with_model_access(Arc::new(CliModelAccess { executable }))
    .with_skills(skills);
    Arc::new(Box::pin(BotsServiceState::open(config)).await.unwrap())
}

/// Like [`open_state_with_brain`] with a stand-in for what the Host daemon reads and types in the
/// terminals of agents.
pub(crate) async fn open_state_with_terminals(
    state_dir: &Path,
    executable: PathBuf,
    terminals: Arc<dyn AttemptTerminalsPort>,
    clock: Arc<FakeClock>,
    patience: Patience,
    saved: SavedSocket,
) -> Arc<BotsServiceState> {
    let activity = FakeActivity::new();
    let mut config = config(
        state_dir,
        "env-bench",
        Some("Bench Mac"),
        &activity,
        Some(clock),
        saved,
    )
    .await
    .with_sigo_program(executable.with_file_name("sigo"))
    .with_model_access(Arc::new(CliModelAccess { executable }))
    .with_attempt_terminals(terminals)
    .with_patience(patience);
    config.attempt_executor = None;
    Arc::new(Box::pin(BotsServiceState::open(config)).await.unwrap())
}

/// Starts and stops nothing. A test that is not on the test bench must not reach the user's core.
struct NoTerminals;

impl AttemptExecutor for NoTerminals {
    fn carry_out<'a>(&'a self, effect: &'a PendingEffect) -> BoxFuture<'a, EffectOutcome> {
        // Nothing was started, so nothing is left to stop.
        let stops = matches!(effect.effect, AttemptEffect::StopTerminal(_));
        let outcome = if stops {
            EffectOutcome::Done
        } else {
            EffectOutcome::NotYet
        };
        Box::pin(std::future::ready(outcome))
    }
}

/// Reads pictures in this process. What a program of its own adds is tested beside it, and with the
/// real `sigo` in `crates/sigo/tests/integration/bot_attachments.rs`.
pub(crate) struct PicturesHere;

impl sigo_bots::PicturePort for PicturesHere {
    fn read<'a>(
        &'a self,
        bytes: &'a [u8],
        _: sigo_bots::PictureFrom,
    ) -> BoxFuture<'a, std::io::Result<sigo_bots::PictureRead>> {
        Box::pin(std::future::ready(Ok(sigo_bots::prepare_picture(bytes))))
    }
}

async fn config(
    state_dir: &Path,
    environment_id: &str,
    environment_name: Option<&str>,
    activity: &FakeActivity,
    clock: Option<Arc<FakeClock>>,
    saved: SavedSocket,
) -> Config {
    let store = BotsStore::open_in_state_dir(state_dir).await.unwrap();
    Config::new(
        state_dir,
        environment_id.parse().unwrap(),
        environment_name.map(ToOwned::to_owned),
        store,
        Arc::new(activity.clone()),
        CancellationToken::new(),
        CancellationToken::new(),
        TaskTracker::new(),
        Arc::new(saved),
    )
    .with_attempt_executor(Arc::new(NoTerminals))
    .with_pictures(Arc::new(PicturesHere))
    .with_clock(match clock {
        Some(clock) => clock,
        None => Arc::new(SystemClock),
    })
}

#[derive(Clone)]
pub(crate) struct TestCaller {
    pub revocation: watch::Receiver<bool>,
}

pub(crate) struct Capability {
    context: RpcContext,
    revocation: watch::Receiver<bool>,
}

impl RpcCapability for Capability {
    fn revalidate(&self) -> Result<(), Trailer> {
        if *self.revocation.borrow() {
            return Err(Trailer::error(
                StatusCode::Unauthenticated,
                "session_required",
                "Access was revoked.",
            ));
        }
        Ok(())
    }
}

impl WorkbenchCall for Capability {
    fn rpc_context(&self) -> &RpcContext {
        &self.context
    }

    fn record_activity(&self) {}

    fn session_id(&self) -> sigo_types::id::WorkbenchSession {
        sigo_types::id::WorkbenchSession::Local
    }
}

pub(crate) struct TestAuthorizer;

impl RpcAuthorizer for TestAuthorizer {
    type Caller = TestCaller;
    type PublicCtx = Capability;
    type LocalOwnerCtx = Capability;
    type RelayDeviceCtx = Capability;
    type TrustedRelayCtx = Capability;
    type WorkbenchCtx = Capability;
    type RuntimeInternalCtx = Capability;

    fn caller_kind(&self, _caller: &Self::Caller) -> &'static str {
        "test"
    }

    fn revocation_signal(&self, caller: &Self::Caller) -> Option<watch::Receiver<bool>> {
        Some(caller.revocation.clone())
    }

    fn authorize_public(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::PublicCtx, Trailer> {
        Ok(Capability {
            context,
            revocation: caller.revocation.clone(),
        })
    }

    fn authorize_local_owner(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::LocalOwnerCtx, Trailer> {
        self.authorize_public(caller, context)
    }

    fn authorize_relay_device(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::RelayDeviceCtx, Trailer> {
        self.authorize_public(caller, context)
    }

    fn authorize_trusted_relay(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::TrustedRelayCtx, Trailer> {
        self.authorize_public(caller, context)
    }

    fn authorize_workbench(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::WorkbenchCtx, Trailer> {
        self.authorize_public(caller, context)
    }

    fn authorize_runtime_internal(
        &self,
        caller: &Self::Caller,
        context: RpcContext,
    ) -> Result<Self::RuntimeInternalCtx, Trailer> {
        self.authorize_public(caller, context)
    }

    fn authorize_remote_write(&self, _caller: &Self::Caller) -> Result<(), Trailer> {
        Ok(())
    }
}

pub(crate) fn clock() -> Arc<FakeClock> {
    Arc::new(FakeClock::new(UnixMs(1_760_000_000_000)))
}

/// Resolves every Bot to one fake executable. A file `<executable>.version` beside it says which
/// version was detected; without one it is the version that Sigo was probed with. A file
/// `<executable>.model` names another model than the one of the tests.
pub(crate) struct CliModelAccess {
    pub executable: PathBuf,
}

impl ModelAccessPort for CliModelAccess {
    fn auto_assign_ready_coding_plan<'a>(&'a self, _bot_id: &'a BotId) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn model_readiness<'a>(&'a self, _bot_id: &'a BotId) -> BoxFuture<'a, ModelReadiness> {
        // As after a sign-out: what a test takes away is not there.
        let state = if self.executable.exists() {
            "ready"
        } else {
            "needs_attention"
        };
        Box::pin(async move {
            ModelReadiness {
                state: state.to_owned(),
                ..Default::default()
            }
        })
    }

    fn resolve_model_target<'a>(
        &'a self,
        _bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<ResolvedModelTarget, ModelTargetError>> {
        let (adapter, cli_kind, model_id) = if self.executable.ends_with("claude") {
            ("claude-agent-sdk", "claude", "claude-sonnet-4-5")
        } else if self.executable.ends_with("agy") {
            ("antigravity-acp", "antigravity", "default")
        } else {
            ("codex-app-server", "codex", "gpt-5-codex")
        };
        let chosen = std::fs::read_to_string(self.executable.with_extension("model"));
        let model_id = chosen.unwrap_or_else(|_| model_id.to_owned());
        let detected = std::fs::read_to_string(self.executable.with_extension("version"));
        let cli_version = detected.map_or([2, 1, 358], |v| serde_json::from_str(&v).unwrap());
        Box::pin(async move {
            Ok(ResolvedModelTarget::SubscriptionCli {
                adapter: adapter.to_owned(),
                cli_kind: cli_kind.to_owned(),
                executable_path: self.executable.to_string_lossy().into_owned(),
                model_id: model_id.parse().unwrap(),
                effort: None,
                sees_images: sigo_bots::cli_sees_images(adapter, Some(cli_version)),
            })
        })
    }

    fn report_cli_quota_exhausted<'a>(
        &'a self,
        _cli_kind: &'a str,
        _model: Option<&'a sigo_types::id::ModelId>,
        _summary: &'a str,
        _resets_at: Option<UnixMs>,
        _affected_bot_ids: Vec<BotId>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn report_credential_runtime_failure<'a>(
        &'a self,
        _credential_id: &'a CredentialId,
        _status: &'a str,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn report_credential_limit<'a>(
        &'a self,
        _credential_id: &'a CredentialId,
        _summary: &'a str,
        _resets_at: Option<UnixMs>,
        _affected_bot_ids: Vec<BotId>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn report_cli_signed_out<'a>(&'a self, _cli_kind: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn refresh_host_runtimes(&self, _fresh: bool) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
}

/// A Codex in `folder` whose turns are runs of the program text `turn`; `codex_app_server.py` says what
/// it gets and writes.
pub(crate) fn install_codex(folder: &Path, turn: &str) -> PathBuf {
    let server = include_str!("../test_bench/codex_app_server.py");
    for (name, text) in [("turn", turn), ("codex", server)] {
        let program = folder.join(name);
        std::fs::write(&program, text).unwrap();
        let mode = std::os::unix::fs::PermissionsExt::from_mode(0o755);
        std::fs::set_permissions(program, mode).unwrap();
    }
    folder.join("codex")
}

/// Serves the Bots service of `state` to a client in the same process.
pub(crate) fn start_rpc(
    state: &Arc<BotsServiceState>,
) -> (
    BotsServiceClient,
    TasksServiceClient,
    MuxSession,
    watch::Sender<bool>,
    tokio::task::JoinHandle<()>,
) {
    let (revocation, revocation_rx) = watch::channel(false);
    let (client_carrier, server_carrier) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let client_session = MuxSession::open_local(
        client_carrier,
        SessionRole::Initiator,
        SessionOptions::default(),
    );
    let server_session = MuxSession::open_local(
        server_carrier,
        SessionRole::Responder,
        SessionOptions::default(),
    );
    let router = Arc::new(
        RpcRouter::new(TestAuthorizer)
            .with_service(BotsServiceServer::new(BotsRpc::new(Arc::clone(state))))
            .with_service(TasksServiceServer::new(TasksRpc::new(Arc::clone(state)))),
    );
    let dispatch = router.spawn_dispatch(
        server_session,
        Arc::new(TestCaller {
            revocation: revocation_rx,
        }),
    );
    let rpc = RpcClient::new(client_session.clone());
    let client = BotsServiceClient::new(rpc.clone());
    let tasks = TasksServiceClient::new(rpc);
    (client, tasks, client_session, revocation, dispatch)
}

/// A Bot brain behind an HTTP endpoint that speaks `protocol`.
pub(crate) struct HttpModelAccess {
    pub protocol: &'static str,
    pub base_url: String,
}

impl ModelAccessPort for HttpModelAccess {
    fn auto_assign_ready_coding_plan<'a>(&'a self, _bot_id: &'a BotId) -> BoxFuture<'a, ()> {
        Box::pin(async move {})
    }

    fn model_readiness<'a>(&'a self, _bot_id: &'a BotId) -> BoxFuture<'a, ModelReadiness> {
        Box::pin(async move {
            ModelReadiness {
                state: "ready".to_owned(),
                ..Default::default()
            }
        })
    }

    fn resolve_model_target<'a>(
        &'a self,
        _bot_id: &'a BotId,
    ) -> BoxFuture<'a, Result<ResolvedModelTarget, ModelTargetError>> {
        Box::pin(async move {
            Ok(ResolvedModelTarget::HttpApi {
                credential_id: "cred_1".parse().unwrap(),
                provider: "custom".to_owned(),
                protocol: self.protocol.to_owned(),
                base_url: self.base_url.clone(),
                api_key: SecretString::new("test-key".to_owned()),
                model_id: "test-model".parse().unwrap(),
                sees_images: false,
            })
        })
    }

    fn report_cli_quota_exhausted<'a>(
        &'a self,
        _cli_kind: &'a str,
        _model: Option<&'a sigo_types::id::ModelId>,
        _summary: &'a str,
        _resets_at: Option<UnixMs>,
        _affected_bot_ids: Vec<BotId>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {})
    }

    fn report_credential_runtime_failure<'a>(
        &'a self,
        _credential_id: &'a CredentialId,
        _status: &'a str,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {})
    }

    fn report_credential_limit<'a>(
        &'a self,
        _credential_id: &'a CredentialId,
        _summary: &'a str,
        _resets_at: Option<UnixMs>,
        _affected_bot_ids: Vec<BotId>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn report_cli_signed_out<'a>(&'a self, _cli_kind: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn refresh_host_runtimes(&self, _fresh: bool) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
}

/// What the line about now said, in order, while two tools of Sigo ran in a turn.
#[allow(dead_code, reason = "not every test binary drives a CLI")]
pub(crate) const TWO_STEPS: [&str; 4] = [
    "Updating its memory",
    "Thinking",
    "Looking at its Tasks",
    "Thinking",
];

/// What the line about now said in the turns until now, in order.
#[allow(dead_code, reason = "not every test binary drives a CLI")]
pub(crate) fn said_steps(
    events: &mut tokio::sync::broadcast::Receiver<sigo_bots::StreamEventEnvelope>,
) -> Vec<String> {
    let mut said = Vec::new();
    while let Ok(event) = events.try_recv() {
        let event: serde_json::Value = serde_json::from_str(&event.event_json).unwrap();
        let part = &event["part"];
        if event["kind"] != "part_completed" || part["kind"] != "status" {
            continue;
        }
        assert!(
            part["since"].is_i64() && part.get("toolName").is_none(),
            "{part}"
        );
        match part["status"].as_str().unwrap() {
            "tool" => said.push(part["step"].as_str().unwrap().to_owned()),
            "thinking" => said.push("Thinking".to_owned()),
            _ => {}
        }
    }
    said
}
