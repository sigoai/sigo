//! Integration tests for `sigo.bots.v1.BotsService` Delivery Proofs, read-only diff filtering,
//! DecisionCard superseding/settlement, and Live Preview preparation RPCs (SIGO-866).

mod common;

use std::fs;
use std::sync::Arc;
use std::time::Duration;

use common::{FakeActivity, TestAuthorizer, TestCaller, clock, open_state};
use sigo_bots::{BOT_CONVERSATION_PROTOCOL_VERSION, BotsRpc, LivePreview};
use sigo_channel::carrier::memory_carrier_pair;
use sigo_channel::limits::MAX_SECURE_CHANNEL_FRAME;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, BotAvatar, BotsServiceClient, BotsServiceServer, CreateBotRequest,
    CreateBotTaskRequest, GetBotRequest, GetProofDiffRequest, ListDeliveryProofsRequest,
    StreamBotsRequest, SubmitDeliveryProofRequest,
};
use sigo_rpc::{RpcCallOptions, RpcClient, RpcError, RpcRouter, StatusCode};
use sigo_types::error::codes;
use tokio::sync::watch;
use uuid::Uuid;

#[tokio::test]
async fn delivery_proofs_rpc_lifecycle_diff_preview_wake_and_settlement() {
    let state_dir = std::env::temp_dir().join(format!("sigo-rt-proofs-{}", Uuid::new_v4()));
    sigo_store::ensure_private_dir(&state_dir).unwrap();

    let activity = FakeActivity::new();
    let state = open_state(
        &state_dir,
        "env-proof-test",
        Some("Proof Mac"),
        &activity,
        Some(clock()),
        common::SavedSocket(None),
    )
    .await;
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
            .with_service(BotsServiceServer::new(BotsRpc::new(Arc::clone(&state)))),
    );
    let dispatch = router.spawn_dispatch(
        server_session,
        Arc::new(TestCaller {
            revocation: revocation_rx,
        }),
    );
    let rpc = RpcClient::new(client_session.clone());
    let bots = BotsServiceClient::new(rpc);

    // 1. Create Bot & Task.
    let created = bots
        .create_bot(
            &CreateBotRequest {
                name: "Iris".to_owned(),
                preset: "issue-to-pr".to_owned(),
                avatar: Some(BotAvatar { seed: 1, tone: 1 }),
                responsibility: "Ship fixes with proofs".to_owned(),
                runtime: "local".to_owned(),
                agent_driver: "claude-code".to_owned(),
                imports: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let bot_id = created.bot.unwrap().id;

    let task_resp = bots
        .create_bot_task(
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
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let task_val: serde_json::Value = serde_json::from_str(&task_resp.task_json).unwrap();
    let task_id = task_val["id"].as_str().unwrap().to_owned();

    for (task, payload, status, code, message) in [
        (
            task_id.as_str(),
            "{",
            StatusCode::InvalidArgument,
            codes::INVALID_REQUEST,
            "Invalid SubmitDeliveryProof payload_json.",
        ),
        (
            task_id.as_str(),
            "{}",
            StatusCode::InvalidArgument,
            codes::INVALID_REQUEST,
            "Delivery proof summary must contain 1..=10 items.",
        ),
        (
            " ",
            r#"{"summary":["Delivered"]}"#,
            StatusCode::InvalidArgument,
            codes::INVALID_REQUEST,
            "Invalid SubmitDeliveryProofRequest.",
        ),
        (
            "task_missing",
            r#"{"summary":["Delivered"]}"#,
            StatusCode::NotFound,
            codes::TASK_NOT_FOUND,
            "Task not found.",
        ),
    ] {
        let error = bots
            .submit_delivery_proof(
                &SubmitDeliveryProofRequest {
                    bot_id: bot_id.clone(),
                    task_id: task.to_owned(),
                    payload_json: payload.to_owned(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap_err();
        assert_status(error, status, code, message);
    }

    // Subscribe to StreamBots BEFORE submitting proof to confirm live events arrive.
    let mut stream = bots
        .stream_bots(
            &StreamBotsRequest {
                bot_id: bot_id.clone(),
                protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
                ..Default::default()
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let first_snap = tokio::time::timeout(Duration::from_secs(5), stream.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(first_snap.kind, "snapshot");
    assert!(first_snap.inbox.is_none(), "nobody asked for the Inbox");

    // A sidebar follows the Inbox on the same kind of stream.
    let mut sidebar = bots
        .stream_bots(
            &StreamBotsRequest {
                include_inbox: true,
                ..Default::default()
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let known = tokio::time::timeout(Duration::from_secs(5), sidebar.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap()
        .inbox
        .expect("the snapshot has the Inbox");
    assert!(known.reset);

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
        "terminalRef": { "environmentId": "env-1", "coreId": "core-1", "address": "w1:p2" },
        "prLabel": "PR #10812"
    });
    let submitted = bots
        .submit_delivery_proof(
            &SubmitDeliveryProofRequest {
                bot_id: bot_id.clone(),
                task_id: task_id.clone(),
                payload_json: payload_1.to_string(),
            },
            RpcCallOptions::default(),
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
        let ev = tokio::time::timeout(Duration::from_secs(5), stream.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        if ev.kind == "proof_updated" {
            saw_proof_updated = true;
            break;
        }
    }
    assert!(saw_proof_updated, "expected proof_updated stream event");

    // The task that now waits reaches the sidebar without another call, and unchanged entries do not.
    let mut waiting = None;
    for _ in 0..12 {
        let frame = tokio::time::timeout(Duration::from_secs(5), sidebar.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        if let Some(change) = frame.inbox {
            assert!(waiting.is_none(), "one change is sent once: {change:?}");
            waiting = Some(change);
        }
        if frame.kind == "bots_updated" {
            break;
        }
    }
    let waiting = waiting.expect("the Inbox changed");
    assert!(!waiting.reset);
    assert_eq!(waiting.entries_json.len(), 1);
    let entry: serde_json::Value = serde_json::from_str(&waiting.entries_json[0]).unwrap();
    assert_eq!(entry["taskId"], task_id.as_str());
    assert_eq!(entry["inboxGroup"], "attention");

    // 3. GetBot & ListDeliveryProofs both return the persisted proof.
    let fetched = bots
        .get_bot(
            &GetBotRequest {
                bot_id: bot_id.clone(),
                protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(fetched.proofs_json.len(), 1);

    let listed = bots
        .list_delivery_proofs(
            &ListDeliveryProofsRequest {
                bot_id: bot_id.clone(),
                task_id: task_id.clone(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(listed.proofs_json, [submitted.proof_json]);

    // 4. GetProofDiff supports full list, single-file filter, and returns proof_not_found on missing ID.
    let diff_all = bots
        .get_proof_diff(
            &GetProofDiffRequest {
                bot_id: bot_id.clone(),
                proof_id: proof_1_id.clone(),
                file_path: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(diff_all.files_json.len(), 2);

    let diff_one = bots
        .get_proof_diff(
            &GetProofDiffRequest {
                bot_id: bot_id.clone(),
                proof_id: proof_1_id.clone(),
                file_path: "src/pay.tsx".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(
        diff_one.files_json,
        [
            r#"{"path":"src/pay.tsx","status":"modified","add":10,"del":2,"diff":"@@ -1 +1 @@\n-a\n+b"}"#
        ]
    );

    let missing_diff = bots
        .get_proof_diff(
            &GetProofDiffRequest {
                bot_id: bot_id.clone(),
                proof_id: "proof_missing".to_owned(),
                file_path: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap_err();
    assert_status(
        missing_diff,
        StatusCode::NotFound,
        codes::PROOF_NOT_FOUND,
        "Delivery proof not found.",
    );

    // 5. Asleep previews require an explicit wake.
    let preview_bot = bot_id.parse().unwrap();
    let preview_proof = proof_1_id.parse().unwrap();
    let asleep = state
        .prepare_live_preview(&preview_bot, &preview_proof, false)
        .await
        .unwrap();
    assert_eq!(
        asleep,
        LivePreview::Asleep {
            note: Some("Environment idle".to_owned())
        }
    );

    let woken = state
        .prepare_live_preview(&preview_bot, &preview_proof, true)
        .await
        .unwrap();
    let LivePreview::Ready {
        proof_id,
        bot_id: owner,
        target_url,
        terminal_ref,
        ..
    } = woken
    else {
        panic!("expected ready preview, got {woken:?}");
    };
    assert_eq!(proof_id, preview_proof);
    assert_eq!(owner, preview_bot);
    assert_eq!(target_url, "http://127.0.0.1:4123/pay");
    let terminal = terminal_ref.unwrap();
    assert_eq!(terminal.core_id.as_str(), "core-1");
    assert_eq!(terminal.address, "w1:p2");

    // 6. Submitting a second Delivery Proof for the same task expires the first pending Delivery card
    //    and rejects SSRF targetUrl on PrepareLivePreview.
    let payload_2 = serde_json::json!({
        "summary": ["Second delivery with bad preview target"],
        "preview": {
            "state": "ready",
            "targetUrl": "http://169.254.169.254/latest/meta-data"
        }
    });
    let submitted_2 = bots
        .submit_delivery_proof(
            &SubmitDeliveryProofRequest {
                bot_id: bot_id.clone(),
                task_id: task_id.clone(),
                payload_json: payload_2.to_string(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let proof_2: serde_json::Value = serde_json::from_str(&submitted_2.proof_json).unwrap();
    let card_2: serde_json::Value = serde_json::from_str(&submitted_2.card_json).unwrap();
    let proof_2_id = proof_2["id"].as_str().unwrap().to_owned();
    let card_2_id = card_2["id"].as_str().unwrap().to_owned();

    let ssrf = state
        .prepare_live_preview(&preview_bot, &proof_2_id.parse().unwrap(), false)
        .await
        .unwrap();
    assert_eq!(ssrf, LivePreview::InvalidTarget);

    // Confirm card 1 was expired and approving card 2 marks the task `done`.
    let fetched_2 = bots
        .get_bot(
            &GetBotRequest {
                bot_id: bot_id.clone(),
                protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
            },
            RpcCallOptions::default(),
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

    let approved = bots
        .answer_decision_card(
            &AnswerDecisionCardRequest {
                bot_id: bot_id.clone(),
                card_id: card_2_id,
                expected_version: 1,
                answer_json: serde_json::json!({ "decision": "approve_merge" }).to_string(),
                device_label: "iPhone".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(approved.ok);
    let done_task: serde_json::Value = serde_json::from_str(&approved.task_json).unwrap();
    assert_eq!(done_task["status"], "done");

    drop(stream);
    let _ = revocation.send(true);
    dispatch.abort();
    client_session.close("test done");
    state.shutdown();
    let _ = fs::remove_dir_all(&state_dir);
}

fn assert_status(error: RpcError, expected: StatusCode, code: &str, text: &str) {
    let RpcError::Status {
        status,
        domain_code,
        message,
        details,
    } = error
    else {
        panic!("expected RPC status, got {error:?}");
    };
    assert_eq!(status, expected as i32);
    assert_eq!(domain_code, code);
    assert_eq!(message, text);
    assert!(details.is_empty());
}
