use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

use sigo_access::{
    AccessManager, AccessPolicy, DeviceId, EnvironmentLink, EnvironmentPort, OfflineAccess,
    TicketRedemptionOutcome,
};
use sigo_conversations::{AdapterPaths, CallerContext, CallerConversation, ChatTerminal};
use sigo_files::{
    ActiveAgentTerminal, AgentActivityPort, CoreSessionRef, FilesManager, TerminalRootPort,
};
use sigo_inbox::{AgentContext, CallerClassifierPort, CallerPane, OperationApprovals};
use sigo_terminal_streams::{CoreHostPort, PowerSignal, TerminalStreams};
use sigo_types::{BoxFuture, id::EnvironmentId, peer::PeerCredentials};
use tokio::sync::watch;
use tokio_util::task::TaskTracker;

use super::{ExplainerHost, NativeCallers};

struct EmptyComputer;

impl EnvironmentPort for EmptyComputer {
    fn environment_id(&self) -> BoxFuture<'_, EnvironmentId> {
        Box::pin(async { "env-test".parse().unwrap() })
    }

    fn environment_name(&self) -> BoxFuture<'_, String> {
        Box::pin(async { "This computer".to_owned() })
    }

    fn active_link(&self) -> BoxFuture<'_, Option<EnvironmentLink>> {
        Box::pin(async { None })
    }

    fn environment_public_key_b64u(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async { None })
    }
}

impl CoreHostPort for EmptyComputer {
    fn resolved_sockets(&self) -> Vec<PathBuf> {
        Vec::new()
    }
    fn is_suspended(&self) -> bool {
        false
    }
    fn subscribe_power(&self) -> watch::Receiver<PowerSignal> {
        watch::channel(PowerSignal {
            suspended: false,
            revision: 0,
        })
        .1
    }
    fn log_connected(&self, _: &[PathBuf]) {}
    fn log_unreachable(&self, _: &[PathBuf], _: &'static str, _: &str, _: Option<u32>) {}
    fn notify_core_lost(&self, _: &str, _: &str) {}
}

impl TerminalRootPort for EmptyComputer {
    fn list_core_sessions(&self) -> BoxFuture<'_, Vec<CoreSessionRef>> {
        Box::pin(async { Vec::new() })
    }
}

impl AgentActivityPort for EmptyComputer {
    fn working_agents(&self) -> BoxFuture<'_, Vec<ActiveAgentTerminal>> {
        Box::pin(async { Vec::new() })
    }
}

impl CallerClassifierPort for EmptyComputer {
    fn classify(&self, _: PeerCredentials) -> BoxFuture<'_, AgentContext> {
        Box::pin(async { AgentContext::Ordinary })
    }
}

impl NativeCallers for EmptyComputer {
    fn classify<'a>(
        &'a self,
        _: &'a PeerCredentials,
        _: &'a EnvironmentId,
    ) -> BoxFuture<'a, AgentContext> {
        Box::pin(async { AgentContext::Ordinary })
    }
    fn caller_context<'a>(
        &'a self,
        _: &'a PeerCredentials,
    ) -> BoxFuture<'a, (CallerContext, Option<u64>)> {
        Box::pin(async { (CallerContext::default(), None) })
    }
    fn caller_conversation<'a>(
        &'a self,
        _: &'a CallerPane,
        _: &'a ChatTerminal,
    ) -> BoxFuture<'a, Option<CallerConversation>> {
        Box::pin(async { None })
    }
}

pub(crate) fn host(dir: &Path, allow_remote_writes: bool) -> ExplainerHost {
    let env: EnvironmentId = "env-test".parse().unwrap();
    let tasks = TaskTracker::new();
    ExplainerHost {
        environment: sigo_environment_store::EnvironmentStore::new(dir),
        access: AccessManager::new(sigo_access::Config::new(dir), Arc::new(EmptyComputer)),
        streams: TerminalStreams::new(
            sigo_terminal_streams::Config::new(dir),
            Arc::new(EmptyComputer),
        ),
        operation_approvals: OperationApprovals::new(
            sigo_inbox::Config::new(env.clone(), dir, tasks.clone()),
            Arc::new(EmptyComputer),
            "This computer".to_owned(),
            sigo_inbox::ApprovalScope::Watched(watch::channel(String::new()).1),
            CancellationToken::new(),
        ),
        files: FilesManager::new(
            sigo_files::Config::new(env, tasks),
            Arc::new(EmptyComputer),
            Arc::new(EmptyComputer),
        ),
        allow_remote_writes,
        paths: AdapterPaths::new(dir.join("claude"), dir.join("codex-chat")),
        callers: Arc::new(EmptyComputer),
    }
}

pub(crate) async fn trust_device(dir: &Path, access: &AccessManager, device_id: &DeviceId) {
    OfflineAccess::new(sigo_access::Config::new(dir))
        .set_policy(AccessPolicy::Trust)
        .unwrap();
    let ticket = access.issue_add_device_code().await.unwrap().code;
    assert_eq!(
        access.redeem_channel_ticket(device_id, &ticket, None).await,
        TicketRedemptionOutcome::Trusted
    );
}
