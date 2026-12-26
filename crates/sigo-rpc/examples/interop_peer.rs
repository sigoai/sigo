use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use prost::Message;
use serde::Deserialize;
use sigo_channel::carrier::framed_stream_carrier;
use sigo_channel::crypto::{AwsLcCryptoProvider, AwsLcDeviceSigner, CryptoProvider};
use sigo_channel::error::{HandshakeError, MuxError};
use sigo_channel::handshake::{
    DeviceAdmission, EarlyIntent, EnvironmentKey, InitiatorConfig, KeySelection, ResponderConfig,
    ResponderKeySelector, StaticEnvironmentKey,
};
use sigo_channel::limits::MAX_SECURE_CHANNEL_FRAME;
use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_channel::transport::RekeyConfig;
use sigo_rpc::{
    OpenHeader, ResponseFrame, RpcAuthorizer, RpcCall, RpcCallOptions, RpcCapability, RpcClient,
    RpcContext, RpcError, RpcHandlerFuture, RpcRouter, ServerPushStream, ServiceDispatcher,
    StatusCode, Trailer, decode_response_frame, encode_open_header, generated,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InteropConfig {
    role: String,
    mode: String,
    #[serde(default)]
    environment_id: String,
    #[serde(default)]
    responder_static_scalar: Option<String>,
    #[serde(default)]
    responder_static_point: Option<String>,
    #[serde(default)]
    device_scalar: Option<String>,
    #[serde(default = "default_rekey")]
    rekey_after_frames: usize,
    #[serde(default)]
    certified_key_preface: bool,
    #[serde(default)]
    force_refresh_cert_hex: Option<String>,
    #[serde(default)]
    early_operation: Option<String>,
    #[serde(default)]
    early_payload_hex: Option<String>,
    #[serde(default)]
    early_reply_hex: Option<String>,
    #[serde(default)]
    expected_reply_hex: Option<String>,
    #[serde(default = "default_admission")]
    admission: String,
    #[serde(default)]
    server_pushes: Vec<ServerPushSpec>,
    #[serde(default)]
    actions: Vec<ClientActionSpec>,
    #[serde(default)]
    expect_error: Option<String>,
    #[serde(default)]
    rpc_mode: bool,
}

fn default_rekey() -> usize {
    4096
}

fn default_admission() -> String {
    "trusted".into()
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ServerPushSpec {
    priority: String,
    compressible: bool,
    metadata_hex: String,
    messages_hex: Vec<String>,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ClientActionSpec {
    kind: String,
    priority: String,
    compressible: bool,
    metadata_hex: String,
    messages_hex: Vec<String>,
}

fn parse_priority(name: &str) -> StreamPriority {
    match name {
        "control" => StreamPriority::Control,
        "interactive-terminal" => StreamPriority::InteractiveTerminal,
        "metadata" => StreamPriority::Metadata,
        "background-terminal" => StreamPriority::BackgroundTerminal,
        "bulk" => StreamPriority::Bulk,
        other => panic!("unknown priority: {other}"),
    }
}

fn decode_32(hex_str: &str) -> [u8; 32] {
    hex::decode(hex_str)
        .expect("valid hex")
        .try_into()
        .expect("32 bytes")
}

fn decode_65(hex_str: &str) -> [u8; 65] {
    hex::decode(hex_str)
        .expect("valid hex")
        .try_into()
        .expect("65 bytes")
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let cfg_json = if let Some(path) = args
        .iter()
        .position(|a| a == "--config-file")
        .and_then(|idx| args.get(idx + 1))
    {
        std::fs::read_to_string(path).expect("readable interop config file")
    } else {
        args.iter()
            .position(|a| a == "--config")
            .and_then(|idx| args.get(idx + 1))
            .cloned()
            .expect("usage: interop_peer --config <json> | --config-file <path>")
    };
    let cfg: InteropConfig = serde_json::from_str(&cfg_json).expect("valid interop config JSON");

    let carrier = framed_stream_carrier(
        tokio::io::stdin(),
        tokio::io::stdout(),
        MAX_SECURE_CHANNEL_FRAME,
    )
    .expect("create stdio carrier");

    let result = tokio::time::timeout(Duration::from_secs(15), run_peer(cfg, carrier)).await;
    match result {
        Ok(Ok(())) => {
            // tokio::io::stdin() runs on a blocking thread; exit immediately once the session finishes.
            std::process::exit(0);
        }
        Ok(Err(msg)) => {
            eprintln!("INTEROP_ERR:{msg}");
            std::process::exit(1);
        }
        Err(_) => {
            eprintln!("INTEROP_ERR:timeout");
            std::process::exit(2);
        }
    }
}

async fn run_peer(cfg: InteropConfig, carrier: sigo_channel::CarrierParts) -> Result<(), String> {
    let session = match (cfg.mode.as_str(), cfg.role.as_str()) {
        ("local", "initiator") => {
            MuxSession::open_local(carrier, SessionRole::Initiator, SessionOptions::default())
        }
        ("local", "responder") => {
            MuxSession::open_local(carrier, SessionRole::Responder, SessionOptions::default())
        }
        ("noise", "initiator") => {
            let env_pub = decode_65(
                cfg.responder_static_point
                    .as_deref()
                    .ok_or("missing responderStaticPoint")?,
            );
            let dev_scalar = decode_32(cfg.device_scalar.as_deref().ok_or("missing deviceScalar")?);
            let signer = AwsLcDeviceSigner::from_scalar(&dev_scalar).map_err(|e| e.to_string())?;
            let mut init_cfg = InitiatorConfig::new(
                EnvironmentKey {
                    environment_id: cfg
                        .environment_id
                        .parse()
                        .map_err(|_| HandshakeError::InvalidIdentifier.to_string())?,
                    public_key: env_pub,
                },
                signer,
            );
            init_cfg.request_certificate_refresh = cfg.certified_key_preface;
            init_cfg.rekey =
                RekeyConfig::with_frames(cfg.rekey_after_frames).map_err(|e| e.to_string())?;
            if let Some(op) = &cfg.early_operation {
                init_cfg.early_data = Some(EarlyIntent {
                    operation: op.clone(),
                    payload: hex::decode(cfg.early_payload_hex.as_deref().unwrap_or(""))
                        .map_err(|e| e.to_string())?,
                });
            }
            match MuxSession::open_initiator(carrier, init_cfg, SessionOptions::default()).await {
                Ok(s) => s,
                Err(err) => {
                    if let Some(expected) = &cfg.expect_error {
                        if err.code() == expected
                            || matches!(
                                (&err, expected.as_str()),
                                (
                                    MuxError::Transport(HandshakeError::ChannelKeyRefresh(_)),
                                    "channel_key_refresh"
                                )
                            )
                        {
                            return Ok(());
                        }
                        return Err(format!(
                            "expected error `{expected}`, got `{}` ({err})",
                            err.code()
                        ));
                    }
                    return Err(format!(
                        "initiator handshake failed ({}): {err}",
                        err.code()
                    ));
                }
            }
        }
        ("noise", "responder") => {
            let rs_scalar = decode_32(
                cfg.responder_static_scalar
                    .as_deref()
                    .ok_or("missing responderStaticScalar")?,
            );
            let provider = AwsLcCryptoProvider;
            let rs_pub = provider
                .public_point_from_scalar(&rs_scalar)
                .map_err(|e| e.to_string())?;
            let static_key = StaticEnvironmentKey {
                environment_id: cfg
                    .environment_id
                    .parse()
                    .map_err(|_| HandshakeError::InvalidIdentifier.to_string())?,
                public_key: rs_pub,
                private_scalar: rs_scalar.into(),
            };
            let selector = if cfg.certified_key_preface {
                let force_cert = cfg
                    .force_refresh_cert_hex
                    .as_ref()
                    .map(|h| hex::decode(h).expect("cert hex"));
                let expected_point = rs_pub;
                ResponderKeySelector::Select(Box::new(move |point| {
                    if let Some(cert) = &force_cert {
                        return KeySelection::RefreshCertificate(cert.clone());
                    }
                    if *point == expected_point {
                        KeySelection::EnvironmentKey(static_key.clone())
                    } else {
                        KeySelection::RefreshCertificate(br#"{"replacement":true}"#.to_vec())
                    }
                }))
            } else {
                ResponderKeySelector::Static(static_key)
            };
            let admission = match cfg.admission.as_str() {
                "trusted" => DeviceAdmission::Trusted,
                "untrusted" => DeviceAdmission::Untrusted,
                "reject" => DeviceAdmission::Reject,
                other => return Err(format!("unknown admission `{other}`")),
            };
            let mut resp_cfg = ResponderConfig::new(selector, Box::new(move |_| admission));
            resp_cfg.rekey =
                RekeyConfig::with_frames(cfg.rekey_after_frames).map_err(|e| e.to_string())?;
            if let Some(op) = &cfg.early_operation {
                let reply = hex::decode(cfg.early_reply_hex.as_deref().unwrap_or(""))
                    .map_err(|e| e.to_string())?;
                resp_cfg.early_operations.insert(
                    op.clone(),
                    Box::new(move |req| {
                        assert!(req.replayable);
                        if reply.is_empty() {
                            None
                        } else {
                            Some(reply.clone())
                        }
                    }),
                );
            }
            match MuxSession::accept_responder(carrier, resp_cfg, SessionOptions::default()).await {
                Ok(s) => s,
                Err(err) => {
                    if let Some(expected) = &cfg.expect_error {
                        if err.code() == expected {
                            return Ok(());
                        }
                        return Err(format!(
                            "expected responder error `{expected}`, got `{}` ({err})",
                            err.code()
                        ));
                    }
                    return Err(format!(
                        "responder handshake failed ({}): {err}",
                        err.code()
                    ));
                }
            }
        }
        other => return Err(format!("invalid mode/role: {other:?}")),
    };

    if let Some(expected_reply_hex) = &cfg.expected_reply_hex {
        let expected = hex::decode(expected_reply_hex).map_err(|e| e.to_string())?;
        if session.reply() != expected.as_slice() {
            return Err(format!(
                "reply mismatch: expected {}, got {}",
                expected_reply_hex,
                hex::encode(session.reply())
            ));
        }
    }

    if cfg.rpc_mode {
        return run_rpc_mode(&cfg, session).await;
    }

    if cfg.role == "initiator" {
        run_initiator_workload(&cfg, session).await
    } else {
        run_responder_workload(&cfg, session).await
    }
}

async fn run_initiator_workload(cfg: &InteropConfig, session: MuxSession) -> Result<(), String> {
    // Handle expected server-initiated even streams concurrently with client-initiated streams.
    let expected_pushes = cfg.server_pushes.clone();
    let push_session = session.clone();
    let push_task = tokio::spawn(async move {
        for (idx, push) in expected_pushes.iter().enumerate() {
            let stream = push_session
                .accept_stream()
                .await
                .ok_or_else(|| format!("missing server push #{idx}"))?;
            if stream.id() % 2 != 0 {
                return Err(format!(
                    "expected even server stream ID, got {}",
                    stream.id()
                ));
            }
            let expected_meta = hex::decode(&push.metadata_hex).map_err(|e| e.to_string())?;
            if stream.options().metadata != expected_meta {
                return Err(format!("server push #{idx} metadata mismatch"));
            }
            for (m_idx, expected_hex) in push.messages_hex.iter().enumerate() {
                let got = stream
                    .recv()
                    .await
                    .map_err(|e| format!("server push #{idx} msg {m_idx} recv err: {e}"))?
                    .ok_or_else(|| format!("server push #{idx} unexpected EOF at msg {m_idx}"))?;
                let expected = hex::decode(expected_hex).map_err(|e| e.to_string())?;
                if got != expected {
                    return Err(format!("server push #{idx} msg {m_idx} payload mismatch"));
                }
            }
            if stream.recv().await.map_err(|e| e.to_string())?.is_some() {
                return Err(format!("server push #{idx} expected EOF"));
            }
            stream.close();
            stream.finished().await;
        }
        Ok::<(), String>(())
    });

    // Run all client actions concurrently to exercise scheduling, priority, credits, and rekeys!
    let mut handles = Vec::new();
    for (idx, action) in cfg.actions.iter().enumerate() {
        let sess = session.clone();
        let action = action.clone();
        handles.push(tokio::spawn(async move {
            let meta = hex::decode(&action.metadata_hex).map_err(|e| e.to_string())?;
            let opts = StreamOptions::new(parse_priority(&action.priority))
                .with_compressible(action.compressible)
                .with_metadata(meta);
            let stream = sess
                .open_stream(&opts)
                .map_err(|e| format!("action {idx} open failed: {e}"))?;
            if stream.id() % 2 != 1 {
                return Err(format!(
                    "expected odd initiator stream ID, got {}",
                    stream.id()
                ));
            }

            match action.kind.as_str() {
                "echo" => {
                    let messages: Vec<Vec<u8>> = action
                        .messages_hex
                        .iter()
                        .map(|h| hex::decode(h).unwrap())
                        .collect();
                    let stream = Arc::new(stream);
                    let send_stream = Arc::clone(&stream);
                    let send_msgs = messages.clone();
                    let sender = tokio::spawn(async move {
                        for m in send_msgs {
                            send_stream.send(m).await?;
                        }
                        send_stream.close();
                        Ok::<(), MuxError>(())
                    });
                    for (m_idx, expected) in messages.iter().enumerate() {
                        let got = stream
                            .recv()
                            .await
                            .map_err(|e| format!("action {idx} msg {m_idx} recv err: {e}"))?
                            .ok_or_else(|| format!("action {idx} unexpected EOF at {m_idx}"))?;
                        if got != *expected {
                            return Err(format!(
                                "action {idx} msg {m_idx} echo mismatch (len {} vs {})",
                                got.len(),
                                expected.len()
                            ));
                        }
                    }
                    if stream.recv().await.map_err(|e| e.to_string())?.is_some() {
                        return Err(format!("action {idx} expected EOF after echoes"));
                    }
                    sender
                        .await
                        .map_err(|e| e.to_string())?
                        .map_err(|e| format!("action {idx} send err: {e}"))?;
                    stream.finished().await;
                }
                "reset_by_peer" => {
                    for h in &action.messages_hex {
                        let _ = stream.send(hex::decode(h).unwrap()).await;
                    }
                    let res = stream.recv().await;
                    if res.is_ok() {
                        return Err(format!("action {idx} expected stream reset, got Ok"));
                    }
                    stream.finished().await;
                }
                "reset_local" => {
                    if let Some(first) = action.messages_hex.first() {
                        let _ = stream.send(hex::decode(first).unwrap()).await;
                    }
                    stream.reset();
                    stream.finished().await;
                }
                other => return Err(format!("unknown action kind `{other}`")),
            }
            Ok::<(), String>(())
        }));
    }

    for handle in handles {
        handle.await.map_err(|e| e.to_string())??;
    }
    push_task.await.map_err(|e| e.to_string())??;

    if let Some(expected) = &cfg.expect_error {
        let err = session.closed().await;
        if err.code() != expected {
            return Err(format!(
                "expected session error `{expected}`, got `{}` ({err})",
                err.code()
            ));
        }
        return Ok(());
    }

    session.close("done");
    Ok(())
}

async fn run_responder_workload(cfg: &InteropConfig, session: MuxSession) -> Result<(), String> {
    // Open any server-initiated even streams immediately after Flight 2 (ADR-0066 early data!).
    let mut push_tasks = Vec::new();
    for push in &cfg.server_pushes {
        let meta = hex::decode(&push.metadata_hex).map_err(|e| e.to_string())?;
        let stream = session
            .open_stream(
                &StreamOptions::new(parse_priority(&push.priority))
                    .with_compressible(push.compressible)
                    .with_metadata(meta),
            )
            .map_err(|e| format!("open server push failed: {e}"))?;
        let messages: Vec<Vec<u8>> = push
            .messages_hex
            .iter()
            .map(|h| hex::decode(h).unwrap())
            .collect();
        push_tasks.push(tokio::spawn(async move {
            for msg in messages {
                stream.send(msg).await?;
            }
            stream.close();
            let _ = stream.recv().await;
            stream.finished().await;
            Ok::<(), MuxError>(())
        }));
    }

    if let Err(err) = session.authenticated().await {
        if let Some(expected) = &cfg.expect_error
            && err.code() == expected
        {
            return Ok(());
        }
        return Err(format!("responder auth failed ({}): {err}", err.code()));
    }

    // Dispatch incoming client streams until session closes.
    let accept_session = session.clone();
    let dispatch = tokio::spawn(async move {
        while let Some(stream) = accept_session.accept_stream().await {
            tokio::spawn(async move {
                let meta = stream.options().metadata.clone();
                if meta.starts_with(b"reset-after-first") {
                    let _ = stream.recv().await;
                    stream.reset();
                    return;
                }
                while let Ok(Some(msg)) = stream.recv().await {
                    if stream.send(msg).await.is_err() {
                        return;
                    }
                }
                stream.close();
            });
        }
    });

    let closed_err = session.closed().await;
    dispatch.abort();
    for task in push_tasks {
        let _ = task.await;
    }

    if let Some(expected) = &cfg.expect_error {
        if closed_err.code() == expected
            || (expected == "any_error" && !matches!(closed_err, MuxError::SessionClosed(_)))
        {
            return Ok(());
        }
        return Err(format!(
            "expected responder session error `{expected}`, got `{}` ({closed_err})",
            closed_err.code()
        ));
    }

    // Normal peer close after completing all streams.
    match closed_err {
        MuxError::SessionClosed(_) => Ok(()),
        other => Err(format!(
            "unexpected responder close ({}): {other}",
            other.code()
        )),
    }
}

/// `sigo.environment.v1.HelloRequest` fields used by the RPC interop calls.
#[derive(Clone, PartialEq, Message)]
struct HelloRequest {
    #[prost(string, tag = "2")]
    app_version: String,
}

/// `sigo.environment.v1.HelloResponse` fields used by the RPC interop calls.
#[derive(Clone, PartialEq, Message)]
struct HelloResponse {
    #[prost(uint32, tag = "1")]
    protocol_version: u32,
    #[prost(string, tag = "2")]
    app_version: String,
    #[prost(string, repeated, tag = "3")]
    features: Vec<String>,
}

fn hello_request(app_version: &str) -> HelloRequest {
    HelloRequest {
        app_version: app_version.into(),
    }
}

/// Calls the TS server's never-settling handler on a raw stream. `RpcClient` would enforce the
/// deadline locally, so it could not tell whether the server sent the trailer.
async fn expect_peer_deadline_trailer(session: &MuxSession) -> Result<(), String> {
    let metadata = encode_open_header(&OpenHeader {
        method: "/sigo.interop.v1.Test/Hang".into(),
        deadline_ms: 100,
        trace_id: "rust-deadline".into(),
    });
    let stream = session
        .open_stream(&StreamOptions::new(StreamPriority::Control).with_metadata(metadata))
        .map_err(|e| format!("open Hang failed: {e}"))?;
    stream
        .send(hello_request("hang").encode_to_vec())
        .await
        .map_err(|e| format!("send Hang failed: {e}"))?;
    stream.close();
    let raw = stream
        .recv()
        .await
        .map_err(|e| format!("recv Hang failed: {e}"))?
        .ok_or("Hang closed without a trailer")?;
    match decode_response_frame(&raw).map_err(|e| e.to_string())? {
        ResponseFrame::Trailer(trailer)
            if trailer.status_code() == StatusCode::DeadlineExceeded => {}
        other => return Err(format!("expected DeadlineExceeded trailer, got {other:?}")),
    }
    if stream.recv().await.map_err(|e| e.to_string())?.is_some() {
        return Err("expected EOF after the deadline trailer".into());
    }
    Ok(())
}

struct InteropCap;

impl RpcCapability for InteropCap {
    fn revalidate(&self) -> Result<(), Trailer> {
        Ok(())
    }
}

struct InteropAuthorizer;

impl RpcAuthorizer for InteropAuthorizer {
    type Caller = ();
    type PublicCtx = InteropCap;
    type LocalOwnerCtx = InteropCap;
    type RelayDeviceCtx = InteropCap;
    type TrustedRelayCtx = InteropCap;
    type WorkbenchCtx = InteropCap;
    type RuntimeInternalCtx = InteropCap;

    fn caller_kind(&self, (): &()) -> &'static str {
        "interop"
    }

    fn authorize_public(&self, (): &(), _: RpcContext) -> Result<InteropCap, Trailer> {
        Ok(InteropCap)
    }

    fn authorize_local_owner(&self, (): &(), _: RpcContext) -> Result<InteropCap, Trailer> {
        Ok(InteropCap)
    }

    fn authorize_relay_device(&self, (): &(), _: RpcContext) -> Result<InteropCap, Trailer> {
        Ok(InteropCap)
    }

    fn authorize_trusted_relay(&self, (): &(), _: RpcContext) -> Result<InteropCap, Trailer> {
        Ok(InteropCap)
    }

    fn authorize_workbench(&self, (): &(), _: RpcContext) -> Result<InteropCap, Trailer> {
        Ok(InteropCap)
    }

    fn authorize_runtime_internal(&self, (): &(), _: RpcContext) -> Result<InteropCap, Trailer> {
        Ok(InteropCap)
    }

    fn authorize_remote_write(&self, (): &()) -> Result<(), Trailer> {
        Ok(())
    }
}

struct InteropService;

impl ServiceDispatcher<InteropAuthorizer> for InteropService {
    fn service_name(&self) -> &'static str {
        "/sigo.interop.v1.Test"
    }

    fn dispatch(
        &self,
        method: &str,
        _authorizer: &InteropAuthorizer,
        _caller: &(),
        call: RpcCall,
    ) -> Result<Option<RpcHandlerFuture>, Trailer> {
        let RpcCall {
            requests,
            responses,
            context,
        } = call;
        match method {
            "Echo" => Ok(Some(Box::pin(async move {
                let req = generated::read_request(&requests).await?;
                let request = HelloRequest::decode(req.as_slice())
                    .map_err(|e| Trailer::error(StatusCode::InvalidArgument, "", e.to_string()))?;
                let reply = HelloResponse {
                    app_version: request.app_version,
                    features: vec![context.trace_id.to_string()],
                    ..Default::default()
                }
                .encode_to_vec();
                generated::send_response(&responses, &reply).await
            }))),
            "Fail" => Ok(Some(Box::pin(async move {
                let _ = generated::read_request(&requests).await?;
                let mut details = HashMap::new();
                details.insert("reason".into(), "policy".into());
                Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    "approval_required",
                    "Approval needed.",
                )
                .with_details(details))
            }))),
            "Hang" => Ok(Some(Box::pin(async move {
                let _ = generated::read_request(&requests).await?;
                std::future::pending().await
            }))),
            "Stream" => Ok(Some(Box::pin(async move {
                let request = requests
                    .recv::<HelloRequest>()
                    .await
                    .map_err(|e| Trailer::error(StatusCode::Internal, "", e.to_string()))?
                    .unwrap_or_default();
                for protocol_version in 0..3 {
                    responses
                        .send(&HelloResponse {
                            protocol_version,
                            app_version: request.app_version.clone(),
                            ..Default::default()
                        })
                        .await
                        .map_err(|e| Trailer::error(StatusCode::Internal, "", e.to_string()))?;
                }
                Ok(())
            }))),
            _ => Ok(None),
        }
    }
}

