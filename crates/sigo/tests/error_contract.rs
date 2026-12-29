//! Black-box contract for CLI error output and exit codes (ADR-0063).
//!
//! The compiled CLI talks to a fake Host daemon and a fake Service that fail on purpose. Each
//! fixture line is one command: name, exit code, stdout, stderr. The fixtures were recorded from
//! the CLI before it mapped errors through `DomainError` (SIGO-989). Set
//! `SIGO_RECORD_ERROR_CONTRACT=1` only when an output change is intended.

#![cfg(unix)]

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::fs;
use std::io::Write as _;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

use prost::Message;
use serde_json::{Value, json};
use sigo_channel::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol as proto;
use sigo_protocol::environment::v1 as env_v1;
use sigo_protocol::terminals::v1 as terms_v1;
use sigo_rpc::{
    RpcAuthorizer, RpcCall, RpcCapability, RpcContext, RpcHandlerFuture, RpcRouter,
    ServiceDispatcher, StatusCode, Trailer, generated,
};
use sigo_service_client::generate_personal_access_token;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, UnixListener};
use uuid::Uuid;

const ACCOUNT: &str = "acct-1";
const REMOTE: &str = "remote-1";
const WORKSPACE: &str = "ws-1";
const DEVICE: &str = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
const EXPLAINER: &str = "11111111-1111-4111-8111-111111111111";
const DOCUMENT: &str = "22222222-2222-4222-8222-222222222222";

const FAKED_METHODS: &[&str] = &[
    env_v1::environment_service::methods::HELLO,
    env_v1::environment_service::methods::STATUS,
    env_v1::environment_service::methods::DIAGNOSTICS,
    proto::terminals::v1::workbench_service::methods::GET_CATALOG,
    proto::terminals::v1::workbench_service::methods::READ_SCREEN,
    proto::terminals::v1::terminal_service::methods::SEND_INPUT,
    proto::terminals::v1::terminal_service::methods::EXEC_PROGRAM,
    proto::terminals::v1::agent_service::methods::LIST_AGENTS,
    proto::terminals::v1::agent_service::methods::WAIT_AGENT,
    proto::terminals::v1::agent_service::methods::REPLY_AGENT,
    proto::terminals::v1::agent_service::methods::STOP_AGENT,
    proto::access::v1::owner_access_service::methods::LIST_OWNER_DEVICES,
    proto::access::v1::owner_access_service::methods::SET_OWNER_POLICY,
    proto::access::v1::owner_access_service::methods::REVOKE_OWNER_DEVICE,
    env_v1::environment_service::methods::MUTATE_ENVIRONMENT,
    env_v1::peer_environment_service::methods::CONNECT_PEER_ENVIRONMENT,
    env_v1::peer_environment_service::methods::LIST_REMOTE_DEVICES,
    env_v1::peer_environment_service::methods::CALL_REMOTE_WORKBENCH,
    proto::workspaces::v1::workspace_replica_service::methods::CATALOG,
    proto::workspaces::v1::workspace_replica_service::methods::MUTATE,
    proto::conversations::v1::native_explainer_service::methods::EXECUTE,
    proto::explainers::v1::explainer_publication_service::methods::SUBMIT_PUBLICATION,
];

struct FakeCap;

impl RpcCapability for FakeCap {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

struct FakeAuth;

impl RpcAuthorizer for FakeAuth {
    type Caller = ();
    type PublicCtx = FakeCap;
    type LocalOwnerCtx = FakeCap;
    type RelayDeviceCtx = FakeCap;
    type TrustedRelayCtx = FakeCap;
    type WorkbenchCtx = FakeCap;
    type RuntimeInternalCtx = FakeCap;

    fn caller_kind(&self, (): &()) -> &'static str {
        "fake"
    }
    fn authorize_public(&self, (): &(), _: RpcContext) -> Result<FakeCap, Trailer> {
        Ok(FakeCap)
    }
    fn authorize_local_owner(&self, (): &(), _: RpcContext) -> Result<FakeCap, Trailer> {
        Ok(FakeCap)
    }
    fn authorize_relay_device(&self, (): &(), _: RpcContext) -> Result<FakeCap, Trailer> {
        Ok(FakeCap)
    }
    fn authorize_trusted_relay(&self, (): &(), _: RpcContext) -> Result<FakeCap, Trailer> {
        Ok(FakeCap)
    }
    fn authorize_workbench(&self, (): &(), _: RpcContext) -> Result<FakeCap, Trailer> {
        Ok(FakeCap)
    }
    fn authorize_runtime_internal(&self, (): &(), _: RpcContext) -> Result<FakeCap, Trailer> {
        Ok(FakeCap)
    }
    fn authorize_remote_write(&self, (): &()) -> Result<(), Trailer> {
        Ok(())
    }
}

struct FakeService {
    service_name: &'static str,
    replies: HashMap<&'static str, Reply>,
}

