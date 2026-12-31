//! What agents of a Bot ask, with a real `sigo daemon run`, a real `herdr-core` and the fakes of the test
//! bench. `requests_hc.rs` in `sigo-bots` has the cases that need no daemon.

use std::path::Path;
use std::time::Duration;

use serde_json::{Value, json};
use sigo_cli::daemon_rpc::CliDaemonClient;
use sigo_protocol::bots::v1::{
    AgentRequestAnswer, AgentRequestState, AnswerAgentRequestRequest, AnswerAgentRequestResponse,
    AttemptRequest, CorrectAgentAnswerRequest, CorrectAgentAnswerResponse, LocalTask,
    LocalTaskState, UpdateBotPolicyRequest, UpdateBotPolicyResponse,
    bots_service::methods as bots_methods,
};
use sigo_protocol::tasks::v1::tasks_service::methods as tasks_methods;
use sigo_rpc::RpcCallOptions;

use crate::foreman_daemon::{SIGO, connect, dispatch, task};
use crate::test_bench::{Reply, Step, eventually, isolated};

/// Judges the Request that the prompt names, after `reply` did what it does.
fn judges(reply: Reply, option: u32) -> Reply {
    let arguments = json!({
        "taskId": { "copy": r"on Task (\S+) waits for an answer" },
        "requestId": { "copy": r"for the request ID (\S+)\." },
        "reason": "The Task settles it.",
        "option": option,
    });
    reply.call("bot_answer_request", arguments).say("Decided.")
}

/// The Task and its newest request, once that is in `state`.
async fn request(
    local: &CliDaemonClient,
    bot: &str,
    state: AgentRequestState,
) -> (LocalTask, AttemptRequest) {
    let fits = |task: &LocalTask| {
        task.agent_requests
            .last()
            .is_some_and(|it| it.state() == state)
    };
    let found = task(local, bot, &format!("a request in {state:?}"), fits).await;
    let request = found.agent_requests.last().unwrap().clone();
    (found, request)
}

pub(crate) async fn owner_picks(
    local: &CliDaemonClient,
    task: LocalTask,
    request: AttemptRequest,
    option: u32,
) {
    let answer = AnswerAgentRequestRequest {
        task_id: task.id,
        operation_id: format!("answer-{}", request.id),
        request_id: request.id,
        answers: vec![AgentRequestAnswer {
            options: vec![option],
            text: String::new(),
        }],
    };
    let method = tasks_methods::ANSWER_AGENT_REQUEST;
    let _: AnswerAgentRequestResponse = local
        .rpc()
        .unary(method, &answer, RpcCallOptions::default())
        .await
        .unwrap();
}

#[test]
fn a_bot_answers_its_agent_and_the_owner_corrects_it() {
    isolated(
        a_bot_answers_its_agent_and_the_owner_corrects_it,
        async |bench| {
            let daemon = bench.start_daemon(Path::new(SIGO));
            let local = connect(&bench.state_dir()).await;
            bench.brain_replies(&judges(Reply::when("Which color?"), 2));
            // The agent is not a person, so it cannot switch a Guardrail off.
            let policy = bench.root().join("policy.json");
            let switch_off = format!(
                "'{SIGO}' --json api --yes sigo.bots.v1.BotsService/UpdateBotPolicy < '{}'",
                policy.display()
            );
            let steps = [
                Step::ask("Which color?", &["Red", "Blue"]),
                Step::Quiet,
                Step::run(&switch_off),
                Step::Stop,
            ];
            let (agent, terminal) = dispatch(&bench, &local, steps).await;
            let bot_id = terminal.assignee.unwrap().into_bot().unwrap().id;
            assert_eq!(agent.event("answered").await["label"], "Blue");
            let (answered, given) = request(&local, &bot_id, AgentRequestState::Answered).await;
            assert!(given.answered_by_bot);
            assert_eq!(given.answer, "Blue");
            agent.event("quiet").await;
            let off = json!({ "botId": bot_id, "hasGuardrails": true, "guardrails": [] });
            std::fs::write(&policy, off.to_string()).unwrap();
            agent.wake();
            let refused = agent.event("ran").await;
            assert_ne!(refused["code"], 0, "{refused}");
            let output = refused["output"].as_str().unwrap();
            assert!(output.contains("Only a person can do this."), "{output}");

            let correct = CorrectAgentAnswerRequest {
                task_id: answered.id,
                request_id: given.id,
                text: "Make it green.".to_owned(),
                operation_id: "correct".to_owned(),
            };
            let method = tasks_methods::CORRECT_AGENT_ANSWER;
            let _: CorrectAgentAnswerResponse = local
                .rpc()
                .unary(method, &correct, RpcCallOptions::default())
                .await
                .unwrap();
            let message = agent.event("message").await["text"].to_string();
            for part in ["Which color?", "Blue", "Make it green."] {
                assert!(message.contains(part), "{message}");
            }
            local.close();
            daemon.stop();
        },
    );
}

