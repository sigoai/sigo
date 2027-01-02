//! What the owner says while Claude Code works (SIGO-1580, decision 0277).

use super::*;
use serde_json::Value;
use sigo_bots::{DirectReply, FinishedTurn};
use sigo_protocol::bots::v1::change_waiting_messages_request::{Cancel, Change, UndoCancel};
use sigo_protocol::bots::v1::{ChangeWaitingMessagesRequest, GetBotConversationRequest};
use test_bench::Takes;
use tokio::sync::broadcast::Receiver;

impl Chat {
    async fn items(&self, bot: &str) -> Vec<Value> {
        let request = GetBotConversationRequest {
            bot_id: bot.to_owned(),
            conversation_id: bot.to_owned(),
        };
        let read = self
            .bots
            .get_bot_conversation(&request, RpcCallOptions::default());
        let items = read.await.unwrap().items.into_iter();
        items
            .filter(|item| item.kind.ends_with("_message"))
            .map(|item| {
                let mut read: Value = serde_json::from_str(&item.payload_json).unwrap();
                read["id"] = json!(item.id);
                read["waits"] = json!(item.waits);
                assert_eq!(read["turnId"], item.turn_id);
                read
            })
            .collect()
    }

    async fn change(&self, bot: &str, item: &Value, change: Change) {
        let request = ChangeWaitingMessagesRequest {
            bot_id: bot.to_owned(),
            conversation_id: bot.to_owned(),
            item_ids: vec![item.as_str().unwrap().to_owned()],
            change: Some(change),
        };
        let changed = self
            .bots
            .change_waiting_messages(&request, RpcCallOptions::default());
        assert!(changed.await.unwrap().applied);
    }

    /// Every message and every answer, in the order of the conversation.
    async fn said(&self, bot: &str) -> Vec<String> {
        let words = |item: &Value| {
            let text = item.get("text").unwrap_or(&item["parts"][0]["text"]);
            text.as_str().unwrap().to_owned()
        };
        // The Bot said the first thing.
        self.items(bot).await.iter().skip(1).map(words).collect()
    }
}

async fn answer(finished: &mut Receiver<FinishedTurn>) -> FinishedTurn {
    let turn = tokio::time::timeout(Duration::from_secs(30), finished.recv()).await;
    turn.expect("an answer").unwrap()
}

fn remember() -> Value {
    json!({ "entry": "Likes tea" })
}

#[test]
fn messages_reach_the_model_while_a_tool_runs() {
    isolated(messages_reach_the_model_while_a_tool_runs, async |bench| {
        let chat = Chat::open(bench).await;
        let bot = chat.bot().await;
        let first = chat.say(&bot, "First").await;
        let works = Reply::when("I like tea")
            .write("I look at it.")
            .hang()
            .work("bot_update_memory", remember(), 2, Takes::Now)
            .say("Tea it is, in a green cup.");
        let script = chat.bench.brain_replies(&works);
        let mut finished = chat.state.turns.owner_messages().subscribe();
        let mut events = chat.state.subscribe_events();
        let (_, turn) = chat.send(message(&bot, "I like tea", Vec::new())).await;
        // One comes before the tool and one while it runs.
        prompted(&script).await;
        chat.send(message(&bot, "In a cup", Vec::new())).await;
        script.wake();
        script.event("works").await;
        chat.send(message(&bot, "A green one", Vec::new())).await;
        let answered = answer(&mut finished).await;
        assert_eq!(answered.turn_id.as_str(), turn);
        assert_eq!(answered.reply, "Tea it is, in a green cup.");
        // A chat app gets one reply, so it has both parts.
        let whole = "I look at it.\n\nTea it is, in a green cup.".to_owned();
        let owner = chat.state.turns.owner_messages();
        let id = bot.parse().unwrap();
        let told = owner.direct_reply(&id, &answered.turn_id).await;
        assert_eq!(told.unwrap(), Some(DirectReply::Replied(whole)));
        let joined = [
            script.nth_event("joined", 1).await,
            script.nth_event("joined", 2).await,
        ];
        for (joined, text) in joined.iter().zip(["In a cup", "A green one"]) {
            let words = joined["text"].as_str().unwrap();
            assert!(words.starts_with(&format!("[User]: {text}")), "{words}");
        }

        // The owner reads that the model has them, and both are in the turn that answered.
        let items = chat.items(&bot).await;
        let mine: Vec<_> = items.iter().filter(|item| item["turnId"] == turn).collect();
        assert_eq!(mine.len(), 5, "{items:?}");
        assert!(mine.iter().all(|item| item["waits"] == false));
        let mut seen = Value::Null;
        while let Ok(event) = events.try_recv() {
            let event: Value = serde_json::from_str(&event.event_json).unwrap();
            if event["part"]["kind"] == "seen" {
                seen = event["part"]["messageIds"].clone();
            }
        }
        assert_eq!(seen, json!([mine[2]["id"], mine[3]["id"]]));

        // The session knows them, so the next turn goes on in it.
        let next = chat.say(&bot, "Go on").await;
        assert_eq!((next.pid(), next.number()), (first.pid(), 3));
        assert!(!next.prompt().contains("In a cup"), "{}", next.prompt());
        assert_eq!(
            chat.said(&bot).await[2..],
            [
                "I like tea",
                "I look at it.",
                "In a cup",
                "A green one",
                "Tea it is, in a green cup.",
                "Go on",
                "Re: Go on",
            ]
        );
        chat.close().await;
    });
}

