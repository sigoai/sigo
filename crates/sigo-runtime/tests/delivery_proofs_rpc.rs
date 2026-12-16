//! Integration tests for `sigo.bots.v1.BotsService` Delivery Proofs, read-only diff filtering,
//! DecisionCard superseding/settlement, and Live Preview preparation RPCs (SIGO-866).

use std::fs;
use std::time::Duration;

use prost::Message;
use sigo_channel::error::RpcError;
use sigo_channel::rpc::{RpcClient, StatusCode};
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, AnswerDecisionCardResponse, BotAvatar, CreateBotRequest,
    CreateBotResponse, CreateBotTaskRequest, CreateBotTaskResponse, GetBotRequest, GetBotResponse,
    GetProofDiffRequest, GetProofDiffResponse, ListDeliveryProofsRequest,
    ListDeliveryProofsResponse, StreamBotsRequest, StreamBotsResponse, SubmitDeliveryProofRequest,
    SubmitDeliveryProofResponse,
};
use sigo_protocol::{
    DOMAIN_CODE_PROOF_NOT_FOUND, METHOD_BOTS_ANSWER_DECISION, METHOD_BOTS_CREATE,
    METHOD_BOTS_CREATE_TASK, METHOD_BOTS_GET, METHOD_BOTS_GET_PROOF_DIFF,
    METHOD_BOTS_LIST_DELIVERY_PROOFS, METHOD_BOTS_STREAM, METHOD_BOTS_SUBMIT_DELIVERY_PROOF,
    METHOD_RUNTIME_INTERNAL_DRAIN, METHOD_RUNTIME_INTERNAL_PREPARE_PREVIEW,
};
use sigo_runtime::presets::BOT_CONVERSATION_PROTOCOL_VERSION;
use sigo_runtime::{
    RuntimeHostConfig, RuntimePreparePreviewRequest, RuntimePreparePreviewResponse,
    serve_runtime_unix_stream,
};
use tokio::net::UnixStream;
use uuid::Uuid;

