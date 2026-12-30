//! Decisions and Questions in the direct chat of Lark (SIGO-1417).

use super::{
    lark_direct::{MESSAGE, OWNER, code, press, toast},
    *,
};
use sigo_chat_apps::test_support::{
    APP_ID, APP_SECRET, FakeLark, Sent, direct_message, in_thread, listed,
};
use sigo_protocol::bots::v1::AnswerDecisionCardRequest;
use sigo_service_client::RuntimeRelay;

pub(super) const NOW: i64 = 1_800_000_000_000;

/// A Bot with a direct chat in Lark, and where a test wants it one in Telegram.
pub(super) struct Chats {
    pub(super) lark: FakeLark,
    telegram: FakeTelegram,
    relay: Option<Arc<dyn RuntimeRelay>>,
    model: Arc<dyn ModelAccessPort>,
    clock: Arc<FakeClock>,
    dir: PathBuf,
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

impl Chats {
    pub(super) async fn new() -> Self {
        let (model, brain) = brain(None).await;
        Self {
            lark: FakeLark::start().await,
            telegram: FakeTelegram::start().await,
            relay: None,
            model,
            clock: Arc::new(FakeClock::new(UnixMs(NOW))),
            dir: std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4())),
            tasks: vec![brain],
        }
    }

    /// The same on a computer that is linked to an account service.
    async fn linked() -> Self {
        let mut chats = Self::new().await;
        let (relay, service) = notices::link().await;
        chats.relay = Some(relay);
        chats.tasks.push(service);
        chats
    }

    fn start(&self) -> Runtime {
        let mut lifecycle = RuntimeLifecycle::new();
        lifecycle.lark = Some(self.lark.client());
        lifecycle.telegram = Some(self.telegram.client());
        lifecycle.model = Some(Arc::clone(&self.model));
        lifecycle.clock = Some(Arc::<FakeClock>::clone(&self.clock));
        lifecycle.relay.clone_from(&self.relay);
        Runtime::start_with_lifecycle(self.dir.clone(), lifecycle)
    }

    /// Pairs Lark, whose first message is then the answer to the code.
    async fn pair_lark(&self, runtime: &Runtime, bot: &str) -> String {
        let account = lark::connect(runtime, bot, APP_ID, APP_SECRET)
            .await
            .unwrap();
        let code = code(runtime, &account.id).await;
        let mut typed = direct_message("om_pair", OWNER, "text", &json!({"text": code}));
        typed["message"]["create_time"] = json!(self.clock.now().0.to_string());
        self.lark.push(MESSAGE, typed).await;
        self.lark.wait_until_sent(1).await;
        account.id
    }

    pub(super) async fn paired(&self) -> (Runtime, String) {
        let runtime = self.start();
        let bot = runtime.create_bot().await;
        self.pair_lark(&runtime, &bot).await;
        (runtime, bot)
    }

    /// Until every event has reached the Bot or was turned away.
    async fn settled(&self, runtime: &Runtime) {
        self.lark.wait_until_confirmed().await;
        until("a stored event never reached the Bot", async || {
            !runtime.has_waiting_events()
        })
        .await;
    }

    /// The notice at this place, once the Bot knows its id.
    pub(super) async fn notice(&self, index: usize) -> Sent {
        let sent = self.lark.wait_until_sent(index + 1).await.remove(index);
        until("the Bot never saved the id of its notice", async || {
            let db = rusqlite::Connection::open(self.dir.join("bots.sqlite")).unwrap();
            db.busy_timeout(PATIENCE).unwrap();
            db.query_row(
                "SELECT EXISTS (SELECT 1 FROM chatapp_decision_notices WHERE message = ?1)",
                [&sent.id],
                |row| row.get(0),
            )
            .unwrap()
        })
        .await;
        sent
    }

    /// The card at this place, once it is changed to say this.
    pub(super) async fn wait_until_it_says(&self, index: usize, words: &str) -> Value {
        until(words, async || {
            says(&self.lark.sent().await[index].content).contains(&words.to_owned())
        })
        .await;
        self.lark.sent().await.remove(index).content
    }

    /// The owner replies to a message of the Bot.
    async fn quote(&self, id: &str, to: &str, text: &str) {
        let mut reply = direct_message(id, OWNER, "text", &json!({"text": text}));
        reply["message"]["parent_id"] = json!(to);
        reply["message"]["create_time"] = json!(self.clock.now().0.to_string());
        self.lark.push(MESSAGE, reply).await;
    }

    pub(super) async fn end(self, runtime: Runtime) {
        runtime.stop().await;
        for task in self.tasks {
            task.abort();
        }
        std::fs::remove_dir_all(self.dir).unwrap();
    }
}

