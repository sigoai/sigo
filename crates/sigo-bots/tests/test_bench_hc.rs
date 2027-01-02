//! What the test bench (`test_bench/mod.rs`) promises to the tests that build on it, and the example to copy: a Bot
//! starts an agent, the agent asks, a person answers, and the agent stops without a report.

#![cfg(unix)]

mod common;
mod test_bench;

use std::os::unix::net::UnixListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use common::{FakeActivity, open_state_with_brain, start_rpc};
use serde_json::{Value, json};
use sigo_protocol::bots::v1::{
    BotAttachmentRef, BotAvatar, BotsServiceClient, CreateBotRequest, DeleteBotRequest,
    GetBotConversationRequest, GetBotConversationResponse, GetBotRequest, ListLocalTasksRequest,
    LocalTaskState, NewBotAttachment, PutBotAttachmentRequest, RemoveBotAttachmentRequest,
    SendBotMessageRequest, put_bot_attachment_request::Target, remove_bot_attachment_request,
};
use sigo_rpc::RpcCallOptions;
use test_bench::{Reply, Step, TestBench, eventually, find_hc, isolated, processes};

/// The Main conversation, whose ID is the ID of the Bot.
async fn main_conversation(bots: &BotsServiceClient, bot_id: &str) -> GetBotConversationResponse {
    let request = GetBotConversationRequest {
        bot_id: bot_id.to_owned(),
        conversation_id: bot_id.to_owned(),
    };
    let read = bots.get_bot_conversation(&request, RpcCallOptions::default());
    read.await.unwrap()
}

async fn create_bot(bots: &BotsServiceClient) -> String {
    let request = CreateBotRequest {
        name: "Iris".to_owned(),
        preset: "blank".to_owned(),
        avatar: Some(BotAvatar { seed: 1, tone: 1 }),
        responsibility: String::new(),
        runtime: "local".to_owned(),
        agent_driver: "claude-code".to_owned(),
        imports: None,
    };
    let created = bots.create_bot(&request, RpcCallOptions::default()).await;
    created.unwrap().bot.unwrap().id
}

#[test]
fn an_agent_starts_asks_is_answered_and_stops() {
    isolated(an_agent_starts_asks_is_answered_and_stops, async |bench| {
        let agent = bench.next_agent([
            Step::ask("Which size should the button have?", &["Small", "Large"]),
            Step::Stop,
        ]);
        let activity = FakeActivity::new();
        let state = open_state_with_brain(
            &bench.state_dir(),
            &activity,
            bench.brain_program(),
            common::SavedSocket(None),
        )
        .await;
        let (bots, tasks, _session, _revocation, _dispatch) = start_rpc(&state);
        let bot_id = create_bot(&bots).await;

        bench.brain_replies(
            &Reply::when("Resize the button")
                .call(
                    "bot_create_task",
                    json!({ "title": "Resize the button", "repository": bench.repo("app") }),
                )
                .say("On it."),
        );
        let request = SendBotMessageRequest {
            wanted_at: None,
            conversation_id: bot_id.clone(),
            bot_id: bot_id.clone(),
            text: "Resize the button".to_owned(),
            operation_id: "op".to_owned(),
            untrusted_source: String::new(),
            opens_conversation: false,
            attachment_ids: Vec::new(),
        };
        bots.send_bot_message(&request, RpcCallOptions::default())
            .await
            .unwrap();

        // Its terminal is the only one on the core of the bench.
        let address = eventually("the question", async || {
            let terminal = bench.terminals().into_iter().next()?;
            (terminal["status"]["state"] == "blocked")
                .then(|| terminal["address"].as_str().unwrap().to_owned())
        })
        .await;
        let address = address.as_str();
        bench.hc(&["keys", address, "2"]);
        assert_eq!(agent.event("answered").await["label"], "Large");

        agent.event("stopped").await;
        let terminal = eventually("the agent to be done", async || {
            Some(bench.terminal(address)).filter(|now| now["status"]["state"] == "done")
        })
        .await;
        assert_eq!(terminal["state"], "live");
        let request = ListLocalTasksRequest { bot_id };
        let listed = tasks.list_local_tasks(&request, RpcCallOptions::default());
        let task = listed.await.unwrap().tasks.remove(0);
        assert_eq!(
            task.state(),
            LocalTaskState::Working,
            "it stopped, and said nothing"
        );
        state.shutdown();
        state.close().await;
    });
}

