//! What the tests of `ReadCommands` share: a stand-in for an agent's program, and the service around one terminal
//! (SIGO-1304). Every agent's tests use it.

#![allow(
    dead_code,
    unreachable_pub,
    reason = "each test binary uses the part it needs"
)]

use std::fs;
use std::os::unix::fs::PermissionsExt as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::limits::MAX_SECURE_CHANNEL_FRAME;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_conversations::ChatTerminal;
use sigo_conversations::{
    AccessPort, AdapterPaths, CallerContextPort, Chats, InboxPort, InputFailure, NativeCallerInput,
    TerminalFacts, TerminalPort,
};
use sigo_platform::process::is_process_alive;
use sigo_protocol::chat::v1::{
    ChatCommand, ChatServiceClient, ChatServiceReadCommandsRequest,
    ChatServiceReadCommandsResponse, ChatServiceServer, ChatServiceWatchRequest,
};
use sigo_protocol::terminals::v1::TerminalRef as WireTerminal;
use sigo_rpc::{
    RpcAuthorizer, RpcCallOptions, RpcCapability, RpcClient, RpcContext, RpcRouter, Trailer,
    WorkbenchCall,
};
use sigo_types::BoxFuture;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

/// A folder of its own that goes away with the test.
pub struct Folder(PathBuf);

impl Folder {
    pub fn new() -> Self {
        let path = std::env::temp_dir().join(format!("sigo-commands-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        Self(path.canonicalize().unwrap())
    }

    pub fn join(&self, path: &str) -> PathBuf {
        self.0.join(path)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// An agent's program that writes down how it was run, starts a child as real agents do, and prints `answer` once it
/// was asked in `questions` lines. It ends when its input does.
pub struct FakeAgent {
    folder: Folder,
    program: PathBuf,
}

impl FakeAgent {
    pub fn new(name: &str, questions: usize, answer: &str) -> Self {
        Self::with_end(name, questions, answer, "cat >/dev/null")
    }

    /// It ends without an answer.
    pub fn that_fails(name: &str) -> Self {
        Self::with_end(name, 1, "", "exit 1")
    }

    fn with_end(name: &str, questions: usize, answer: &str, end: &str) -> Self {
        let folder = Folder::new();
        let program = folder.join(name);
        fs::write(folder.join("answer"), answer).unwrap();
        let there = folder.0.display();
        let script = format!(
            r#"#!/bin/sh
printf '%s\n' "$@" > '{there}/args'
pwd -P > '{there}/cwd'
env > '{there}/env'
sleep 600 >/dev/null &
echo "$$ $!" >> '{there}/pids'
asked=0
while [ "$asked" -lt {questions} ] && IFS= read -r line; do
  printf '%s\n' "$line" >> '{there}/asked'
  asked=$((asked + 1))
done
cat '{there}/answer'
[ -s '{there}/answer' ] || exit 1
{end}
"#
        );
        fs::write(&program, script).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        Self { folder, program }
    }

    pub fn path(&self) -> &Path {
        &self.program
    }

    /// `args`, `cwd`, `env`, `asked`, or `pids`; empty when it never ran.
    pub fn noted(&self, what: &str) -> String {
        fs::read_to_string(self.folder.join(what)).unwrap_or_default()
    }

    /// What it prints from now on; without an answer it ends as one that fails.
    pub fn answers(&self, answer: &str) {
        fs::write(self.folder.join("answer"), answer).unwrap();
    }

    /// How often it was started.
    pub fn runs(&self) -> usize {
        self.noted("pids").lines().count()
    }

    /// It and all it started end within a few seconds.
    pub async fn leaves_nothing(&self) -> bool {
        let pids: Vec<u32> = self
            .noted("pids")
            .split_whitespace()
            .map(|pid| pid.parse().unwrap())
            .collect();
        let until = Instant::now() + Duration::from_secs(10);
        while pids.iter().any(|pid| is_process_alive(*pid)) {
            if Instant::now() > until {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        !pids.is_empty()
    }
}

/// One terminal, and nothing around it that a list needs.
#[derive(Default)]
struct OneTerminal {
    facts: Mutex<Option<TerminalFacts>>,
    text: Mutex<String>,
    told: Mutex<Vec<mpsc::Sender<()>>>,
    looks: AtomicUsize,
}

impl TerminalPort for OneTerminal {
    fn environment_id(&self) -> BoxFuture<'_, sigo_types::id::EnvironmentId> {
        Box::pin(std::future::ready("environment".parse().unwrap()))
    }

    fn facts<'a>(&'a self, _: &'a ChatTerminal) -> BoxFuture<'a, Option<TerminalFacts>> {
        self.looks.fetch_add(1, Ordering::Relaxed);
        let facts = self.facts.lock().unwrap().clone();
        Box::pin(async { facts })
    }

    fn paint<'a>(&'a self, _: &'a ChatTerminal) -> BoxFuture<'a, Option<String>> {
        Box::pin(async { Some(String::new()) })
    }

    fn text<'a>(&'a self, _: &'a ChatTerminal, _: u32) -> BoxFuture<'a, Option<String>> {
        let text = self.text.lock().unwrap().clone();
        Box::pin(async { Some(text) })
    }

    fn keys<'a>(
        &'a self,
        _: &'a ChatTerminal,
        _: Vec<String>,
    ) -> BoxFuture<'a, Result<(), InputFailure>> {
        unreachable!("a list never presses a key")
    }

    fn send<'a>(
        &'a self,
        _: &'a ChatTerminal,
        _: String,
        _: bool,
    ) -> BoxFuture<'a, Result<Option<bool>, InputFailure>> {
        unreachable!("a list never types")
    }

    fn stop<'a>(&'a self, _: &'a ChatTerminal) -> BoxFuture<'a, Result<bool, InputFailure>> {
        unreachable!("a list never stops the agent")
    }

    fn changes<'a>(&'a self, _: &'a ChatTerminal) -> BoxFuture<'a, mpsc::Receiver<()>> {
        let (tell, changes) = mpsc::channel(1);
        self.told.lock().unwrap().push(tell);
        Box::pin(async { changes })
    }

    fn save_image<'a>(
        &'a self,
        _: &'a ChatTerminal,
        _: &'a str,
        _: &'a [u8],
    ) -> BoxFuture<'a, Result<String, InputFailure>> {
        unreachable!("a list never saves an image")
    }
}