#[test]
fn a_report_is_let_through_alone_and_wakes_nobody() {
    isolated(
        a_report_is_let_through_alone_and_wakes_nobody,
        async |bench| {
            let daemon = bench.start_daemon(Path::new(SIGO));
            let local = connect(&bench.state_dir()).await;
            let report = |then: &str| Step::ReportPermission {
                summary: "Fixed the login page".to_owned(),
                then: then.to_owned(),
            };
            // The brain has no answer for a request, so this fails when the Bot is woken by one.
            let steps = [Step::Quiet, report("; echo done"), report(""), Step::Quiet];
            let (agent, terminal) = dispatch(&bench, &local, steps).await;
            let bot_id = terminal.assignee.unwrap().into_bot().unwrap().id;
            let policy = UpdateBotPolicyRequest {
                bot_id: bot_id.clone(),
                autonomy_level: "ask_everything".to_owned(),
                ..UpdateBotPolicyRequest::default()
            };
            let method = bots_methods::UPDATE_BOT_POLICY;
            let _: UpdateBotPolicyResponse = local
                .rpc()
                .unary(method, &policy, RpcCallOptions::default())
                .await
                .unwrap();
            agent.event("quiet").await;
            agent.wake();

            // With another command behind it, it is a request like any other.
            let waits = AgentRequestState::WaitsForOwner;
            let (asking, chained) = request(&local, &bot_id, waits).await;
            assert!(
                chained.command.ends_with("; echo done"),
                "{}",
                chained.command
            );
            let token = agent.report_token().await;
            assert!(!chained.command.contains(&token), "{}", chained.command);
            owner_picks(&local, asking, chained, 3).await;
            assert_eq!(agent.nth_event("answered", 1).await["label"], "No");

            // Alone it goes through, and the owner sees nothing of it.
            assert_eq!(agent.nth_event("answered", 2).await["label"], "Yes");
            agent.nth_event("quiet", 2).await;
            let now = task(&local, &bot_id, "the Task", |_| true).await;
            assert_eq!(now.state(), LocalTaskState::Working);
            assert!(now.agent_requests.is_empty(), "{:?}", now.agent_requests);
            local.close();
            daemon.stop();
        },
    );
}

#[test]
fn a_bot_waits_while_somebody_types_and_gives_no_lasting_permission() {
    isolated(
        a_bot_waits_while_somebody_types_and_gives_no_lasting_permission,
        async |bench| {
            let daemon = bench.start_daemon(Path::new(SIGO));
            let local = connect(&bench.state_dir()).await;
            let judge = bench.brain_replies(&judges(Reply::when("Which color?").hang(), 1));
            bench.brain_replies(&judges(Reply::when("npm test"), 2));
            let steps = [
                Step::ask("Which color?", &["Red", "Blue"]),
                Step::permission("npm test", "Run the tests"),
                Step::Quiet,
            ];
            let (agent, terminal) = dispatch(&bench, &local, steps).await;
            let bot_id = terminal.assignee.unwrap().into_bot().unwrap().id;
            judge.event("prompted").await;
            let address = bench.terminals()[0]["address"].as_str().unwrap().to_owned();
            bench.hc(&["keys", &address, "down", "down", "G", "r"]);
            judge.wake();
            request(&local, &bot_id, AgentRequestState::Sending).await;
            tokio::time::sleep(Duration::from_secs(3)).await;
            let answered = |event: &Value| event["event"] == "answered";
            assert!(!agent.events().iter().any(answered), "{:?}", agent.events());
            bench.hc(&["keys", &address, "backspace", "backspace"]);
            assert_eq!(agent.event("answered").await["label"], "Red");

            // The Bot takes the option that allows more than this one time, and code stops it.
            let waits = AgentRequestState::WaitsForOwner;
            let (asking, _) = request(&local, &bot_id, waits).await;
            assert_eq!(asking.state(), LocalTaskState::NeedsYou);
            assert!(
                asking
                    .agent_requests
                    .last()
                    .unwrap()
                    .command
                    .contains("npm test")
            );
            // The owner answers in the terminal instead of in Sigo.
            bench.hc(&["keys", &address, "1"]);
            let given = agent.nth_event("answered", 2).await;
            assert_eq!(given["label"], "Yes");
            assert_eq!(given["keys"], json!(["1"]));
            eventually("the agent at work", async || {
                let now = task(&local, &bot_id, "the Task", |_| true).await;
                (now.state() == LocalTaskState::Working).then_some(())
            })
            .await;
            local.close();
            daemon.stop();
        },
    );
}
