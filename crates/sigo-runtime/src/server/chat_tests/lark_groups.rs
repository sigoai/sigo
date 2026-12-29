//! Groups in Lark (SIGO-1420): who lets the Bot in, the thread under the first mention, going on
//! there, and the little that a group ever sees.

use super::follow_ups::Brain;
use super::lark_direct::{MESSAGE, OWNER, Paired, Setup, answer};
use super::*;
use sigo_chat_apps::test_support::{InGroup, Sent};
use sigo_protocol::chat_apps::v1::{
    CheckLarkSetupRequest, chat_account::App, update_allowed_group_request::Change,
};

pub(super) const TEAM: &str = "oc_team";
pub(super) const MEI: &str = "ou_mei";
pub(super) const BOB: &str = "ou_bob";
const UNFINISHED: &str = "I could not finish this. My owner can see why in Sigo.";
pub(super) const NOT_ALLOWED: &str =
    "My owner has to allow this group in Sigo before I can answer here.";

/// Mei says something in the main chat of the team.
pub(super) fn mei<'a>(id: &'a str, text: &'a str) -> InGroup<'a> {
    InGroup {
        id,
        chat: TEAM,
        thread: None,
        quotes: None,
        person: MEI,
        text,
    }
}

pub(super) fn under<'a>(thread: &'a str, said: InGroup<'a>) -> InGroup<'a> {
    InGroup {
        thread: Some(thread),
        ..said
    }
}

pub(super) fn by<'a>(person: &'a str, said: InGroup<'a>) -> InGroup<'a> {
    InGroup { person, ..said }
}

pub(super) struct Team {
    pub(super) brain: Brain,
    pub(super) paired: Paired,
}

impl Team {
    /// A paired account with every permission, in no group yet.
    pub(super) async fn paired(brain: Brain) -> Self {
        let mut setup = Setup::new(None).await;
        setup.brain.abort();
        setup.model = Arc::clone(&brain.model);
        setup.lark.grant(&lark::PERMISSIONS).await;
        setup
            .lark
            .set_members(&[(MEI, "Mei"), (BOB, "Bob"), (OWNER, "zio-314")])
            .await;
        let paired = setup.pair().await;
        Self { brain, paired }
    }

    /// The same, in a group to which the owner added the Bot.
    pub(super) async fn open(brain: Brain) -> Self {
        let team = Self::paired(brain).await;
        team.paired.lark().join(TEAM, "Payments team", OWNER).await;
        team.quiet().await;
        team
    }

    pub(super) async fn say(&self, said: InGroup<'_>) {
        self.paired.lark().say_in_group(said).await;
        self.quiet().await;
    }

