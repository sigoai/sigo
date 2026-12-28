//! The first Bot of a computer (ADR-0118) against the compiled `sigo`: the Host daemon announces it
//! without a Runtime, and the first message makes it.

use std::fs;
use std::os::unix::fs::PermissionsExt as _;
use std::path::Path;
use std::time::Duration;

use serde_json::Value;
use sigo_cli::daemon_rpc::CliDaemonClient;
use sigo_protocol::bots::v1::{
    BotsServiceClient, DeleteBotRequest, GetBotRequest, ListBotsRequest,
    SendFirstBotMessageRequest, StreamBotsRequest,
};
use sigo_rpc::RpcCallOptions;
use sigo_store::ensure_private_dir;

use super::runtime_host::{SpawnedDaemon, runtime_child_pids, temp_dir};

/// Only Codex is signed in. It answers every message the same way.
fn install_agents(root: &Path) {
    let bin = root.join("fake-bin");
    ensure_private_dir(&bin).unwrap();
    let signed_out = "#!/bin/sh\n[ \"$1\" = \"--version\" ] && echo 1.0.0 && exit 0\nexit 1\n";
    let codex = r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex 0.99.0"; exit 0; fi
if [ "$1" = "login" ]; then exit 0; fi
cat > /dev/null
echo '{"type":"thread.started","thread_id":"thread_1"}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"The build is green."}}'
echo '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1,"cached_input_tokens":0}}'
"#;
    for (name, script) in [
        ("claude", signed_out),
        ("agy", signed_out),
        ("antigravity", signed_out),
        ("codex", codex),
    ] {
        let path = bin.join(name);
        fs::write(&path, script).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let profile = format!("export PATH=\"{}:$PATH\"\n", bin.display());
    fs::write(root.join(".bash_profile"), profile).unwrap();
}

#[tokio::test]
async fn the_first_message_goes_from_an_announced_bot_to_an_answer() {
    let root = temp_dir("sigo-first-bot");
    let state_dir = root.join("state");
    ensure_private_dir(&state_dir).unwrap();
    install_agents(&root);
    let daemon = SpawnedDaemon::start(
        &root,
        &state_dir,
        &root.join("absent-core.sock"),
        &[("SHELL", "/bin/bash")],
    );
    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(3))
        .await
        .unwrap();
    let bots = BotsServiceClient::new(client.rpc().clone());

    // An open page is told of the first Bot, and no Runtime starts for that.
    let mut stream = bots
        .stream_bots(
            &StreamBotsRequest {
                protocol_version: 5,
                include_inbox: true,
                ..Default::default()
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let mut next = async || -> Value {
        let frame = tokio::time::timeout(Duration::from_secs(40), stream.recv())
            .await
            .expect("an event in time")
            .unwrap()
            .expect("the stream goes on");
        serde_json::from_str(&frame.event_json).unwrap()
    };
    assert_eq!(next().await["firstBot"]["name"], "Nova");
    let known = next().await;
    assert_eq!(known["firstBot"]["modelReadiness"]["state"], "ready");
    assert_eq!(known["firstBot"]["modelReadiness"]["codingPlan"], "codex");
    assert_eq!(runtime_child_pids(daemon.pid), Vec::<u32>::new());
    assert!(!state_dir.join("bots.sqlite").exists());

    let sent = bots
        .send_first_bot_message(
            &SendFirstBotMessageRequest {
                text: "Check the build".to_owned(),
                operation_id: "op_first".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let bot_id = sent.bot.unwrap().id;

    // The same stream goes on from the Runtime and shows the Bot.
    while next().await["bots"][0]["id"] != bot_id.as_str() {}
    let answer = async {
        loop {
            let request = GetBotRequest {
                bot_id: bot_id.clone(),
                protocol_version: 5,
            };
            let bot = bots
                .get_bot(&request, RpcCallOptions::default())
                .await
                .unwrap();
            let mut parts = bot.items.iter().flat_map(|item| &item.parts);
            if parts.any(|part| part.text == "The build is green.") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(25), answer)
        .await
        .expect("the Bot answers");

    // Without its only Bot the computer is as new.
    let delete = DeleteBotRequest { bot_id };
    bots.delete_bot(&delete, RpcCallOptions::default())
        .await
        .unwrap();
    loop {
        let event = next().await;
        if event["bots"] == serde_json::json!([]) {
            assert_eq!(event["firstBot"]["name"], "Nova");
            let readiness = &event["firstBot"]["modelReadiness"];
            // The Runtime says it once it looked at the plans itself.
            if !readiness.is_null() {
                break assert_eq!(readiness["state"], "ready");
            }
        }
    }
    client.close();
    daemon.stop();

    let daemon = SpawnedDaemon::start(
        &root,
        &state_dir,
        &root.join("absent-core.sock"),
        &[("SHELL", "/bin/bash")],
    );
    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(3))
        .await
        .unwrap();
    let list = BotsServiceClient::new(client.rpc().clone())
        .list_bots(&ListBotsRequest {}, RpcCallOptions::default())
        .await
        .unwrap();
    assert_eq!(list.bots, []);
    assert!(list.first_bot.is_some());
    assert_eq!(runtime_child_pids(daemon.pid), Vec::<u32>::new());
    client.close();
    daemon.stop();
    let _ = fs::remove_dir_all(&root);
}