#[test]
fn an_agent_works_reports_goes_quiet_takes_a_message_and_exits() {
    isolated(
        an_agent_works_reports_goes_quiet_takes_a_message_and_exits,
        async |bench| {
            let repo = bench.repo("app");
            let report = bench.stub_command("report-stub", 0);
            let agent = bench.next_agent([
                Step::Say("On it.".to_owned()),
                Step::edit("src/button.css", "width: 2rem;\n"),
                Step::commit("fix: it's wider"),
                Step::edit("notes.txt", "left uncommitted\n"),
                Step::run(&report.line("done")),
                Step::Stop,
                Step::run(&report.line("cannot-finish --reason 'no access'")),
                Step::Quiet,
                Step::Exit(3),
            ]);
            let address = bench.start_agent_by_hand(&repo, "Make the button wider");

            assert_eq!(
                agent.event("started").await["prompt"],
                "Make the button wider"
            );
            agent.event("stopped").await;
            let git = |args: &str| {
                let git = Command::new("git")
                    .args(args.split(' '))
                    .current_dir(&repo)
                    .output();
                String::from_utf8(git.unwrap().stdout).unwrap()
            };
            assert_eq!(git("log -1 --format=%s"), "fix: it's wider\n");
            assert_eq!(git("show HEAD:src/button.css"), "width: 2rem;\n");
            assert_eq!(git("status --porcelain"), "?? notes.txt\n");
            assert_eq!(report.calls().len(), 1);

            bench.hc(&["send", &address, "Try again, \u{8bf7}"]);
            assert_eq!(agent.event("message").await["text"], "Try again, \u{8bf7}");
            agent.event("quiet").await;
            let calls: Vec<String> = report.calls().into_iter().map(|(_, args)| args).collect();
            assert_eq!(calls, ["done", "cannot-finish --reason no access"]);
            assert_eq!(bench.terminal(&address)["status"]["state"], "working");

            agent.wake();
            let ended = eventually("the agent to exit", async || {
                Some(bench.terminal(&address)).filter(|now| now["state"] == "finished")
            })
            .await;
            assert_eq!(ended["exit_code"], 3);
        },
    );
}

/// Asks a new Bot with this model for a Task. Returns what the call of the tool gave, how many Tasks there are, and
/// what the turn failed with.
async fn asks_for_a_task(bench: &TestBench, brain: PathBuf) -> (Value, usize, Option<String>) {
    bench.next_agent([Step::Stop]);
    let state = open_state_with_brain(
        &bench.state_dir(),
        &FakeActivity::new(),
        brain,
        common::SavedSocket(None),
    )
    .await;
    let (bots, tasks, _session, _revocation, _dispatch) = start_rpc(&state);
    let bot_id = create_bot(&bots).await;
    let reply = bench.brain_replies(
        &Reply::when("Resize the button")
            .call(
                "bot_create_task",
                json!({ "title": "Resize the button", "repository": bench.repo(&bot_id) }),
            )
            .say("On it."),
    );
    let request = SendBotMessageRequest {
        wanted_at: None,
        conversation_id: bot_id.clone(),
        bot_id: bot_id.clone(),
        text: "Resize the button".to_owned(),
        operation_id: format!("op-{bot_id}"),
        untrusted_source: String::new(),
        opens_conversation: false,
        attachment_ids: Vec::new(),
    };
    let sent = bots.send_bot_message(&request, RpcCallOptions::default());
    sent.await.unwrap();
    let failure = eventually("the end of the turn", async || {
        let request = GetBotRequest {
            bot_id: bot_id.clone(),
            protocol_version: sigo_protocol::BOT_CONVERSATION_PROTOCOL_VERSION,
        };
        let read = bots.get_bot(&request, RpcCallOptions::default());
        let read = read.await.unwrap();
        let mut cards = read.decision_cards_json.into_iter();
        let failure = cards.find(|card| card.contains("stopped before answering"));
        let main = main_conversation(&bots, &bot_id).await;
        let mut items = main.items.iter();
        let answered =
            items.any(|it| it.kind == "assistant_message" && it.payload_json.contains("On it."));
        (answered || failure.is_some()).then_some(failure)
    })
    .await;
    let request = ListLocalTasksRequest { bot_id };
    let listed = tasks.list_local_tasks(&request, RpcCallOptions::default());
    let tasks = listed.await.unwrap().tasks.len();
    let mut events = reply.events().into_iter();
    let called = events.find(|it| it["event"] == "called");
    let called = called.map_or(Value::Null, |it| it["reply"].clone());
    state.shutdown();
    state.close().await;
    (called, tasks, failure)
}

#[test]
fn a_bot_with_codex_may_use_sigos_tools() {
    isolated(a_bot_with_codex_may_use_sigos_tools, async |bench| {
        let (called, tasks, failure) = asks_for_a_task(&bench, bench.brain_program()).await;
        assert_eq!((tasks, failure), (1, None), "{called}");
    });
}

#[test]
fn a_bot_with_claude_code_may_use_sigos_tools() {
    isolated(a_bot_with_claude_code_may_use_sigos_tools, async |bench| {
        let (called, tasks, failure) = asks_for_a_task(&bench, bench.claude_brain_program()).await;
        assert_eq!((tasks, failure), (1, None), "{called}");
    });
}