impl ServiceDispatcher<FakeAuth> for FakeService {
    fn service_name(&self) -> &'static str {
        self.service_name
    }

    fn dispatch(
        &self,
        method: &str,
        _authorizer: &FakeAuth,
        _caller: &(),
        call: RpcCall,
    ) -> Result<Option<RpcHandlerFuture>, Trailer> {
        let Some(reply) = self.replies.get(method).cloned() else {
            return Ok(None);
        };
        let RpcCall {
            requests,
            responses,
            ..
        } = call;
        Ok(Some(Box::pin(async move {
            let _ = generated::read_request(&requests).await?;
            match reply {
                Reply::Message(bytes) => generated::send_response(&responses, &bytes).await,
                Reply::Fail(trailer) => Err(trailer),
            }
        })))
    }
}

#[derive(Clone)]
enum Reply {
    Message(Vec<u8>),
    Fail(Trailer),
}

#[derive(Clone, Default)]
struct Daemon {
    replies: HashMap<&'static str, Reply>,
    fallback: Option<Trailer>,
}

impl Daemon {
    /// Every method fails with `trailer` unless `.ok` or `.fail` overrides it.
    fn failing(trailer: Trailer) -> Self {
        Self {
            replies: HashMap::new(),
            fallback: Some(trailer),
        }
    }

    fn ok(mut self, method: &'static str, message: &impl Message) -> Self {
        self.replies
            .insert(method, Reply::Message(message.encode_to_vec()));
        self
    }

    fn serve(self, state_dir: &Path) {
        let path = sigo_host_state::resolve_socket_endpoint(state_dir)
            .unwrap()
            .path;
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let listener = UnixListener::bind(&path).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        let mut by_service: HashMap<&'static str, HashMap<&'static str, Reply>> = HashMap::new();
        for &full_path in FAKED_METHODS {
            let reply = match (self.replies.get(full_path), &self.fallback) {
                (Some(reply), _) => reply.clone(),
                (None, Some(trailer)) => Reply::Fail(trailer.clone()),
                (None, None) => continue,
            };
            let (service, method) = full_path.rsplit_once('/').unwrap();
            by_service.entry(service).or_default().insert(method, reply);
        }
        let mut router = RpcRouter::new(FakeAuth);
        for (service_name, replies) in by_service {
            router = router.with_service(FakeService {
                service_name,
                replies,
            });
        }
        let router = Arc::new(router);
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let session = MuxSession::open_local_unix(
                    stream,
                    SessionRole::Responder,
                    SessionOptions::default(),
                )
                .unwrap();
                let router = Arc::clone(&router);
                tokio::spawn(async move {
                    let _ = router.spawn_dispatch(session, Arc::new(())).await;
                });
            }
        });
    }
}

type Routes = BTreeMap<String, (u16, Value)>;

async fn serve_http(routes: Routes) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let well_known = json!({
        "service": "sigo", "version": 2, "providers": ["github"],
        "jwks": format!("{origin}/.well-known/jwks.json"),
        "web": "https://web.example.test", "relay": "https://relay.example.test",
    });
    let routes = Arc::new(routes);
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let routes = Arc::clone(&routes);
            let well_known = well_known.clone();
            tokio::spawn(async move {
                let mut raw = Vec::new();
                let mut chunk = [0_u8; 8192];
                let (head, body_at) = loop {
                    match stream.read(&mut chunk).await {
                        Ok(read) if read > 0 => raw.extend_from_slice(&chunk[..read]),
                        _ => return,
                    }
                    if let Some(at) = raw.windows(4).position(|part| part == b"\r\n\r\n") {
                        break (String::from_utf8_lossy(&raw[..at]).into_owned(), at + 4);
                    }
                };
                let length = head
                    .lines()
                    .filter_map(|line| line.split_once(':'))
                    .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
                    .and_then(|(_, value)| value.trim().parse::<usize>().ok())
                    .unwrap_or(0);
                while raw.len() < body_at + length {
                    match stream.read(&mut chunk).await {
                        Ok(read) if read > 0 => raw.extend_from_slice(&chunk[..read]),
                        _ => return,
                    }
                }
                let mut request = head.split_whitespace();
                let key = format!(
                    "{} {}",
                    request.next().unwrap_or_default(),
                    request
                        .next()
                        .unwrap_or_default()
                        .split('?')
                        .next()
                        .unwrap_or_default()
                );
                let (status, body) = if key == "GET /.well-known/sigo" {
                    (200, well_known)
                } else {
                    routes
                        .get(&key)
                        .cloned()
                        .unwrap_or((404, json!({ "error": "not_found" })))
                };
                let body = body.to_string();
                let reply = format!(
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(reply.as_bytes()).await;
            });
        }
    });
    origin
}