struct Nobody;

impl InboxPort for Nobody {
    fn answering<'a>(
        &'a self,
        _: &'a ChatTerminal,
        _: &'a sigo_types::id::WorkbenchSession,
    ) -> BoxFuture<'a, Box<dyn Send + 'a>> {
        Box::pin(async {
            let none: Box<dyn Send> = Box::new(());
            none
        })
    }

    fn typed<'a>(
        &'a self,
        _: &'a ChatTerminal,
        _: &'a sigo_types::id::WorkbenchSession,
    ) -> BoxFuture<'a, ()> {
        Box::pin(std::future::ready(()))
    }

    fn answered<'a>(
        &'a self,
        _: &'a ChatTerminal,
        _: u64,
        _: u64,
        _: &'a sigo_types::id::WorkbenchSession,
    ) -> BoxFuture<'a, ()> {
        Box::pin(std::future::ready(()))
    }
}

impl AccessPort for Nobody {
    /// A device that may only watch can still read the list.
    fn may_type<'a>(&'a self, _: &'a sigo_types::id::WorkbenchSession) -> BoxFuture<'a, bool> {
        Box::pin(std::future::ready(false))
    }

    fn device_name<'a>(&'a self, _: &'a sigo_types::id::WorkbenchSession) -> BoxFuture<'a, String> {
        Box::pin(std::future::ready(String::new()))
    }
}

impl CallerContextPort for Nobody {
    fn native_caller_input(
        &self,
        _: sigo_types::peer::PeerCredentials,
    ) -> BoxFuture<'_, NativeCallerInput> {
        Box::pin(async { NativeCallerInput::default() })
    }
}

pub struct Device(RpcContext);

impl RpcCapability for Device {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

impl WorkbenchCall for Device {
    fn rpc_context(&self) -> &RpcContext {
        &self.0
    }

    fn record_activity(&self) {}

    fn session_id(&self) -> sigo_types::id::WorkbenchSession {
        sigo_types::id::WorkbenchSession::Local
    }
}

struct Everybody;

impl RpcAuthorizer for Everybody {
    type Caller = ();
    type PublicCtx = Device;
    type LocalOwnerCtx = Device;
    type RelayDeviceCtx = Device;
    type TrustedRelayCtx = Device;
    type WorkbenchCtx = Device;
    type RuntimeInternalCtx = Device;

    fn caller_kind(&self, (): &()) -> &'static str {
        "test"
    }

    fn authorize_public(&self, (): &(), context: RpcContext) -> Result<Device, Trailer> {
        Ok(Device(context))
    }

    fn authorize_local_owner(&self, (): &(), context: RpcContext) -> Result<Device, Trailer> {
        Ok(Device(context))
    }

    fn authorize_relay_device(&self, (): &(), context: RpcContext) -> Result<Device, Trailer> {
        Ok(Device(context))
    }

    fn authorize_trusted_relay(&self, (): &(), context: RpcContext) -> Result<Device, Trailer> {
        Ok(Device(context))
    }

    fn authorize_workbench(&self, (): &(), context: RpcContext) -> Result<Device, Trailer> {
        Ok(Device(context))
    }

