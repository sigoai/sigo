//! A topic of the owner's direct chat on Lark is a Side conversation (ADR-0116, SIGO-1481).

use super::lark_direct::{MESSAGE, OWNER, Paired, Setup};
use super::*;
use sigo_chat_apps::test_support::{APP_ID, APP_SECRET, Sent, direct_message, in_thread, listed};
use sigo_protocol::bots::v1::{
    ArchiveBotConversationRequest, BotConversationItem, BotConversationSummary,
    BotSnapshotsServiceClient, DeleteBotConversationRequest, ImportMigrationRequest,
    ListBotConversationsRequest,
};

const HELLO: &str = "Hello from Ada.";

impl Paired {
    /// The conversations of the Bot with its owner, as Sigo lists them: Main first.
    pub(super) async fn conversations(&self) -> Vec<BotConversationSummary> {
        let request = ListBotConversationsRequest {
            bot_id: self.bot.clone(),
        };
        BotsServiceClient::new(self.runtime.rpc.clone())
            .list_bot_conversations(&request, RpcCallOptions::default())
            .await
            .unwrap()
            .conversations
    }

    /// The Side conversations, which a list shows after Main.
    pub(super) async fn topics(&self) -> Vec<BotConversationSummary> {
        let mut listed = self.conversations().await;
        assert_eq!(listed.remove(0).scope, "main");
        assert!(listed.iter().all(|listed| listed.scope == "side"));
        listed
    }

    pub(super) async fn items(&self, conversation: &str) -> Vec<BotConversationItem> {
        let read = self.runtime.conversation(&self.bot, conversation);
        read.await.items
    }

    /// What the owner and the Bot said in a conversation, in its order.
    pub(super) async fn talk(&self, conversation: &str) -> Vec<(String, String)> {
        let items = self.items(conversation).await.into_iter();
        let said = items.filter_map(|item| match item.kind.as_str() {
            "user_message" => Some(("owner".to_owned(), item.text)),
            "assistant_message" => {
                let text = item.parts.into_iter().map(|part| part.text);
                Some(("bot".to_owned(), text.collect()))
            }
            _ => None,
        });
        said.collect()
    }

