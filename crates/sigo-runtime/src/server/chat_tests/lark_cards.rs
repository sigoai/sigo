//! The card of a turn at work in Lark, and `Stop` (SIGO-1416).

use super::lark_direct::{OWNER, Paired, Setup, answer, press, toast, words};
use super::*;
use sigo_chat_apps::test_support::{InGroup, Sent, status};
use tokio::sync::mpsc;

const SEND: &str = "/open-apis/im/v1/messages";
const UNFINISHED: &str = "I could not finish this. My owner can see why in Sigo.";
/// Longer than a turn may take without a card.
const NOTICED: Duration = Duration::from_millis(4_000);

enum Next {
    Answer(Value),
    Failure,
}

/// A model that answers each request with what the test says next.
struct Model(mpsc::UnboundedSender<Next>);

impl Model {
    async fn setup() -> (Self, Setup) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let (say, mut next) = mpsc::unbounded_channel();
        let mut setup = Setup::new(None).await;
        setup.brain.abort();
        setup.brain = tokio::spawn(async move {
            loop {
                let (mut stream, _) = next_request(&listener).await;
                match next.recv().await.unwrap() {
                    Next::Answer(answer) => respond(&mut stream, &answer).await,
                    Next::Failure => {
                        let failure = "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 29\r\nConnection: close\r\n\r\nSecret about /private/file.rs";
                        let _ = stream.write_all(failure.as_bytes()).await;
                    }
                }
            }
        });
        setup.model = Arc::new(HttpModelAccess {
            sees_images: false,
            protocol: "openai-completions",
            base_url,
        });
        (Self(say), setup)
    }

    async fn paired() -> (Self, Paired) {
        let (model, setup) = Self::setup().await;
        (model, setup.pair().await)
    }

    fn says(&self, text: &str) {
        self.0.send(Next::Answer(answer(text))).unwrap();
    }

    fn calls(&self, tool: &str) {
        let call = json!({"id": format!("call_{}", Uuid::new_v4()), "type": "function",
            "function": {"name": tool, "arguments": "{}"}});
        let message = json!({"role": "assistant", "content": null, "tool_calls": [call]});
        let answer = json!({"choices": [{"finish_reason": "tool_calls", "message": message}]});
        self.0.send(Next::Answer(answer)).unwrap();
    }

    fn fails(&self) {
        self.0.send(Next::Failure).unwrap();
    }
}

fn change(message: &str) -> String {
    format!("{SEND}/{message}")
}

fn stop(card: &Sent) -> Value {
    card.status().1.expect("no Stop").clone()
}

/// The lines that a card has shown after its first one.
async fn lines(paired: &Paired, card: &str) -> Vec<String> {
    let edits = paired.lark().edits().await;
    let edits = edits.iter().filter(|edit| edit.message == card);
    edits
        .map(|edit| status(&edit.content).unwrap().0.to_owned())
        .collect()
}

async fn restart(paired: Paired) -> Paired {
    let Paired {
        setup,
        runtime,
        bot,
    } = paired;
    runtime.stop().await;
    let runtime = setup.start();
    Paired {
        setup,
        runtime,
        bot,
    }
}

#[tokio::test]
async fn a_turn_of_less_than_three_seconds_has_no_card() {
    let (model, paired) = Model::paired().await;
    paired.lark().say("om_1", OWNER, "Is it up?").await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    model.says("Yes.");
    paired.lark().wait_until_sent(2).await;
    tokio::time::sleep(NOTICED).await;
    assert_eq!(words(&paired.lark().sent().await[1..]), ["Yes."]);
    assert_eq!(paired.lark().edits().await.len(), 0);
    paired.end().await;
}