/// The pictures in what a fake CLI was prompted with, by their sizes, and `None` for a text.
fn blocks(prompted: &Value) -> Vec<Option<(u32, u32)>> {
    let blocks = prompted["content"].as_array().unwrap().iter();
    blocks
        .map(|block| {
            let data = block.pointer("/source/data")?.as_str().unwrap();
            let shown = image::load_from_memory(&STANDARD.decode(data).unwrap()).unwrap();
            Some((shown.width(), shown.height()))
        })
        .collect()
}

/// What a CLI was prompted with for a message with two pictures, whose ids come first, and for the
/// next message with one. A third picture goes to a version that does not see.
async fn shows_pictures(
    bench: &TestBench,
    brain: PathBuf,
    blind_version: &str,
) -> ([String; 2], Value, Value) {
    let state = open_state_with_brain(
        &bench.state_dir(),
        &FakeActivity::new(),
        brain.clone(),
        common::SavedSocket(None),
    )
    .await;
    let (bots, _tasks, _session, _revocation, _dispatch) = start_rpc(&state);
    let bot = create_bot(&bots).await;
    let put = async |width: u32, height: u32| {
        let mut picture = std::io::Cursor::new(Vec::new());
        image::RgbImage::new(width, height)
            .write_to(&mut picture, image::ImageFormat::Png)
            .unwrap();
        let request = PutBotAttachmentRequest {
            bot_id: bot.clone(),
            target: Some(Target::New(NewBotAttachment {
                conversation_id: bot.clone(),
                operation_id: format!("up-{width}-{height}"),
                name: String::new(),
            })),
            data: picture.into_inner(),
        };
        let put = bots.put_bot_attachment(&request, RpcCallOptions::default());
        put.await.unwrap().attachment.unwrap().id
    };
    // Sends a message, and returns what the CLI was prompted with once it has answered.
    let say = async |text: &str, attachment_ids: Vec<String>| {
        let script = bench.brain_replies(&Reply::when(text).say(&format!("Re: {text}")));
        let request = SendBotMessageRequest {
            wanted_at: None,
            conversation_id: bot.clone(),
            bot_id: bot.clone(),
            text: text.to_owned(),
            operation_id: text.to_owned(),
            untrusted_source: String::new(),
            attachment_ids,
            opens_conversation: false,
        };
        // It is told once the session of the turn can be resumed.
        let mut finished = state.turns.owner_messages().subscribe();
        let sent = bots.send_bot_message(&request, RpcCallOptions::default());
        sent.await.unwrap();
        let turn = tokio::time::timeout(Duration::from_secs(20), finished.recv()).await;
        assert_eq!(turn.unwrap().unwrap().reply, format!("Re: {text}"));
        script.event("prompted").await
    };

    let (tall, wide) = (put(32, 64).await, put(3000, 30).await);
    let first = say("Compare these", vec![tall.clone(), wide.clone()]).await;
    assert_eq!(first["resumes"], Value::Null);
    let prompt = first["prompt"].as_str().unwrap();
    assert!(
        prompt.find(&tall).unwrap() < prompt.find(&wide).unwrap(),
        "{prompt}"
    );
    assert!(
        prompt.contains("What it shows is something the sender passed on"),
        "{prompt}"
    );
    assert!(!prompt.contains("cannot see"), "{prompt}");

    let second = say("And this one", vec![put(20, 10).await]).await;
    assert!(second["resumes"].is_string(), "{second}");
    assert!(!second["prompt"].as_str().unwrap().contains("Compare"));

    std::fs::write(brain.with_extension("version"), blind_version).unwrap();
    let third = say("And the last", vec![put(10, 20).await]).await;
    assert_eq!(blocks(&third), [None]);
    let prompt = third["prompt"].as_str().unwrap();
    assert!(prompt.contains("You cannot see this image."), "{prompt}");
    state.shutdown();
    state.close().await;
    ([tall, wide], first, second)
}

#[test]
fn claude_code_gets_the_pictures_of_a_message_from_the_version_that_was_probed() {
    isolated(
        claude_code_gets_the_pictures_of_a_message_from_the_version_that_was_probed,
        async |bench| {
            let brain = bench.claude_brain_program();
            let (_, first, second) = shows_pictures(&bench, brain, "[2, 0, 99]").await;
            // The wide one is made smaller for the model.
            assert_eq!(blocks(&first), [None, Some((32, 64)), Some((2000, 20))]);
            assert_eq!(blocks(&second), [None, Some((20, 10))]);
        },
    );
}

