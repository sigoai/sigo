//! Pairing with a code, and the direct chat in Lark (SIGO-1414).

use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use sigo_chat_apps::test_support::{APP_ID, APP_SECRET, FakeLark, Sent, direct_message};

pub(super) const OWNER: &str = "ou_owner";
pub(super) const MESSAGE: &str = "im.message.receive_v1";

pub(super) struct Setup {
    pub(super) lark: FakeLark,
    pub(super) dir: PathBuf,
    pub(super) clock: Arc<FakeClock>,
    pub(super) model: Arc<dyn ModelAccessPort>,
    pub(super) brain: tokio::task::JoinHandle<()>,
}

pub(super) struct Paired {
    pub(super) setup: Setup,
    pub(super) runtime: Runtime,
    pub(super) bot: String,
}

pub(super) fn answer(text: &str) -> Value {
    json!({"choices": [{"finish_reason": "stop", "message": {"role": "assistant", "content": text}}]})
}

pub(super) fn words(sent: &[Sent]) -> Vec<&str> {
    sent.iter().map(Sent::words).collect()
}

impl Setup {
    pub(super) async fn new(first_answer: Option<Value>) -> Self {
        let (model, brain) = brain(first_answer).await;
        Self {
            lark: FakeLark::start().await,
            dir: std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4())),
            clock: Arc::new(FakeClock::new(UnixMs(1_800_000_000_000))),
            model,
            brain,
        }
    }

    pub(super) fn start(&self) -> Runtime {
        lark::start_with(
            self.dir.clone(),
            &self.lark,
            Arc::clone(&self.clock),
            Some(Arc::clone(&self.model)),
        )
    }

    pub(super) async fn paired(first_answer: Option<Value>) -> Paired {
        Self::new(first_answer).await.pair().await
    }

    pub(super) async fn pair(self) -> Paired {
        let setup = self;
        let runtime = setup.start();
        let bot = runtime.create_bot().await;
        let account = lark::connect(&runtime, &bot, APP_ID, APP_SECRET).await;
        let code = code(&runtime, &account.unwrap().id).await;
        setup.lark.say("om_pair", OWNER, &code).await;
        let sent = setup.lark.wait_until_sent(1).await;
        assert_eq!(words(&sent), ["Paired. You can talk to me here."]);
        assert_eq!(sent[0].chat, "oc_ou_owner");
        wait_status(&runtime, &bot, ChatAccountStatus::Connected).await;
        Paired {
            setup,
            runtime,
            bot,
        }
    }
}

impl Paired {
    pub(super) fn lark(&self) -> &FakeLark {
        &self.setup.lark
    }

