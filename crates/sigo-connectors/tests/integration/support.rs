//! The public RPC surface of the crate over a private `bots.sqlite`.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::Value;
use sigo_connectors::{
    AccessStanding, AccountService, AccountServicePort, ActivityLease, ActivityPort,
    AddedServerPlan, CatalogEntry, Config, ConnectorToolInput, ConnectorToolResult,
    ConnectorsError, ConnectorsRpc, ConnectorsServiceState, ConversationKind, MissingAccess,
    PlanPort, ToolSearch, WantedAccess, WorkbenchCall,
};
use sigo_protocol::connectors::v2::add_mcp_server_request::SignIn;
use sigo_protocol::connectors::v2::add_mcp_server_response::Outcome;
use sigo_protocol::connectors::v2::{
    AddMcpServerRequest, AddMcpServerResponse, ApproveMcpDriftRequest,
    ConnectConnectorTokenRequest, ConnectConnectorTokenResponse, ConnectionGrant, ConnectionView,
    ConnectorsService, DisconnectConnectorRequest, DisconnectConnectorResponse,
    ExecuteConnectorToolRequest, ExecuteConnectorToolResponse, ListConnectorsRequest,
    ListConnectorsResponse, McpNoSignIn, SetConnectionGrantRequest,
};
use sigo_rpc::{RpcAuthorizer, RpcCapability, RpcContext, Trailer};
use sigo_store::{SqliteStore, StoreConfig, ensure_private_dir};
use sigo_types::BoxFuture;
use sigo_types::id::EnvironmentId;
use sigo_types::time::{FakeClock, UnixMs};
use tokio_util::task::TaskTracker;
use uuid::Uuid;

pub(crate) const ENVIRONMENT: &str = "env-connectors";
pub(crate) const BOT: &str = "bot_alpha";

pub(crate) struct TestCaller;

impl RpcCapability for TestCaller {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

impl WorkbenchCall for TestCaller {}

pub(crate) struct TestAuthorizer;

impl RpcAuthorizer for TestAuthorizer {
    type Caller = ();
    type PublicCtx = TestCaller;
    type LocalOwnerCtx = TestCaller;
    type RelayDeviceCtx = TestCaller;
    type TrustedRelayCtx = TestCaller;
    type WorkbenchCtx = TestCaller;
    type RuntimeInternalCtx = TestCaller;

    fn caller_kind(&self, _caller: &Self::Caller) -> &'static str {
        "test"
    }