fn working_routes() -> Routes {
    let environment = |id: &str, name: &str| {
        json!({
            "id": id, "name": name, "publicKey": "key", "linkedAt": 1_700_000_000_000_i64,
            "online": true, "latencyMs": 5, "lastSeenAt": null, "generation": "gen-1",
        })
    };
    BTreeMap::from([
        (
            "GET /api/auth/get-session".to_owned(),
            (
                200,
                json!({
                    "user": { "id": ACCOUNT, "email": "pay@example.test", "name": "Pay" },
                    "session": { "id": "sess-1", "expiresAt": "2099-01-01T00:00:00.000Z" },
                }),
            ),
        ),
        (
            "GET /v1/account/environments".to_owned(),
            (
                200,
                json!({ "quota": 5, "environments": [environment(REMOTE, "Studio")] }),
            ),
        ),
        (
            "GET /v1/workspaces".to_owned(),
            (
                200,
                json!([{
                    "id": WORKSPACE, "name": "Payments", "key": "PAY", "color": "tile-1",
                    "version": 1, "role": "owner", "memberCount": 1, "membersCanInvite": true,
                    "canInvite": true, "createdAt": 1_700_000_000_000_i64,
                    "updatedAt": 1_700_000_000_000_i64,
                }]),
            ),
        ),
        (
            format!("GET /v1/workspaces/{WORKSPACE}/recovery"),
            (
                200,
                json!({ "version": 1, "phase": "open", "recoveryGeneration": 1 }),
            ),
        ),
        (
            workspace_rpc("query"),
            (
                200,
                json!({ "json": { "recoveryGeneration": 1, "result": [{
                    "id": DOCUMENT, "shortId": "222222222222", "parentId": null, "sortKey": "aV",
                    "projectId": null, "title": "Guide", "icon": null, "createdBy": null,
                    "lastEditedBy": null, "lastEditedAt": 1, "deletedAt": null, "deletedBy": null,
                    "deletedByName": null, "deleteRootId": null, "createdAt": 1, "updatedAt": 1,
                }] } }),
            ),
        ),
        (
            workspace_rpc("pull"),
            (
                200,
                json!({ "json": {
                    "recoveryGeneration": 1, "mode": "snapshot", "seq": 1,
                    "workspaceKey": "PAY", "role": "owner",
                    "collections": [],
                } }),
            ),
        ),
        (
            format!("GET {}", document_path()),
            (200, json!({ "base": "base-1", "markdown": "old" })),
        ),
    ])
}

fn workspace_rpc(operation: &str) -> String {
    format!("POST /v1/workspaces/{WORKSPACE}/sync/rpc/{operation}")
}

fn document_path() -> String {
    format!("/v1/workspaces/{WORKSPACE}/rooms/document-body%3A{DOCUMENT}/document")
}

struct Fixture {
    root: PathBuf,
    state: PathBuf,
    origin: String,
    token: Option<String>,
    /// Keeps the instance lock, so the CLI believes a Host daemon runs.
    holder: Option<sigo_store::AcquireOutcome>,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        // Release the instance lock before its directory goes away.
        drop(self.holder.take());
        let _ = fs::remove_dir_all(&self.root);
    }
}

impl Fixture {
    fn new() -> Self {
        let root = PathBuf::from("/tmp").join(format!("sigo-ec-{}", Uuid::new_v4().simple()));
        let state = root.join("state");
        fs::create_dir_all(&state).unwrap();
        fs::set_permissions(&state, fs::Permissions::from_mode(0o700)).unwrap();
        Self {
            root,
            state,
            origin: "http://127.0.0.1:9".to_owned(),
            token: None,
            holder: None,
        }
    }

    fn held(mut self) -> Self {
        self.holder = Some(sigo_store::InstanceLock::acquire(&self.state, "desktop").unwrap());
        self
    }

    fn daemon(self, daemon: Daemon) -> Self {
        daemon.serve(&self.state);
        self
    }

    async fn service(mut self, routes: Routes) -> Self {
        self.origin = serve_http(routes).await;
        self.token = Some(
            generate_personal_access_token()
                .unwrap()
                .expose_secret()
                .to_owned(),
        );
        self
    }

    async fn linked(self) -> Self {
        sigo_cli::local_state::load_or_create_environment_id(&self.state)
            .await
            .unwrap();
        sigo_cli::local_state::save_local_account_link(
            &self.state,
            &self.origin,
            &ACCOUNT.parse().unwrap(),
            Some("Pay"),
        )
        .await
        .unwrap();
        self
    }

    /// Runs the CLI and renders one fixture line.
    fn run(&self, name: &str, args: &[&str], stdin: &str) -> String {
        self.run_with_env(name, args, stdin, &[])
    }

    fn run_with_env(&self, name: &str, args: &[&str], stdin: &str, env: &[(&str, &str)]) -> String {
        let mut command = Command::new(env!("CARGO_BIN_EXE_sigo"));
        command
            .args(args)
            .current_dir(&self.root)
            .env_clear()
            .envs(env.iter().copied())
            .env(
                "PATH",
                concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../../tooling/tests/fixtures/opener:/usr/bin:/bin"
                ),
            )
            .env("HOME", &self.root)
            .env("SIGO_STATE_DIR", &self.state)
            .env("SIGO_SERVICE_ORIGIN", &self.origin)
            .env("SIGO_COMPUTER_NAME", "Test Computer")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(token) = &self.token {
            command.env("SIGO_TOKEN", token);
        }
        let mut child = command.spawn().unwrap();
        // The CLI may exit without reading stdin.
        let _ = child.stdin.take().unwrap().write_all(stdin.as_bytes());
        let out = child.wait_with_output().unwrap();
        let clean = |bytes: &[u8]| {
            let text = String::from_utf8(bytes.to_vec()).unwrap();
            mask_random_uuids(
                &text
                    .replace(&self.origin, "<service>")
                    .replace(self.root.to_str().unwrap(), "<root>"),
            )
            .trim_end()
            .replace('\n', "\\n")
        };
        format!(
            "{name} | {} | {} | {}\n",
            out.status.code().unwrap(),
            clean(&out.stdout),
            clean(&out.stderr)
        )
    }
}