#[tokio::test]
async fn a_longer_turn_has_one_card_with_its_step_that_shrinks_when_the_answer_comes() {
    let (model, paired) = Model::paired().await;
    let app = paired.lark();
    app.say("om_1", OWNER, "Why twice?").await;
    let sent = app.wait_until_sent(2).await;
    let card = &sent[1];
    assert_eq!(card.chat, "oc_ou_owner");
    let turn = stop(card)["turn"].clone();
    assert_eq!(
        card.content,
        json!({
            "schema": "2.0",
            "config": {"update_multi": true, "width_mode": "compact",
                "summary": {"content": "Thinking"}},
            "body": {"elements": [{
                "tag": "column_set", "flex_mode": "none", "horizontal_spacing": "8px",
                "columns": [
                    {"tag": "column", "width": "weighted", "weight": 1, "vertical_align": "center",
                        "elements": [{"tag": "div",
                            "icon": {"tag": "standard_icon", "token": "time_outlined", "color": "grey"},
                            "text": {"tag": "plain_text", "content": "Thinking", "lines": 1}}]},
                    {"tag": "column", "width": "auto", "vertical_align": "center",
                        "elements": [{"tag": "button", "type": "default", "size": "tiny",
                            "text": {"tag": "plain_text", "content": "Stop"},
                            "behaviors": [{"type": "callback",
                                "value": {"action": "stop", "turn": turn}}]}]},
                ],
            }]},
        })
    );
    model.calls("list_routines");
    model.calls("bot_read_tasks");
    app.wait_for_status(&card.id, "Looking at its Tasks").await;
    paired.setup.clock.advance(Duration::from_secs(42));
    model.says("The webhook was slow.");
    app.wait_for_status(&card.id, "Done in 42 seconds").await;
    let sent = app.wait_until_sent(3).await;
    assert_eq!(sent[2].words(), "The webhook was slow.");
    assert_eq!(sent[1].status().1, None);
    // The step before the last one was over before the card could change again.
    assert_eq!(
        lines(&paired, &card.id).await,
        ["Looking at its Tasks", "Done in 42 seconds"]
    );
    paired.end().await;
}

#[tokio::test]
async fn a_card_that_lark_does_not_change_holds_up_no_answer() {
    let (model, paired) = Model::paired().await;
    let app = paired.lark();
    app.say("om_1", OWNER, "One").await;
    let first = app.wait_until_sent(2).await[1].id.clone();
    // Lark takes the request and never answers.
    app.hang(&change(&first)).await;
    model.says("First answer.");
    let sent = app.wait_until_sent(3).await;
    assert_eq!(sent[2].words(), "First answer.");

    app.say("om_2", OWNER, "Two").await;
    let second = app.wait_until_sent(4).await[3].id.clone();
    app.limit_next(&change(&second), 2).await;
    let asked = tokio::time::Instant::now();
    model.says("Second answer.");
    let sent = app.wait_until_sent(5).await;
    assert_eq!(sent[4].words(), "Second answer.");
    // The change comes as soon as Lark allows it.
    app.wait_for_status(&second, "Done in 1 second").await;
    assert!(asked.elapsed() >= Duration::from_secs(2));

    // One that is older than two weeks, which Lark refuses forever.
    app.say("om_3", OWNER, "Three").await;
    let third = app.wait_until_sent(6).await[5].id.clone();
    let old = json!({"code": 230_031, "msg": "The message is too old."});
    app.fail_next(&change(&third), 400, old).await;
    model.says("Third answer.");
    assert_eq!(app.wait_until_sent(7).await[6].words(), "Third answer.");
    tokio::time::sleep(NOTICED).await;
    let calls = app.calls().await;
    let tried = calls.iter().filter(|call| call["path"] == *change(&third));
    assert_eq!(tried.count(), 1);
    paired.end().await;
}

#[tokio::test]
async fn a_card_that_lark_does_not_take_holds_up_no_answer_and_leaves_nothing_else() {
    let (model, paired) = Model::paired().await;
    let app = paired.lark();
    let refused = json!({"code": 230_099, "msg": "Failed to create card content"});
    app.refuse_next_send(400, Some(refused)).await;
    app.say("om_1", OWNER, "One").await;
    tokio::time::sleep(NOTICED).await;
    model.says("First answer.");
    app.wait_until_sent(2).await;

    // Lark took it, and the answer that says so was lost.
    app.lose_next_send_answer().await;
    app.say("om_2", OWNER, "Two").await;
    let card = app.wait_until_sent(3).await[2].id.clone();
    paired.setup.clock.advance(Duration::from_mins(5));
    model.says("Second answer.");
    app.wait_for_status(&card, "Done in 5 minutes").await;
    app.wait_until_sent(4).await;
    let sent = app.sent().await;
    assert_eq!(sent.len(), 4);
    assert_eq!(sent[1].words(), "First answer.");
    assert_eq!(sent[3].words(), "Second answer.");
    paired.end().await;
}