    /// Until the Bot has answered this often in a conversation.
    pub(super) async fn answered(&self, conversation: &str, times: usize) {
        tokio::time::timeout(PATIENCE, async {
            loop {
                let talk = self.talk(conversation).await;
                if talk.iter().filter(|(by, _)| by == "bot").count() >= times {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the Bot did not answer");
    }
}

impl Paired {
    /// Until the Bot knows which messages its answers are in Lark, which it learns after each is
    /// shown there.
    pub(super) async fn knows_its_messages(&self, count: i64) {
        let db = rusqlite::Connection::open(self.setup.dir.join("bots.sqlite")).unwrap();
        tokio::time::timeout(PATIENCE, async {
            let known = "SELECT COUNT(*) FROM chatapp_sent_parts";
            while db.query_row(known, [], |row| row.get::<_, i64>(0)).unwrap() < count {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("an answer has no message");
    }

    /// The owner writes in Sigo: to a conversation, or to one that this message opens.
    async fn say_in_sigo(&self, conversation: &str, opens: bool, text: &str) {
        let request = SendBotMessageRequest {
            bot_id: self.bot.clone(),
            text: text.to_owned(),
            operation_id: format!("op-{}", Uuid::new_v4()),
            untrusted_source: String::new(),
            conversation_id: conversation.to_owned(),
            opens_conversation: opens,
        };
        BotsServiceClient::new(self.runtime.rpc.clone())
            .send_bot_message(&request, RpcCallOptions::default())
            .await
            .unwrap();
    }

    /// The owner archives a Side conversation in Sigo.
    async fn archive(&self, conversation: &str) {
        let request = ArchiveBotConversationRequest {
            bot_id: self.bot.clone(),
            conversation_id: conversation.to_owned(),
        };
        let archived = BotsServiceClient::new(self.runtime.rpc.clone())
            .archive_bot_conversation(&request, RpcCallOptions::default())
            .await
            .unwrap();
        assert!(archived.conversation.unwrap().archived_at.is_some());
    }

    /// The owner deletes a Side conversation in Sigo.
    async fn delete(&self, conversation: &str) {
        let request = DeleteBotConversationRequest {
            bot_id: self.bot.clone(),
            conversation_id: conversation.to_owned(),
        };
        let deleted = BotsServiceClient::new(self.runtime.rpc.clone())
            .delete_bot_conversation(&request, RpcCallOptions::default())
            .await
            .unwrap();
        assert!(deleted.deleted);
    }

    /// The owner writes in the topic under `top`, in reply to another message than the top one.
    async fn say_under(&self, message: &str, text: &str, top: &str, parent: &str) {
        let mut kept = in_thread(listed(message, OWNER, text, 1_800_000_000_000), top);
        kept["parent_id"] = json!(parent);
        self.lark().keep(kept).await;
        let event = direct_message(message, OWNER, "text", &json!({"text": text}));
        let mut event = in_thread(event, top);
        event["message"]["parent_id"] = json!(parent);
        self.lark().push(MESSAGE, event).await;
    }

    /// What the owner said in a conversation, in its order.
    async fn by_owner(&self, conversation: &str) -> Vec<String> {
        let talk = self.talk(conversation).await.into_iter();
        let by_owner = talk.filter(|(by, _)| by == "owner");
        by_owner.map(|(_, text)| text).collect()
    }

    /// The owner quotes a message of the direct chat, outside of every topic.
    async fn quote(&self, message: &str, text: &str, quoted: &str) {
        let mut quoting = direct_message(message, OWNER, "text", &json!({"text": text}));
        quoting["message"]["parent_id"] = json!(quoted);
        self.lark().push(MESSAGE, quoting).await;
    }
}

pub(super) fn said(by: &str, text: &str) -> (String, String) {
    (by.to_owned(), text.to_owned())
}

#[tokio::test]
async fn the_first_message_in_a_topic_opens_a_side_conversation_that_is_answered_there() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    // Outside of a topic nothing changes: Main takes it, and the answer is a plain message.
    app.say("om_1", OWNER, "Is the payment page up?").await;
    let sent = app.wait_until_sent(2).await;
    assert_eq!((&sent[1].thread, &sent[1].answers), (&None, &None));
    assert_eq!(paired.topics().await.len(), 0);

    app.say_in_topic("om_2", OWNER, "Plan the release", "om_1")
        .await;
    let sent = app.wait_until_sent(3).await;
    paired.settled().await;
    assert_eq!(sent[2].words(), HELLO);
    assert_eq!(sent[2].chat, "oc_ou_owner");
    assert_eq!(sent[2].thread.as_deref(), Some("om_1"));
    assert_eq!(sent[2].answers.as_deref(), Some("om_2"));

    let topics = paired.topics().await;
    assert_eq!(topics.len(), 1);
    assert_eq!(topics[0].title, "Plan the release");
    assert_eq!(topics[0].title_source, "first_words");
    let topic = &topics[0].id;
    paired.answered(topic, 1).await;
    assert_eq!(
        paired.talk(topic).await,
        [said("owner", "Plan the release"), said("bot", HELLO)]
    );
    let items = paired.items(topic).await;
    let payload: Value = serde_json::from_str(&items[0].payload_json).unwrap();
    assert_eq!(
        payload["source"],
        json!({"kind": "chat_account", "label": "Lark"})
    );
    assert_eq!(
        paired.said_by_the_owner().await,
        ["Is the payment page up?"]
    );
    paired.end().await;
}

async fn restart(paired: Paired) -> Paired {
    let Paired {
        setup,
        runtime,
        bot,
    } = paired;
    runtime.stop().await;
    setup.lark.wait_connected(false).await;
    let runtime = setup.start();
    // As on Lark, what is said before that comes only with a repeat.
    setup.lark.wait_connected(true).await;
    Paired {
        setup,
        runtime,
        bot,
    }
}

#[tokio::test]
async fn a_topic_stays_one_conversation_also_after_a_restart() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.say("om_1", OWNER, "Is it up?").await;
    app.wait_until_sent(2).await;
    app.say_in_topic("om_2", OWNER, "Plan the release", "om_1")
        .await;
    app.wait_until_sent(3).await;
    app.say_in_topic("om_3", OWNER, "And the notes?", "om_1")
        .await;
    app.wait_until_sent(4).await;
    paired.settled().await;
    let paired = restart(paired).await;
    let app = paired.lark();
    app.say_in_topic("om_4", OWNER, "Who signs off?", "om_1")
        .await;
    // Another topic is another conversation, and Main goes on beside both.
    app.say_in_topic("om_5", OWNER, "Fix the login", "om_pair")
        .await;
    app.say("om_6", OWNER, "Still there?").await;
    let sent = app.wait_until_sent(7).await;
    paired.settled().await;

    let topics = paired.topics().await;
    let titles: Vec<&str> = topics.iter().map(|topic| topic.title.as_str()).collect();
    assert_eq!(titles.len(), 2, "{titles:?}");
    let release = topics
        .iter()
        .find(|topic| topic.title == "Plan the release");
    let release = &release.unwrap().id;
    paired.answered(release, 3).await;
    let by_owner = paired.talk(release).await.into_iter();
    let by_owner: Vec<String> = by_owner
        .filter(|(by, _)| by == "owner")
        .map(|(_, text)| text)
        .collect();
    assert_eq!(
        by_owner,
        ["Plan the release", "And the notes?", "Who signs off?"]
    );
    let login = topics.iter().find(|topic| topic.title == "Fix the login");
    paired.answered(&login.unwrap().id, 1).await;
    assert_eq!(
        paired.said_by_the_owner().await,
        ["Is it up?", "Still there?"]
    );
    // Every answer went where its message was said.
    let places: Vec<_> = sent[1..]
        .iter()
        .map(|sent| (sent.thread.as_deref(), sent.answers.as_deref()))
        .collect();
    let mut expected = vec![
        (None, None),
        (Some("om_1"), Some("om_2")),
        (Some("om_1"), Some("om_3")),
        (Some("om_1"), Some("om_4")),
        (Some("om_pair"), Some("om_5")),
        (None, None),
    ];
    let order = |place: &(Option<&str>, Option<&str>)| place.1.map(str::to_owned);
    let mut places = places;
    places.sort_by_key(order);
    expected.sort_by_key(order);
    assert_eq!(places, expected);
    paired.end().await;
}

#[tokio::test]
async fn a_quote_outside_of_a_topic_goes_where_the_quoted_message_came_from() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.say("om_1", OWNER, "Is it up?").await;
    app.wait_until_sent(2).await;
    app.say_in_topic("om_2", OWNER, "Plan the release", "om_1")
        .await;
    let sent = app.wait_until_sent(3).await;
    paired.knows_its_messages(2).await;
    let (in_main, in_topic) = (sent[1].id.clone(), sent[2].id.clone());

    // An answer of the Bot in the topic, quoted from the chat itself.
    paired.quote("om_3", "Ship on Friday", &in_topic).await;
    let sent = app.wait_until_sent(4).await;
    // It was not said in the topic, so its answer is not there either.
    assert_eq!((&sent[3].thread, &sent[3].answers), (&None, &None));
    // An answer of the Bot in Main.
    paired.quote("om_4", "Since when?", &in_main).await;
    app.wait_until_sent(5).await;
    // A message of the owner, and one that nobody knows: neither is a message of the Bot.
    paired.quote("om_5", "As I said", "om_1").await;
    app.wait_until_sent(6).await;
    paired.quote("om_6", "And this?", "om_gone").await;
    app.wait_until_sent(7).await;
    paired.settled().await;

    let topics = paired.topics().await;
    assert_eq!(topics.len(), 1);
    let by_owner = paired.talk(&topics[0].id).await.into_iter();
    let by_owner: Vec<_> = by_owner.filter(|(by, _)| by == "owner").collect();
    assert_eq!(
        by_owner,
        [
            said("owner", "Plan the release"),
            said("owner", "Ship on Friday")
        ]
    );
    assert_eq!(
        paired.said_by_the_owner().await,
        ["Is it up?", "Since when?", "As I said", "And this?"]
    );
    paired.end().await;
}

#[tokio::test]
async fn the_first_message_of_a_topic_opens_one_conversation_wherever_the_runtime_stops() {
    for boundary in [
        Boundary::BeforeStored,
        Boundary::Stored,
        Boundary::BeforeTurn,
        // The conversation is in Bots, and the chat app's side does not know its topic yet.
        Boundary::BotCommitted,
    ] {
        let paired = Setup::paired(None).await;
        let reached = paired.lark().stop_at(boundary).await;
        paired
            .lark()
            .say_in_topic("om_1", OWNER, "Plan the release", "om_pair")
            .await;
        tokio::time::timeout(PATIENCE, reached)
            .await
            .unwrap()
            .unwrap();
        let paired = restart(paired).await;
        let app = paired.lark();
        app.repeat_unconfirmed().await;
        app.wait_until_sent(2).await;
        // Lark can send once more what it does not know to be confirmed.
        let again = direct_message("om_1", OWNER, "text", &json!({"text": "Plan the release"}));
        app.push(MESSAGE, in_thread(again, "om_pair")).await;
        app.say_in_topic("om_2", OWNER, "And the notes?", "om_pair")
            .await;
        let sent = app.wait_until_sent(3).await;
        paired.settled().await;
        let places: Vec<_> = sent[1..]
            .iter()
            .map(|sent| (sent.thread.as_deref(), sent.answers.as_deref()))
            .collect();
        let expected = [
            (Some("om_pair"), Some("om_1")),
            (Some("om_pair"), Some("om_2")),
        ];
        assert_eq!(places, expected, "{boundary:?}");

        let topics = paired.topics().await;
        assert_eq!(topics.len(), 1, "{boundary:?}");
        paired.answered(&topics[0].id, 2).await;
        let by_owner = paired.talk(&topics[0].id).await.into_iter();
        let by_owner: Vec<_> = by_owner.filter(|(by, _)| by == "owner").collect();
        assert_eq!(
            by_owner,
            [
                said("owner", "Plan the release"),
                said("owner", "And the notes?")
            ],
            "{boundary:?}"
        );
        assert_eq!(paired.said_by_the_owner().await, [""; 0], "{boundary:?}");
        paired.end().await;
    }
}

#[tokio::test]
async fn nothing_that_is_said_in_sigo_is_posted_to_lark() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.say_in_topic("om_1", OWNER, "Plan the release", "om_pair")
        .await;
    app.wait_until_sent(2).await;
    paired.settled().await;
    let topic = paired.topics().await.remove(0).id;
    paired.answered(&topic, 1).await;

    // To the conversation of the topic: neither the message nor its answer is in the topic.
    paired.say_in_sigo(&topic, false, "Ship on Friday").await;
    paired.answered(&topic, 2).await;
    // A conversation that begins in Sigo opens no topic.
    let opened = format!("side_{}", Uuid::new_v4());
    paired.say_in_sigo(&opened, true, "Draft the notes").await;
    paired.answered(&opened, 1).await;
    assert_eq!(paired.topics().await.len(), 2);

    // The next message in the topic is answered there, and is the next thing that Lark gets.
    app.say_in_topic("om_2", OWNER, "And the notes?", "om_pair")
        .await;
    let sent = app.wait_until_sent(3).await;
    paired.settled().await;
    paired.answered(&topic, 3).await;
    assert_eq!(sent.len(), 3);
    assert_eq!(sent[2].answers.as_deref(), Some("om_2"));
    assert_eq!(app.edits().await.len(), 0);
    let by_owner = paired.talk(&topic).await.into_iter();
    let by_owner: Vec<_> = by_owner.filter(|(by, _)| by == "owner").collect();
    assert_eq!(
        by_owner,
        [
            said("owner", "Plan the release"),
            said("owner", "Ship on Friday"),
            said("owner", "And the notes?")
        ]
    );
    paired.end().await;
}

#[tokio::test]
async fn a_message_in_the_topic_of_an_archived_conversation_brings_it_back() {
    let paired = Setup::paired(None).await;
    paired
        .lark()
        .say_in_topic("om_1", OWNER, "Plan the release", "om_pair")
        .await;
    paired.lark().wait_until_sent(2).await;
    paired.settled().await;
    let topic = paired.topics().await.remove(0).id;
    paired.answered(&topic, 1).await;
    paired.archive(&topic).await;
    assert!(paired.topics().await[0].archived_at.is_some());

    let app = paired.lark();
    app.say_in_topic("om_2", OWNER, "And the notes?", "om_pair")
        .await;
    let sent = app.wait_until_sent(3).await;
    paired.settled().await;
    assert_eq!(sent[2].thread.as_deref(), Some("om_pair"));
    let topics = paired.topics().await;
    assert_eq!(topics.len(), 1);
    assert_eq!((&topics[0].id, topics[0].archived_at), (&topic, None));
    paired.end().await;
}

#[tokio::test]
async fn a_message_in_the_topic_of_a_deleted_conversation_opens_a_new_one() {
    let paired = Setup::paired(None).await;
    paired
        .lark()
        .say_in_topic("om_1", OWNER, "Plan the release", "om_pair")
        .await;
    let sent = paired.lark().wait_until_sent(2).await;
    paired.settled().await;
    paired.knows_its_messages(1).await;
    let deleted = paired.topics().await.remove(0).id;
    paired.answered(&deleted, 1).await;
    paired.delete(&deleted).await;
    assert_eq!(paired.topics().await.len(), 0);

    let app = paired.lark();
    app.say_in_topic("om_2", OWNER, "And the notes?", "om_pair")
        .await;
    app.wait_until_sent(3).await;
    // The topic is the new conversation from now on.
    app.say_in_topic("om_3", OWNER, "Who signs off?", "om_pair")
        .await;
    app.wait_until_sent(4).await;
    // A quoted answer of the conversation that is gone is an ordinary message.
    paired.quote("om_4", "What was that?", &sent[1].id).await;
    let sent = app.wait_until_sent(5).await;
    paired.settled().await;
    let threads: Vec<_> = sent[2..]
        .iter()
        .map(|sent| sent.thread.as_deref())
        .collect();
    assert_eq!(threads, [Some("om_pair"), Some("om_pair"), None]);

    let topics = paired.topics().await;
    assert_eq!(topics.len(), 1);
    assert_ne!(topics[0].id, deleted);
    assert_eq!(topics[0].title, "And the notes?");
    let by_owner = paired.talk(&topics[0].id).await.into_iter();
    let by_owner: Vec<_> = by_owner.filter(|(by, _)| by == "owner").collect();
    assert_eq!(
        by_owner,
        [
            said("owner", "And the notes?"),
            said("owner", "Who signs off?")
        ]
    );
    assert_eq!(paired.said_by_the_owner().await, ["What was that?"]);
    paired.end().await;
}

/// A Bot with one topic that it answered in, and the bundle that moves it from there.
async fn before_the_move() -> (Paired, String, String, ImportMigrationRequest) {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.say_in_topic("om_1", OWNER, "Plan the release", "om_pair")
        .await;
    let answer = app.wait_until_sent(2).await.remove(1).id;
    paired.settled().await;
    paired.knows_its_messages(1).await;
    let topic = paired.topics().await.remove(0).id;
    let request = paired.runtime.check_migration(&paired.bot).await;
    let Paired {
        setup,
        runtime,
        bot,
    } = paired;
    runtime.stop().await;
    setup.lark.wait_connected(false).await;
    std::fs::remove_dir_all(&setup.dir).unwrap();

    let mut lifecycle = RuntimeLifecycle::new();
    lifecycle.lark = Some(setup.lark.client());
    lifecycle.clock = Some(Arc::clone(&setup.clock));
    lifecycle.model = Some(Arc::clone(&setup.model));
    let runtime = Runtime::start_with_environment(setup.dir.clone(), lifecycle, "env-destination");
    let paired = Paired {
        setup,
        runtime,
        bot,
    };
    (paired, topic, answer, request)
}

impl Paired {
    /// Takes the Bot in from a bundle, and gives its app the secret again.
    async fn arrive(&self, request: &ImportMigrationRequest) {
        BotSnapshotsServiceClient::new(self.runtime.rpc.clone())
            .import_migration(request, RpcCallOptions::default())
            .await
            .unwrap();
        let back = lark::connect(&self.runtime, &self.bot, APP_ID, APP_SECRET).await;
        assert_eq!(back.unwrap().status(), ChatAccountStatus::Connected);
        self.lark().wait_connected(true).await;
    }
}

#[tokio::test]
async fn a_bot_that_moved_keeps_its_topics_and_where_its_answers_came_from() {
    let (paired, topic, answer, request) = before_the_move().await;
    let bundle = carried::open_bundle(&request);
    let account = &bundle["extensions"]["accounts"][0];
    assert_eq!(
        account["topics"],
        json!([{"thread": "om_pair", "conversation": topic}])
    );
    let reply = &account["replies"][0];
    assert_eq!(
        (&reply["thread"], &reply["answers"]),
        (&json!("om_pair"), &json!("om_1"))
    );
    assert_eq!(account["sentParts"][0]["conversation"], topic);
    assert_eq!(account["sentParts"][0]["message"], answer);
    paired.arrive(&request).await;

    let app = paired.lark();
    app.say_in_topic("om_2", OWNER, "And the notes?", "om_pair")
        .await;
    let sent = app.wait_until_sent(3).await;
    assert_eq!(sent[2].thread.as_deref(), Some("om_pair"));
    paired.quote("om_3", "Ship on Friday", &answer).await;
    app.wait_until_sent(4).await;
    paired.settled().await;
    let topics = paired.topics().await;
    assert_eq!(topics.len(), 1);
    assert_eq!(topics[0].id, topic);
    let by_owner = paired.talk(&topic).await.into_iter();
    let by_owner: Vec<_> = by_owner.filter(|(by, _)| by == "owner").collect();
    assert_eq!(
        by_owner,
        [
            said("owner", "Plan the release"),
            said("owner", "And the notes?"),
            said("owner", "Ship on Friday")
        ]
    );
    paired.end().await;
}

#[tokio::test]
async fn a_bundle_from_before_topics_arrives_with_what_it_has() {
    let (paired, topic, answer, request) = before_the_move().await;
    let mut bundle = carried::open_bundle(&request);
    // As a Sigo wrote it that knew no topics: stored words have none, a reply says no place, and
    // the messages that can be quoted are called reports.
    bundle["version"] = json!(12);
    let account = bundle["extensions"]["accounts"][0].as_object_mut().unwrap();
    account.remove("topics").unwrap();
    let parts = account.remove("sentParts").unwrap();
    account.insert("reports".to_owned(), parts);
    let reply = account["replies"][0].as_object_mut().unwrap();
    reply.remove("thread").unwrap();
    reply.remove("answers").unwrap();
    let waiting = json!({"kind": "direct", "text": "Still to do", "sentAtMs": 1_800_000_000_000_i64,
        "forwarded": false, "quote": null});
    let events = account["events"].as_array_mut().unwrap();
    events.push(json!({"id": "om_2", "turn": null, "work": waiting}));
    paired
        .arrive(&carried::seal_bundle(&request, &bundle))
        .await;

    let app = paired.lark();
    let sent = app.wait_until_sent(3).await;
    assert_eq!((&sent[2].thread, &sent[2].answers), (&None, &None));
    paired.quote("om_3", "Ship on Friday", &answer).await;
    app.wait_until_sent(4).await;
    // That Sigo did not know the topic, so the next message in it opens a conversation.
    app.say_in_topic("om_4", OWNER, "And the notes?", "om_pair")
        .await;
    let sent = app.wait_until_sent(5).await;
    paired.settled().await;
    assert_eq!(sent[4].thread.as_deref(), Some("om_pair"));
    assert_eq!(paired.said_by_the_owner().await, ["Still to do"]);
    let by_owner = paired.talk(&topic).await.into_iter();
    let by_owner: Vec<_> = by_owner.filter(|(by, _)| by == "owner").collect();
    assert_eq!(
        by_owner,
        [
            said("owner", "Plan the release"),
            said("owner", "Ship on Friday")
        ]
    );
    let topics = paired.topics().await;
    let titles: Vec<&str> = topics.iter().map(|topic| topic.title.as_str()).collect();
    assert_eq!(titles.len(), 2, "{titles:?}");
    assert!(titles.contains(&"And the notes?"));
    paired.end().await;
}

#[tokio::test]
async fn an_answer_for_a_topic_that_is_gone_stays_in_sigo_and_holds_up_nothing() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let path = |message: &str| format!("/open-apis/im/v1/messages/{message}/reply");
    // Taken back while the Bot worked: the topic is still there, under its top message.
    let gone = json!({"code": 230_011, "msg": "The message was withdrawn."});
    app.fail_next(&path("om_1"), 400, gone).await;
    app.say_in_topic("om_1", OWNER, "Plan the release", "om_pair")
        .await;
    let sent = app.wait_until_sent(2).await;
    let place = (sent[1].thread.as_deref(), sent[1].answers.as_deref());
    assert_eq!(place, (Some("om_pair"), Some("om_pair")));
    paired.settled().await;
    let topic = paired.topics().await.remove(0).id;
    paired.answered(&topic, 1).await;

    // Lark takes nothing more for the topic. Nothing is said outside of it in its place.
    let closed = json!({"code": 230_019, "msg": "The topic does NOT exist."});
    app.fail_next(&path("om_2"), 400, closed).await;
    app.say_in_topic("om_2", OWNER, "And the notes?", "om_pair")
        .await;
    paired.answered(&topic, 2).await;
    app.say("om_3", OWNER, "Still there?").await;
    let sent = app.wait_until_sent(3).await;
    paired.settled().await;
    assert_eq!((&sent[2].thread, &sent[2].answers), (&None, &None));
    // It is not tried again, also not by a Runtime that starts and sends what is still to send.
    let paired = restart(paired).await;
    let app = paired.lark();
    app.say("om_4", OWNER, "And now?").await;
    let sent = app.wait_until_sent(4).await;
    paired.settled().await;
    assert_eq!((&sent[3].thread, &sent[3].answers), (&None, &None));
    assert_eq!(app.sent().await.len(), 4);
    assert_eq!(
        paired.said_by_the_owner().await,
        ["Still there?", "And now?"]
    );
    paired.end().await;
}

#[tokio::test]
async fn a_message_that_the_bot_does_not_take_is_turned_away_in_its_topic_and_opens_nothing() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.say_in_topic("om_1", OWNER, &"a".repeat(32_001), "om_pair")
        .await;
    let sent = app.wait_until_sent(2).await;
    paired.settled().await;
    assert_eq!(
        sent[1].words(),
        "This message is too long. Send it in shorter parts."
    );
    let place = (sent[1].thread.as_deref(), sent[1].answers.as_deref());
    assert_eq!(place, (Some("om_pair"), Some("om_1")));
    assert_eq!(paired.topics().await.len(), 0);
    paired.end().await;
}

/// The thread that a message was sent into, and the message there that it answers.
fn place(sent: &Sent) -> (Option<&str>, Option<&str>) {
    (sent.thread.as_deref(), sent.answers.as_deref())
}

#[tokio::test]
async fn a_topic_under_an_answer_of_main_stays_in_main_and_is_answered_in_the_topic() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.say("om_1", OWNER, "Is it up?").await;
    let answer = app.wait_until_sent(2).await.remove(1).id;
    paired.knows_its_messages(1).await;