fn mask_random_uuids(text: &str) -> String {
    let mut out = text.to_owned();
    let mut from = 0;
    while from + 36 <= out.len() {
        if out.is_char_boundary(from)
            && out.is_char_boundary(from + 36)
            && let candidate = &out[from..from + 36]
            && Uuid::parse_str(candidate).is_ok()
            && candidate != EXPLAINER
            && candidate != DOCUMENT
        {
            out.replace_range(from..from + 36, "<uuid>");
        }
        from += 1;
    }
    out
}

fn assert_contract(file: &str, actual: &str) {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/error-contract")
        .join(file);
    if std::env::var_os("SIGO_RECORD_ERROR_CONTRACT").is_some() {
        fs::write(&path, actual).unwrap();
        return;
    }
    let expected = fs::read_to_string(&path).unwrap();
    let mut diff = String::new();
    for (want, got) in expected.lines().zip(actual.lines()) {
        if want != got {
            let _ = writeln!(diff, "- {want}\n+ {got}");
        }
    }
    assert!(diff.is_empty(), "{file} changed:\n{diff}");
    assert_eq!(expected.lines().count(), actual.lines().count(), "{file}");
}

fn local_catalog() -> terms_v1::GetCatalogResponse {
    terms_v1::GetCatalogResponse {
        catalog: Some(terms_v1::EnvironmentCatalog {
            environment_id: "env-local".to_owned(),
            name: "Local".to_owned(),
            targets: vec![terms_v1::CatalogTarget {
                id: "core-1".to_owned(),
                // The default core has no name.
                name: String::new(),
                socket_path: "/tmp/core.sock".to_owned(),
                status: "ready".to_owned(),
                spaces: vec![terms_v1::CatalogSpace {
                    id: "space-1".to_owned(),
                    name: "Work".to_owned(),
                    checkout_directory: "/work".to_owned(),
                    tabs: vec![terms_v1::CatalogTab {
                        id: "tab-1".to_owned(),
                        name: "Main".to_owned(),
                        panes: vec![terms_v1::CatalogPane {
                            id: "pane-1".to_owned(),
                            name: "Codex".to_owned(),
                            terminal_id: "t1".to_owned(),
                        }],
                    }],
                }],
                terminals: vec![terms_v1::CatalogTerminal {
                    terminal_id: "t1".to_owned(),
                    name: "Codex".to_owned(),
                    title: "Codex".to_owned(),
                    state: "live".to_owned(),
                }],
            }],
        }),
    }
}

fn blocked_agents() -> terms_v1::ListAgentsResponse {
    let reference = Some(terms_v1::TerminalRef {
        environment_id: "env-local".to_owned(),
        core_id: "core-1".to_owned(),
        terminal_id: "t1".to_owned(),
    });
    terms_v1::ListAgentsResponse {
        entries: vec![terms_v1::AgentEntry {
            reference: reference.clone(),
            has_created_at: true,
            created_at: 1,
            group: terms_v1::InboxGroup::NeedsYou as i32,
            state: terms_v1::AgentState::NeedsYou as i32,
            title: "Codex".to_owned(),
            agent: "codex".to_owned(),
            kind: "codex".to_owned(),
            turn: 1,
            request: Some(terms_v1::AgentRequest {
                reference,
                created_at: 1,
                turn: 1,
                blocked_at: 1,
            }),
            ..Default::default()
        }],
        error_code: String::new(),
    }
}

/// Failures a Host daemon can return for any method.
fn trailers() -> Vec<(&'static str, Trailer)> {
    let with_request = |code: &str| {
        Trailer::error(StatusCode::FailedPrecondition, code, "Daemon detail.").with_details(
            HashMap::from([("request_id".to_owned(), "req-1".to_owned())]),
        )
    };
    let plain = |status, code: &str| Trailer::error(status, code, "Daemon detail.");
    vec![
        ("approval_required", with_request("approval_required")),
        (
            "caller_identity_unavailable",
            with_request("caller_identity_unavailable"),
        ),
        ("approval_unavailable", with_request("approval_unavailable")),
        (
            "remote_write_disabled",
            with_request("remote_write_disabled"),
        ),
        (
            "update_client",
            plain(StatusCode::FailedPrecondition, "update_client"),
        ),
        (
            "update_daemon",
            plain(StatusCode::FailedPrecondition, "update_daemon"),
        ),
        ("unimplemented", plain(StatusCode::Unimplemented, "")),
        (
            "permission_denied",
            plain(StatusCode::PermissionDenied, "owner_only"),
        ),
        ("unauthenticated", plain(StatusCode::Unauthenticated, "")),
        (
            "session_required",
            plain(StatusCode::Unauthenticated, "session_required"),
        ),
        (
            "sign_in_required",
            plain(StatusCode::FailedPrecondition, "sign_in_required"),
        ),
        (
            "account_mismatch",
            plain(StatusCode::FailedPrecondition, "account_mismatch"),
        ),
        ("usage", plain(StatusCode::InvalidArgument, "usage")),
        (
            "core_unavailable",
            plain(StatusCode::Unavailable, "core_unavailable"),
        ),
        (
            "terminal_unavailable",
            plain(StatusCode::NotFound, "terminal_unavailable"),
        ),
        ("other_code", plain(StatusCode::Internal, "other_code")),
        ("no_code", plain(StatusCode::Internal, "")),
    ]
}

