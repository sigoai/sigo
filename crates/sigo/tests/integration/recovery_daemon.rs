//! Work of a Bot that goes on after Sigo ended in the middle of it: a real `sigo daemon run`, a real `herdr-core` and
//! the fakes of the test bench.

use std::path::Path;

use serde_json::json;
use sigo_protocol::bots::v1::{
    ChecklistFinding, GetBotRequest, GetBotResponse, LocalTaskState, TaskAttemptState,
    bots_service::methods as bots_methods, delivery_evidence::Changes,
};
use sigo_rpc::RpcCallOptions;

use crate::foreman_daemon::{ATTEMPT, SIGO, TASK, connect, create_bot, say, task};
use crate::test_bench::{Reply, Step, isolated};

/// The agent reports while Sigo is away. Then Sigo is stopped, and killed, while the Bot checks the result.
#[test]
fn the_owner_gets_the_result_although_sigo_ended_three_times() {
    isolated(
        the_owner_gets_the_result_although_sigo_ended_three_times,
        async |bench| {
            let daemon = bench.start_daemon(Path::new(SIGO));
            let local = connect(&bench.state_dir()).await;
            let bot = create_bot(&local).await;
            let agent = bench.next_agent([
                Step::edit("login.txt", "fixed\n"),
                Step::Quiet,
                Step::report_done("Fixed it"),
                Step::Stop,
                Step::report_done("Fixed it"),
                Step::Stop,
            ]);
            bench.brain_replies(
                &Reply::when("the login page")
                    .call(
                        "bot_create_task",
                        json!({
                            "title": "Fix the login page",
                            "checklist": ["Works in Firefox"],
                            "repository": bench.repo("app"),
                        }),
                    )
                    .say("On it."),
            );
            say(&local, &bot, "Fix the login page").await;
            agent.event("quiet").await;
            local.close();
            daemon.stop();
            agent.wake();
            let failed = agent.event("ran").await;
            assert_ne!(failed["code"], 0, "{failed}");

            // Nobody opens Sigo. It looks at the agent by itself and asks for the report.
            let cut = bench.brain_replies(&Reply::when("its agent reported it done").hang());
            let daemon = bench.start_daemon(Path::new(SIGO));
            let reported = agent.nth_event("ran", 2).await;
            assert_eq!(reported["code"], 0, "{reported}");

            cut.event("prompted").await;
            let cut = bench.brain_replies(&Reply::when("cut off your last turn").hang());
            daemon.stop();
            let daemon = bench.start_daemon(Path::new(SIGO));
            cut.event("prompted").await;
            drop(daemon);
            bench.brain_replies(
                &Reply::when("cut off your last turn")
                    .call(
                        "bot_present_result",
                        json!({
                            "taskId": { "copy": TASK },
                            "attemptId": { "copy": ATTEMPT },
                            "checks": [
                                { "item": 1, "finding": "not_verified", "note": "No browser here." },
                            ],
                        }),
                    )
                    .say("Have a look."),
            );
            let daemon = bench.start_daemon(Path::new(SIGO));
            let local = connect(&bench.state_dir()).await;
            let shown = task(&local, &bot, "the Review", |task| {
                task.state() == LocalTaskState::NeedsYou
            })
            .await;
            assert_eq!(shown.revisions.len(), 1);
            assert_eq!(shown.attempts.len(), 1);
            assert_eq!(shown.attempts[0].state(), TaskAttemptState::Delivered);
            let evidence = shown.attempts[0].evidence.as_ref().unwrap();
            let Some(Changes::Captured(changes)) = &evidence.changes else {
                panic!("{evidence:?}");
            };
            let paths: Vec<_> = changes.files.iter().map(|file| &file.path).collect();
            assert_eq!(paths, ["login.txt"]);
            let findings: Vec<_> = evidence.checks.iter().map(|it| it.finding()).collect();
            assert_eq!(findings, [ChecklistFinding::NotVerified]);
            assert_eq!(bench.terminals().len(), 1);

            // The owner is asked for the Review and for nothing else.
            let request = GetBotRequest {
                bot_id: bot.clone(),
                protocol_version: 2,
            };
            let read: GetBotResponse = local
                .rpc()
                .unary(bots_methods::GET_BOT, &request, RpcCallOptions::default())
                .await
                .unwrap();
            assert!(read.decision_cards_json.is_empty(), "{read:?}");
            assert_eq!(read.bot.unwrap().needs_you_count, 1);
            local.close();
            daemon.stop();
        },
    );
}