    app.say_in_topic("om_2", OWNER, "Since when?", &answer)
        .await;
    let sent = app.wait_until_sent(3).await;
    assert_eq!(place(&sent[2]), (Some(answer.as_str()), Some("om_2")));
    // The next one answers what the Bot said in the topic, and the top message still decides.
    paired
        .say_under("om_3", "And before?", &answer, &sent[2].id)
        .await;
    let sent = app.wait_until_sent(4).await;
    paired.settled().await;
    assert_eq!(place(&sent[3]), (Some(answer.as_str()), Some("om_3")));
    assert_eq!(
        paired.said_by_the_owner().await,
        ["Is it up?", "Since when?", "And before?"]
    );
    assert_eq!(paired.topics().await.len(), 0);
    paired.end().await;
}

#[tokio::test]
async fn a_topic_under_an_answer_of_a_side_conversation_stays_in_that_conversation() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.say_in_topic("om_1", OWNER, "Plan the release", "om_pair")
        .await;
    let in_topic = app.wait_until_sent(2).await.remove(1).id;
    paired.knows_its_messages(1).await;
    // An answer of that conversation that is a message of the chat, which a topic can be under.
    paired.quote("om_2", "Ship on Friday", &in_topic).await;
    let answer = app.wait_until_sent(3).await.remove(2).id;
    paired.knows_its_messages(2).await;

    app.say_in_topic("om_3", OWNER, "Who signs off?", &answer)
        .await;
    let sent = app.wait_until_sent(4).await;
    paired.settled().await;
    assert_eq!(place(&sent[3]), (Some(answer.as_str()), Some("om_3")));
    let topics = paired.topics().await;
    assert_eq!(topics.len(), 1);
    assert_eq!(
        paired.by_owner(&topics[0].id).await,
        ["Plan the release", "Ship on Friday", "Who signs off?"]
    );
    assert_eq!(paired.said_by_the_owner().await, [""; 0]);
    paired.end().await;
}

