//! Constructor-injected configuration and narrow Port traits for the Workspace replica domain.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use sigo_types::BoxFuture;
use sigo_types::id::{AccountId, ReceiptId};
use sigo_types::peer::PeerCredentials;
use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, SystemClock};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

const DEFAULT_IDLE_TIMEOUT_MS: u64 = 15_000;
const MIN_IDLE_TIMEOUT_MS: u64 = 50;
const MAX_IDLE_TIMEOUT_MS: u64 = 3_600_000;
const DEFAULT_REFRESH_INTERVAL_MS: u64 = 15_000;
const DEFAULT_SERVICE_DEADLINE_MS: u64 = 2_500;

/// Stored account credential returned by the credential port.
#[derive(Debug, Clone)]
pub struct StoredReplicaCredential {
    pub bearer: SecretString,
    pub account_id: AccountId,
    /// A process-scoped Personal access token has no Keychain receipt.
    pub receipt_id: Option<ReceiptId>,
}

/// Narrow port injected by the host shell to read stored account credentials lazily.
pub trait ReplicaCredentialPort: Send + Sync {
    fn read<'a>(&'a self, service: &'a str) -> BoxFuture<'a, Option<StoredReplicaCredential>>;
}

/// Active account link exposed by the host shell without this crate reading `environment.sqlite`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveAccountLink {
    pub service: String,
    pub account_id: AccountId,
}

/// Narrow port for the host's active account link.
pub trait ActiveAccountLinkPort: Send + Sync {
    fn active_account_link(&self) -> BoxFuture<'_, Option<ActiveAccountLink>>;
}

struct NoActiveAccountLink;

impl ActiveAccountLinkPort for NoActiveAccountLink {
    fn active_account_link(&self) -> BoxFuture<'_, Option<ActiveAccountLink>> {
        Box::pin(async { None })
    }
}

/// Narrow port that names the coding agent behind a local call (ADR-0063). Only the host can tell:
/// what a caller says about itself is never used.
pub trait CallerAgentPort: Send + Sync {
    /// The agent's name as people read it, such as `Codex`. `None` for a person, and whenever the
    /// host is not sure.
    fn agent_name(&self, caller: PeerCredentials) -> BoxFuture<'_, Option<String>>;
}

/// Construction-time configuration for the Workspace replica manager.
#[derive(Clone)]
pub struct Config {
    pub state_dir: PathBuf,
    pub tasks: TaskTracker,
    pub shutdown: CancellationToken,
    pub clock: Arc<dyn Clock>,
    pub credential_port: Option<Arc<dyn ReplicaCredentialPort>>,
    pub account_link_port: Arc<dyn ActiveAccountLinkPort>,
    pub idle_timeout: Duration,
    pub refresh_interval: Duration,
    pub service_deadline: Duration,
}

impl Config {
    pub fn new(state_dir: PathBuf, tasks: TaskTracker) -> Self {
        Self {
            state_dir,
            tasks,
            shutdown: CancellationToken::new(),
            clock: Arc::new(SystemClock),
            credential_port: None,
            account_link_port: Arc::new(NoActiveAccountLink),
            idle_timeout: resolve_idle_timeout(),
            refresh_interval: Duration::from_millis(DEFAULT_REFRESH_INTERVAL_MS),
            service_deadline: Duration::from_millis(DEFAULT_SERVICE_DEADLINE_MS),
        }
    }

    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }

    pub fn with_credential_port(mut self, port: Arc<dyn ReplicaCredentialPort>) -> Self {
        self.credential_port = Some(port);
        self
    }

    pub fn with_account_link_port(mut self, port: Arc<dyn ActiveAccountLinkPort>) -> Self {
        self.account_link_port = port;
        self
    }

    pub fn with_timeouts(
        mut self,
        idle_timeout: Duration,
        refresh_interval: Duration,
        service_deadline: Duration,
    ) -> Self {
        self.idle_timeout = idle_timeout;
        self.refresh_interval = refresh_interval;
        self.service_deadline = service_deadline;
        self
    }
}

pub(crate) fn resolve_idle_timeout() -> Duration {
    let ms = std::env::var("SIGO_WORKSPACE_REPLICA_IDLE_MS")
        .ok()
        .and_then(|raw| raw.trim().parse::<u64>().ok())
        .filter(|&v| (MIN_IDLE_TIMEOUT_MS..=MAX_IDLE_TIMEOUT_MS).contains(&v))
        .unwrap_or(DEFAULT_IDLE_TIMEOUT_MS);
    Duration::from_millis(ms)
}