#[test]
fn a_message_taken_back_before_the_others_join_leaves_one_answer() {
    isolated(
        a_message_taken_back_before_the_others_join_leaves_one_answer,
        async |bench| {
            let chat = Chat::open(bench).await;
            let bot = chat.bot().await;
            let mut finished = chat.state.turns.owner_messages().subscribe();
            for (number, is_undone) in [(1, false), (2, true)] {
                let asks = format!("I like tea {number}");
                let works = Reply::when(&asks)
                    .hang()
                    .work("bot_update_memory", remember(), 1, Takes::Now)
                    .say("Tea it is.");
                let script = chat.bench.brain_replies(&works);
                let (_, turn) = chat.send(message(&bot, &asks, Vec::new())).await;
                let works_in = prompted(&script).await.pid();
                let (stays, goes) = (format!("In a cup {number}"), format!("In a pot {number}"));
                chat.send(message(&bot, &stays, Vec::new())).await;
                chat.send(message(&bot, &goes, Vec::new())).await;
                let id = chat.items(&bot).await.last().unwrap()["id"].clone();
                chat.change(&bot, &id, Change::Cancel(Cancel {})).await;
                if is_undone {
                    chat.change(&bot, &id, Change::UndoCancel(UndoCancel {}))
                        .await;
                }
                script.wake();
                script.event("joined").await;
                let answered = answer(&mut finished).await;
                assert_eq!(answered.turn_id.as_str(), turn);
                assert_eq!(answered.reply, "Tea it is.");

                // The session goes on, so nothing was asked a second time.
                let next = chat.say(&bot, &format!("Go on {number}")).await;
                answer(&mut finished).await;
                assert_eq!(next.pid(), works_in);
                assert!(!next.prompt().contains("In a"), "{}", next.prompt());
            }
            chat.close().await;
        },
    );
}

#[test]
fn an_answer_that_is_being_written_stays_and_the_next_one_follows() {
    isolated(
        an_answer_that_is_being_written_stays_and_the_next_one_follows,
        async |bench| {
            let chat = Chat::open(bench).await;
            let bot = chat.bot().await;
            let story = Reply::when("Tell me a story").write("Once upon").hang();
            let script = chat.bench.brain_replies(&story.write(" a time."));
            let shorter = chat
                .bench
                .brain_replies(&Reply::when("Shorter").say("Once."));
            let mut finished = chat.state.turns.owner_messages().subscribe();
            chat.send(message(&bot, "Tell me a story", Vec::new()))
                .await;
            let first = prompted(&script).await;
            for text in ["Shorter", "And funny"] {
                chat.send(message(&bot, text, Vec::new())).await;
            }
            let waits: Vec<_> = chat.items(&bot).await;
            let waits: Vec<_> = waits.iter().map(|item| item["waits"] == true).collect();
            assert_eq!(waits[1..], [false, true, true]);

            script.wake();
            assert_eq!(answer(&mut finished).await.reply, "Once upon a time.");
            assert_eq!(answer(&mut finished).await.reply, "Once.");
            let next = prompted(&shorter).await;
            assert_eq!((next.pid(), next.number()), (first.pid(), 2));
            let prompt = next.prompt();
            assert!(prompt.starts_with("[User]: Shorter\n\n[User]: And funny"));
            assert!(prompt.contains("do not write it again") && !prompt.contains("story"));
            assert_eq!(
                chat.said(&bot).await,
                [
                    "Tell me a story",
                    "Once upon a time.",
                    "Shorter",
                    "And funny",
                    "Once."
                ]
            );

            // Stop ends the answer that is being written, and not the message after it.
            let story = Reply::when("Another story").write("Long ago").hang();
            let script = chat.bench.brain_replies(&story);
            let instead = chat
                .bench
                .brain_replies(&Reply::when("A song").say("La la."));
            let (conversation_id, turn_id) =
                chat.send(message(&bot, "Another story", Vec::new())).await;
            prompted(&script).await;
            chat.send(message(&bot, "A song", Vec::new())).await;
            let request = StopBotTurnRequest {
                bot_id: bot.clone(),
                turn_id,
                conversation_id,
            };
            let stop = chat.bots.stop_bot_turn(&request, RpcCallOptions::default());
            stop.await.unwrap();
            assert_eq!(answer(&mut finished).await.reply, "La la.");
            assert_eq!(prompted(&instead).await.pid(), first.pid());
            let said = chat.said(&bot).await;
            assert_eq!(said[5..], ["Another story", "Long ago", "A song", "La la."]);
            chat.close().await;
        },
    );
}