#[tokio::test]
async fn only_the_owner_stops_a_turn_of_the_direct_chat_and_no_answer_follows() {
    let (model, paired) = Model::paired().await;
    let app = paired.lark();
    app.set_members(&[("ou_other", "Mei"), (OWNER, "zio-314")])
        .await;
    app.say("om_1", OWNER, "Why twice?").await;
    let card = app.wait_until_sent(2).await[1].clone();
    let button = stop(&card);
    // Whoever has the button of a card is not the owner for that reason.
    assert_eq!(
        press(app, "ou_other", &card.id, button.clone()).await,
        Some(toast(
            "Only the person who asked and the owner of this Bot can stop this."
        ))
    );
    let over = Some(toast("This has already ended."));
    assert_eq!(press(app, OWNER, "om_forged", button.clone()).await, over);
    let made_up = json!({"action": "stop", "turn": "turn_made_up"});
    assert_eq!(press(app, OWNER, &card.id, made_up).await, over);
    assert_eq!(stop(&app.sent().await[1]), button);

    assert_eq!(
        press(app, OWNER, &card.id, button.clone()).await,
        Some(toast("Stopping."))
    );
    app.wait_for_status(&card.id, "Stopped by zio-314").await;
    assert_eq!(app.sent().await[1].status().1, None);
    assert_eq!(press(app, OWNER, &card.id, button).await, over);
    drop(model);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(app.sent().await.len(), 2);
    paired.end().await;
}