#[tokio::test]
async fn a_topic_under_the_notice_of_a_question_answers_the_question() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let question =
        json!({"title": "Color", "prompt": "Which color?", "allowFreeText": true, "options": []});
    let question = notices::open(&paired.runtime, &paired.bot, "question", question).await;
    let notice = app.wait_until_sent(2).await.remove(1).id;
    // The Bot learns the id of its message after Lark shows it.
    tokio::time::timeout(PATIENCE, async {
        let db = rusqlite::Connection::open(paired.setup.dir.join("bots.sqlite")).unwrap();
        let known = "SELECT COUNT(*) FROM chatapp_decision_notices WHERE message IS NOT NULL";
        while db.query_row(known, [], |row| row.get::<_, i64>(0)).unwrap() == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();

    app.say_in_topic("om_1", OWNER, "Blue", &notice).await;
    paired.settled().await;
    let card = notices::card(&paired.runtime, &paired.bot, &question["id"]).await;
    assert_eq!(card["answer"]["text"], "Blue");
    assert_eq!(paired.said_by_the_owner().await, [""; 0]);
    assert_eq!(paired.topics().await.len(), 0);
    // Once it is answered, more words there are turned away as a quote of the notice is, and
    // in the topic.
    app.say_in_topic("om_2", OWNER, "Or green", &notice).await;
    let sent = app.wait_until_sent(3).await;
    paired.settled().await;
    assert_eq!(place(&sent[2]), (Some(notice.as_str()), Some("om_2")));
    assert_eq!(sent[2].words(), "Open Sigo to review this decision.");
    assert_eq!(paired.said_by_the_owner().await, [""; 0]);
    assert_eq!(paired.topics().await.len(), 0);
    paired.end().await;
}

#[tokio::test]
async fn a_topic_under_a_message_of_the_owner_is_a_side_conversation_whatever_is_answered_in_it() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.say("om_1", OWNER, "Is it up?").await;
    let in_main = app.wait_until_sent(2).await.remove(1).id;
    paired.knows_its_messages(1).await;
    app.say_in_topic("om_2", OWNER, "Plan the release", "om_1")
        .await;
    app.wait_until_sent(3).await;
    // Only the message at the top decides, also when a later one names a message of the Bot
    // that came from another conversation.
    paired
        .say_under("om_3", "And the notes?", "om_1", &in_main)
        .await;
    let sent = app.wait_until_sent(4).await;
    paired.settled().await;
    assert_eq!(place(&sent[3]), (Some("om_1"), Some("om_3")));
    let topics = paired.topics().await;
    assert_eq!(topics.len(), 1);
    assert_eq!(
        paired.by_owner(&topics[0].id).await,
        ["Plan the release", "And the notes?"]
    );
    assert_eq!(paired.said_by_the_owner().await, ["Is it up?"]);
    paired.end().await;
}