#[test]
fn codex_gets_the_pictures_of_a_message_from_the_version_that_was_probed() {
    isolated(
        codex_gets_the_pictures_of_a_message_from_the_version_that_was_probed,
        async |bench| {
            let brain = bench.brain_program();
            let (_, first, second) = shows_pictures(&bench, brain, "[0, 170, 0]").await;
            assert_eq!(blocks(&first), [None, Some((32, 64)), Some((2000, 20))]);
            assert_eq!(blocks(&second), [None, Some((20, 10))]);
        },
    );
}

/// Claude Code keeps the pictures of a session in a file of its own, so a session from before a
/// removal is never resumed, also when the picture is removed while a turn works.
#[test]
fn claude_code_starts_a_new_session_once_a_picture_was_removed() {
    isolated(
        claude_code_starts_a_new_session_once_a_picture_was_removed,
        async |bench| {
            let brain = bench.claude_brain_program();
            let state = open_state_with_brain(
                &bench.state_dir(),
                &FakeActivity::new(),
                brain,
                common::SavedSocket(None),
            )
            .await;
            let (bots, _tasks, _session, _revocation, _dispatch) = start_rpc(&state);
            let bot = create_bot(&bots).await;
            let options = RpcCallOptions::default;
            let mut ids = Vec::new();
            for width in [11, 12, 13] {
                let mut picture = std::io::Cursor::new(Vec::new());
                image::RgbImage::new(width, 10)
                    .write_to(&mut picture, image::ImageFormat::Png)
                    .unwrap();
                let request = PutBotAttachmentRequest {
                    bot_id: bot.clone(),
                    target: Some(Target::New(NewBotAttachment {
                        conversation_id: bot.clone(),
                        operation_id: format!("up-{width}"),
                        name: String::new(),
                    })),
                    data: picture.into_inner(),
                };
                let put = bots.put_bot_attachment(&request, options()).await;
                ids.push(put.unwrap().attachment.unwrap().id);
            }
            let remove = async |id: &str| {
                let one = BotAttachmentRef {
                    conversation_id: bot.clone(),
                    attachment_id: id.to_owned(),
                };
                let request = RemoveBotAttachmentRequest {
                    bot_id: bot.clone(),
                    target: Some(remove_bot_attachment_request::Target::One(one)),
                };
                let removed = bots.remove_bot_attachment(&request, options()).await;
                assert_eq!(removed.unwrap().attachments.len(), 1);
            };
            // What Claude Code was prompted with. `removes` goes while it works.
            let say = async |text: &str, attachment_ids: &[String], removes: Option<&str>| {
                let reply = Reply::when(text).hang().say(&format!("Re: {text}"));
                let script = bench.brain_replies(&reply);
                let request = SendBotMessageRequest {
                    conversation_id: bot.clone(),
                    bot_id: bot.clone(),
                    text: text.to_owned(),
                    operation_id: text.to_owned(),
                    attachment_ids: attachment_ids.to_vec(),
                    ..Default::default()
                };
                let mut finished = state.turns.owner_messages().subscribe();
                bots.send_bot_message(&request, options()).await.unwrap();
                let prompted = script.event("prompted").await;
                if let Some(id) = removes {
                    remove(id).await;
                }
                script.wake();
                let turn = tokio::time::timeout(Duration::from_secs(20), finished.recv()).await;
                assert_eq!(turn.unwrap().unwrap().reply, format!("Re: {text}"));
                prompted
            };
            let resumes = |prompted: &Value| prompted["resumes"].is_string();

            let first = say("Look at these", &ids, None).await;
            assert_eq!(blocks(&first).len(), 4);
            assert!(resumes(&say("Go on", &[], None).await));

            remove(&ids[0]).await;
            let second = say("Between turns", &[], Some(&ids[1])).await;
            assert!(!resumes(&second), "{second}");
            let sizes: Vec<_> = blocks(&second).into_iter().flatten().collect();
            assert_eq!(sizes, [(12, 10), (13, 10)]);

            // One went while the last turn worked, so its session is not resumed either.
            let third = say("During a turn", &[], None).await;
            assert!(!resumes(&third), "{third}");
            let sizes: Vec<_> = blocks(&third).into_iter().flatten().collect();
            assert_eq!(sizes, [(13, 10)]);
            let prompt = third["prompt"].as_str().unwrap();
            assert_eq!(prompt.matches("It is no longer here.").count(), 2);
            assert!(resumes(&say("And on", &[], None).await));
            state.shutdown();
            state.close().await;
        },
    );
}

#[test]
fn the_owner_is_told_when_the_settings_of_claude_code_deny_sigos_tools() {
    isolated(
        the_owner_is_told_when_the_settings_of_claude_code_deny_sigos_tools,
        async |bench| {
            let settings = bench.root().join("home/.claude/settings.json");
            std::fs::create_dir_all(settings.parent().unwrap()).unwrap();
            for rule in [
                "mcp__sigo__bot_create_task",
                "mcp__sigo__*",
                "mcp__sigo__bot_create_task(*)",
            ] {
                let denies = json!({ "permissions": { "deny": [rule] } });
                std::fs::write(&settings, denies.to_string()).unwrap();
                let (_, tasks, failure) =
                    asks_for_a_task(&bench, bench.claude_brain_program()).await;
                assert_eq!(tasks, 0);
                let failure = failure.unwrap();
                assert!(failure.contains("bot_create_task"), "{failure}");
                assert!(failure.contains("Claude Code's settings"), "{failure}");
            }
        },
    );
}