async fn run_rpc_mode(cfg: &InteropConfig, session: MuxSession) -> Result<(), String> {
    if cfg.role == "responder" {
        session
            .authenticated()
            .await
            .map_err(|e| format!("rpc responder auth failed: {e}"))?;
        let router = Arc::new(RpcRouter::new(InteropAuthorizer).with_service(InteropService));
        let dispatch = router.spawn_dispatch(session.clone(), Arc::new(()));
        // Also open a server-initiated push stream (even ID = 2).
        let push = ServerPushStream::open(
            &session,
            "/sigo.interop.v1.Test/Push",
            "push-trace",
            StreamPriority::Metadata,
            false,
        )
        .map_err(|e| e.to_string())?;
        let push_task = tokio::spawn(async move {
            let _ = push
                .send(&HelloResponse {
                    app_version: "early-push-payload".into(),
                    ..Default::default()
                })
                .await;
            let _ = push.finish_ok().await;
        });

        let _ = session.closed().await;
        dispatch.abort();
        let _ = push_task.await;
        Ok(())
    } else {
        let client = RpcClient::new(session.clone());

        // 1. Unary OK.
        let reply: HelloResponse = client
            .unary(
                "/sigo.interop.v1.Test/Echo",
                &hello_request("hello-ts"),
                RpcCallOptions {
                    deadline_ms: 5000,
                    trace_id: "rust-trace".into(),
                    ..Default::default()
                },
            )
            .await
            .map_err(|e| format!("rpc unary echo failed: {e}"))?;
        if reply.app_version != "hello-ts" || reply.features != ["rust-trace"] {
            return Err(format!("rpc echo mismatch: {reply:?}"));
        }

        // Without a chosen trace ID, the client generates one.
        let reply: HelloResponse = client
            .unary(
                "/sigo.interop.v1.Test/Echo",
                &hello_request("default-trace"),
                RpcCallOptions::default(),
            )
            .await
            .map_err(|e| format!("rpc untraced echo failed: {e}"))?;
        let generated = reply.features.first().map_or("", String::as_str);
        if generated.len() != 16 || !generated.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(format!("rpc generated trace ID mismatch: {reply:?}"));
        }

        // 2. Structured error trailer.
        let err = client
            .unary_bytes(
                "/sigo.interop.v1.Test/Fail",
                Vec::new(),
                RpcCallOptions::default(),
            )
            .await
            .expect_err("expected Fail RPC error");
        match err {
            RpcError::Status {
                status,
                domain_code,
                message,
                details,
            } => {
                if status != StatusCode::PermissionDenied as i32
                    || domain_code != "approval_required"
                    || message != "Approval needed."
                    || details.get("reason").map(String::as_str) != Some("policy")
                {
                    return Err(format!(
                        "unexpected Fail trailer: {status} {domain_code} {message} {details:?}"
                    ));
                }
            }
            other => return Err(format!("unexpected Fail error variant: {other:?}")),
        }

        // 3. Server streaming.
        let mut stream = client
            .server_stream_bytes(
                "/sigo.interop.v1.Test/Stream",
                hello_request("ok").encode_to_vec(),
                RpcCallOptions::default(),
            )
            .await
            .map_err(|e| format!("rpc server stream failed: {e}"))?;
        let mut chunks = Vec::new();
        while let Some(reply) = stream
            .recv_response::<HelloResponse>()
            .await
            .map_err(|e| format!("rpc stream recv failed: {e}"))?
        {
            chunks.push((reply.protocol_version, reply.app_version));
        }
        if chunks != [(0, "ok".into()), (1, "ok".into()), (2, "ok".into())] {
            return Err(format!("rpc stream chunks mismatch: {chunks:?}"));
        }

        // 4. Server-initiated even push stream.
        let mut push = client
            .accept_server_stream()
            .await
            .ok_or("missing server push stream")?;
        if push.stream_id() % 2 != 0
            || push.header().method != "/sigo.interop.v1.Test/Push"
            || push.header().trace_id != "push-trace"
        {
            return Err(format!(
                "unexpected push stream id={} header={:?}",
                push.stream_id(),
                push.header()
            ));
        }
        let payload = push
            .recv_response::<HelloResponse>()
            .await
            .map_err(|e| e.to_string())?
            .ok_or("missing push payload")?;
        if payload.app_version != "early-push-payload" {
            return Err("push payload mismatch".into());
        }
        if push
            .recv_response_bytes()
            .await
            .map_err(|e| e.to_string())?
            .is_some()
        {
            return Err("expected push EOF".into());
        }

        // 5. Hard deadline enforced by the TS server.
        expect_peer_deadline_trailer(&session).await?;

        session.close("done");
        Ok(())
    }
}