#[tokio::test]
async fn a_topic_under_a_message_whose_conversation_is_gone_opens_a_side_conversation() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.say_in_topic("om_1", OWNER, "Plan the release", "om_pair")
        .await;
    let in_topic = app.wait_until_sent(2).await.remove(1).id;
    paired.knows_its_messages(1).await;
    paired.quote("om_2", "Ship on Friday", &in_topic).await;
    let answer = app.wait_until_sent(3).await.remove(2).id;
    paired.knows_its_messages(2).await;
    paired.settled().await;
    let deleted = paired.topics().await.remove(0).id;
    paired.answered(&deleted, 2).await;
    paired.delete(&deleted).await;

    let app = paired.lark();
    app.say_in_topic("om_3", OWNER, "Who signs off?", &answer)
        .await;
    app.wait_until_sent(4).await;
    app.say_in_topic("om_4", OWNER, "And when?", &answer).await;
    let sent = app.wait_until_sent(5).await;
    paired.settled().await;
    assert_eq!(place(&sent[3]), (Some(answer.as_str()), Some("om_3")));
    assert_eq!(place(&sent[4]), (Some(answer.as_str()), Some("om_4")));
    let topics = paired.topics().await;
    assert_eq!(topics.len(), 1);
    assert_ne!(topics[0].id, deleted);
    assert_eq!(
        paired.by_owner(&topics[0].id).await,
        ["Who signs off?", "And when?"]
    );
    assert_eq!(paired.said_by_the_owner().await, [""; 0]);
    paired.end().await;
}

#[tokio::test]
async fn deleting_a_conversation_at_work_ends_what_its_topic_waits_for() {
    let (model, brain, release) = held_brain().await;
    let mut setup = Setup::new(None).await;
    setup.brain.abort();
    (setup.model, setup.brain) = (model, brain);
    let paired = setup.pair().await;
    let app = paired.lark();
    app.say_in_topic("om_1", OWNER, "Plan the release", "om_pair")
        .await;
    paired.settled().await;
    paired.delete(&paired.topics().await.remove(0).id).await;
    no_reply_is_expected(&paired.setup.dir).await;
    // The topic goes on with the next message, and that has the only answer.
    release.send(true).unwrap();
    app.say_in_topic("om_2", OWNER, "And the notes?", "om_pair")
        .await;
    let sent = app.wait_until_sent(2).await;
    assert_eq!(place(&sent[1]), (Some("om_pair"), Some("om_2")));
    no_reply_is_expected(&paired.setup.dir).await;
    assert_eq!(app.sent().await.len(), 2);
    paired.end().await;
}