#[tokio::test]
async fn a_turn_that_is_stopped_in_sigo_says_so() {
    let (_model, paired) = Model::paired().await;
    let app = paired.lark();
    app.say("om_1", OWNER, "Why twice?").await;
    let card = app.wait_until_sent(2).await[1].clone();
    BotsServiceClient::new(paired.runtime.rpc.clone())
        .stop_bot_turn(
            &sigo_protocol::bots::v1::StopBotTurnRequest {
                bot_id: paired.bot.clone(),
                conversation_id: paired.bot.clone(),
                turn_id: stop(&card)["turn"].as_str().unwrap().into(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    app.wait_for_status(&card.id, "Stopped in Sigo").await;
    assert_eq!(app.sent().await.len(), 2);
    paired.end().await;
}

#[tokio::test]
async fn a_failure_is_a_message_of_its_own_with_the_reason_and_what_to_do() {
    let (model, paired) = Model::paired().await;
    let app = paired.lark();
    app.say("om_1", OWNER, "Why twice?").await;
    let card = app.wait_until_sent(2).await[1].id.clone();
    model.fails();
    app.wait_for_status(&card, "Not finished").await;
    let sent = app.wait_until_sent(3).await;
    assert_eq!(
        sent[2].words(),
        "I could not finish this, because the model did not answer. Send your message again, or choose another model in Sigo."
    );
    // The notice about the same failure would say it a second time.
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(app.sent().await.len(), 3);

    // No words and nothing done is no answer either.
    app.say("om_2", OWNER, "And now?").await;
    model.says("");
    let sent = app.wait_until_sent(4).await;
    assert_eq!(sent[3].words(), sent[2].words());

    // A failure of which no reply tells still has its notice.
    let error = json!({"title": "Stopped", "summary": "Another failure"});
    notices::open(&paired.runtime, &paired.bot, "error", error).await;
    let sent = app.wait_until_sent(5).await;
    assert_eq!(sent[4].words(), "Another failure");
    assert_eq!(
        sent[4].content["header"]["title"]["content"],
        "Ada needs you"
    );
    paired.end().await;
}

#[tokio::test]
async fn removing_the_account_settles_the_card_first_and_never_waits_long_for_it() {
    for answers in [true, false] {
        let (_model, paired) = Model::paired().await;
        let app = paired.lark();
        app.join("oc_group", "Payments team", OWNER).await;
        app.say("om_1", OWNER, "Why twice?").await;
        let direct = app.wait_until_sent(2).await[1].id.clone();
        app.say_in_group(InGroup {
            id: "om_mei",
            chat: "oc_group",
            thread: None,
            quotes: None,
            person: "ou_mei",
            text: "@Ada which test covers it?",
        })
        .await;
        let group = app.wait_until_sent(3).await[2].id.clone();
        if !answers {
            app.hang(&change(&direct)).await;
            app.hang(&change(&group)).await;
        }
        let account_id = paired.runtime.account(&paired.bot).await.id;
        let started = tokio::time::Instant::now();
        paired
            .runtime
            .chats()
            .remove_chat_account(
                &RemoveChatAccountRequest { account_id },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        // The turn goes on in Sigo, and nothing more comes here.
        let sent = app.sent().await;
        if answers {
            assert_eq!(sent[1].status(), ("Not finished", None));
            assert_eq!(sent[2].status(), ("Stopped in Sigo", None));
        } else {
            assert!(started.elapsed() < Duration::from_secs(6));
        }
        assert_eq!(sent.len(), 3);
        paired.end().await;
    }
}

#[tokio::test]
async fn after_a_restart_a_card_says_what_is_true() {
    let (model, paired) = Model::paired().await;
    paired.lark().say("om_1", OWNER, "Why twice?").await;
    let card = paired.lark().wait_until_sent(2).await[1].id.clone();
    // The model is asked once more, since nothing was done yet.
    let paired = restart(paired).await;
    paired.setup.clock.advance(Duration::from_secs(60));
    // The first request is still held by the model. It gets the first answer, and nobody reads it.
    model.says("Lost.");
    model.calls("bot_read_tasks");
    let app = paired.lark();
    app.wait_for_status(&card, "Looking at its Tasks").await;
    assert_eq!(app.sent().await.len(), 2);

    // Now something was done, which cannot be repeated, so Sigo ended the turn with itself.
    let paired = restart(paired).await;
    let app = paired.lark();
    app.wait_for_status(&card, "Stopped in Sigo").await;
    paired.settled().await;
    assert_eq!(app.sent().await.len(), 2);
    paired.end().await;
}

#[tokio::test]
async fn a_crash_after_the_card_was_sent_leaves_one_card_and_a_press_survives_it() {
    let (_model, paired) = Model::paired().await;
    let reached = paired.lark().stop_at(Boundary::CardSent).await;
    paired.lark().say("om_1", OWNER, "Why twice?").await;
    tokio::time::timeout(PATIENCE, reached)
        .await
        .unwrap()
        .unwrap();
    let card = paired.lark().wait_until_sent(2).await[1].clone();
    // The Bot does not know yet which message its card is, and the button works.
    assert_eq!(
        press(paired.lark(), OWNER, &card.id, stop(&card)).await,
        Some(toast("Stopping."))
    );
    let paired = restart(paired).await;
    paired
        .lark()
        .wait_for_status(&card.id, "Stopped by you")
        .await;
    assert_eq!(paired.lark().sent().await.len(), 2);
    paired.end().await;
}

/// A group that the owner added the Bot to, with these questions in it.
async fn in_a_group(questions: &[(&str, &str)]) -> (Model, Paired) {
    let (model, paired) = Model::paired().await;
    let app = paired.lark();
    app.set_members(&[("ou_mei", "Mei")]).await;
    app.join("oc_group", "Payments team", OWNER).await;
    for (message, person) in questions {
        app.say_in_group(InGroup {
            id: message,
            chat: "oc_group",
            thread: None,
            quotes: None,
            person,
            text: "@Ada which test covers it?",
        })
        .await;
    }
    (model, paired)
}

/// Nothing that the group could see names a step, a tool or a file, now or before.
async fn assert_no_details(paired: &Paired) {
    let shown = paired.lark().calls().await;
    let shown = shown
        .iter()
        .filter(|call| call["path"].as_str().unwrap().starts_with(SEND) && call["method"] != "GET");
    for call in shown {
        let call = call["body"].to_string();
        for detail in ["Task", "Thinking", "bot_", "Reading", "private", "Secret"] {
            assert!(!call.contains(detail), "{detail}: {call}");
        }
    }
}

#[tokio::test]
async fn a_group_sees_only_that_the_bot_works_whatever_happens() {
    let (model, paired) = in_a_group(&[("om_mei", "ou_mei")]).await;
    let app = paired.lark();
    let card = app.wait_until_sent(2).await[1].clone();
    assert_eq!(card.thread.as_deref(), Some("om_mei"));
    assert_eq!(card.status().0, "Working");
    model.calls("bot_read_tasks");
    tokio::time::sleep(NOTICED).await;
    assert_eq!(lines(&paired, &card.id).await, Vec::<String>::new());
    // An Outside turn goes on after a restart, and its card still says no more.
    let paired = restart(paired).await;
    model.says("Lost.");
    tokio::time::sleep(NOTICED).await;
    assert_eq!(paired.lark().sent().await[1].status().0, "Working");
    model.fails();
    let app = paired.lark();
    app.wait_for_status(&card.id, "Not finished").await;
    let sent = app.wait_until_sent(3).await;
    assert_eq!(sent[2].words(), UNFINISHED);
    assert_eq!(sent[2].thread.as_deref(), Some("om_mei"));
    assert_no_details(&paired).await;
    paired.end().await;
}

#[tokio::test]
async fn in_a_group_whoever_asked_and_the_owner_can_stop() {
    let (model, paired) = in_a_group(&[("om_mei", "ou_mei"), ("om_bob", "ou_bob")]).await;
    let app = paired.lark();
    let sent = app.wait_until_sent(3).await;
    let card = |thread: &str| {
        let mut sent = sent.iter();
        sent.find(|card| card.thread.as_deref() == Some(thread))
            .unwrap()
            .clone()
    };
    let (mei, bob) = (card("om_mei"), card("om_bob"));
    let refused = Some(toast(
        "Only the person who asked and the owner of this Bot can stop this.",
    ));
    // To have asked something else is not enough.
    assert_eq!(press(app, "ou_bob", &mei.id, stop(&mei)).await, refused);
    assert_eq!(press(app, "ou_lee", &mei.id, stop(&mei)).await, refused);
    let stopping = Some(toast("Stopping."));
    assert_eq!(press(app, "ou_mei", &mei.id, stop(&mei)).await, stopping);
    app.wait_for_status(&mei.id, "Stopped by Mei").await;
    assert_eq!(press(app, OWNER, &bob.id, stop(&bob)).await, stopping);
    app.wait_for_status(&bob.id, "Stopped by my owner").await;
    drop(model);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(app.sent().await.len(), 3);
    assert_no_details(&paired).await;
    paired.end().await;
}

#[tokio::test]
async fn the_card_of_a_turn_in_a_topic_is_in_that_topic_with_the_answer() {
    let (model, paired) = Model::paired().await;
    let app = paired.lark();
    app.say_in_topic("om_1", OWNER, "Why twice?", "om_pair")
        .await;
    let sent = app.wait_until_sent(2).await;
    let card = &sent[1];
    assert_eq!(card.status().0, "Thinking");
    let place = |sent: &Sent| (sent.thread.clone(), sent.answers.clone());
    let topic = (Some("om_pair".to_owned()), Some("om_1".to_owned()));
    assert_eq!(place(card), topic);
    model.says("The webhook was slow.");
    let sent = app.wait_until_sent(3).await;
    assert_eq!(sent[2].words(), "The webhook was slow.");
    assert_eq!(place(&sent[2]), topic);
    paired.end().await;
}