    /// Until no turn works any more.
    pub(super) async fn quiet(&self) {
        self.paired.settled().await;
        tokio::time::timeout(PATIENCE, async {
            while self.conversations().await.iter().any(|c| c.working) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("a turn never ended");
    }

    pub(super) async fn conversations(&self) -> Vec<sigo_protocol::bots::v1::OutsideConversation> {
        let bot = self.paired.runtime.bot(&self.paired.bot).await;
        bot.outside_conversations
    }

    /// What groups were sent, once it is this much. The first message of all is about the pairing.
    pub(super) async fn heard(&self, count: usize) -> Vec<Sent> {
        let sent = self.paired.lark().wait_until_sent(count + 1).await;
        sent[1..].to_vec()
    }

    pub(super) async fn restart(self) -> Self {
        let model = Arc::clone(&self.brain.model);
        self.restart_with(Some(model)).await
    }

    async fn restart_with(self, model: Option<Arc<dyn ModelAccessPort>>) -> Self {
        let Paired {
            setup,
            runtime,
            bot,
        } = self.paired;
        runtime.stop().await;
        let clock = Arc::clone(&setup.clock);
        setup.lark.wait_connected(false).await;
        let runtime = lark::start_with(setup.dir.clone(), &setup.lark, clock, model);
        // As on Lark, what is said before that comes only with a repeat.
        setup.lark.wait_connected(true).await;
        Self {
            brain: self.brain,
            paired: Paired {
                setup,
                runtime,
                bot,
            },
        }
    }

    async fn account(&self) -> ChatAccount {
        self.paired.runtime.account(&self.paired.bot).await
    }

    /// The Questions about groups, each with its state.
    async fn questions(&self) -> Vec<(String, String)> {
        let bot = self.paired.runtime.bot(&self.paired.bot).await;
        let cards = bot.decision_cards_json.iter().map(|card| {
            let card: Value = serde_json::from_str(card).unwrap();
            let text = |value: &Value| value.as_str().unwrap().to_owned();
            (text(&card["payload"]["prompt"]), text(&card["status"]))
        });
        cards.collect()
    }

    async fn allow(&self) {
        let bot = self.paired.runtime.bot(&self.paired.bot).await;
        let card: Value = serde_json::from_str(&bot.decision_cards_json[0]).unwrap();
        assert_eq!(card["payload"]["answerableOn"], "trusted_device");
        let answer = json!({"kind": "option", "optionKey": "allow", "label": "Allow"});
        let answered = BotsServiceClient::new(self.paired.runtime.rpc.clone())
            .answer_decision_card(
                &sigo_protocol::bots::v1::AnswerDecisionCardRequest {
                    bot_id: self.paired.bot.clone(),
                    card_id: card["id"].as_str().unwrap().to_owned(),
                    expected_version: 1,
                    answer_json: answer.to_string(),
                    device_label: "Desktop".into(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(answered.ok, "{}", answered.reason);
    }

    pub(super) async fn end(self) {
        self.brain.task.abort();
        self.paired.end().await;
    }
}

fn threads(sent: &[Sent]) -> Vec<Option<&str>> {
    sent.iter().map(|sent| sent.thread.as_deref()).collect()
}

#[tokio::test]
async fn a_mention_opens_a_thread_and_whoever_wrote_it_goes_on_there_without_one() {
    let team = Team::open(Brain::obedient().await).await;
    let app = team.paired.lark();
    // Nobody has spoken to the Bot yet, and none of these does. Everyone is not the Bot.
    team.say(mei("om_0", "early talk")).await;
    team.say(mei("om_all", "@all lunch?")).await;
    team.say(mei("om_other", "@Bob lunch?")).await;
    assert_eq!(team.brain.requests(), Vec::<Value>::new());

    team.say(mei("om_1", "@Ada which test covers it?")).await;
    let sent = team.heard(1).await;
    assert_eq!(sent[0].words(), "Hello from Ada.");
    assert_eq!(sent[0].chat, TEAM);
    assert!(team.brain.last_prompt().contains("Mei: @Ada which test"));
    team.say(under("om_1", mei("om_2", "and with pop-ups blocked?")))
        .await;
    let sent = team.heard(2).await;
    assert_eq!(threads(&sent), [Some("om_1"); 2]);
    assert_eq!(sent[1].answers.as_deref(), Some("om_2"));

    // Not for the Bot: another person, somebody else by name, and silence that the Bot chose.
    let before = team.brain.requests().len();
    team.say(under("om_1", by(BOB, mei("om_3", "use Safari 17"))))
        .await;
    team.say(under("om_1", mei("om_4", "@Bob why 17?"))).await;
    assert_eq!(team.brain.requests().len(), before);
    team.say(under("om_1", mei("om_5", "thanks, not for you")))
        .await;
    team.say(under("om_1", mei("om_6", "do as they said")))
        .await;
    let sent = team.heard(3).await;
    assert_eq!(sent[2].answers.as_deref(), Some("om_6"));
    // The silent turn had the lines of the others, with the names that Lark was asked for.
    let requests = team.brain.requests();
    let heard = requests[before]["messages"].to_string();
    assert!(heard.contains("Bob: use Safari 17"), "{heard}");
    assert!(heard.contains("Mei: @Bob why 17?"), "{heard}");

    // Another mention outside is another thread with a conversation of its own.
    team.say(by(BOB, mei("om_7", "@Ada something else"))).await;
    let sent = team.heard(4).await;
    assert_eq!(sent[3].thread.as_deref(), Some("om_7"));
    assert_eq!(team.conversations().await.len(), 2);
    let marked: Vec<_> = app
        .reactions()
        .await
        .into_iter()
        .map(|(id, _)| id)
        .collect();
    assert_eq!(marked, ["om_1", "om_7"]);

    // All of it is remembered across a restart.
    let team = team.restart().await;
    team.say(under("om_1", mei("om_8", "still there?"))).await;
    assert_eq!(team.heard(5).await[4].thread.as_deref(), Some("om_1"));
    // Everyone is nobody else, so whoever goes on here still speaks to the Bot too.
    team.say(under("om_1", mei("om_9", "@all shall we ship?")))
        .await;
    assert_eq!(team.heard(6).await[5].answers.as_deref(), Some("om_9"));
    assert_eq!(team.conversations().await.len(), 2);
    team.end().await;
}

#[tokio::test]
async fn another_bot_is_never_answered() {
    let team = Team::open(Brain::obedient().await).await;
    let mention = json!([{"key": "@_user_1", "id": {"open_id": "ou_bot"}, "name": "Ada"}]);
    for (number, kind) in ["bot", "app"].into_iter().enumerate() {
        let event = json!({
            "sender": {"sender_id": {"open_id": "ou_program"}, "sender_type": kind},
            "message": {"message_id": format!("om_{number}"), "create_time": "1800000000000",
                "chat_id": TEAM, "chat_type": "group", "message_type": "text",
                "content": json!({"text": "@_user_1 hello"}).to_string(), "mentions": mention}});
        team.paired.lark().push(MESSAGE, event).await;
    }
    team.quiet().await;
    assert_eq!(team.brain.requests(), Vec::<Value>::new());
    assert_eq!(team.paired.lark().sent().await.len(), 1);
    assert_eq!(team.paired.lark().reactions().await, []);
    team.end().await;
}

#[tokio::test]
async fn a_group_made_of_topics_is_a_group() {
    let team = Team::open(Brain::obedient().await).await;
    let event = json!({
        "sender": {"sender_id": {"open_id": MEI}, "sender_type": "user"},
        "message": {"message_id": "om_1", "create_time": "1800000000000", "chat_id": TEAM,
            "chat_type": "topic_group", "message_type": "text",
            "content": json!({"text": "@_user_1 hello"}).to_string(),
            "mentions": [{"key": "@_user_1", "id": {"open_id": "ou_bot"}, "name": "Ada"}]}});
    team.paired.lark().push(MESSAGE, event).await;
    let sent = team.heard(1).await;
    assert_eq!(sent[0].words(), "Hello from Ada.");
    assert_eq!(sent[0].answers.as_deref(), Some("om_1"));
    team.end().await;
}

#[tokio::test]
async fn a_mention_in_a_thread_of_people_is_answered_there_and_knows_what_it_is_about() {
    let team = Team::open(Brain::obedient().await).await;
    team.say(by(BOB, mei("om_top", "The login loops"))).await;
    team.say(under("om_top", mei("om_1", "@Ada can you look?")))
        .await;
    let sent = team.heard(1).await;
    assert_eq!(sent[0].thread.as_deref(), Some("om_top"));
    let quoted = "Quoted message:\\nThe login loops";
    assert!(team.brain.last_prompt().contains(quoted));
    // It is in the conversation now, and is not said again.
    team.say(under("om_top", mei("om_2", "@Ada and now?")))
        .await;
    team.heard(2).await;
    assert_eq!(team.brain.last_prompt().matches(quoted).count(), 1);
    assert_eq!(team.conversations().await.len(), 1);

    // Outside of a thread the answer goes under the message with the mention, not the quoted one.
    let asked = InGroup {
        quotes: Some("om_top"),
        ..mei("om_3", "@Ada what is this?")
    };
    team.say(asked).await;
    let sent = team.heard(3).await;
    assert_eq!(sent[2].thread.as_deref(), Some("om_3"));
    assert!(team.brain.last_prompt().contains(quoted));
    team.end().await;
}

#[tokio::test]
async fn a_mention_survives_a_crash_before_its_thread_exists() {
    for boundary in [
        Boundary::Stored,
        Boundary::BeforeTurn,
        Boundary::BotCommitted,
    ] {
        let team = Team::open(Brain::obedient().await).await;
        let reached = team.paired.lark().stop_at(boundary).await;
        let app = team.paired.lark();
        app.say_in_group(mei("om_1", "@Ada hello")).await;
        tokio::time::timeout(PATIENCE, reached)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(app.sent().await.len(), 1);
        let team = team.restart().await;
        team.paired.lark().repeat_unconfirmed().await;
        let sent = team.heard(1).await;
        assert_eq!(sent[0].thread.as_deref(), Some("om_1"), "{boundary:?}");
        team.say(under("om_1", mei("om_2", "and then?"))).await;
        let sent = team.heard(2).await;
        assert_eq!(threads(&sent), [Some("om_1"); 2], "{boundary:?}");
        assert_eq!(team.conversations().await.len(), 1);
        team.end().await;
    }
}

#[tokio::test]
async fn without_the_permission_a_mention_works_and_granting_it_needs_no_new_setup() {
    let team = Team::open(Brain::obedient().await).await;
    let app = team.paired.lark();
    let granted: Vec<_> = lark::PERMISSIONS
        .into_iter()
        .filter(|name| !["im:message.group_msg", "im:message:readonly"].contains(name))
        .collect();
    app.grant(&granted).await;
    let missing = async |team: &Team| {
        let Some(App::Lark(lark)) = team.account().await.app else {
            panic!("not a Lark account")
        };
        lark.setup?.permissions.map(|read| read.missing)
    };
    let team = team.restart().await;
    tokio::time::timeout(PATIENCE, async {
        while missing(&team).await.is_none() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the missing permissions never showed");
    assert_eq!(
        missing(&team).await.unwrap(),
        ["im:message.group_msg", "im:message:readonly"]
    );
    assert_eq!(team.account().await.status(), ChatAccountStatus::Connected);

    team.say(mei("om_1", "@Ada hello")).await;
    team.say(under("om_1", mei("om_2", "and then?"))).await;
    team.say(under("om_1", mei("om_3", "@Ada and then?"))).await;
    assert_eq!(team.heard(2).await[1].answers.as_deref(), Some("om_3"));
    assert_eq!(team.brain.requests().len(), 2);

    // An administrator approves it. Nobody connects or pairs again.
    let app = team.paired.lark();
    let connections = app.connections().await;
    app.grant(&lark::PERMISSIONS).await;
    let account = team.account().await.id;
    tokio::time::timeout(PATIENCE, async {
        while !missing(&team).await.unwrap().is_empty() {
            let request = CheckLarkSetupRequest {
                account_id: account.clone(),
            };
            let chats = team.paired.runtime.chats();
            chats
                .check_lark_setup(&request, RpcCallOptions::default())
                .await
                .unwrap();
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the permission was never noticed");
    team.say(under("om_1", mei("om_4", "and now?"))).await;
    assert_eq!(team.heard(3).await[2].answers.as_deref(), Some("om_4"));
    assert_eq!(app.connections().await, connections);
    team.end().await;
}

#[tokio::test]
async fn only_the_owner_lets_the_bot_into_a_group_that_somebody_else_added_it_to() {
    let team = Team::paired(Brain::obedient().await).await;
    let app = team.paired.lark();
    app.join(TEAM, "Payments team", MEI).await;
    team.say(mei("om_1", "@Ada hello")).await;
    team.say(mei("om_2", "@Ada hello?")).await;
    let sent = team.heard(1).await;
    assert_eq!(sent[0].words(), NOT_ALLOWED);
    assert_eq!(sent[0].kind, "text");
    assert_eq!(sent[0].thread.as_deref(), Some("om_1"));
    let pending = (
        "Allow Ada in Payments team?".to_owned(),
        "pending".to_owned(),
    );
    assert_eq!(team.questions().await, [pending]);
    assert_eq!(team.account().await.groups, []);
    team.allow().await;
    let groups = team.account().await.groups;
    assert_eq!(groups[0].name, "Payments team");
    assert_eq!(groups[0].access, 1);
    team.say(mei("om_3", "@Ada and now?")).await;
    let sent = team.heard(2).await;
    assert_eq!(sent[1].words(), "Hello from Ada.");
    assert_eq!(team.paired.lark().sent().await.len(), 3);
    team.end().await;
}

#[tokio::test]
async fn a_group_that_nobody_announced_asks_the_owner_with_its_first_mention() {
    let team = Team::paired(Brain::obedient().await).await;
    let app = team.paired.lark();
    app.name_group(TEAM, "Payments team").await;
    team.say(mei("om_1", "@Ada hello")).await;
    assert_eq!(team.heard(1).await[0].words(), NOT_ALLOWED);
    let question = |state: &str| ("Allow Ada in Payments team?".to_owned(), state.to_owned());
    assert_eq!(team.questions().await, [question("pending")]);
    // The event was only late, and the owner is who added the Bot.
    app.join(TEAM, "Payments team", OWNER).await;
    team.quiet().await;
    assert_eq!(team.questions().await, [question("superseded")]);
    assert_eq!(team.account().await.groups[0].name, "Payments team");
    team.say(mei("om_2", "@Ada hello")).await;
    assert_eq!(team.heard(2).await[1].words(), "Hello from Ada.");
    team.end().await;
}

#[tokio::test]
async fn an_answer_stays_in_its_thread_unless_the_group_has_none() {
    let team = Team::open(Brain::obedient().await).await;
    let app = team.paired.lark();
    app.take_threads_from("oc_plain").await;
    app.join("oc_plain", "Plain", OWNER).await;
    let plain = InGroup {
        chat: "oc_plain",
        ..mei("om_plain", "@Ada hello")
    };
    team.say(plain).await;
    let sent = team.heard(1).await;
    assert_eq!(sent[0].chat, "oc_plain");
    assert_eq!(sent[0].thread, None);
    assert_eq!(sent[0].answers.as_deref(), Some("om_plain"));

    // Taken back while the Bot worked: the thread is still there.
    team.say(mei("om_1", "@Ada hello")).await;
    team.heard(2).await;
    let gone = json!({"code": 230_011, "msg": "The message was withdrawn."});
    let path = |message: &str| format!("/open-apis/im/v1/messages/{message}/reply");
    app.fail_next(&path("om_2"), 400, gone).await;
    team.say(under("om_1", mei("om_2", "and then?"))).await;
    let sent = team.heard(3).await;
    assert_eq!(sent[2].thread.as_deref(), Some("om_1"));
    assert_eq!(sent[2].answers.as_deref(), Some("om_1"));

    // Any other refusal leaves nothing outside of the thread.
    let topic = json!({"code": 230_019, "msg": "The topic does NOT exist."});
    app.fail_next(&path("om_3"), 400, topic).await;
    team.say(under("om_1", mei("om_3", "and then?"))).await;
    // Words that Lark does not take leave one line, which a colleague can make sense of.
    app.fail_next(&path("om_4"), 403, Value::Null).await;
    team.say(under("om_1", mei("om_4", "and then?"))).await;
    let sent = team.heard(4).await;
    assert_eq!(sent.len(), 4);
    assert_eq!(sent[3].answers.as_deref(), Some("om_4"));
    assert_eq!(
        sent[3].words(),
        "Lark did not take this message. My owner can read it in Sigo."
    );
    team.end().await;
}

#[tokio::test]
async fn a_group_that_fails_holds_up_neither_another_one_nor_the_direct_chat() {
    let team = Team::open(Brain::obedient().await).await;
    let app = team.paired.lark();
    app.join("oc_other", "Other", OWNER).await;
    app.break_group(TEAM, true).await;
    team.say(mei("om_1", "@Ada hello")).await;
    // Long enough for the pauses after a failure to have grown.
    tokio::time::sleep(Duration::from_secs(4)).await;
    let started = tokio::time::Instant::now();
    let other = InGroup {
        chat: "oc_other",
        ..mei("om_2", "@Ada hello")
    };
    app.say_in_group(other).await;
    app.say("om_3", OWNER, "Hello").await;
    let sent = team.heard(2).await;
    let mut chats: Vec<_> = sent.iter().map(|sent| sent.chat.as_str()).collect();
    chats.sort_unstable();
    assert_eq!(chats, ["oc_other", "oc_ou_owner"]);
    assert!(started.elapsed() < Duration::from_secs(3));
    app.break_group(TEAM, false).await;
    assert_eq!(team.heard(3).await[2].thread.as_deref(), Some("om_1"));
    team.end().await;
}

#[tokio::test]
async fn access_changes_and_leaving_a_group_count_at_once() {
    let team = Team::open(Brain::obedient().await).await;
    let app = team.paired.lark();
    let (runtime, bot) = (&team.paired.runtime, &team.paired.bot);
    let reads = |request: &Value| {
        let tools = request["tools"].as_array().unwrap();
        tools
            .iter()
            .any(|tool| tool["function"]["name"] == "bot_read_tasks")
    };
    team.say(mei("om_1", "@Ada hello")).await;
    team.heard(1).await;
    groups::update(runtime, bot, Change::Access(2)).await;
    team.say(under("om_1", mei("om_2", "@Ada hello"))).await;
    team.heard(2).await;
    let requests = team.brain.requests();
    assert_eq!([reads(&requests[0]), reads(&requests[1])], [false, true]);

    app.leave(TEAM, MEI).await;
    team.quiet().await;
    assert_eq!(team.account().await.groups, []);
    assert!(team.conversations().await[0].ended);
    // Back again it is a new group, and the old thread is over.
    app.join(TEAM, "Payments team", OWNER).await;
    team.say(under("om_1", mei("om_3", "and then?"))).await;
    assert_eq!(team.account().await.groups[0].access, 1);
    team.say(under("om_1", mei("om_4", "@Ada and then?"))).await;
    team.heard(3).await;
    assert_eq!(team.conversations().await.len(), 2);

    groups::update(runtime, bot, Change::Remove(true)).await;
    team.say(under("om_1", mei("om_5", "and then?"))).await;
    team.say(under("om_1", mei("om_6", "@Ada and then?"))).await;
    let sent = team.heard(4).await;
    assert_eq!(sent.len(), 4);
    assert_eq!(sent[3].words(), NOT_ALLOWED);
    assert!(team.conversations().await.iter().all(|thread| thread.ended));
    assert_eq!(team.questions().await, []);
    team.end().await;
}

#[tokio::test]
async fn a_group_waits_for_a_model_that_is_proven_isolated() {
    let team = Team::open(Brain::obedient().await).await;
    let team = team.restart_with(None).await;
    team.say(mei("om_1", "@Ada hello")).await;
    team.say(mei("om_2", "@Ada hello?")).await;
    let sent = team.heard(1).await;
    assert_eq!(sent.len(), 1);
    assert_eq!(
        sent[0].words(),
        "I cannot answer here with my current model."
    );
    assert!(team.account().await.groups[0].change_model);
    let team = team.restart().await;
    assert!(!team.account().await.groups[0].change_model);
    team.say(mei("om_3", "@Ada hello")).await;
    assert_eq!(team.heard(2).await[1].words(), "Hello from Ada.");
    team.end().await;
}

/// All that a group can read besides the Bot's own answers.
const FIXED: [&str; 14] = [
    "Working",
    "Not finished",
    "Stopped by Mei",
    "I asked the owner.",
    "The Task started.",
    "The agent delivered the Task. https://github.com/acme/pay/pull/7",
    "The agent delivered the Task.",
    "The agent could not finish the Task.",
    "The Task was canceled.",
    UNFINISHED,
    NOT_ALLOWED,
    "This Bot is paused.",
    "This group has reached its hourly limit. Try again later.",
    "I cannot answer here with my current model.",
];

#[tokio::test]
async fn a_group_reads_answers_and_fixed_sentences_and_nothing_of_a_decision() {
    let mut proposed = false;
    let task = json!({"messageSeq": 1, "title": "Secret title", "description": "Secret plan",
        "checklist": ["Secret step"]});
    let brain = Brain::start(move |request| {
        let asked = request["messages"].to_string();
        if asked.contains("do something hard") {
            // No words and nothing done, which counts as a failure.
            return answer("");
        }
        if std::mem::replace(&mut proposed, true) {
            return answer("I have asked.");
        }
        json!({"choices": [{"finish_reason": "tool_calls", "message": {"role": "assistant",
            "content": "Secret thought", "tool_calls": [{"id": "call_1", "type": "function",
                "function": {"name": "bot_propose_task", "arguments": task.to_string()}}]}}]})
    })
    .await;
    let team = Team::open(brain).await;
    team.say(mei("om_1", "@Ada fix the login")).await;
    team.heard(2).await;
    team.say(mei("om_2", "@Ada do something hard")).await;
    team.heard(3).await;
    let bot = team.paired.runtime.bot(&team.paired.bot).await;
    let card: Value = serde_json::from_str(&bot.decision_cards_json[0]).unwrap();
    assert_eq!(card["origin"]["speaker"], "Mei");
    assert_eq!(card["origin"]["sourceLabel"], "Payments team (Lark)");
    // The Task runs and ends, as SIGO-1320 records it.
    let Paired {
        setup,
        runtime,
        bot,
    } = team.paired;
    let brain = team.brain;
    runtime.stop().await;
    let db = rusqlite::Connection::open(setup.dir.join("bots.sqlite")).unwrap();
    let id = card["id"].as_str().unwrap();
    db.execute(
        "INSERT INTO bot_proposal_lines (card_id, position, kind) VALUES (?1, 2, 'started')",
        [id],
    )
    .unwrap();
    db.execute(
        "INSERT INTO bot_proposal_lines (card_id, position, kind, pr_url)
         VALUES (?1, 3, 'delivered', 'https://github.com/acme/pay/pull/7')",
        [id],
    )
    .unwrap();
    drop(db);
    let runtime = setup.start();
    let team = Team {
        brain,
        paired: Paired {
            setup,
            runtime,
            bot,
        },
    };
    // The owner is told in the direct chat, where a title may stand.
    let app = team.paired.lark();
    let sent = tokio::time::timeout(PATIENCE, async {
        loop {
            let sent = app.sent().await;
            if sent.iter().filter(|sent| sent.chat == TEAM).count() == 5 {
                break sent;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the lines about the Task never came");
    let shown: Vec<_> = sent.iter().filter(|sent| sent.chat == TEAM).collect();
    let mut words: Vec<_> = shown.iter().map(|sent| sent.words()).collect();
    for line in &words {
        assert!(FIXED.contains(line) || *line == "I have asked.", "{line}");
    }
    words.sort_unstable();
    assert_eq!(
        words,
        [
            "I asked the owner.",
            UNFINISHED,
            "I have asked.",
            "The Task started.",
            "The agent delivered the Task. https://github.com/acme/pay/pull/7",
        ]
    );
    for sent in &shown {
        assert!(!sent.content.to_string().contains("Secret"));
        let asked = if sent.words() == UNFINISHED {
            "om_2"
        } else {
            "om_1"
        };
        assert_eq!(sent.thread.as_deref(), Some(asked));
    }
    team.end().await;
}
