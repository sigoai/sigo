//! Behavior of a generated service behind an `RpcRouter`: routing, authorization before any request
//! is read, all call shapes, and the typed client.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::limits::MAX_SECURE_CHANNEL_FRAME;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_rpc::{
    MethodTable, RequestStream, ResponseSink, RpcAuthorizer, RpcCallOptions, RpcCapability,
    RpcClient, RpcContext, RpcError, RpcRouter, StatusCode, Trailer,
};

#[expect(dead_code, reason = "Some methods are only called by their path.")]
mod fixture {
    include!(concat!(env!("OUT_DIR"), "/fixture/sigo.fixture.v1.rs"));
}
use fixture::{
    FixtureService, FixtureServiceClient, FixtureServiceServer, Ping, Pong, fixture_service,
};

/// The policies that the caller passes. Everything else is denied.
#[derive(Clone, Default)]
struct Caller {
    allowed: &'static [&'static str],
    revoked: Arc<AtomicBool>,
}

struct Capability<const POLICY: char> {
    context: RpcContext,
    revoked: Arc<AtomicBool>,
}

fn denied(code: &str) -> Trailer {
    Trailer::error(StatusCode::PermissionDenied, code, "denied")
}

impl<const POLICY: char> RpcCapability for Capability<POLICY> {
    fn revalidate(&self) -> Result<(), Trailer> {
        if self.revoked.load(Ordering::SeqCst) {
            return Err(denied("revoked"));
        }
        Ok(())
    }
}

struct Authorizer;

impl Authorizer {
    fn check<const POLICY: char>(
        &self,
        policy: &str,
        caller: &Caller,
        context: RpcContext,
    ) -> Result<Capability<POLICY>, Trailer> {
        if !caller.allowed.contains(&policy) {
            return Err(denied(policy));
        }
        Ok(Capability {
            context,
            revoked: Arc::clone(&caller.revoked),
        })
    }
}

impl RpcAuthorizer for Authorizer {
    type Caller = Caller;
    type PublicCtx = Capability<'p'>;
    type LocalOwnerCtx = Capability<'o'>;
    type RelayDeviceCtx = Capability<'d'>;
    type TrustedRelayCtx = Capability<'t'>;
    type WorkbenchCtx = Capability<'w'>;
    type RuntimeInternalCtx = Capability<'r'>;

    fn caller_kind(&self, _caller: &Caller) -> &'static str {
        "test"
    }
    fn authorize_public(&self, c: &Caller, x: RpcContext) -> Result<Self::PublicCtx, Trailer> {
        self.check("public", c, x)
    }
    fn authorize_local_owner(
        &self,
        c: &Caller,
        x: RpcContext,
    ) -> Result<Self::LocalOwnerCtx, Trailer> {
        self.check("owner", c, x)
    }
    fn authorize_relay_device(
        &self,
        c: &Caller,
        x: RpcContext,
    ) -> Result<Self::RelayDeviceCtx, Trailer> {
        self.check("device", c, x)
    }
    fn authorize_trusted_relay(
        &self,
        c: &Caller,
        x: RpcContext,
    ) -> Result<Self::TrustedRelayCtx, Trailer> {
        self.check("trusted", c, x)
    }
    fn authorize_workbench(
        &self,
        c: &Caller,
        x: RpcContext,
    ) -> Result<Self::WorkbenchCtx, Trailer> {
        self.check("workbench", c, x)
    }
    fn authorize_runtime_internal(
        &self,
        c: &Caller,
        x: RpcContext,
    ) -> Result<Self::RuntimeInternalCtx, Trailer> {
        self.check("runtime", c, x)
    }
    fn authorize_remote_write(&self, caller: &Caller) -> Result<(), Trailer> {
        if caller.allowed.contains(&"write") {
            Ok(())
        } else {
            Err(denied("write"))
        }
    }
}

#[derive(Clone, Default)]
struct Service {
    /// Name of every handler that started, and `finished` once `Finishing` got past its wait.
    log: Arc<Mutex<Vec<&'static str>>>,
}