pub(super) async fn until(otherwise: &str, mut done: impl AsyncFnMut() -> bool) {
    tokio::time::timeout(PATIENCE, async {
        while !done().await {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("{otherwise}"));
}

/// Everything that a card shows, from its title down.
pub(super) fn says(card: &Value) -> Vec<String> {
    let elements = card["body"]["elements"].as_array().unwrap().iter();
    let words = elements.map(|element| match element["tag"].as_str().unwrap() {
        "button" => &element["text"]["content"],
        _ => &element["content"],
    });
    std::iter::once(&card["header"]["title"]["content"])
        .chain(words)
        .map(|words| words.as_str().unwrap_or_default().to_owned())
        .collect()
}

fn buttons(card: &Value) -> Vec<&Value> {
    let elements = card["body"]["elements"].as_array().unwrap().iter();
    elements
        .filter(|element| element["tag"] == "button")
        .map(|button| &button["behaviors"])
        .collect()
}

pub(super) fn how_far() -> Value {
    json!({"title": "Receipts", "prompt": "How far back should I look?", "allowFreeText": true,
        "options": [{"key": "a", "label": "Only Friday"}, {"key": "b", "label": "The last 30 days"},
            {"key": "c", "label": "Another time", "typed": true}]})
}

pub(super) fn choice(index: usize) -> Value {
    json!({"action": "answer", "choice": index})
}

/// Answers it in Sigo.
async fn answer_in_sigo(runtime: &Runtime, bot: &str, question: &Value, answer: Value) {
    let request = AnswerDecisionCardRequest {
        bot_id: bot.into(),
        card_id: question["id"].as_str().unwrap().into(),
        expected_version: 1,
        answer_json: answer.to_string(),
        device_label: "Desktop".into(),
    };
    let answered = BotsServiceClient::new(runtime.rpc.clone())
        .answer_decision_card(&request, RpcCallOptions::default())
        .await
        .unwrap();
    assert!(answered.ok, "{}", answered.reason);
}

#[tokio::test]
async fn what_needs_a_trusted_device_has_only_a_link_and_lark_never_settles_it() {
    let chats = Chats::linked().await;
    let (runtime, bot) = chats.paired().await;
    let lark = &chats.lark;
    let proposal = json!({"title": "Fix the login page", "prompt": "Proposed Task",
        "proposal": {"description": "", "checklist": []}, "answerableOn": "trusted_device",
        "allowFreeText": false,
        "options": [{"key": "start", "label": "Start"}, {"key": "decline", "label": "Don't start"}]});
    let choose = json!({"title": "Pick", "prompt": "Choose one", "allowFreeText": false,
        "options": [{"key": "a", "label": "A"}]});
    let directory = json!({"title": "Where?", "prompt": "Which directory?",
        "answerableOn": "trusted_device", "allowFreeText": true});
    for (round, (kind, payload, title, line)) in [
        (
            "guardrail",
            json!({"title": "Index", "detail": "Add an index to the orders table?"}),
            "Ada needs your approval",
            "Add an index to the orders table?",
        ),
        (
            "delivery",
            json!({"title": "Review"}),
            "Ada needs your review",
            "Ready for your review.",
        ),
        (
            "question",
            proposal,
            "Ada needs your approval",
            "Fix the login page",
        ),
        ("question", choose, "Ada has a question", "Choose one"),
        (
            "question",
            directory,
            "Ada has a question",
            "Which directory?",
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let decision = notices::open(&runtime, &bot, kind, payload).await;
        let id = decision["id"].as_str().unwrap();
        // Each round adds the notice, the answer to the quote, and the reply to the message.
        let index = 1 + 3 * round;
        let notice = chats.notice(index).await;
        assert_eq!(notice.chat, "oc_ou_owner");
        assert_eq!(
            says(&notice.content),
            [
                title,
                line,
                "Open in Sigo",
                "You can answer this only in Sigo."
            ]
        );
        let link = format!(
            "https://bots.example.org/computers/01234567-89ab-cdef-0123-456789abcdef/bots/{bot}?decision={id}"
        );
        assert_eq!(
            buttons(&notice.content),
            [&json!([{"type": "open_url", "default_url": link}])]
        );

        for value in [
            choice(0),
            json!({"action": "answer", "choice": "start", "decision": "approve"}),
            json!({"action": "approve", "card": id}),
        ] {
            assert_eq!(
                press(lark, OWNER, &notice.id, value).await,
                Some(toast("This button no longer works. Open Sigo."))
            );
        }
        chats
            .quote(&format!("om_quote_{round}"), &notice.id, "yes")
            .await;
        assert_eq!(
            lark.wait_until_sent(index + 2).await[index + 1].words(),
            link
        );
        lark.say(&format!("om_say_{round}"), OWNER, "Start").await;
        lark.wait_until_sent(index + 3).await;
        chats.settled(&runtime).await;
        let card = notices::card(&runtime, &bot, &decision["id"]).await;
        assert_eq!(card["status"], "pending", "{kind}");
        assert_eq!(card["version"], 1);
        assert_eq!(
            says(&lark.sent().await[index].content),
            says(&notice.content)
        );
    }
    chats.end(runtime).await;
}

#[tokio::test]
async fn without_an_account_service_a_decision_has_no_link() {
    let chats = Chats::new().await;
    let (runtime, bot) = chats.paired().await;
    let merge = json!({"title": "Merge", "detail": "Merge to **main**? <at id=all></at>"});
    notices::open(&runtime, &bot, "guardrail", merge).await;
    let notice = chats.notice(1).await;
    assert_eq!(
        says(&notice.content),
        [
            "Ada needs your approval",
            "Merge to **main**? &#60;at id=all&#62;&#60;/at&#62;",
            "You can answer this only in Sigo."
        ]
    );
    chats.end(runtime).await;
}

#[tokio::test]
async fn a_press_is_the_typed_answer_of_the_owner_and_counts_once() {
    let chats = Chats::new().await;
    let (runtime, bot) = chats.paired().await;
    let lark = &chats.lark;
    let question = notices::open(&runtime, &bot, "question", how_far()).await;
    let other = json!({"prompt": "Which color?", "options": [{"key": "r", "label": "Red"}]});
    let other = notices::open(&runtime, &bot, "question", other).await;
    let notice = chats.notice(1).await;
    chats.notice(2).await;
    assert_eq!(
        says(&notice.content),
        [
            "Ada has a question",
            "How far back should I look?",
            "Only Friday",
            "The last 30 days",
            "Or reply to this message with your answer."
        ]
    );
    assert_eq!(
        buttons(&notice.content)[1],
        &json!([{"type": "callback", "value": choice(1)}])
    );

    // Nobody else, whatever the button says about itself.
    let mut forged = choice(1);
    forged["operator"] = json!(OWNER);
    assert_eq!(
        press(lark, "ou_priya", &notice.id, forged).await,
        Some(toast("Only the owner of this Bot can answer this."))
    );
    for value in [
        choice(2),
        json!({"action": "answer"}),
        json!({"action": "answer", "choice": -1}),
    ] {
        assert_eq!(
            press(lark, OWNER, &notice.id, value).await,
            Some(toast("This button no longer works. Open Sigo."))
        );
    }
    let card = notices::card(&runtime, &bot, &question["id"]).await;
    assert_eq!(card["status"], "pending");

    let chosen = [
        "Ada has a question",
        "How far back should I look?",
        "You answered: The last 30 days",
    ];
    // The first press counts. A later one shows what it was.
    for index in [1, 1, 0] {
        let answer = press(lark, OWNER, &notice.id, choice(index)).await.unwrap();
        assert_eq!(answer["card"]["type"], "raw");
        assert_eq!(says(&answer["card"]["data"]), chosen);
    }
    let changed = chats.wait_until_it_says(1, chosen[2]).await;
    assert_eq!(says(&changed), chosen);
    let card = notices::card(&runtime, &bot, &question["id"]).await;
    assert_eq!(card["version"], 2);
    assert_eq!(
        card["answer"],
        json!({"kind": "text", "text": "The last 30 days",
            "source": {"kind": "chat_account", "label": "Lark"}})
    );
    let card = notices::card(&runtime, &bot, &other["id"]).await;
    assert_eq!(card["status"], "pending");
    chats.end(runtime).await;
}

#[tokio::test]
async fn buttons_go_wherever_the_question_was_answered() {
    let chats = Chats::new().await;
    let (runtime, bot) = chats.paired().await;
    let first = notices::open(&runtime, &bot, "question", how_far()).await;
    let second = json!({"prompt": "Which color?"});
    let second = notices::open(&runtime, &bot, "question", second).await;
    chats.notice(1).await;
    let color = chats.notice(2).await;
    assert_eq!(
        says(&color.content)[2..],
        ["Reply to this message with your answer."]
    );

    // A quoted reply answers the one that it quotes.
    chats.quote("om_1", &color.id, "Blue").await;
    chats.wait_until_it_says(2, "You answered: Blue").await;
    let card = notices::card(&runtime, &bot, &second["id"]).await;
    assert_eq!(card["answer"]["text"], "Blue");
    let card = notices::card(&runtime, &bot, &first["id"]).await;
    assert_eq!(card["status"], "pending");

    // In Sigo, while the Bot is muted, and while Lark does not take the change until a restart.
    notices::mute(&runtime, &bot, true).await;
    let path = format!(
        "/open-apis/im/v1/messages/{}",
        chats.lark.sent().await[1].id
    );
    let busy = json!({"code": 1, "msg": "internal error"});
    for _ in 0..100 {
        chats.lark.fail_next(&path, 500, busy.clone()).await;
    }
    let answer = json!({"kind": "option", "optionKey": "a", "label": "Only Friday"});
    answer_in_sigo(&runtime, &bot, &first, answer).await;
    until("Lark was never asked to change the card", async || {
        let calls = chats.lark.calls().await;
        calls.iter().any(|call| call["path"] == path)
    })
    .await;
    // What the Bot says does not wait for that.
    chats.lark.say("om_2", OWNER, "Hello").await;
    let sent = chats.lark.wait_until_sent(4).await;
    assert_eq!(sent[3].words(), "Hello from Ada.");
    chats.settled(&runtime).await;
    runtime.stop().await;
    chats.lark.clear_faults().await;
    let runtime = chats.start();
    let changed = chats
        .wait_until_it_says(1, "You answered: Only Friday")
        .await;
    assert_eq!(buttons(&changed), Vec::<&Value>::new());
    assert_eq!(chats.lark.sent().await.len(), 4);
    chats.end(runtime).await;
}

#[tokio::test]
async fn a_question_that_ended_without_an_answer_has_nothing_to_press() {
    let chats = Chats::new().await;
    let (runtime, bot) = chats.paired().await;
    let question = notices::open(&runtime, &bot, "question", how_far()).await;
    let notice = chats.notice(1).await;
    let turns = runtime.lifecycle.turns.get().unwrap();
    turns
        .turn_store()
        .mark_decision_card_stale(
            &bot.parse().unwrap(),
            &question["id"].as_str().unwrap().parse().unwrap(),
            1,
            "Not needed.",
            NOW,
        )
        .await
        .unwrap();
    let over = "This question is no longer open.";
    let answer = press(&chats.lark, OWNER, &notice.id, choice(0)).await;
    assert_eq!(says(&answer.unwrap()["card"]["data"])[2], over);
    turns.emit_bots_updated().await;
    chats.wait_until_it_says(1, over).await;
    chats.end(runtime).await;
}

#[tokio::test]
async fn a_muted_bot_says_nothing_here_either() {
    let chats = Chats::new().await;
    let (runtime, bot) = chats.paired().await;
    notices::mute(&runtime, &bot, true).await;
    notices::open(&runtime, &bot, "question", how_far()).await;
    chats.lark.say("om_1", OWNER, "Hello").await;
    let sent = chats.lark.wait_until_sent(2).await;
    assert_eq!(sent[1].words(), "Hello from Ada.");
    chats.settled(&runtime).await;
    assert_eq!(chats.lark.sent().await.len(), 2);
    notices::mute(&runtime, &bot, false).await;
    let sent = chats.lark.wait_until_sent(3).await;
    assert_eq!(says(&sent[2].content)[0], "Ada has a question");
    chats.end(runtime).await;
}

/// The owner speaks in Telegram, this long after the test began.
fn on_telegram(update: i64, seconds: i64) -> Value {
    let mut said = message(update, 9, "Hello");
    said["message"]["date"] = json!(NOW / 1000 + seconds);
    said
}

#[tokio::test]
async fn a_notice_goes_only_to_the_chat_that_was_used_last() {
    let chats = Chats::new().await;
    let runtime = chats.start();
    let (bot, _, _) = pair(&runtime, &chats.telegram).await;
    chats.clock.advance(Duration::from_secs(1));
    let account = chats.pair_lark(&runtime, &bot).await;
    let ask = async |runtime: &Runtime, prompt: &str| {
        let options = json!([{"key": "y", "label": "Yes"}]);
        let payload = json!({"prompt": prompt, "options": options});
        notices::open(runtime, &bot, "question", payload).await;
    };
    let told = async || {
        let mut told = Vec::new();
        for sent in chats.telegram.sent().await {
            let text = sent["text"].as_str().unwrap();
            told.extend(
                text.strip_prefix("Question: ")
                    .and_then(|rest| rest.lines().next())
                    .map(|q| format!("Telegram {q}")),
            );
        }
        for sent in chats.lark.sent().await {
            if sent.kind == "interactive" && sent.content["header"].is_object() {
                told.push(format!("Lark {}", says(&sent.content)[1]));
            }
        }
        told
    };
    let wait_for = async |expected: &[&str]| {
        until("nobody was told", async || {
            told().await.len() >= expected.len()
        })
        .await;
        assert_eq!(told().await, expected);
    };

    ask(&runtime, "First?").await;
    wait_for(&["Lark First?"]).await;

    // Speaking there moves the notices, and what was told already is not told again.
    chats.clock.advance(Duration::from_secs(10));
    chats.telegram.push(on_telegram(701, 5)).await;
    wait_for_replies(&chats.telegram, 1).await;
    ask(&runtime, "Second?").await;
    wait_for(&["Telegram Second?", "Lark First?"]).await;

    // That survives a restart.
    runtime.stop().await;
    let runtime = chats.start();
    chats.lark.wait_connected(true).await;
    ask(&runtime, "Third?").await;
    wait_for(&["Telegram Second?", "Telegram Third?", "Lark First?"]).await;

    // A press is a use as well.
    let first = chats.notice(1).await;
    press(&chats.lark, OWNER, &first.id, choice(0)).await;
    ask(&runtime, "Fourth?").await;
    let all = [
        "Telegram Second?",
        "Telegram Third?",
        "Lark First?",
        "Lark Fourth?",
    ];
    wait_for(&all).await;

    // A chat that cannot work until somebody acts is passed over.
    chats.lark.turn_off(true).await;
    wait_status(&runtime, &bot, ChatAccountStatus::TurnedOff).await;
    ask(&runtime, "Fifth?").await;
    until("nobody was told", async || {
        told().await.contains(&"Telegram Fifth?".to_owned())
    })
    .await;

    // Nobody can answer in a chat that is gone, so the other one hears what still waits.
    let request = RemoveChatAccountRequest {
        account_id: account,
    };
    let removed = runtime.chats();
    removed
        .remove_chat_account(&request, RpcCallOptions::default())
        .await
        .unwrap();
    until("the other chat was never told", async || {
        told().await.contains(&"Telegram Fourth?".to_owned())
    })
    .await;
    chats.end(runtime).await;
}

/// The Bot sent its notice, and was cut off before it saved which message that is.
async fn cut_off_after(
    chats: &Chats,
    runtime: &Runtime,
    bot: &str,
    kind: &str,
    payload: Value,
) -> Value {
    let reached = chats.lark.stop_at(Boundary::NoticeSent).await;
    let decision = notices::open(runtime, bot, kind, payload).await;
    tokio::time::timeout(PATIENCE, reached)
        .await
        .unwrap()
        .unwrap();
    decision
}

async fn said_by_the_owner(runtime: &Runtime, bot: &str) -> usize {
    let items = runtime.main(bot).await.items;
    items
        .iter()
        .filter(|item| item.kind == "user_message")
        .count()
}

#[tokio::test]
async fn a_quote_of_a_notice_whose_message_was_not_saved_is_no_word_for_the_bot() {
    let chats = Chats::new().await;
    let (runtime, bot) = chats.paired().await;
    chats.lark.say("om_0", OWNER, "Hello").await;
    chats.lark.wait_until_sent(2).await;
    let color = json!({"prompt": "Which color?"});
    let question = cut_off_after(&chats, &runtime, &bot, "question", color).await;
    let notice = chats.lark.wait_until_sent(3).await[2].id.clone();
    chats.quote("om_1", &notice, "Blue").await;
    chats.lark.wait_until_confirmed().await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(said_by_the_owner(&runtime, &bot).await, 1);
    // The restart sends the notice again, which tells Sigo its message.
    runtime.stop().await;
    let runtime = chats.start();
    chats.settled(&runtime).await;
    let card = notices::card(&runtime, &bot, &question["id"]).await;
    assert_eq!(card["answer"]["text"], "Blue");
    assert_eq!(said_by_the_owner(&runtime, &bot).await, 1);
    // What the Bot said before is still something to quote.
    let answer = chats.lark.sent().await[1].id.clone();
    chats.quote("om_2", &answer, "Go on").await;
    chats.settled(&runtime).await;
    assert_eq!(said_by_the_owner(&runtime, &bot).await, 2);
    chats.end(runtime).await;
}

#[tokio::test]
async fn a_quote_waits_a_minute_for_its_notice_and_then_points_to_sigo() {
    let chats = Chats::new().await;
    let (runtime, bot) = chats.paired().await;
    let merge = json!({"title": "Merge", "detail": "Merge to main?"});
    let decision = cut_off_after(&chats, &runtime, &bot, "guardrail", merge).await;
    let notice = chats.lark.wait_until_sent(2).await[1].id.clone();
    chats.quote("om_1", &notice, "yes").await;
    chats.lark.wait_until_confirmed().await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(chats.lark.sent().await.len(), 2);
    chats.clock.advance(Duration::from_secs(61));
    let sent = chats.lark.wait_until_sent(3).await;
    assert_eq!(sent[2].words(), "Open Sigo to review this decision.");
    chats.settled(&runtime).await;
    assert_eq!(said_by_the_owner(&runtime, &bot).await, 0);
    let card = notices::card(&runtime, &bot, &decision["id"]).await;
    assert_eq!(card["status"], "pending");
    chats.end(runtime).await;
}

#[tokio::test]
async fn what_the_bot_says_to_an_answer_goes_to_the_chat_that_gave_it() {
    let chats = Chats::new().await;
    let runtime = chats.start();
    let (bot, _, _) = pair(&runtime, &chats.telegram).await;
    chats.clock.advance(Duration::from_secs(1));
    chats.pair_lark(&runtime, &bot).await;
    // What an agent asks about a Task goes on in a turn of the Bot.
    let mut asked = how_far();
    asked["taskId"] = json!("task_1");
    notices::open(&runtime, &bot, "question", asked.clone()).await;
    let notice = chats.notice(1).await;
    press(&chats.lark, OWNER, &notice.id, choice(1)).await;
    let sent = chats.lark.wait_until_sent(3).await;
    assert_eq!(sent[2].words(), "Hello from Ada.");
    assert_eq!(sent[2].chat, "oc_ou_owner");

    notices::open(&runtime, &bot, "question", asked.clone()).await;
    let notice = chats.notice(3).await;
    chats.quote("om_1", &notice.id, "Only Friday").await;
    let sent = chats.lark.wait_until_sent(5).await;
    assert_eq!(sent[4].words(), "Hello from Ada.");
    assert_eq!(chats.telegram.sent().await, Vec::<Value>::new());

    // The same on Telegram, and Lark hears nothing of it.
    chats.clock.advance(Duration::from_secs(10));
    chats.telegram.push(on_telegram(701, 5)).await;
    wait_for_replies(&chats.telegram, 1).await;
    notices::open(&runtime, &bot, "question", asked).await;
    wait_for_replies(&chats.telegram, 2).await;
    let mut reply = on_telegram(702, 6);
    reply["message"]["text"] = json!("Only Friday");
    reply["message"]["reply_to_message"] = json!({"message_id": 2,
        "chat": {"id": 9, "type": "private"}, "from": {"id": 123_456_789, "is_bot": true},
        "text": "Question: How far back should I look?\nReply to this message with your answer."});
    chats.telegram.push(reply).await;
    wait_for_replies(&chats.telegram, 3).await;
    assert_eq!(
        chats.telegram.sent().await[2],
        json!({"chat_id": 9, "text": "Hello from Ada."})
    );
    assert_eq!(chats.lark.sent().await.len(), 5);
    chats.end(runtime).await;
}

#[tokio::test]
async fn lark_quotes_reach_the_routine_and_ordinary_messages_stay_in_main() {
    let chats = Chats::new().await;
    chats.clock.set(sigo_types::time::SystemClock.now());
    let (runtime, bot) = chats.paired().await;
    let routine = routines::schedule(&runtime, &bot).await;
    let conversation = routines::start(&runtime, &routine).await;
    let sent = chats.lark.wait_until_sent(2).await;
    assert_eq!(sent[1].chat, "oc_ou_owner");
    assert!(sent[1].words().contains("Morning brief"));
    assert!(sent[1].words().contains("Hello from Ada."));
    chats
        .quote("om_follow", &sent[1].id, "Which changes?")
        .await;
    let sent = chats.lark.wait_until_sent(3).await;
    assert_eq!(sent[2].chat, "oc_ou_owner");
    assert_eq!(sent[2].words(), "Hello from Ada.");
    routines::assert_follow_up(&runtime, &bot, &conversation, "Lark").await;
    chats.lark.say("om_new", OWNER, "Another topic").await;
    chats.lark.wait_until_sent(4).await;
    assert!(
        runtime
            .main(&bot)
            .await
            .items
            .iter()
            .any(|item| item.kind == "user_message" && item.text == "Another topic")
    );
    chats.end(runtime).await;
}

#[tokio::test]
async fn a_topic_under_a_routine_report_reaches_the_routine_and_is_answered_in_the_topic() {
    use sigo_protocol::bots::v1::ListBotConversationsRequest;

    let chats = Chats::new().await;
    chats.clock.set(sigo_types::time::SystemClock.now());
    let (runtime, bot) = chats.paired().await;
    let routine = routines::schedule(&runtime, &bot).await;
    let conversation = routines::start(&runtime, &routine).await;
    let report = chats.lark.wait_until_sent(2).await.remove(1).id;

    let at = chats.clock.now().0;
    let kept = listed("om_follow", OWNER, "Which changes?", at);
    chats.lark.keep(in_thread(kept, &report)).await;
    let mut follow = direct_message(
        "om_follow",
        OWNER,
        "text",
        &json!({"text": "Which changes?"}),
    );
    follow["message"]["create_time"] = json!(at.to_string());
    chats.lark.push(MESSAGE, in_thread(follow, &report)).await;
    let sent = chats.lark.wait_until_sent(3).await;
    chats.settled(&runtime).await;
    assert_eq!(sent[2].words(), "Hello from Ada.");
    assert_eq!(sent[2].thread.as_deref(), Some(report.as_str()));
    assert_eq!(sent[2].answers.as_deref(), Some("om_follow"));
    routines::assert_follow_up(&runtime, &bot, &conversation, "Lark").await;
    // Neither Main nor a new conversation has it.
    let request = ListBotConversationsRequest {
        bot_id: bot.clone(),
    };
    let listed = BotsServiceClient::new(runtime.rpc.clone())
        .list_bot_conversations(&request, RpcCallOptions::default())
        .await
        .unwrap()
        .conversations;
    assert!(listed.iter().all(|listed| listed.scope != "side"));
    let main = runtime.main(&bot).await.items;
    assert!(main.iter().all(|item| item.text != "Which changes?"));
    chats.end(runtime).await;
}