    fn authorize_runtime_internal(&self, (): &(), context: RpcContext) -> Result<Device, Trailer> {
        Ok(Device(context))
    }

    fn authorize_remote_write(&self, (): &()) -> Result<(), Trailer> {
        Ok(())
    }
}

/// The Host daemon's Chat service around one terminal, with the homes of the agents in `home`.
pub struct Service {
    pub client: ChatServiceClient,
    terminal: Arc<OneTerminal>,
    pub home: Folder,
}

impl Service {
    pub fn new(terminal: Option<TerminalFacts>) -> Self {
        let home = Folder::new();
        let paths = AdapterPaths {
            claude_home: home.join("claude"),
            codex_home: home.join(".codex"),
            agy_home: home.join(".gemini/antigravity-cli"),
            opencode_data: home.join("opencode"),
            opencode_config: home.join("opencode-config"),
            reports: home.join("reports"),
        };
        let terminal = Arc::new(OneTerminal {
            facts: Mutex::new(terminal),
            ..OneTerminal::default()
        });
        let chats = Chats::new(
            Arc::<OneTerminal>::clone(&terminal),
            Arc::new(Nobody),
            Arc::new(Nobody),
            Arc::new(Nobody),
            paths,
            TaskTracker::new(),
            CancellationToken::new(),
        );
        let (near, far) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
        let open = |carrier, role| MuxSession::open_local(carrier, role, SessionOptions::default());
        let router =
            Arc::new(RpcRouter::new(Everybody).with_service(ChatServiceServer::new(chats)));
        router.spawn_dispatch(open(far, SessionRole::Responder), Arc::new(()));
        let client = ChatServiceClient::new(RpcClient::new(open(near, SessionRole::Initiator)));
        Self {
            client,
            terminal,
            home,
        }
    }

    pub async fn caller_context(&self) -> (sigo_conversations::CallerContext, Option<u64>) {
        let paths = AdapterPaths::new(self.home.join("claude"), self.home.join("reports"));
        let input = NativeCallerInput {
            account_id: Some("account".parse().unwrap()),
            service_origin: Some("https://service.example".to_owned()),
            ..Default::default()
        };
        sigo_conversations::caller_context(self.terminal.as_ref(), &paths, input).await
    }

    /// What stands in the terminal from now on.
    pub fn shows(&self, text: &str) {
        text.clone_into(&mut self.terminal.text.lock().unwrap());
    }

    /// What core says about the terminal from now on.
    pub fn becomes(&self, terminal: TerminalFacts) {
        *self.terminal.facts.lock().unwrap() = Some(terminal);
        for tell in &*self.terminal.told.lock().unwrap() {
            let _ = tell.try_send(());
        }
    }

    /// How often core was asked about the terminal.
    pub fn looks(&self) -> usize {
        self.terminal.looks.load(Ordering::Relaxed)
    }

    /// Opens a Chat view with this many rows, and returns once it shows something. It is closed when it is dropped.
    pub async fn open_chat(&self, rows: u32) -> impl Sized {
        let request = ChatServiceWatchRequest {
            terminal: Some(the_terminal()),
            rows,
        };
        let mut updates = self
            .client
            .watch(&request, RpcCallOptions::default())
            .await
            .unwrap();
        updates.recv().await.unwrap();
        updates
    }

    /// `ChatService.ReadCommands`, as a device calls it.
    pub async fn read_commands(&self) -> ChatServiceReadCommandsResponse {
        let request = ChatServiceReadCommandsRequest {
            terminal: Some(the_terminal()),
        };
        self.client
            .read_commands(&request, RpcCallOptions::default())
            .await
            .unwrap()
    }
}

pub fn the_terminal() -> WireTerminal {
    WireTerminal {
        environment_id: "environment".to_owned(),
        core_id: "core".to_owned(),
        terminal_id: "t1".to_owned(),
    }
}

/// A terminal in `cwd` that runs `program` as the agent `app`.
pub fn terminal(app: &str, program: &Path, cwd: PathBuf) -> TerminalFacts {
    TerminalFacts {
        live: true,
        app: Some(app.to_owned()),
        argv: vec![program.to_str().unwrap().to_owned()],
        cwd,
        ..TerminalFacts::default()
    }
}

pub fn find<'a>(response: &'a ChatServiceReadCommandsResponse, name: &str) -> &'a ChatCommand {
    response
        .commands
        .iter()
        .find(|command| command.name == name)
        .unwrap_or_else(|| panic!("{name} is not listed"))
}

/// A list recorded from the real agent (`recorded_command_lists.rs`), on one line as the agent prints it.
pub fn recorded(relative: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/conversations")
        .join(relative);
    let value: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    format!("{value}\n")
}