    fn authorize_public(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::PublicCtx, Trailer> {
        Ok(TestCaller)
    }

    fn authorize_local_owner(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::LocalOwnerCtx, Trailer> {
        Ok(TestCaller)
    }

    fn authorize_relay_device(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::RelayDeviceCtx, Trailer> {
        Ok(TestCaller)
    }

    fn authorize_trusted_relay(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::TrustedRelayCtx, Trailer> {
        Ok(TestCaller)
    }

    fn authorize_workbench(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::WorkbenchCtx, Trailer> {
        Ok(TestCaller)
    }

    fn authorize_runtime_internal(
        &self,
        _caller: &Self::Caller,
        _context: RpcContext,
    ) -> Result<Self::RuntimeInternalCtx, Trailer> {
        Ok(TestCaller)
    }

    fn authorize_remote_write(&self, _caller: &Self::Caller) -> Result<(), Trailer> {
        Ok(())
    }
}

struct LeaseHandle {
    active: Arc<AtomicUsize>,
}

impl Drop for LeaseHandle {
    fn drop(&mut self) {
        self.active.fetch_sub(1, Ordering::SeqCst);
    }
}

struct FakeActivity {
    active: Arc<AtomicUsize>,
    max: Arc<AtomicUsize>,
}

impl ActivityPort for FakeActivity {
    fn acquire_lease(&self) -> ActivityLease {
        let now = self.active.fetch_add(1, Ordering::SeqCst) + 1;
        self.max.fetch_max(now, Ordering::SeqCst);
        ActivityLease::new(LeaseHandle {
            active: Arc::clone(&self.active),
        })
    }
}

/// The account service that this computer is linked to.
struct FakeAccountService {
    official: bool,
}

impl AccountServicePort for FakeAccountService {
    fn current(&self) -> BoxFuture<'_, AccountService> {
        Box::pin(async {
            AccountService {
                origin: "https://api.sigo.example".to_owned(),
                official: self.official,
            }
        })
    }
}

struct FakePlan(Option<AddedServerPlan>);

impl PlanPort for FakePlan {
    fn added_servers(&self) -> BoxFuture<'_, Option<AddedServerPlan>> {
        Box::pin(async { self.0.clone() })
    }
}

/// A state directory that is deleted when the test ends.
pub(crate) struct StateDir(PathBuf);

impl StateDir {
    pub(crate) fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-connectors-{}", Uuid::new_v4()));
        ensure_private_dir(&dir).unwrap();
        Self(dir)
    }

    pub(crate) fn path(&self) -> &Path {
        &self.0
    }

    pub(crate) fn database(&self) -> PathBuf {
        self.0.join("bots.sqlite")
    }
}

impl Drop for StateDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(crate) struct Fixture {
    pub(crate) rpc: ConnectorsRpc,
    pub(crate) clock: Arc<FakeClock>,
    pub(crate) max_leases: Arc<AtomicUsize>,
    pub(crate) state: Arc<ConnectorsServiceState>,
    // Declared last: the connections close before their files are deleted.
    pub(crate) dir: StateDir,
}

impl Fixture {
    /// A computer that is linked to Sigo's own account service.
    pub(crate) async fn new(catalog: Vec<CatalogEntry>) -> Self {
        Self::open(StateDir::new(), catalog).await.unwrap()
    }

    pub(crate) async fn self_hosted(catalog: Vec<CatalogEntry>) -> Self {
        Self::linked_to(false, StateDir::new(), catalog)
            .await
            .unwrap()
    }

    pub(crate) async fn open(
        dir: StateDir,
        catalog: Vec<CatalogEntry>,
    ) -> Result<Self, ConnectorsError> {
        Self::linked_to(true, dir, catalog).await
    }

    async fn linked_to(
        official: bool,
        dir: StateDir,
        catalog: Vec<CatalogEntry>,
    ) -> Result<Self, ConnectorsError> {
        Self::on_plan(None, official, dir, catalog).await
    }

    /// A computer whose owner may add `servers` by address.
    pub(crate) async fn with_places(servers: u32, catalog: Vec<CatalogEntry>) -> Self {
        let plan = AddedServerPlan {
            name: "Pro".to_owned(),
            servers,
        };
        Self::on_plan(Some(plan), true, StateDir::new(), catalog)
            .await
            .unwrap()
    }

    async fn on_plan(
        plan: Option<AddedServerPlan>,
        official: bool,
        dir: StateDir,
        catalog: Vec<CatalogEntry>,
    ) -> Result<Self, ConnectorsError> {
        let sqlite = SqliteStore::open_async(dir.database(), None, StoreConfig::default()).await?;
        let clock = Arc::new(FakeClock::new(UnixMs(1_700_000_000_000)));
        let config = Config::new(
            EnvironmentId::try_from(ENVIRONMENT.to_owned()).unwrap(),
            dir.path().to_path_buf(),
            TaskTracker::new(),
            Arc::new(FakeAccountService { official }),
        )
        .with_clock(Arc::<FakeClock>::clone(&clock))
        .with_plan(Arc::new(FakePlan(plan)))
        .with_catalog(catalog);
        let max_leases = Arc::new(AtomicUsize::new(0));
        let activity = FakeActivity {
            active: Arc::new(AtomicUsize::new(0)),
            max: Arc::clone(&max_leases),
        };
        let state =
            Arc::new(ConnectorsServiceState::open(config, sqlite, Arc::new(activity)).await?);
        Ok(Self {
            rpc: ConnectorsRpc::new(Arc::clone(&state)),
            clock,
            max_leases,
            state,
            dir,
        })
    }

    pub(crate) async fn list(&self) -> ListConnectorsResponse {
        ConnectorsService::<TestAuthorizer>::list_connectors(
            &self.rpc,
            TestCaller,
            ListConnectorsRequest { bot_id: None },
        )
        .await
        .unwrap()
    }

    /// `(bot, level)` of every grant on a connection.
    pub(crate) async fn grants(&self, connection_id: &str) -> Vec<(String, String)> {
        let mut grants: Vec<(String, String)> = self
            .list()
            .await
            .grants
            .into_iter()
            .filter(|grant: &ConnectionGrant| grant.connection_id == connection_id)
            .map(|grant| (grant.bot_id, grant.level))
            .collect();
        grants.sort();
        grants
    }

    pub(crate) async fn connect_token(
        &self,
        request: ConnectConnectorTokenRequest,
    ) -> Result<ConnectConnectorTokenResponse, Trailer> {
        ConnectorsService::<TestAuthorizer>::connect_connector_token(&self.rpc, TestCaller, request)
            .await
    }

    /// What the model reads about the connections of a Bot.
    pub(crate) async fn describe(&self, bot_id: &str) -> String {
        let bot_id = bot_id.parse().unwrap();
        self.state.describe_connections(&bot_id).await.unwrap()
    }

    /// What the model reads when a Bot searches for tools.
    pub(crate) async fn search(&self, bot_id: &str, query: &str) -> String {
        self.search_in(bot_id, query, None).await.unwrap()
    }

    pub(crate) async fn search_in(
        &self,
        bot_id: &str,
        query: &str,
        connection_id: Option<&str>,
    ) -> Result<String, ConnectorsError> {
        self.state
            .search_tools(ToolSearch {
                conversation: ConversationKind::Owner,
                bot_id: bot_id.parse().unwrap(),
                query: query.to_owned(),
                connection_id: connection_id.map(|id| id.parse().unwrap()),
            })
            .await
    }

    /// The tools that a search finds, the best first.
    pub(crate) async fn find(&self, bot_id: &str, query: &str) -> Vec<Value> {
        fenced_lines(&self.search(bot_id, query).await)
    }

    /// Their names.
    pub(crate) async fn find_names(&self, bot_id: &str, query: &str) -> Vec<String> {
        let found = self.find(bot_id, query).await;
        let name = |tool: &Value| tool["toolName"].as_str().unwrap().to_owned();
        found.iter().map(name).collect()
    }

    pub(crate) async fn missing(
        &self,
        bot_id: &str,
        wanted: WantedAccess,
    ) -> Option<MissingAccess> {
        let bot_id = bot_id.parse().unwrap();
        self.state.missing_access(&bot_id, &wanted).await.unwrap()
    }

    /// Whether the owner did for [`BOT`] what was missing.
    pub(crate) async fn standing(&self, missing: &MissingAccess) -> AccessStanding {
        self.standing_for(BOT, missing).await
    }

    pub(crate) async fn standing_for(
        &self,
        bot_id: &str,
        missing: &MissingAccess,
    ) -> AccessStanding {
        let bot_id = bot_id.parse().unwrap();
        self.state.access_standing(&bot_id, missing).await.unwrap()
    }

    /// Counts the changes that the Runtime is told of from now on.
    pub(crate) fn count_changes(&self) -> Arc<AtomicUsize> {
        let changes = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&changes);
        self.state.set_on_change(Arc::new(move || {
            counted.fetch_add(1, Ordering::SeqCst);
        }));
        changes
    }

    pub(crate) fn database(&self) -> PathBuf {
        self.dir.database()
    }

    /// The files as a Runtime that is killed now would leave them, for [`Self::open`].
    pub(crate) fn left_by_a_crash(&self) -> StateDir {
        let copy = StateDir::new();
        for file in fs::read_dir(self.dir.path()).unwrap() {
            let file = file.unwrap();
            // The shared memory of the write-ahead log does not outlive its process.
            if file.file_type().unwrap().is_file()
                && !file.file_name().to_string_lossy().ends_with("-shm")
            {
                fs::copy(file.path(), copy.path().join(file.file_name())).unwrap();
            }
        }
        copy
    }

    /// The status of the only connection.
    pub(crate) async fn status(&self) -> String {
        let [connection] = &self.list().await.connections[..] else {
            panic!("one connection");
        };
        connection.status.clone()
    }

    pub(crate) async fn set_level(&self, bot_id: &str, connection_id: &str, level: &str) {
        ConnectorsService::<TestAuthorizer>::set_connection_grant(
            &self.rpc,
            TestCaller,
            SetConnectionGrantRequest {
                bot_id: bot_id.to_owned(),
                connection_id: connection_id.to_owned(),
                level: level.to_owned(),
            },
        )
        .await
        .unwrap();
    }

    pub(crate) async fn disconnect(
        &self,
        connection_id: &str,
    ) -> Result<DisconnectConnectorResponse, Trailer> {
        ConnectorsService::<TestAuthorizer>::disconnect_connector(
            &self.rpc,
            TestCaller,
            DisconnectConnectorRequest {
                connection_id: connection_id.to_owned(),
            },
        )
        .await
    }

    /// Asks for the server at `server_url` to be added for [`BOT`].
    pub(crate) async fn ask_to_add(
        &self,
        server_url: &str,
        sign_in: SignIn,
    ) -> Result<AddMcpServerResponse, Trailer> {
        self.ask_to_add_for(BOT, server_url, sign_in).await
    }

    async fn ask_to_add_for(
        &self,
        bot: &str,
        server_url: &str,
        sign_in: SignIn,
    ) -> Result<AddMcpServerResponse, Trailer> {
        ConnectorsService::<TestAuthorizer>::add_mcp_server(
            &self.rpc,
            TestCaller,
            AddMcpServerRequest {
                server_url: server_url.to_owned(),
                sign_in: Some(sign_in),
                bot_id: Some(bot.to_owned()),
            },
        )
        .await
    }

    /// The owner reviews the tools of an added server and allows them.
    pub(crate) async fn allow_tools(&self, connection: &ConnectionView) {
        ConnectorsService::<TestAuthorizer>::approve_mcp_drift(
            &self.rpc,
            TestCaller,
            ApproveMcpDriftRequest {
                connection_id: connection.id.clone(),
                expected_manifest_hash: connection
                    .mcp_manifest
                    .as_ref()
                    .and_then(|manifest| manifest.live_manifest_hash.clone())
                    .unwrap(),
                approved_by: None,
            },
        )
        .await
        .unwrap();
    }

    /// Adds the server at `server_url` for `bot` and reviews its tools.
    pub(crate) async fn add_server(&self, server_url: &str, bot: &str) -> String {
        let answer = self
            .ask_to_add_for(bot, server_url, SignIn::None(McpNoSignIn {}))
            .await
            .unwrap();
        let connection = added(answer);
        self.allow_tools(&connection).await;
        connection.id
    }

    /// Runs a tool for [`BOT`] in a turn that holds no outside text.
    pub(crate) async fn execute(
        &self,
        connection_id: &str,
        tool: &str,
        args: Value,
    ) -> ExecuteConnectorToolResponse {
        self.execute_request(ExecuteConnectorToolRequest {
            bot_id: BOT.to_owned(),
            connection_id: connection_id.to_owned(),
            tool_name: tool.to_owned(),
            args_json: args.to_string(),
            tainted: Some(false),
            guardrail_approved: Some(false),
        })
        .await
    }

    /// Runs a tool for [`BOT`] in a tainted turn, after the owner approved a card with this rule.
    pub(crate) async fn execute_approved(
        &self,
        connection_id: &str,
        tool: &str,
        rule: &str,
    ) -> ConnectorToolResult {
        let input = ConnectorToolInput {
            bot_id: BOT.parse().unwrap(),
            connection_id: connection_id.parse().unwrap(),
            tool_name: tool.to_owned(),
            args_json: "{}".to_owned(),
            tainted: true,
            guardrail_approved: true,
            approved_rule: Some(rule.to_owned()),
        };
        self.state
            .execute_tool(ConversationKind::Owner, input)
            .await
            .unwrap()
    }

    pub(crate) async fn execute_request(
        &self,
        request: ExecuteConnectorToolRequest,
    ) -> ExecuteConnectorToolResponse {
        ConnectorsService::<TestAuthorizer>::execute_connector_tool(&self.rpc, TestCaller, request)
            .await
            .unwrap()
    }
}

/// The connection of a server that asked for no page.
pub(crate) fn added(answer: AddMcpServerResponse) -> ConnectionView {
    match answer.outcome {
        Some(Outcome::Added(added)) => added.connection.unwrap(),
        other => panic!("not added: {other:?}"),
    }
}

/// A pasted token for `connector_id`, sent from [`BOT`].
pub(crate) fn paste_token(connector_id: &str, token: &str) -> ConnectConnectorTokenRequest {
    ConnectConnectorTokenRequest {
        connector_id: connector_id.to_owned(),
        token: token.to_owned(),
        bot_id: Some(BOT.to_owned()),
        grant_level: None,
        reconnect_connection_id: None,
    }
}

/// The JSON lines inside the fence of a text for the model.
pub(crate) fn fenced_lines(text: &str) -> Vec<Value> {
    text.lines()
        .skip_while(|line| !line.starts_with("<untrusted_content nonce="))
        .skip(1)
        .take_while(|line| !line.starts_with("</untrusted_content nonce="))
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}