impl Service {
    fn reply(&self, name: &'static str, request: &Ping) -> Result<Pong, Trailer> {
        self.log.lock().unwrap().push(name);
        Ok(Pong {
            text: format!("{name}:{}", request.text),
        })
    }
    fn log(&self) -> Vec<&'static str> {
        self.log.lock().unwrap().clone()
    }
}

type Reply = Result<Pong, Trailer>;

impl FixtureService<Authorizer> for Service {
    async fn public(&self, _: Capability<'p'>, request: Ping) -> Reply {
        self.reply("public", &request)
    }
    async fn owner(&self, _: Capability<'o'>, request: Ping) -> Reply {
        self.reply("owner", &request)
    }
    async fn device(&self, _: Capability<'d'>, request: Ping) -> Reply {
        self.reply("device", &request)
    }
    async fn trusted_device(&self, _: Capability<'t'>, request: Ping) -> Reply {
        self.reply("trusted", &request)
    }
    async fn workbench(&self, caller: Capability<'w'>, request: Ping) -> Reply {
        assert_eq!(caller.context.method, fixture_service::methods::WORKBENCH);
        self.reply("workbench", &request)
    }
    async fn runtime(&self, _: Capability<'r'>, request: Ping) -> Reply {
        self.reply("runtime", &request)
    }
    async fn remote_write(&self, _: Capability<'w'>, request: Ping) -> Reply {
        self.reply("write", &request)
    }
    async fn finishing(&self, _: Capability<'w'>, request: Ping) -> Reply {
        let reply = self.reply("finishing", &request);
        tokio::time::sleep(Duration::from_secs(1)).await;
        self.log.lock().unwrap().push("finished");
        reply
    }
    async fn download(
        &self,
        _: Capability<'w'>,
        request: Ping,
        responses: ResponseSink<Pong>,
    ) -> Result<(), Trailer> {
        for part in request.text.split(' ') {
            responses.send(&Pong { text: part.into() }).await?;
        }
        Ok(())
    }
    async fn upload(&self, _: Capability<'w'>, mut requests: RequestStream<Ping>) -> Reply {
        let mut text = String::new();
        while let Some(part) = requests.recv().await? {
            text.push_str(&part.text);
        }
        Ok(Pong { text })
    }
    async fn chat(
        &self,
        _: Capability<'w'>,
        mut requests: RequestStream<Ping>,
        responses: ResponseSink<Pong>,
    ) -> Result<(), Trailer> {
        while let Some(Ping { text }) = requests.recv().await? {
            responses.send(&Pong { text }).await?;
        }
        Ok(())
    }
}

struct Connection {
    session: MuxSession,
    client: FixtureServiceClient,
    service: Service,
}

/// Connects `caller` to a router that serves only the fixture, plus `unmigrated` methods.
fn connect(caller: Caller, unmigrated: MethodTable) -> Connection {
    let (client, server) = memory_carrier_pair(MAX_SECURE_CHANNEL_FRAME);
    let client = MuxSession::open_local(client, SessionRole::Initiator, SessionOptions::default());
    let server = MuxSession::open_local(server, SessionRole::Responder, SessionOptions::default());
    let service = Service::default();
    let router = Arc::new(
        RpcRouter::new(Authorizer).with_service(FixtureServiceServer::new(service.clone())),
    );
    tokio::spawn(async move {
        while let Some(stream) = server.accept_stream().await {
            let (router, caller, unmigrated) =
                (Arc::clone(&router), caller.clone(), unmigrated.clone());
            tokio::spawn(async move {
                router
                    .dispatch_stream(stream, &caller, Some(&unmigrated))
                    .await;
            });
        }
    });
    Connection {
        client: FixtureServiceClient::new(RpcClient::new(client.clone())),
        session: client,
        service,
    }
}

fn connect_with(allowed: &'static [&'static str]) -> Connection {
    let caller = Caller {
        allowed,
        ..Default::default()
    };
    connect(caller, MethodTable::new())
}

fn ping(text: &str) -> Ping {
    Ping { text: text.into() }
}

fn domain_code(err: RpcError) -> String {
    match err {
        RpcError::Status { domain_code, .. } => domain_code,
        other => panic!("expected a trailer, got {other:?}"),
    }
}