#[tokio::test]
async fn delivery_proofs_rpc_lifecycle_diff_preview_wake_and_settlement() {
    let state_dir = std::env::temp_dir().join(format!("sigo-rt-proofs-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&state_dir).unwrap();

    let (server_sock, client_sock) = UnixStream::pair().unwrap();
    let server_task = tokio::spawn(serve_runtime_unix_stream(
        server_sock,
        RuntimeHostConfig {
            state_dir: state_dir.clone(),
            environment_id: "env-proof-test".to_owned(),
            environment_name: Some("Proof Mac".to_owned()),
        },
    ));

    let client_session = MuxSession::open_local_unix(
        client_sock,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .unwrap();
    let rpc = RpcClient::new(client_session.clone());

    // 1. Create Bot & Task.
    let created: CreateBotResponse = rpc
        .unary(
            METHOD_BOTS_CREATE,
            &CreateBotRequest {
                name: "Iris".to_owned(),
                preset: "issue-to-pr".to_owned(),
                avatar: Some(BotAvatar { seed: 1, tone: 1 }),
                responsibility: "Ship fixes with proofs".to_owned(),
                runtime: "local".to_owned(),
                agent_driver: "claude-code".to_owned(),
                imports: None,
            },
            Default::default(),
        )
        .await
        .unwrap();
    let bot_id = created.bot.unwrap().id;

    let task_resp: CreateBotTaskResponse = rpc
        .unary(
            METHOD_BOTS_CREATE_TASK,
            &CreateBotTaskRequest {
                bot_id: bot_id.clone(),
                title: "Safari pay button unresponsive".to_owned(),
                source: "conversation".to_owned(),
                acceptance_criteria: vec!["Opens within 300 ms".to_owned()],
                has_start_session: true,
                start_session: false,
                command: String::new(),
                cwd: String::new(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    let task_val: serde_json::Value = serde_json::from_str(&task_resp.task_json).unwrap();
    let task_id = task_val["id"].as_str().unwrap().to_owned();

    // Subscribe to StreamBots BEFORE submitting proof to confirm live events arrive.
    let mut stream = rpc
        .server_stream_bytes(
            METHOD_BOTS_STREAM,
            StreamBotsRequest {
                bot_id: bot_id.clone(),
                protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
            }
            .encode_to_vec(),
            Default::default(),
        )
        .await
        .unwrap();
    let first_raw = tokio::time::timeout(Duration::from_secs(5), stream.recv_response_bytes())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let first_snap = StreamBotsResponse::decode(first_raw.as_slice()).unwrap();
    assert_eq!(first_snap.kind, "snapshot");

    // 2. Submit Delivery Proof with asleep Live Preview & 2 files.
    let payload_1 = serde_json::json!({
        "elapsedMs": 18 * 60_000,
        "summary": ["Trigger on pointerup instead of click"],
        "criteria": [{ "id": "ac_1", "text": "Opens within 300 ms", "status": "verified", "note": "e2e" }],
        "checks": ["Unit tests 412 passed"],
        "media": [{ "id": "shot_1", "kind": "screenshot", "label": "Safari", "mimeType": "image/png" }],
        "preview": {
            "state": "asleep",
            "title": "Live preview · pay-41",
            "note": "Environment idle",
            "targetUrl": "http://127.0.0.1:4123/pay",
            "environmentKind": "cloud",
            "wakeEstimateSeconds": 5
        },
        "files": [
            { "path": "src/pay.tsx", "status": "modified", "add": 10, "del": 2, "diff": "@@ -1 +1 @@\n-a\n+b" },
            { "path": "assets/badge.png", "status": "binary", "add": 0, "del": 0, "binary": true }
        ],
        "prLabel": "PR #10812"
    });
    let submitted: SubmitDeliveryProofResponse = rpc
        .unary(
            METHOD_BOTS_SUBMIT_DELIVERY_PROOF,
            &SubmitDeliveryProofRequest {
                bot_id: bot_id.clone(),
                task_id: task_id.clone(),
                payload_json: payload_1.to_string(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    let proof_1: serde_json::Value = serde_json::from_str(&submitted.proof_json).unwrap();
    let card_1: serde_json::Value = serde_json::from_str(&submitted.card_json).unwrap();
    let task_1: serde_json::Value = serde_json::from_str(&submitted.task_json).unwrap();
    let proof_1_id = proof_1["id"].as_str().unwrap().to_owned();
    assert_eq!(proof_1["elapsedLabel"], "18m elapsed");
    assert_eq!(proof_1["additions"], 10);
    assert_eq!(proof_1["deletions"], 2);
    assert_eq!(proof_1["totalFiles"], 2);
    assert_eq!(card_1["kind"], "delivery");
    assert_eq!(card_1["status"], "pending");
    assert_eq!(task_1["status"], "needs_you");

    // Verify stream emitted proof_updated + decision_card_updated.
    let mut saw_proof_updated = false;
    for _ in 0..8 {
        let raw = tokio::time::timeout(Duration::from_secs(5), stream.recv_response_bytes())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let ev = StreamBotsResponse::decode(raw.as_slice()).unwrap();
        if ev.kind == "proof_updated" {
            saw_proof_updated = true;
            break;
        }
    }
    assert!(saw_proof_updated, "expected proof_updated stream event");

    // 3. GetBot & ListDeliveryProofs both return the persisted proof.
    let fetched: GetBotResponse = rpc
        .unary(
            METHOD_BOTS_GET,
            &GetBotRequest {
                bot_id: bot_id.clone(),
                protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(fetched.proofs_json.len(), 1);

    let listed: ListDeliveryProofsResponse = rpc
        .unary(
            METHOD_BOTS_LIST_DELIVERY_PROOFS,
            &ListDeliveryProofsRequest {
                bot_id: bot_id.clone(),
                task_id: task_id.clone(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(listed.proofs_json.len(), 1);

    // 4. GetProofDiff supports full list, single-file filter, and returns proof_not_found on missing ID.
    let diff_all: GetProofDiffResponse = rpc
        .unary(
            METHOD_BOTS_GET_PROOF_DIFF,
            &GetProofDiffRequest {
                bot_id: bot_id.clone(),
                proof_id: proof_1_id.clone(),
                file_path: String::new(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(diff_all.files_json.len(), 2);

    let diff_one: GetProofDiffResponse = rpc
        .unary(
            METHOD_BOTS_GET_PROOF_DIFF,
            &GetProofDiffRequest {
                bot_id: bot_id.clone(),
                proof_id: proof_1_id.clone(),
                file_path: "src/pay.tsx".to_owned(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(diff_one.files_json.len(), 1);

    let missing_diff = rpc
        .unary::<GetProofDiffRequest, GetProofDiffResponse>(
            METHOD_BOTS_GET_PROOF_DIFF,
            &GetProofDiffRequest {
                bot_id: bot_id.clone(),
                proof_id: "proof_missing".to_owned(),
                file_path: String::new(),
            },
            Default::default(),
        )
        .await
        .unwrap_err();
    match missing_diff {
        RpcError::Status {
            status,
            domain_code,
            ..
        } => {
            assert_eq!(status, StatusCode::NotFound as i32);
            assert_eq!(domain_code, DOMAIN_CODE_PROOF_NOT_FOUND);
        }
        other => panic!("expected proof_not_found, got {other:?}"),
    }

    // 5. Internal PrepareLivePreview: asleep without wake -> refused; with wake -> transitions to ready!
    let asleep_raw = rpc
        .unary_bytes(
            METHOD_RUNTIME_INTERNAL_PREPARE_PREVIEW,
            serde_json::to_vec(&RuntimePreparePreviewRequest {
                bot_id: bot_id.clone(),
                proof_id: proof_1_id.clone(),
                wake: false,
            })
            .unwrap(),
            Default::default(),
        )
        .await
        .unwrap();
    let asleep: RuntimePreparePreviewResponse = serde_json::from_slice(&asleep_raw).unwrap();
    assert!(!asleep.ok);
    assert_eq!(asleep.reason.as_deref(), Some("asleep"));

    let woken_raw = rpc
        .unary_bytes(
            METHOD_RUNTIME_INTERNAL_PREPARE_PREVIEW,
            serde_json::to_vec(&RuntimePreparePreviewRequest {
                bot_id: bot_id.clone(),
                proof_id: proof_1_id.clone(),
                wake: true,
            })
            .unwrap(),
            Default::default(),
        )
        .await
        .unwrap();
    let woken: RuntimePreparePreviewResponse = serde_json::from_slice(&woken_raw).unwrap();
    assert!(woken.ok);
    assert_eq!(
        woken.target_url.as_deref(),
        Some("http://127.0.0.1:4123/pay")
    );

    // 6. Submitting a second Delivery Proof for the same task expires the first pending Delivery card
    //    and rejects SSRF targetUrl on PrepareLivePreview.
    let payload_2 = serde_json::json!({
        "summary": ["Second delivery with bad preview target"],
        "preview": {
            "state": "ready",
            "targetUrl": "http://169.254.169.254/latest/meta-data"
        }
    });
    let submitted_2: SubmitDeliveryProofResponse = rpc
        .unary(
            METHOD_BOTS_SUBMIT_DELIVERY_PROOF,
            &SubmitDeliveryProofRequest {
                bot_id: bot_id.clone(),
                task_id: task_id.clone(),
                payload_json: payload_2.to_string(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    let proof_2: serde_json::Value = serde_json::from_str(&submitted_2.proof_json).unwrap();
    let card_2: serde_json::Value = serde_json::from_str(&submitted_2.card_json).unwrap();
    let proof_2_id = proof_2["id"].as_str().unwrap().to_owned();
    let card_2_id = card_2["id"].as_str().unwrap().to_owned();

    let ssrf_raw = rpc
        .unary_bytes(
            METHOD_RUNTIME_INTERNAL_PREPARE_PREVIEW,
            serde_json::to_vec(&RuntimePreparePreviewRequest {
                bot_id: bot_id.clone(),
                proof_id: proof_2_id,
                wake: false,
            })
            .unwrap(),
            Default::default(),
        )
        .await
        .unwrap();
    let ssrf: RuntimePreparePreviewResponse = serde_json::from_slice(&ssrf_raw).unwrap();
    assert!(!ssrf.ok);
    assert_eq!(ssrf.reason.as_deref(), Some("invalid_target"));

    // Confirm card 1 was expired and approving card 2 marks the task `done`.
    let fetched_2: GetBotResponse = rpc
        .unary(
            METHOD_BOTS_GET,
            &GetBotRequest {
                bot_id: bot_id.clone(),
                protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
            },
            Default::default(),
        )
        .await
        .unwrap();
    let parsed_cards: Vec<serde_json::Value> = fetched_2
        .decision_cards_json
        .iter()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    let card_1_after = parsed_cards
        .iter()
        .find(|c| c["id"] == card_1["id"])
        .unwrap();
    assert_eq!(card_1_after["status"], "expired");

    let approved: AnswerDecisionCardResponse = rpc
        .unary(
            METHOD_BOTS_ANSWER_DECISION,
            &AnswerDecisionCardRequest {
                bot_id: bot_id.clone(),
                card_id: card_2_id,
                expected_version: 1,
                answer_json: serde_json::json!({ "decision": "approve_merge" }).to_string(),
                device_label: "iPhone".to_owned(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(approved.ok);
    let done_task: serde_json::Value = serde_json::from_str(&approved.task_json).unwrap();
    assert_eq!(done_task["status"], "done");

    drop(stream);
    let _ = rpc
        .unary_bytes(
            METHOD_RUNTIME_INTERNAL_DRAIN,
            Vec::new(),
            Default::default(),
        )
        .await;
    server_task.await.unwrap().unwrap();
    client_session.close("test done");
    let _ = fs::remove_dir_all(&state_dir);
}