async fn on_worker(work: impl FnOnce() -> String + Send + 'static) -> String {
    tokio::task::spawn_blocking(work).await.unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn local_daemon_failures() {
    const COMMANDS: &[(&str, &[&str], &str)] = &[
        ("status", &["status", "--json"], ""),
        ("terminal-list", &["terminal", "list", "--json"], ""),
        (
            "device-approval",
            &["device", "approval", "on", "--json"],
            "",
        ),
        ("explainer-list", &["explainer", "list", "--json"], ""),
        ("workspace-list", &["workspace", "list", "--json"], ""),
        (
            "explainer-publish",
            &[
                "explainer",
                "publish",
                "page.html",
                "--source-note",
                "note",
                "--json",
            ],
            "",
        ),
        (
            "api-status",
            &["api", "EnvironmentService/Status", "--json"],
            "{}",
        ),
        (
            "api-owner-device",
            &["api", "ownerDevice", "--json"],
            r#"{"action":"list"}"#,
        ),
        (
            "api-terminal-write",
            &["api", "terminalWrite", "--json"],
            r#"{"scope":"owner","operation":{"action":"send","reference":{"environmentId":"e","coreId":"c","address":"t"},"text":"x"}}"#,
        ),
    ];
    let mut actual = String::new();
    for (failure, trailer) in trailers() {
        let fixture = Fixture::new()
            .held()
            .service(working_routes())
            .await
            .daemon(Daemon::failing(trailer));
        fs::write(fixture.root.join("page.html"), "<p>hi</p>").unwrap();
        actual += &on_worker(move || {
            COMMANDS
                .iter()
                .map(|(name, args, stdin)| fixture.run(&format!("{failure} / {name}"), args, stdin))
                .collect()
        })
        .await;
    }
    assert_contract("local-daemon.txt", &actual);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn local_daemon_failures_after_a_successful_catalog_read() {
    const COMMANDS: &[(&str, &[&str])] = &[
        (
            "terminal-view",
            &["terminal", "view", "Local/Work/Main.Codex", "--json"],
        ),
        (
            "terminal-send",
            &["terminal", "send", "Local/Work/Main.Codex", "x", "--json"],
        ),
        (
            "terminal-exec",
            &[
                "--json",
                "terminal",
                "exec",
                "Local/Work/Main.Codex",
                "--",
                "true",
            ],
        ),
        (
            "agent-reply",
            &["agent", "reply", "Codex", "--text", "yes", "--json"],
        ),
        (
            "agent-wait",
            &["agent", "wait", "Codex", "--until", "done", "--json"],
        ),
        (
            "device-revoke",
            &["device", "revoke", "abcdef", "--yes", "--json"],
        ),
    ];
    let mut actual = String::new();
    for (failure, trailer) in trailers() {
        let fixture = Fixture::new().daemon(
            Daemon::failing(trailer)
                .ok(
                    proto::terminals::v1::workbench_service::methods::GET_CATALOG,
                    &local_catalog(),
                )
                .ok(
                    proto::terminals::v1::agent_service::methods::LIST_AGENTS,
                    &blocked_agents(),
                )
                .ok(
                    proto::access::v1::owner_access_service::methods::LIST_OWNER_DEVICES,
                    &proto::access::v1::ListOwnerDevicesResponse {
                        policy: "approve".to_owned(),
                        devices: vec![proto::access::v1::TrustedDevice {
                            id: DEVICE.to_owned(),
                            ..Default::default()
                        }],
                        ..Default::default()
                    },
                ),
        );
        actual += &on_worker(move || {
            COMMANDS
                .iter()
                .map(|(name, args)| fixture.run(&format!("{failure} / {name}"), args, ""))
                .collect()
        })
        .await;
    }
    for code in [
        "core_unavailable",
        "terminal_unavailable",
        "unsupported",
        "control_conflict",
        "outcome_unknown",
        "exec_failed",
        "other_code",
        "agent_gone",
        "agent_changed",
        "not_stopped",
        "wait_timeout",
        "invalid_input",
    ] {
        let fixture = Fixture::new().daemon(
            Daemon::default()
                .ok(
                    proto::terminals::v1::workbench_service::methods::GET_CATALOG,
                    &local_catalog(),
                )
                .ok(
                    proto::terminals::v1::agent_service::methods::LIST_AGENTS,
                    &blocked_agents(),
                )
                .ok(
                    proto::terminals::v1::terminal_service::methods::SEND_INPUT,
                    &terms_v1::SendInputResponse {
                        accepted: false,
                        error_code: code.to_owned(),
                    },
                )
                .ok(
                    proto::terminals::v1::terminal_service::methods::EXEC_PROGRAM,
                    &terms_v1::ExecProgramResponse {
                        error_code: code.to_owned(),
                        ..Default::default()
                    },
                )
                .ok(
                    proto::terminals::v1::agent_service::methods::REPLY_AGENT,
                    &terms_v1::ReplyAgentResponse {
                        error_code: code.to_owned(),
                        ..Default::default()
                    },
                ),
        );
        actual += &on_worker(move || {
            COMMANDS[1..4]
                .iter()
                .map(|(name, args)| fixture.run(&format!("reply {code} / {name}"), args, ""))
                .collect()
        })
        .await;
    }
    assert_contract("local-daemon-writes.txt", &actual);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn task_commands_stop_when_the_sandbox_blocks_the_daemon() {
    let mut fixture = Fixture::new();
    // A valid token and a reachable Service would allow a daemonless fallback.
    let service = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    service.set_nonblocking(true).unwrap();
    fixture.origin = format!("http://{}", service.local_addr().unwrap());
    fixture.token = Some(
        generate_personal_access_token()
            .unwrap()
            .expose_secret()
            .to_owned(),
    );

    // Deny traversal to a private socket without changing its own permissions.
    let blocked = fixture.state.clone();
    fixture.state = blocked.join("private");
    fs::create_dir(&fixture.state).unwrap();
    fs::set_permissions(&fixture.state, fs::Permissions::from_mode(0o700)).unwrap();
    let socket = sigo_host_state::resolve_socket_endpoint(&fixture.state)
        .unwrap()
        .path;
    let daemon = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    daemon.set_nonblocking(true).unwrap();
    fs::set_permissions(&socket, fs::Permissions::from_mode(0o600)).unwrap();
    fs::set_permissions(&blocked, fs::Permissions::from_mode(0o000)).unwrap();
    let actual = on_worker(move || {
        let mut output = String::new();
        for (verb, tail) in [
            ("list", &[][..]),
            ("view", &["PAY-1"]),
            ("start", &["PAY-1"]),
            ("create", &["Pay", "--no-wait"]),
            ("edit", &["PAY-1", "--title", "Pay"]),
            ("done", &["PAY-1"]),
            ("comment", &["PAY-1", "Ready"]),
        ] {
            let args = [&["task", verb][..], tail].concat();
            output += &fixture.run(verb, &args, "");
        }
        output += &fixture.run("json", &["task", "create", "Pay", "--json"], "");
        fs::set_permissions(blocked, fs::Permissions::from_mode(0o700)).unwrap();
        output
    })
    .await;
    assert_contract("task-sandbox.txt", &actual);
    assert_eq!(
        service.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
    assert_eq!(
        daemon.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn task_start_requires_a_local_linked_computer() {
    let fixture = Fixture::new();
    let args = ["task", "start", "PAY-1", "--json"];
    let actual = on_worker(move || {
        let remote = fixture.run_with_env("remote", &args, "", &[("HC_TERMINAL_ID", "build/t1")]);
        format!(
            "{}\n{}\n",
            remote.trim_end(),
            fixture.run("unlinked", &args, "").trim_end()
        )
    })
    .await;
    assert_contract("task-start.txt", &actual);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn task_list_distinguishes_offline_and_first_sync_from_a_blocked_connection() {
    let offline = Fixture::new().held();
    let pending = Fixture::new().daemon(Daemon::failing(Trailer::error(
        StatusCode::FailedPrecondition,
        "sync_pending",
        "The Workspace replica is waiting for its first synchronization.",
    )));
    let actual = on_worker(move || {
        let args = ["task", "list", "--json"];
        [
            offline.run("offline", &args, ""),
            pending.run("first-sync", &args, ""),
        ]
        .concat()
    })
    .await;
    assert_contract("task-replica.txt", &actual);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn unreachable_daemon() {
    const COMMANDS: &[(&str, &[&str], &str)] = &[
        ("status", &["status", "--json"], ""),
        ("terminal-list", &["terminal", "list", "--json"], ""),
        ("explainer-list", &["explainer", "list", "--json"], ""),
        ("workspace-use", &["workspace", "use", "PAY", "--json"], ""),
        (
            "api-status",
            &["api", "EnvironmentService/Status", "--json"],
            "{}",
        ),
        (
            "computer-connect",
            &["computer", "connect", "Studio", "--json"],
            "",
        ),
        (
            "computer-rename",
            &["computer", "rename", "Studio", "New", "--json"],
            "",
        ),
        ("terminal-list-human", &["terminal", "list"], ""),
    ];
    let mut actual = String::new();
    for failure in ["missing", "refused", "insecure", "not_a_daemon"] {
        let fixture = Fixture::new()
            .held()
            .service(working_routes())
            .await
            .linked()
            .await;
        let socket = sigo_host_state::resolve_socket_endpoint(&fixture.state)
            .unwrap()
            .path;
        let listener = (failure != "missing").then(|| UnixListener::bind(&socket).unwrap());
        if listener.is_some() {
            let mode = if failure == "insecure" { 0o666 } else { 0o600 };
            fs::set_permissions(&socket, fs::Permissions::from_mode(mode)).unwrap();
        }
        // Held until this case's commands finish; dropped earlier, the socket would refuse.
        let _held_listener = match failure {
            // The socket file outlives its listener, as after a crash.
            "refused" => {
                drop(listener);
                None
            }
            "not_a_daemon" => {
                let listener = listener.unwrap();
                tokio::spawn(async move {
                    while let Ok((stream, _)) = listener.accept().await {
                        drop(stream);
                    }
                });
                None
            }
            _ => listener,
        };
        actual += &on_worker(move || {
            COMMANDS
                .iter()
                .map(|(name, args, stdin)| fixture.run(&format!("{failure} / {name}"), args, stdin))
                .collect()
        })
        .await;
    }
    assert_contract("unreachable-daemon.txt", &actual);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn remote_computer_failures() {
    let mut actual = String::new();
    for (failure, trailer) in trailers() {
        let fixture = Fixture::new()
            .held()
            .service(working_routes())
            .await
            .linked()
            .await
            .daemon(Daemon::failing(trailer));
        actual += &on_worker(move || {
            [
                fixture.run(
                    &format!("{failure} / computer-connect"),
                    &["computer", "connect", "Studio", "--json"],
                    "",
                ),
                fixture.run(
                    &format!("{failure} / computer-rename"),
                    &["computer", "rename", "Studio", "New", "--json"],
                    "",
                ),
            ]
            .concat()
        })
        .await;
    }
    for code in [
        "account_mismatch",
        "sign_in_required",
        "link_changed",
        "computer_offline",
        "device_revoked",
        "remote_write_disabled",
        "update_client",
        "update_daemon",
        "computer_version_unknown",
        "update_unavailable",
        "unlink_pending",
        "unconfirmed",
        "other_code",
        "pending",
    ] {
        let outcome = if code == "pending" {
            env_v1::PeerEnvironmentOutcome::Pending
        } else {
            env_v1::PeerEnvironmentOutcome::Error
        } as i32;
        let fixture = Fixture::new()
            .held()
            .service(working_routes())
            .await
            .linked()
            .await
            .daemon(
                Daemon::default()
                    .ok(
                        env_v1::environment_service::methods::HELLO,
                        &env_v1::HelloResponse::default(),
                    )
                    .ok(
                        env_v1::peer_environment_service::methods::CONNECT_PEER_ENVIRONMENT,
                        &env_v1::ConnectPeerEnvironmentResponse {
                            outcome,
                            error_code: code.to_owned(),
                            verification_code: "123456".to_owned(),
                            ..Default::default()
                        },
                    )
                    .ok(
                        env_v1::peer_environment_service::methods::LIST_REMOTE_DEVICES,
                        &env_v1::ListRemoteDevicesResponse {
                            outcome,
                            error_code: code.to_owned(),
                            verification_code: "123456".to_owned(),
                            ..Default::default()
                        },
                    )
                    .ok(
                        env_v1::environment_service::methods::MUTATE_ENVIRONMENT,
                        &env_v1::MutateEnvironmentResponse {
                            outcome: env_v1::EnvironmentMutationOutcome::Error as i32,
                            error_code: code.to_owned(),
                        },
                    ),
            );
        actual += &on_worker(move || {
            [
                ("connect", vec!["computer", "connect", "Studio", "--json"]),
                (
                    "devices",
                    vec!["device", "list", "--computer", "Studio", "--json"],
                ),
                (
                    "unlink",
                    vec!["computer", "unlink", "Studio", "--yes", "--json"],
                ),
            ]
            .iter()
            .map(|(name, args)| fixture.run(&format!("reply {code} / {name}"), args, ""))
            .collect()
        })
        .await;
    }
    assert_contract("remote-computer.txt", &actual);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn service_failures() {
    let failures: &[(&str, u16, Value)] = &[
        ("401", 401, json!({ "error": "unauthorized" })),
        ("400", 400, json!({ "error": "BAD_REQUEST" })),
        ("403", 403, json!({ "error": "FORBIDDEN" })),
        (
            "403-guest",
            403,
            json!({ "json": { "code": "GUEST_READ_ONLY", "message": "Guests." } }),
        ),
        ("404", 404, json!({ "error": "not_found" })),
        (
            "409",
            409,
            json!({ "json": { "code": "CONFLICT", "message": "Pick another name." } }),
        ),
        ("412", 412, json!({ "error": "link_changed" })),
        ("429", 429, json!({ "error": "rate_limited" })),
        ("500", 500, json!({ "error": "boom" })),
        ("invalid", 200, json!("not the contract")),
    ];
    let document_get = format!("GET {}", document_path());
    let document_save = format!("POST {}", document_path());
    let query = workspace_rpc("query");
    let pull = workspace_rpc("pull");
    let mutate = workspace_rpc("mutate");
    let commands: Vec<(&str, &str, Vec<&str>)> = vec![
        (
            "GET /api/auth/get-session",
            "whoami",
            vec!["whoami", "--json"],
        ),
        (
            "GET /api/auth/get-session",
            "computer-link",
            vec!["computer", "link", "--token-stdin", "--json"],
        ),
        (
            "GET /v1/account/environments",
            "computer-list",
            vec!["computer", "list", "--json"],
        ),
        (
            "POST /v1/account/environments",
            "computer-link",
            vec!["computer", "link", "--token-stdin", "--json"],
        ),
        (
            "GET /v1/workspaces",
            "workspace-list",
            vec!["workspace", "list", "--json"],
        ),
        (
            &pull,
            "task-list",
            vec!["task", "list", "--workspace", "PAY", "--json"],
        ),
        (
            &pull,
            "project-list",
            vec!["project", "list", "--workspace", "PAY", "--json"],
        ),
        (
            &pull,
            "project-view",
            vec!["project", "view", "Apollo", "--workspace", "PAY", "--json"],
        ),
        (
            &query,
            "task-view",
            vec!["task", "view", "PAY-1", "--workspace", "PAY", "--json"],
        ),
        (
            &query,
            "document-list",
            vec!["document", "list", "--workspace", "PAY", "--json"],
        ),
        (
            &query,
            "document-view",
            vec!["document", "view", DOCUMENT, "--workspace", "PAY", "--json"],
        ),
        (
            &mutate,
            "task-create",
            vec!["task", "create", "Pay", "--workspace", "PAY", "--json"],
        ),
        (
            &mutate,
            "project-create",
            vec![
                "project",
                "create",
                "Apollo",
                "--workspace",
                "PAY",
                "--json",
            ],
        ),
        (
            &document_get,
            "document-edit",
            vec!["document", "edit", DOCUMENT, "--workspace", "PAY", "--json"],
        ),
        (
            &document_save,
            "document-edit",
            vec!["document", "edit", DOCUMENT, "--workspace", "PAY", "--json"],
        ),
    ];
    let mut actual = String::new();
    for (route, name, args) in &commands {
        for (failure, status, body) in failures {
            let mut routes = working_routes();
            routes.insert((*route).to_owned(), (*status, body.clone()));
            let fixture = Fixture::new().service(routes).await;
            let label = format!("{route} {failure} / {name}");
            let args: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
            let stdin = if *name == "computer-link" {
                fixture.token.clone().unwrap()
            } else {
                "new".to_owned()
            };
            actual += &on_worker(move || {
                let args: Vec<&str> = args.iter().map(String::as_str).collect();
                fixture.run(&label, &args, &stdin)
            })
            .await;
        }
    }
    let fixture = Fixture::new();
    actual += &on_worker(move || {
        [
            fixture.run("unreachable / update", &["update", "--json"], ""),
            fixture.run(
                "relative bin dir / update",
                &[
                    "update",
                    "--bootstrap",
                    "--install-command",
                    "--bin-dir",
                    "relative",
                    "--json",
                ],
                "",
            ),
        ]
        .concat()
    })
    .await;
    assert_contract("service.txt", &actual);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn refused_sync_contract_version_asks_for_an_update() {
    let refusal = json!({ "type": "upgrade_required", "requiredVersion": 9 });
    let refused = || {
        let mut routes = working_routes();
        for operation in ["pull", "query", "mutate"] {
            routes.insert(workspace_rpc(operation), (426, refusal.clone()));
        }
        routes
    };
    let error = r#"{"schemaVersion":1,"type":"error","error":{"code":"sync_contract_mismatch","message":"This Sigo build is out of date. Run `sigo update`.","next":"sigo update","requiredVersion":9}}"#;
    let text = "This Sigo build is out of date. Run `sigo update`.\\nNext: sigo update";

    let commands: [&[&str]; 4] = [
        &["task", "list"],
        &["task", "view", "PAY-1"],
        &["document", "list"],
        &["task", "create", "Pay"],
    ];
    for args in commands {
        let fixture = Fixture::new().service(refused()).await;
        let args: Vec<&str> = [args, &["--workspace", "PAY"]].concat();
        let (plain, structured) = tokio::task::spawn_blocking(move || {
            let structured: Vec<&str> = [args.as_slice(), &["--json"]].concat();
            (
                fixture.run("plain", &args, ""),
                fixture.run("json", &structured, ""),
            )
        })
        .await
        .unwrap();
        assert_eq!(plain, format!("plain | 1 |  | {text}\n"));
        assert_eq!(structured, format!("json | 1 | {error} | \n"));
    }

    // The same failure reported by the Host daemon that owns the replica.
    let trailer = Trailer::error(
        StatusCode::FailedPrecondition,
        "sync_contract_mismatch",
        "This Sigo build is out of date. Run `sigo update`.",
    )
    .with_details(HashMap::from([(
        "required_version".to_owned(),
        "9".to_owned(),
    )]));
    let fixture = Fixture::new()
        .service(working_routes())
        .await
        .held()
        .daemon(Daemon::failing(trailer))
        .linked()
        .await;
    let reported =
        on_worker(move || fixture.run("daemon", &["workspace", "list", "--json"], "")).await;
    assert_eq!(reported, format!("daemon | 1 | {error} | \n"));
}
