//! What the test bench (`test_bench/mod.rs`) promises to the tests that build on it, and the example to copy: a Bot
//! starts an agent, the agent asks, a person answers, and the agent stops without a report.

#![cfg(unix)]

mod common;
mod test_bench;

use std::os::unix::net::UnixListener;
use std::process::{Command, Output};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use common::{FakeActivity, open_state_with_brain, start_rpc};
use serde_json::{Value, json};
use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, BotAvatar, BotsServiceClient, CreateBotRequest,
    CreateBotTaskRequest, GetBotRequest, ListBotTasksRequest, SendBotMessageRequest,
};
use sigo_rpc::RpcCallOptions;
use test_bench::{Reply, Step, eventually, find_hc, isolated, processes};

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
        let state = open_state_with_brain(&bench.state_dir(), &activity, bench.brain_program());
        let (bots, _session, _revocation, _dispatch) = start_rpc(&state);
        let bot_id = create_bot(&bots).await;

        let created = bots
            .create_bot_task(
                &CreateBotTaskRequest {
                    bot_id: bot_id.clone(),
                    title: "Resize the button".to_owned(),
                    source: "conversation".to_owned(),
                    acceptance_criteria: Vec::new(),
                    has_start_session: true,
                    start_session: true,
                    command: String::new(),
                    cwd: bench.repo("app").to_str().unwrap().to_owned(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        let task: Value = serde_json::from_str(&created.task_json).unwrap();
        let address = task["activeTerminal"]["address"].as_str().unwrap();
        // The terminal is on the core of the bench, whose only terminal it is.
        assert_eq!(bench.terminal(address)["address"], address);

        let request = ListBotTasksRequest {
            bot_id: bot_id.clone(),
        };
        let list = async || {
            let listed = bots.list_bot_tasks(&request, RpcCallOptions::default());
            listed.await.unwrap()
        };
        let card = eventually("the question", async || {
            let cards = list().await.decision_cards_json;
            let mut cards = cards
                .iter()
                .map(|card| serde_json::from_str::<Value>(card).unwrap());
            cards.find(|card| card["kind"] == "question" && card["status"] == "pending")
        })
        .await;
        assert_eq!(bench.terminal(address)["status"]["state"], "blocked");
        // Read from the agent's own record, so the answer goes back as a key.
        let options = card["payload"]["options"].as_array().unwrap();
        assert_eq!(options[1]["label"], "Large");
        assert_eq!(options[1]["keys"], json!(["2"]));

        let answered = bots
            .answer_decision_card(
                &AnswerDecisionCardRequest {
                    bot_id: bot_id.clone(),
                    card_id: card["id"].as_str().unwrap().to_owned(),
                    expected_version: 1,
                    answer_json: json!({ "kind": "option", "optionKey": "2", "label": "Large" })
                        .to_string(),
                    device_label: "Mac".to_owned(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(answered.ok, "{answered:?}");
        assert_eq!(agent.event("answered").await["label"], "Large");

        agent.event("stopped").await;
        let terminal = eventually("the agent to be done", async || {
            Some(bench.terminal(address)).filter(|now| now["status"]["state"] == "done")
        })
        .await;
        assert_eq!(terminal["state"], "live");
        let task: Value = serde_json::from_str(&list().await.tasks_json[0]).unwrap();
        assert_ne!(task["status"], "done", "it stopped, and said nothing");
        state.shutdown();
        state.close();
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

#[test]
fn the_brain_replies_as_scripted() {
    isolated(the_brain_replies_as_scripted, async |bench| {
        let activity = FakeActivity::new();
        let state = open_state_with_brain(&bench.state_dir(), &activity, bench.brain_program());
        let (bots, _session, _revocation, _dispatch) = start_rpc(&state);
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
                protocol_version: 2,
            };
            let got = bots.get_bot(&request, RpcCallOptions::default());
            got.await.unwrap()
        };
        for (text, reply) in [("Remember this", "Noted."), ("And now?", "Nothing more.")] {
            bots.send_bot_message(
                &SendBotMessageRequest {
                    bot_id: bot_id.clone(),
                    text: text.to_owned(),
                    operation_id: format!("op-{reply}"),
                    untrusted_source: String::new(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
            eventually(reply, async || {
                let bot = get().await;
                let mut items = bot.items.iter();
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
        state.close();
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
    while std::path::Path::new(&root).exists() || !of_bench().is_empty() {
        assert!(Instant::now() < deadline, "left: {:?}", of_bench());
        std::thread::sleep(Duration::from_millis(20));
    }
}