/// The tool ends while the message is on its way, so the model is asked without it.
#[test]
fn a_message_that_comes_too_late_for_the_tool_is_taken_right_after_the_answer() {
    isolated(
        a_message_that_comes_too_late_for_the_tool_is_taken_right_after_the_answer,
        async |bench| {
            let chat = Chat::open(bench).await;
            let bot = chat.bot().await;
            let works = Reply::when("I like tea")
                .work("bot_update_memory", remember(), 1, Takes::Later)
                .say("Tea it is.");
            let script = chat.bench.brain_replies(&works);
            let later = chat
                .bench
                .brain_replies(&Reply::when("In a cup").say("In a cup, then."));
            let mut finished = chat.state.turns.owner_messages().subscribe();
            chat.send(message(&bot, "I like tea", Vec::new())).await;
            script.event("works").await;
            chat.send(message(&bot, "In a cup", Vec::new())).await;
            let reply = answer(&mut finished).await.reply;
            assert_eq!(reply, "In a cup, then.");
            let read = ["I like tea", "Tea it is.", "In a cup", "In a cup, then."];
            assert_eq!(chat.said(&bot).await, read);
            let pid = prompted(&later).await.pid();
            let next = chat.say(&bot, "Go on").await;
            assert_eq!((next.pid(), next.number()), (pid, 3));
            assert!(!next.prompt().contains("cup"), "{}", next.prompt());
            chat.close().await;
        },
    );
}

#[test]
fn a_message_that_claude_code_never_took_goes_to_a_new_session_once() {
    isolated(
        a_message_that_claude_code_never_took_goes_to_a_new_session_once,
        async |bench| {
            let chat = Chat::open(bench).await;
            let bot = chat.bot().await;
            let works = Reply::when("I like tea")
                .work("bot_update_memory", remember(), 1, Takes::Never)
                .say("Tea it is.");
            let script = chat.bench.brain_replies(&works);
            let again = chat
                .bench
                .brain_replies(&Reply::when("In a cup").say("In a cup, then."));
            let mut finished = chat.state.turns.owner_messages().subscribe();
            chat.send(message(&bot, "I like tea", Vec::new())).await;
            script.event("works").await;
            chat.send(message(&bot, "In a cup", Vec::new())).await;
            assert_eq!(answer(&mut finished).await.reply, "Tea it is.");
            assert_eq!(answer(&mut finished).await.reply, "In a cup, then.");
            let next = prompted(&again).await;
            assert!(next.is_rebuilt());
            let prompt = next.prompt();
            assert!(prompt.contains("[Assistant]: Tea it is.\n\n[User]: In a cup"));
            assert_eq!(prompt.matches("In a cup").count(), 1, "{prompt}");
            chat.close().await;
        },
    );
}

/// One message waits when the summary begins, and another one joins a turn while it is made.
#[test]
fn a_summary_leaves_no_message_out_that_came_while_the_bot_worked() {
    isolated(
        a_summary_leaves_no_message_out_that_came_while_the_bot_worked,
        async |bench| {
            let chat = Chat::open_with(bench, with_memory()).await;
            let bot = chat.bot().await;
            let hangs = Reply::when("Summarize conversation history").hang();
            let words = json!({ "summary": "They said First.", "constraints": [] });
            let summary = chat.bench.brain_replies(&hangs.say(&words.to_string()));
            chat.turn(&bot, &long("First"), Reply::when("First"), Vec::new())
                .await;
            let writes = Reply::when("Second").fill(2_500, 4_000).write("No").hang();
            let second = chat.bench.brain_replies(&writes.say("ted."));
            let waits = Reply::when("Beside it").say("Re: Beside it");
            chat.bench.brain_replies(&waits);
            let mut finished = chat.state.turns.owner_messages().subscribe();
            chat.send(message(&bot, &long("Second"), Vec::new())).await;
            prompted(&second).await;
            chat.send(message(&bot, "Beside it", Vec::new())).await;
            second.wake();
            answer(&mut finished).await;
            let covers = prompted(&summary).await;
            assert_eq!(answer(&mut finished).await.reply, "Re: Beside it");

            let works = Reply::when("I like tea")
                .hang()
                .work("bot_update_memory", remember(), 1, Takes::Now)
                .say("Tea it is.");
            let script = chat.bench.brain_replies(&works);
            chat.send(message(&bot, "I like tea", Vec::new())).await;
            prompted(&script).await;
            summary.wake();
            summary.event("replied").await;
            script.wake();
            script.event("works").await;
            chat.send(message(&bot, "In a cup", Vec::new())).await;
            script.event("joined").await;
            answer(&mut finished).await;

            chat.compacted(&bot).await;
            assert!(
                covers.prompt().contains("First and") && !covers.prompt().contains("Second and")
            );
            let next = chat.say(&bot, "Go on").await;
            let prompt = next.prompt();
            assert!(next.is_rebuilt() && prompt.contains("They said First."));
            let mut at = 0;
            for said in [
                "Second and",
                "Beside it",
                "Re: Beside it",
                "I like tea",
                "In a cup",
                "Tea it is.",
                "Go on",
            ] {
                let found = prompt[at..].find(said);
                at += found.unwrap_or_else(|| panic!("no {said} in its place: {prompt}"));
            }
            assert_eq!(prompt.matches("In a cup").count(), 1);
            chat.close().await;
        },
    );
}