    /// Until every event is confirmed and has reached the Bot or was turned away.
    pub(super) async fn settled(&self) {
        self.lark().wait_until_confirmed().await;
        tokio::time::timeout(PATIENCE, async {
            while self.runtime.has_waiting_events() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("a stored event never reached the Bot");
    }

    pub(super) async fn said_by_the_owner(&self) -> Vec<String> {
        let items = self.runtime.main(&self.bot).await.items.into_iter();
        items
            .filter(|item| item.kind == "user_message")
            .map(|item| item.text)
            .collect()
    }

    pub(super) async fn end(self) {
        self.runtime.stop().await;
        self.setup.brain.abort();
        std::fs::remove_dir_all(self.setup.dir).unwrap();
    }
}

pub(super) async fn code(runtime: &Runtime, account: &str) -> String {
    let request = GetPairingLinkRequest {
        account_id: account.into(),
    };
    let link = runtime
        .chats()
        .get_pairing_link(&request, RpcCallOptions::default())
        .await
        .unwrap();
    assert_eq!(
        link.url,
        "https://applink.larksuite.com/client/bot/open?appId=cli_fixture"
    );
    assert_eq!(
        link.expires_at_ms,
        runtime.lifecycle.clock.as_ref().unwrap().now().0 + 600_000
    );
    assert_eq!(link.code.len(), 6);
    assert!(link.code.bytes().all(|byte| byte.is_ascii_digit()));
    link.code
}

/// A code of six digits that is not this one.
fn other(code: &str) -> String {
    format!("{:06}", (code.parse::<u32>().unwrap() + 1) % 1_000_000)
}

#[tokio::test]
async fn only_the_code_that_counts_now_pairs_and_only_in_a_direct_chat() {
    let setup = Setup::new(None).await;
    let runtime = setup.start();
    let bot = runtime.create_bot().await;
    let account = lark::connect(&runtime, &bot, APP_ID, APP_SECRET)
        .await
        .unwrap();
    let app = &setup.lark;

    let expired = code(&runtime, &account.id).await;
    setup.clock.advance(Duration::from_secs(600));
    app.say("om_1", OWNER, &expired).await;
    let mut replaced = code(&runtime, &account.id).await;
    let mut now = code(&runtime, &account.id).await;
    while [&expired, &replaced].contains(&&now) {
        replaced = now;
        now = code(&runtime, &account.id).await;
    }
    app.say("om_2", OWNER, &replaced).await;
    let mut group = direct_message("om_3", OWNER, "text", &json!({"text": now}));
    group["message"]["chat_type"] = json!("group");
    app.push(MESSAGE, group).await;
    let mut program = direct_message("om_4", "ou_program", "text", &json!({"text": now}));
    program["sender"]["sender_type"] = json!("bot");
    app.push(MESSAGE, program).await;
    app.say("om_5", OWNER, &format!("The code is {now}")).await;
    app.say("om_6", OWNER, "Hello").await;
    let picture = direct_message("om_7", OWNER, "image", &json!({"image_key": "img_1"}));
    app.push(MESSAGE, picture).await;
    app.wait_until_confirmed().await;
    assert_ne!(
        runtime.account(&bot).await.status(),
        ChatAccountStatus::Connected
    );
    // Until it is paired the Bot says nothing to anybody, and shows nothing.
    assert_eq!(app.sent().await.len(), 0);
    assert_eq!(app.reactions().await, []);

    // As the dialog shows it, from somebody who is not known yet.
    let (first, last) = now.split_at(3);
    app.say("om_8", "ou_first", &format!("{first} {last}"))
        .await;
    let sent = app.wait_until_sent(1).await;
    assert_eq!(words(&sent), ["Paired. You can talk to me here."]);
    assert_eq!(sent[0].chat, "oc_ou_first");
    wait_status(&runtime, &bot, ChatAccountStatus::Connected).await;
    // A new code needs no new connection, which the console and the owner's message rely on.
    assert_eq!(app.connections().await, 1);
    let snapshot = tokio::time::timeout(PATIENCE, async {
        loop {
            if let Ok(Some(snapshot)) = sigo_protocol::runtime_state::read_runtime_state(&setup.dir)
                && snapshot.push_alerts.iter().any(|a| a.category == "pairing")
            {
                break snapshot;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("missing pairing push");
    assert_eq!(snapshot.push_alerts.len(), 1);
    Paired {
        setup,
        runtime,
        bot,
    }
    .end()
    .await;
}

#[tokio::test]
async fn wrong_codes_are_limited_for_each_person_and_for_each_code() {
    let setup = Setup::new(None).await;
    let runtime = setup.start();
    let bot = runtime.create_bot().await;
    let account = lark::connect(&runtime, &bot, APP_ID, APP_SECRET)
        .await
        .unwrap();
    let app = &setup.lark;
    let mut message = 0;
    let mut guess = async |person: &str, code: &str| {
        message += 1;
        app.say(&format!("om_{message}"), person, code).await;
        app.wait_until_confirmed().await;
        runtime.account(&bot).await.status() == ChatAccountStatus::Connected
    };

    // Ten people with five guesses each use the code up, also for somebody new.
    let first = code(&runtime, &account.id).await;
    for person in 0..10 {
        for _ in 0..5 {
            assert!(!guess(&format!("ou_{person}"), &other(&first)).await);
        }
    }
    assert!(!guess("ou_new", &first).await);

    // One person cannot go on after five, even with the right code. The next one can.
    let second = code(&runtime, &account.id).await;
    for _ in 0..5 {
        assert!(!guess("ou_guesser", &other(&second)).await);
    }
    assert!(!guess("ou_guesser", &second).await);
    assert!(guess(OWNER, &second).await);
    Paired {
        setup,
        runtime,
        bot,
    }
    .end()
    .await;
}

#[tokio::test]
async fn the_owner_talks_in_the_bot_conversation_and_sees_at_once_that_it_arrived() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.say("om_1", OWNER, "Is the payment page up?").await;
    let sent = app.wait_until_sent(2).await;
    assert_eq!(sent[1].words(), "Hello from Ada.");
    assert_eq!(sent[1].kind, "interactive");
    assert_eq!(
        sent[1].content,
        json!({
            "schema": "2.0",
            "config": {"update_multi": true, "summary": {"content": "Hello from Ada."}},
            "body": {"elements": [{"tag": "markdown", "content": "Hello from Ada."}]},
        })
    );
    // The same message in another event is no other message.
    app.say("om_1", OWNER, "Is the payment page up?").await;
    // Six digits are a code only while there is nobody to talk to.
    app.say("om_2", OWNER, "482719").await;
    app.wait_until_sent(3).await;
    let post = json!({"title": "", "content": [[{"tag": "text", "text": "With "},
        {"tag": "text", "text": "style", "style": ["bold"]}]]});
    app.push(MESSAGE, direct_message("om_3", OWNER, "post", &post))
        .await;
    app.wait_until_sent(4).await;
    paired.settled().await;
    assert_eq!(
        paired.said_by_the_owner().await,
        ["Is the payment page up?", "482719", "With style"]
    );
    let items = paired.runtime.main(&paired.bot).await.items;
    let said = items.iter().filter(|item| item.kind == "user_message");
    for item in said {
        let payload: Value = serde_json::from_str(&item.payload_json).unwrap();
        assert_eq!(
            payload["source"],
            json!({"kind": "chat_account", "label": "Lark"})
        );
    }
    let marked = |message: &str| (message.to_owned(), "OnIt".to_owned());
    assert_eq!(
        app.reactions().await,
        [marked("om_1"), marked("om_2"), marked("om_3")]
    );
    paired.end().await;
}

#[tokio::test]
async fn a_reaction_comes_before_the_model_is_asked() {
    let (model, brain, release) = held_brain().await;
    let mut setup = Setup::new(None).await;
    setup.brain.abort();
    (setup.model, setup.brain) = (model, brain);
    let runtime = setup.start();
    let bot = runtime.create_bot().await;
    let account = lark::connect(&runtime, &bot, APP_ID, APP_SECRET).await;
    let code = code(&runtime, &account.unwrap().id).await;
    setup.lark.say("om_pair", OWNER, &code).await;
    setup.lark.wait_until_sent(1).await;
    // A reaction that Lark refuses changes nothing.
    let refused = json!({"code": 231_001, "msg": "reaction type is invalid."});
    let path = "/open-apis/im/v1/messages/om_1/reactions";
    setup.lark.fail_next(path, 400, refused).await;
    setup.lark.say("om_1", OWNER, "One").await;
    setup.lark.say("om_2", OWNER, "Two").await;
    tokio::time::timeout(PATIENCE, async {
        while setup.lark.reactions().await.len() < 2 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("no reaction");
    assert_eq!(setup.lark.sent().await.len(), 1);
    release.send(true).unwrap();
    setup.lark.wait_until_sent(2).await;
    Paired {
        setup,
        runtime,
        bot,
    }
    .end()
    .await;
}

#[tokio::test]
async fn others_are_told_once_an_hour_and_other_bots_never() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.say("om_1", "ou_priya", "Hi, can you look up an order for me?")
        .await;
    app.say("om_2", "ou_priya", "Hello?").await;
    let mut program = direct_message("om_3", "ou_program", "text", &json!({"text": "Hi"}));
    program["sender"]["sender_type"] = json!("bot");
    app.push(MESSAGE, program).await;
    paired.settled().await;
    let private = "This Bot is private.";
    let sent = app.wait_until_sent(2).await;
    assert_eq!(words(&sent[1..]), [private]);
    assert_eq!(sent[1].chat, "oc_ou_priya");
    assert_eq!(sent[1].kind, "text");

    paired.setup.clock.advance(Duration::from_secs(3600));
    app.say("om_4", "ou_priya", "Anybody?").await;
    let sent = app.wait_until_sent(3).await;
    paired.settled().await;
    assert_eq!(words(&sent[1..]), [private, private]);
    assert_eq!(app.sent().await.len(), 3);
    assert_eq!(app.reactions().await, []);
    assert_eq!(paired.said_by_the_owner().await, Vec::<String>::new());
    paired.end().await;
}

#[tokio::test]
async fn what_the_bot_cannot_take_is_said_to_be_unreadable() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    for (message, kind, content) in [
        ("om_1", "audio", json!({"file_key": "file_2"})),
        ("om_4", "media", json!({"file_key": "file_3"})),
        ("om_5", "sticker", json!({"file_key": "file_4"})),
        (
            "om_6",
            "merge_forward",
            json!("Merged and Forwarded Message"),
        ),
        ("om_7", "location", json!({"name": "Here"})),
    ] {
        app.push(MESSAGE, direct_message(message, OWNER, kind, &content))
            .await;
    }
    app.push(
        MESSAGE,
        direct_message("om_3", OWNER, "system", &json!({"template": "x"})),
    )
    .await;
    let sent = app.wait_until_sent(6).await;
    paired.settled().await;
    let accepted =
        "I can read text, pictures and files. I cannot listen to voice messages or watch videos.";
    assert_eq!(words(&sent[1..]), [accepted; 5]);
    assert_eq!(app.sent().await.len(), 6);
    // A reaction would say that the Bot looks at it.
    assert_eq!(app.reactions().await, []);
    assert_eq!(paired.said_by_the_owner().await, Vec::<String>::new());
    paired.end().await;
}

#[tokio::test]
async fn a_message_whose_confirmation_is_lost_is_shown_once() {
    let paired = Setup::paired(None).await;
    paired.lark().lose_next_send_answer().await;
    paired.lark().say("om_1", OWNER, "Hello").await;
    paired.lark().wait_until_sent(2).await;
    paired.lark().say("om_2", OWNER, "And again").await;
    let sent = paired.lark().wait_until_sent(3).await;
    paired.settled().await;
    // The first answer was sent twice, and Lark shows it once.
    assert_eq!(words(&sent[1..]), ["Hello from Ada.", "Hello from Ada."]);
    assert_eq!(paired.lark().sends_attempted_at().await.len(), 4);

    // The same after a crash between the send and its record.
    let reached = paired.lark().stop_at(Boundary::Sent(0)).await;
    paired.lark().say("om_3", OWNER, "Last").await;
    tokio::time::timeout(PATIENCE, reached)
        .await
        .unwrap()
        .unwrap();
    let Paired {
        setup,
        runtime,
        bot,
    } = paired;
    runtime.stop().await;
    let runtime = setup.start();
    setup.lark.wait_connected(true).await;
    setup.lark.wait_until_sent(4).await;
    setup.lark.say("om_4", OWNER, "Really").await;
    setup.lark.wait_until_sent(5).await;
    let paired = Paired {
        setup,
        runtime,
        bot,
    };
    paired.settled().await;
    assert_eq!(paired.lark().sent().await.len(), 5);
    assert_eq!(paired.lark().sends_attempted_at().await.len(), 7);
    paired.end().await;
}

#[tokio::test]
async fn a_long_answer_comes_in_cards_that_lark_takes() {
    let table = "| Day | Receipts |\n| - | -: |\n| Thu | 1,180 |";
    let code = "await receipts.send(\"payment\")\n".repeat(600);
    let text = format!(
        "# What happened\n\nThe webhook wrote **every** call.\n\n{table}\n\n{table}\n\n{table}\n\n{table}\n\n\
         - one\n- two\n\n## What stops it\n\n```js\n{code}```\n\n<at id=all></at> \
         ![chart](https://x.test/a.png)"
    );
    let paired = Setup::paired(Some(answer(&text))).await;
    paired.lark().say("om_1", OWNER, "Why?").await;
    let sent = paired.lark().wait_until_sent(3).await;
    paired.settled().await;
    let cards = &sent[1..];
    assert!(cards.iter().all(|card| card.kind == "interactive"));
    assert!(cards[0].words().starts_with(
        "#### What happened\n\nThe webhook wrote **every** call.\n\n| Day | Receipts |\n| --- | ---: |"
    ));
    assert_eq!(cards[0].words().matches("| --- |").count(), 3);
    assert!(cards[1].words().starts_with("| Day | Receipts |"));
    assert!(
        cards[1]
            .words()
            .contains("- one\n- two\n\n##### What stops it\n\n```js\nawait")
    );
    assert!(cards[1].words().contains(&code));
    assert!(
        cards[1]
            .words()
            .ends_with("&#60;at id=all&#62;&#60;/at&#62; [chart](https://x.test/a.png)")
    );
    paired.end().await;
}

#[tokio::test]
async fn an_answer_that_lark_refuses_is_never_silence_and_holds_up_nothing() {
    let paired = Setup::paired(Some(answer("Run `sleep 70`."))).await;
    let app = paired.lark();
    app.refuse_next_send(403, None).await;
    app.say("om_1", OWNER, "How?").await;
    let sent = app.wait_until_sent(2).await;
    assert_eq!(
        sent[1].words(),
        "Lark did not take this message. Read it in Sigo."
    );

    // A card that Lark cannot make goes as text.
    let refused =
        json!({"code": 230_099, "msg": "Failed to create card content, ext=ErrCode: 200570; "});
    app.refuse_next_send(400, Some(refused)).await;
    app.say("om_2", OWNER, "And now?").await;
    let sent = app.wait_until_sent(3).await;
    assert_eq!(
        (sent[2].kind.as_str(), sent[2].words()),
        ("text", "Hello from Ada.")
    );

    app.say("om_3", OWNER, "Next").await;
    let sent = app.wait_until_sent(4).await;
    assert_eq!(sent[3].kind, "interactive");
    paired.end().await;
}

#[tokio::test]
async fn a_rate_limit_is_waited_for_and_the_answer_arrives() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.limit_next_send(2).await;
    app.say("om_1", OWNER, "Hello").await;
    app.wait_until_sent(2).await;
    let attempts = app.sends_attempted_at().await;
    assert_eq!(attempts.len(), 3);
    assert!(attempts[2] - attempts[1] >= Duration::from_secs(2));
    assert_eq!(app.sent().await[1].words(), "Hello from Ada.");
    paired.end().await;
}

#[tokio::test]
async fn a_path_from_lark_requires_a_trusted_device() {
    let checkout = std::env::temp_dir().join(format!("sigo-checkout-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&checkout).unwrap();
    let args = json!({"title": "Fix login", "directory": checkout}).to_string();
    let call = json!({"choices": [{"message": {"content": null, "tool_calls": [
        {"id": "call_0", "type": "function", "function": {"name": "bot_create_task", "arguments": args}}
    ]}}]});
    let paired = Setup::paired(Some(call)).await;
    let request = format!("Fix login in {}", checkout.display());
    paired.lark().say("om_1", OWNER, &request).await;
    let response = tokio::time::timeout(PATIENCE, async {
        loop {
            let response = paired.runtime.bot(&paired.bot).await;
            // The turn that asks counts as work until it ends; an agent would go on.
            let working = response.bot.as_ref().unwrap().in_progress_count > 0;
            if !working && !response.decision_cards_json.is_empty() {
                break response;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let card: Value = serde_json::from_str(&response.decision_cards_json[0]).unwrap();
    assert_eq!(card["kind"], "question");
    assert_eq!(card["payload"]["answerableOn"], "trusted_device");
    paired.end().await;
    std::fs::remove_dir_all(checkout).unwrap();
}

/// Somebody presses a button. Returns what Lark is told, for only them to see.
pub(super) async fn press(
    lark: &FakeLark,
    person: &str,
    message: &str,
    value: Value,
) -> Option<Value> {
    let press = json!({"operator": {"open_id": person}, "token": "c-1",
        "action": {"tag": "button", "value": value},
        "context": {"open_message_id": message, "open_chat_id": "oc_ou_owner"}});
    let event = lark.push("card.action.trigger", press).await;
    lark.wait_until_confirmed().await;
    let confirmed = lark.confirmations().await;
    let confirmed = confirmed.iter().find(|c| c["event"] == *event).unwrap();
    assert_eq!(confirmed["code"], 200);
    let data = STANDARD.decode(confirmed["data"].as_str()?).unwrap();
    Some(serde_json::from_slice(&data).unwrap())
}

pub(super) fn toast(words: &str) -> Value {
    json!({"toast": {"type": "info", "content": words}})
}

#[tokio::test]
async fn a_button_that_nobody_knows_says_so_to_whoever_pressed_it() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    assert_eq!(
        press(app, OWNER, "om_old", json!({"action": "gone"})).await,
        Some(toast("This button no longer works. Open Sigo."))
    );
    // A button that opens a link does its work in Lark.
    assert_eq!(press(app, OWNER, "om_old", json!({})).await, None);
    paired.end().await;
}

#[tokio::test]
async fn an_answer_that_quotes_a_question_settles_that_question() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let question =
        json!({"title": "Color", "prompt": "Which color?", "allowFreeText": true, "options": []});
    let question = notices::open(&paired.runtime, &paired.bot, "question", question).await;
    let sent = app.wait_until_sent(2).await;
    assert_eq!(sent[1].words(), "Which color?");
    // The Bot learns the id of its message after Lark shows it.
    tokio::time::timeout(PATIENCE, async {
        let db = rusqlite::Connection::open(paired.setup.dir.join("bots.sqlite")).unwrap();
        while db
            .query_row(
                "SELECT COUNT(*) FROM chatapp_decision_notices WHERE message IS NOT NULL",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap()
            == 0
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let mut quoting = direct_message("om_1", OWNER, "text", &json!({"text": "Blue"}));
    quoting["message"]["parent_id"] = json!(sent[1].id);
    app.push(MESSAGE, quoting).await;
    // Any other quote is an ordinary message.
    let mut ordinary = direct_message("om_2", OWNER, "text", &json!({"text": "Go on"}));
    ordinary["message"]["parent_id"] = json!(sent[0].id);
    app.push(MESSAGE, ordinary).await;
    app.wait_until_sent(3).await;
    paired.settled().await;
    let card = notices::card(&paired.runtime, &paired.bot, &question["id"]).await;
    assert_eq!(card["answer"]["text"], "Blue");
    assert_eq!(paired.said_by_the_owner().await, ["Go on"]);
    paired.end().await;
}