const UNARY: [(&str, &str); 7] = [
    ("public", fixture_service::methods::PUBLIC),
    ("owner", fixture_service::methods::OWNER),
    ("device", fixture_service::methods::DEVICE),
    ("trusted", fixture_service::methods::TRUSTED_DEVICE),
    ("workbench", fixture_service::methods::WORKBENCH),
    ("runtime", fixture_service::methods::RUNTIME),
    ("write", fixture_service::methods::REMOTE_WRITE),
];

async fn call(connection: &Connection, path: &str) -> Result<Pong, RpcError> {
    RpcClient::new(connection.session.clone())
        .unary(path, &ping("hi"), RpcCallOptions::default())
        .await
}

#[tokio::test]
async fn each_method_is_guarded_by_exactly_its_own_policy() {
    for (policy, _) in UNARY {
        let allowed: &[&str] = match policy {
            "public" => &["public"],
            "owner" => &["owner"],
            "device" => &["device"],
            "trusted" => &["trusted"],
            "workbench" => &["workbench"],
            "runtime" => &["runtime"],
            _ => &["workbench", "write"],
        };
        let connection = connect_with(allowed);
        for (target, path) in UNARY {
            let expected = allowed.contains(&target);
            match call(&connection, path).await {
                Ok(pong) => {
                    assert!(expected, "{allowed:?} must not reach {path}");
                    assert_eq!(pong.text, format!("{target}:hi"));
                }
                Err(err) => {
                    assert!(!expected, "{allowed:?} must reach {path}: {err:?}");
                    let code = domain_code(err);
                    // A remote write needs its policy first, and then the write permission.
                    let missing = if target == "write" && !allowed.contains(&"workbench") {
                        "workbench"
                    } else {
                        target
                    };
                    assert_eq!(code, missing);
                }
            }
        }
    }
}

#[tokio::test]
async fn a_rejection_does_not_wait_for_the_request() {
    let connection = connect_with(&[]);
    let client = RpcClient::new(connection.session.clone());
    for path in [
        fixture_service::methods::OWNER,
        fixture_service::methods::DOWNLOAD,
        fixture_service::methods::UPLOAD,
        fixture_service::methods::CHAT,
    ] {
        // Neither a request nor the half-close is ever sent.
        let mut call = client.open_call(path, RpcCallOptions::default()).unwrap();
        let outcome = tokio::time::timeout(Duration::from_secs(5), call.recv_response_bytes())
            .await
            .expect("the rejection must not depend on the request");
        assert!(!domain_code(outcome.unwrap_err()).is_empty(), "{path}");
    }
    assert!(connection.service.log().is_empty());
}

#[tokio::test]
async fn rejected_calls_with_large_requests_neither_block_nor_fill_the_session() {
    let connection = connect_with(&["public"]);
    // Larger than the flow-control window.
    let large = ping(&"x".repeat(1024 * 1024));
    // A session has 128 stream slots.
    for _ in 0..200 {
        let outcome = tokio::time::timeout(
            Duration::from_secs(5),
            connection.client.owner(&large, RpcCallOptions::default()),
        )
        .await
        .expect("a rejected client must get its trailer");
        assert_eq!(domain_code(outcome.unwrap_err()), "owner");
    }
    let reply = connection
        .client
        .public(&ping("ok"), RpcCallOptions::default())
        .await
        .unwrap();
    assert_eq!(reply.text, "public:ok");
    assert_eq!(connection.service.log(), ["public"]);
}

#[tokio::test]
async fn access_lost_while_the_request_is_withheld_stops_the_call() {
    let caller = Caller {
        allowed: &["workbench"],
        ..Default::default()
    };
    let revoked = Arc::clone(&caller.revoked);
    let connection = connect(caller, MethodTable::new());
    let client = RpcClient::new(connection.session.clone());
    for path in [
        fixture_service::methods::WORKBENCH,
        fixture_service::methods::DOWNLOAD,
        fixture_service::methods::FINISHING,
    ] {
        revoked.store(false, Ordering::SeqCst);
        let mut call = client.open_call(path, RpcCallOptions::default()).unwrap();
        // The first answered call proves that the server has authorized the open one.
        connection
            .client
            .workbench(&ping("later"), RpcCallOptions::default())
            .await
            .unwrap();
        revoked.store(true, Ordering::SeqCst);
        call.send_request(&ping("late")).await.unwrap();
        call.close_requests();
        let err = call.recv_response_bytes().await.unwrap_err();
        assert_eq!(domain_code(err), "revoked", "{path}");
    }
    assert_eq!(connection.service.log(), ["workbench"; 3]);
}