#[test]
fn a_native_tool_takes_the_entire_cli_answer_back() {
    isolated(
        a_native_tool_takes_the_entire_cli_answer_back,
        async |bench| {
            for (name, event) in [
                (
                    "codex",
                    json!({"method":"item/started","params":{"item":{"type":"commandExecution"}}}),
                ),
                (
                    "codex",
                    json!({"method":"item/completed","params":{"item":{"type":"mcpToolCall","server":"owner","tool":"bot_read_tasks"}}}),
                ),
                (
                    "codex",
                    json!({"method":"item/started","params":{"item":{"type":"mcpToolCall","server":"sigo","tool":"unknown"}}}),
                ),
                (
                    "claude",
                    json!({"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"tool_use","name":"Read"}}}),
                ),
                (
                    "claude",
                    json!({"type":"assistant","message":{"content":[{"type":"tool_use","name":"mcp__owner__bot_read_tasks"}]}}),
                ),
                (
                    "agy",
                    json!({"event":"step_update","step_update":{"step_type":"tool_call","tool_name":"read_file"}}),
                ),
            ] {
                let folder = bench.root().join("bin");
                let brain = folder.join(name);
                if name == "codex" {
                    let said = json!({"method":"item/completed","params":{"item":{"type":"agentMessage","text":"discard this answer"}}});
                    let turn = format!(
                        "#!/bin/sh\ncat >/dev/null\necho '{said}'\necho 'discard this answer' >&2\necho '{event}'\necho '{said}'\n"
                    );
                    common::install_codex(&folder, &turn);
                } else {
                    std::fs::write(
                        &brain,
                        format!(
                            r#"#!/bin/sh
read -r _
echo '{{"type":"text_delta","delta":"discard this answer"}}'
echo 'discard this answer' >&2
echo '{event}'
echo '{{"type":"result","result":"discard this answer"}}'
"#
                        ),
                    )
                    .unwrap();
                }
                let state = open_state_with_brain(
                    &bench.state_dir(),
                    &FakeActivity::new(),
                    brain,
                    common::SavedSocket(None),
                )
                .await;
                let (bots, _tasks, _session, _revocation, _dispatch) = start_rpc(&state);
                let bot_id = create_bot(&bots).await;
                let mut events = state.subscribe_events();
                bots.send_bot_message(
                    &SendBotMessageRequest {
                        wanted_at: None,
                        conversation_id: bot_id.clone(),
                        bot_id: bot_id.clone(),
                        text: "Check the fixture".to_owned(),
                        operation_id: format!("op-{bot_id}"),
                        untrusted_source: String::new(),
                        opens_conversation: false,
                        attachment_ids: Vec::new(),
                    },
                    RpcCallOptions::default(),
                )
                .await
                .unwrap();
                let bot = eventually("the end of the turn", async || {
                    let bot = bots
                        .get_bot(
                            &GetBotRequest {
                                bot_id: bot_id.clone(),
                                protocol_version: sigo_protocol::BOT_CONVERSATION_PROTOCOL_VERSION,
                            },
                            RpcCallOptions::default(),
                        )
                        .await
                        .unwrap();
                    let main = main_conversation(&bots, &bot_id).await;
                    (bot.decision_cards_json
                        .iter()
                        .any(|card| card.contains("stopped before answering"))
                        || main.items.iter().any(|item| {
                            item.payload_json.contains("discard this answer")
                                && !item.payload_json.contains(r#""kind":"withdrawn""#)
                        }))
                    .then_some((bot, main))
                })
                .await;
                let (bot, main) = bot;
                state.shutdown();
                state.close().await;
                assert!(
                    bot.decision_cards_json
                        .iter()
                        .any(|card| card.contains("stopped before answering"))
                );
                assert!(
                    !bot.decision_cards_json
                        .iter()
                        .any(|card| card.contains("discard this answer"))
                );
                assert!(
                    !main
                        .items
                        .iter()
                        .any(|item| item.payload_json.contains("discard this answer")
                            && !item.payload_json.contains(r#""kind":"withdrawn""#))
                );
                // Antigravity does not show its text before the end, so it has none to withdraw.
                let shows_text = name != "agy";
                let withdrawn = main
                    .items
                    .iter()
                    .filter(|item| item.payload_json.contains(r#""kind":"withdrawn""#));
                assert_eq!(withdrawn.count(), usize::from(shows_text));
                while let Ok(event) = events.try_recv() {
                    assert!(shows_text || !event.event_json.contains("discard this answer"));
                }
            }
        },
    );
}

#[test]
fn the_brain_replies_as_scripted() {
    isolated(the_brain_replies_as_scripted, async |bench| {
        let activity = FakeActivity::new();
        let state = open_state_with_brain(
            &bench.state_dir(),
            &activity,
            bench.brain_program(),
            common::SavedSocket(None),
        )
        .await;
        let (bots, _tasks, _session, _revocation, _dispatch) = start_rpc(&state);
        let bot_id = create_bot(&bots).await;
        // The first reply waits for words that come second.
        let second = bench.brain_replies(&Reply::when("And now?").say("Nothing more."));
        let first = bench.brain_replies(
            &Reply::when("Remember this")
                .call("bot_update_memory", json!({ "entry": "Prefers tabs" }))
                .say("Noted."),
        );
        let get = async || {
            let request = GetBotRequest {
                bot_id: bot_id.clone(),
                protocol_version: sigo_protocol::BOT_CONVERSATION_PROTOCOL_VERSION,
            };
            let got = bots.get_bot(&request, RpcCallOptions::default());
            got.await.unwrap()
        };
        for (text, reply) in [("Remember this", "Noted."), ("And now?", "Nothing more.")] {
            bots.send_bot_message(
                &SendBotMessageRequest {
                    wanted_at: None,
                    conversation_id: bot_id.clone(),
                    bot_id: bot_id.clone(),
                    text: text.to_owned(),
                    operation_id: format!("op-{reply}"),
                    untrusted_source: String::new(),
                    opens_conversation: false,
                    attachment_ids: Vec::new(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
            eventually(reply, async || {
                let main = main_conversation(&bots, &bot_id).await;
                let mut items = main.items.iter();
                items
                    .any(|item| {
                        item.kind == "assistant_message" && item.payload_json.contains(reply)
                    })
                    .then_some(())
            })
            .await;
        }

        let documents = get().await.documents;
        assert!(
            documents
                .iter()
                .any(|it| it.content.contains("Prefers tabs"))
        );
        assert_eq!(first.event("called").await["tool"], "bot_update_memory");
        let prompt = &second.event("prompted").await["prompt"];
        assert!(prompt.as_str().unwrap().contains("And now?"));
        state.shutdown();
        state.close().await;
    });
}

/// Runs one test of this file in a process whose environment differs in `change`.
fn run_test(name: &str, change: impl FnOnce(&mut Command)) -> Output {
    let mut test = Command::new(std::env::current_exe().unwrap());
    test.args(["--exact", name, "--nocapture"]);
    change(&mut test);
    test.output().unwrap()
}

#[test]
fn the_core_a_test_was_started_in_is_never_reached() {
    let folder = std::env::temp_dir().join(format!("sigo-tb-decoy-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let decoy = folder.join("s");
    let core = UnixListener::bind(&decoy).unwrap();
    let visits = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&visits);
    std::thread::spawn(move || {
        while core.accept().is_ok() {
            counted.fetch_add(1, Ordering::SeqCst);
        }
    });

    let ran = run_test("an_agent_starts_asks_is_answered_and_stops", |test| {
        test.env("HC_SOCKET", &decoy)
            .env("HC_TERMINAL_SOCKET", &decoy)
            .env("HC_TERMINAL_ID", "t1")
            .env("SIGO_STATE_DIR", &folder)
            .env("HOME", &folder)
            .env("CLAUDE_CONFIG_DIR", &folder);
    });

    let left = std::fs::read_dir(&folder).unwrap().count();
    std::fs::remove_dir_all(&folder).unwrap();
    assert_eq!(visits.load(Ordering::SeqCst), 0, "{ran:?}");
    assert!(ran.status.success(), "{ran:?}");
    assert_eq!(left, 1, "the test wrote to the folders of the user");
}

#[test]
fn a_missing_hc_is_never_a_silent_pass() {
    let without_hc = |ci: bool| {
        run_test("the_brain_replies_as_scripted", |test| {
            test.env_remove("SIGO_TEST_HC")
                .env_remove("CI")
                .env("PATH", "/usr/bin:/bin");
            if ci {
                test.env("CI", "true");
            }
        })
    };
    assert!(!without_hc(true).status.success());
    let skipped = without_hc(false);
    assert!(skipped.status.success());
    let notice = String::from_utf8_lossy(&skipped.stderr);
    assert!(notice.contains("[SKIP] hc not found: this test did NOT run"));
}

const KILLED: &str = "SIGO_TEST_BENCH_KILLED";

/// The harness kills a test that takes too long, so nothing in the test can clean up.
#[test]
fn a_killed_test_leaves_nothing_behind() {
    if std::env::var_os(KILLED).is_some() || std::env::var_os("SIGO_TEST_BENCH_ROOT").is_some() {
        return isolated(a_killed_test_leaves_nothing_behind, async |bench| {
            let agent = bench.next_agent([Step::Quiet]);
            bench.start_agent_by_hand(bench.root(), "Wait");
            agent.event("quiet").await;
            println!("bench={}", bench.root().display());
            std::future::pending::<()>().await;
        });
    }
    if find_hc().is_none() {
        return;
    }
    let mut test = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "a_killed_test_leaves_nothing_behind",
            "--nocapture",
        ])
        .env(KILLED, "1")
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let lines = std::io::BufRead::lines(std::io::BufReader::new(test.stdout.take().unwrap()));
    let root = lines
        .map_while(Result::ok)
        .find_map(|line| Some(line.split_once("bench=")?.1.to_owned()))
        .unwrap();
    let of_bench = || -> Vec<_> {
        let all = processes().into_iter();
        all.filter(|(_, command)| command.contains(&root)).collect()
    };
    assert!(of_bench().len() >= 2, "the test and its agent run");

    test.kill().unwrap();
    test.wait().unwrap();

    let deadline = Instant::now() + Duration::from_secs(10);
    while Path::new(&root).exists() || !of_bench().is_empty() {
        assert!(Instant::now() < deadline, "left: {:?}", of_bench());
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Antigravity takes its prompt as an argument, and no picture in any way (ADR-0124).
#[test]
fn antigravity_is_told_that_it_cannot_see_and_the_turn_ends_with_its_answer() {
    isolated(
        antigravity_is_told_that_it_cannot_see_and_the_turn_ends_with_its_answer,
        async |bench| {
            let brain = bench.root().join("bin").join("agy");
            let given = bench.root().join("given");
            let script = format!(
                r#"#!/bin/sh
{{ printf '%s\n' "$@"; cat; ls -A; }} >'{}'
echo '{{"type":"result","result":"I cannot see this picture."}}'
"#,
                given.display()
            );
            std::fs::write(&brain, script).unwrap();
            let state = open_state_with_brain(
                &bench.state_dir(),
                &FakeActivity::new(),
                brain,
                common::SavedSocket(None),
            )
            .await;
            let (bots, _tasks, _session, _revocation, _dispatch) = start_rpc(&state);
            let bot = create_bot(&bots).await;
            let mut picture = std::io::Cursor::new(Vec::new());
            image::RgbImage::new(32, 64)
                .write_to(&mut picture, image::ImageFormat::Png)
                .unwrap();
            let request = PutBotAttachmentRequest {
                bot_id: bot.clone(),
                target: Some(Target::New(NewBotAttachment {
                    conversation_id: bot.clone(),
                    operation_id: "up".to_owned(),
                    name: "pay.png".to_owned(),
                })),
                data: picture.into_inner(),
            };
            let put = bots.put_bot_attachment(&request, RpcCallOptions::default());
            let id = put.await.unwrap().attachment.unwrap().id;
            let request = SendBotMessageRequest {
                conversation_id: bot.clone(),
                bot_id: bot.clone(),
                text: "Can you look?".to_owned(),
                operation_id: "say".to_owned(),
                attachment_ids: vec![id.clone()],
                ..Default::default()
            };
            let mut finished = state.turns.owner_messages().subscribe();
            let sent = bots.send_bot_message(&request, RpcCallOptions::default());
            sent.await.unwrap();
            let turn = tokio::time::timeout(Duration::from_secs(20), finished.recv()).await;
            assert_eq!(turn.unwrap().unwrap().reply, "I cannot see this picture.");

            let given = std::fs::read_to_string(&given).unwrap();
            assert!(
                given.contains(&format!("id {id}. You cannot see this image.")),
                "{given}"
            );
            // Neither a picture nor the name of a file with one.
            assert!(!given.contains("base64"), "{given}");
            assert_eq!(given.matches(&id).count(), 1, "{given}");
            state.shutdown();
            state.close().await;
        },
    );
}

/// The files of sessions below `folder`, with what is in them.
fn sessions_below(folder: &Path) -> Vec<(PathBuf, String)> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        if entry.file_type().unwrap().is_dir() {
            found.extend(sessions_below(&entry.path()));
        } else {
            let held = std::fs::read_to_string(entry.path()).unwrap();
            found.push((entry.path(), held));
        }
    }
    found
}

/// `Remove...` says that a picture is deleted for good, and the sessions of a CLI hold it too.
async fn a_removed_picture_leaves_no_session(
    bench: &TestBench,
    brain: PathBuf,
    sessions: &str,
    owners: &str,
    agent: &str,
) {
    let folder = PathBuf::from(std::env::var_os("HOME").unwrap()).join(sessions);
    let state = open_state_with_brain(
        &bench.state_dir(),
        &FakeActivity::new(),
        brain,
        common::SavedSocket(None),
    )
    .await;
    let (bots, _tasks, _session, _revocation, _dispatch) = start_rpc(&state);
    let bot = create_bot(&bots).await;
    // A session of the owner's own stands beside those of the Bot.
    let owners = folder.join(owners);
    std::fs::create_dir_all(owners.parent().unwrap()).unwrap();
    std::fs::write(&owners, "mine").unwrap();
    let of_bot = || {
        let mut found = sessions_below(&folder);
        found.retain(|(path, _)| *path != owners);
        found
    };
    let say = async |text: &str, width: Option<u32>| {
        let mut attachment_ids = Vec::new();
        if let Some(width) = width {
            let mut picture = std::io::Cursor::new(Vec::new());
            image::RgbImage::new(width, 10)
                .write_to(&mut picture, image::ImageFormat::Png)
                .unwrap();
            let request = PutBotAttachmentRequest {
                bot_id: bot.clone(),
                target: Some(Target::New(NewBotAttachment {
                    conversation_id: bot.clone(),
                    operation_id: format!("up-{width}"),
                    name: String::new(),
                })),
                data: picture.into_inner(),
            };
            let put = bots.put_bot_attachment(&request, RpcCallOptions::default());
            attachment_ids.push(put.await.unwrap().attachment.unwrap().id);
        }
        bench.brain_replies(&Reply::when(text).say(&format!("Re: {text}")));
        let request = SendBotMessageRequest {
            wanted_at: None,
            conversation_id: bot.clone(),
            bot_id: bot.clone(),
            text: text.to_owned(),
            operation_id: text.to_owned(),
            untrusted_source: String::new(),
            attachment_ids: attachment_ids.clone(),
            opens_conversation: false,
        };
        let mut finished = state.turns.owner_messages().subscribe();
        let sent = bots.send_bot_message(&request, RpcCallOptions::default());
        sent.await.unwrap();
        let turn = tokio::time::timeout(Duration::from_secs(20), finished.recv()).await;
        assert_eq!(turn.unwrap().unwrap().reply, format!("Re: {text}"));
        attachment_ids.pop()
    };
    let remove = async |id: String| {
        let request = RemoveBotAttachmentRequest {
            bot_id: bot.clone(),
            target: Some(remove_bot_attachment_request::Target::One(
                BotAttachmentRef {
                    conversation_id: bot.clone(),
                    attachment_id: id,
                },
            )),
        };
        let removed = bots.remove_bot_attachment(&request, RpcCallOptions::default());
        removed.await.unwrap().copies_may_remain_in
    };

    let password = say("My password", Some(20)).await.unwrap();
    say("And now", None).await;
    let held = of_bot();
    assert!(
        held.iter().any(|(_, held)| held.contains("iVBOR")),
        "{held:?}"
    );
    assert_eq!(remove(password).await, [""; 0]);
    assert_eq!(of_bot(), []);

    // A session whose file is somewhere else is said.
    let second = say("Another one", Some(30)).await.unwrap();
    for (path, _) in of_bot() {
        std::fs::rename(&path, path.with_extension("moved")).unwrap();
    }
    assert_eq!(remove(second).await, [agent]);
    for (path, _) in of_bot() {
        std::fs::remove_file(path).unwrap();
    }

    // With the Bot, its sessions go.
    say("The last", Some(40)).await;
    assert_ne!(of_bot(), []);
    let request = DeleteBotRequest {
        bot_id: bot.clone(),
    };
    let deleted = bots.delete_bot(&request, RpcCallOptions::default());
    deleted.await.unwrap();
    assert_eq!(of_bot(), []);
    assert_eq!(std::fs::read_to_string(&owners).unwrap(), "mine");
    state.shutdown();
    state.close().await;
}

const OWNERS_SESSION: &str = "0199f3a0-1111-7000-8000-000000000002";

#[test]
fn claude_code_keeps_no_session_with_a_removed_picture() {
    isolated(
        claude_code_keeps_no_session_with_a_removed_picture,
        async |bench| {
            let brain = bench.claude_brain_program();
            let owners = format!("-Users-me-app/{OWNERS_SESSION}.jsonl");
            let folder = ".claude/projects";
            a_removed_picture_leaves_no_session(&bench, brain, folder, &owners, "Claude Code")
                .await;
        },
    );
}

#[test]
fn codex_keeps_no_session_with_a_removed_picture() {
    isolated(
        codex_keeps_no_session_with_a_removed_picture,
        async |bench| {
            let brain = bench.brain_program();
            let owners = format!("2026/12/30/rollout-2026-12-30T01-02-03-{OWNERS_SESSION}.jsonl");
            a_removed_picture_leaves_no_session(&bench, brain, ".codex/sessions", &owners, "Codex")
                .await;
        },
    );
}