#[tokio::test]
async fn the_client_supports_every_streaming_shape() {
    let Connection { client, .. } = connect_with(&["workbench"]);
    let options = RpcCallOptions::default;

    let mut download = client.download(&ping("a b"), options()).await.unwrap();
    assert_eq!(download.recv().await.unwrap().unwrap().text, "a");
    assert_eq!(download.recv().await.unwrap().unwrap().text, "b");
    assert_eq!(download.recv().await.unwrap(), None);

    let upload = client.upload(options()).unwrap();
    upload.send(&ping("a")).await.unwrap();
    upload.send(&ping("b")).await.unwrap();
    assert_eq!(upload.finish().await.unwrap().text, "ab");

    let mut chat = client.chat(options()).unwrap();
    chat.send(&ping("one")).await.unwrap();
    assert_eq!(chat.recv().await.unwrap().unwrap().text, "one");
    let (sender, mut receiver) = chat.split();
    sender.send(&ping("two")).await.unwrap();
    assert_eq!(receiver.recv().await.unwrap().unwrap().text, "two");
    sender.close();
    assert_eq!(receiver.recv().await.unwrap(), None);
}

#[tokio::test(start_paused = true)]
async fn a_method_that_runs_to_completion_outlives_its_deadline() {
    let connection = connect_with(&["workbench"]);
    let options = RpcCallOptions {
        deadline_ms: 100,
        ..Default::default()
    };
    let err = connection
        .client
        .finishing(&ping("x"), options)
        .await
        .unwrap_err();
    assert!(
        matches!(err, RpcError::DeadlineExceeded)
            || matches!(&err, RpcError::Status { status, .. } if *status == StatusCode::DeadlineExceeded as i32),
        "{err:?}"
    );
    assert_eq!(connection.service.log(), ["finishing"]);
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(connection.service.log(), ["finishing", "finished"]);
}

#[tokio::test]
async fn unknown_methods_fail_closed_and_only_unregistered_services_fall_back() {
    let unmigrated = MethodTable::new();
    for path in ["/sigo.fixture.v1.FixtureService/Unknown", "/legacy/Call"] {
        unmigrated.handle_unary_bytes(path, |_body, _ctx| async { Ok(Vec::new()) });
    }
    let connection = connect(Caller::default(), unmigrated);
    assert_eq!(
        call(&connection, "/legacy/Call").await.unwrap(),
        Pong::default()
    );
    for path in [
        // A registered service never reaches the old table.
        "/sigo.fixture.v1.FixtureService/Unknown",
        "/sigo.fixture.v1.FixtureService/",
        "/sigo.fixture.v1.FixtureService",
        "/sigo.fixture.v1.FixtureService/Public/Public",
        "sigo.fixture.v1.FixtureService/Public",
        "Public",
    ] {
        let err = call(&connection, path).await.unwrap_err();
        assert!(
            matches!(&err, RpcError::Status { status, .. } if *status == StatusCode::Unimplemented as i32),
            "{path}: {err:?}"
        );
    }
}

#[test]
fn paths_and_audit_metadata_are_generated() {
    assert_eq!(
        fixture_service::SERVICE_NAME,
        "/sigo.fixture.v1.FixtureService"
    );
    assert_eq!(
        fixture_service::methods::TRUSTED_DEVICE,
        "/sigo.fixture.v1.FixtureService/TrustedDevice"
    );
    assert_eq!(
        fixture_service::APPROVAL_GUARDED_METHODS,
        ["/sigo.fixture.v1.FixtureService/Owner"]
    );
}
