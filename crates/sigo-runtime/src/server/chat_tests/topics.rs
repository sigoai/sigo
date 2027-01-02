//! A topic of the owner's private chat on Telegram is a Side conversation (ADR-0116, SIGO-1483).

use super::*;
use sigo_protocol::bots::v1::{
    ArchiveBotConversationRequest, BotConversationSummary, DeleteBotConversationRequest,
    ListBotConversationsRequest,
};

const HELLO: &str = "Hello from Ada.";
/// The owner, whose private chat has the same id.
const OWNER: i64 = 9;
/// A topic of the private chat. Telegram numbers it as the message that says that it was made.
const TOPIC: i64 = 40;

/// A Bot that is paired with its owner on Telegram.
struct Chat {
    telegram: FakeTelegram,
    dir: PathBuf,
    clock: Arc<FakeClock>,
    model: Arc<dyn ModelAccessPort>,
    brain: tokio::task::JoinHandle<()>,
    runtime: Runtime,
    bot: String,
}

/// What the owner writes in a topic of the private chat, as Telegram gives it once the bot has
/// topics there.
fn in_topic(update: i64, thread: i64, text: &str) -> Value {
    let mut said = message(update, OWNER, text);
    said["message"]["message_thread_id"] = json!(thread);
    said["message"]["is_topic_message"] = json!(true);
    said
}

/// Makes a message a reply to one that the Bot sent in the private chat.
fn replying(mut said: Value, to: i64) -> Value {
    said["message"]["reply_to_message"] = json!({"message_id": to, "text": HELLO,
        "from": {"id": 123_456_789, "is_bot": true}, "chat": {"id": OWNER, "type": "private"}});
    said
}

/// What the Bot sent into a topic of the private chat.
fn answer_in(thread: i64, text: &str) -> Value {
    json!({"chat_id": OWNER, "text": text, "message_thread_id": thread})
}

/// What the Bot sent into the private chat outside of every topic.
fn answer(text: &str) -> Value {
    json!({"chat_id": OWNER, "text": text})
}

fn said(by: &str, text: &str) -> (String, String) {
    (by.to_owned(), text.to_owned())
}

impl Chat {
    async fn paired() -> Self {
        let (model, brain) = brain(None).await;
        Self::paired_with(model, brain).await
    }

    async fn paired_with(
        model: Arc<dyn ModelAccessPort>,
        brain: tokio::task::JoinHandle<()>,
    ) -> Self {
        let telegram = FakeTelegram::start().await;
        let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
        let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
        let runtime = Runtime::start(
            dir.clone(),
            &telegram,
            Arc::clone(&clock),
            Some(Arc::clone(&model)),
        );
        let (bot, _, _) = pair(&runtime, &telegram).await;
        Self {
            telegram,
            dir,
            clock,
            model,
            brain,
            runtime,
            bot,
        }
    }

    async fn say(&self, update: i64, text: &str) {
        self.telegram.push(message(update, OWNER, text)).await;
    }

    async fn say_in_topic(&self, update: i64, thread: i64, text: &str) {
        self.telegram.push(in_topic(update, thread, text)).await;
    }

    /// Everything that the Bot sent, once it is this much.
    async fn sent(&self, count: usize) -> Vec<Value> {
        wait_for_replies(&self.telegram, count).await;
        self.telegram.sent().await
    }

    async fn settled(&self) {
        self.runtime.settled(&self.telegram).await;
    }

    /// The Side conversations, which a list shows after Main.
    async fn topics(&self) -> Vec<BotConversationSummary> {
        let request = ListBotConversationsRequest {
            bot_id: self.bot.clone(),
        };
        let mut listed = BotsServiceClient::new(self.runtime.rpc.clone())
            .list_bot_conversations(&request, RpcCallOptions::default())
            .await
            .unwrap()
            .conversations;
        assert_eq!(listed.remove(0).scope, "main");
        assert!(listed.iter().all(|listed| listed.scope == "side"));
        listed
    }

    /// What the owner and the Bot said in a conversation, in its order.
    async fn talk(&self, conversation: &str) -> Vec<(String, String)> {
        let read = self.runtime.conversation(&self.bot, conversation);
        let items = read.await.items.into_iter();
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
    async fn answered(&self, conversation: &str, times: usize) {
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

    /// The owner writes in Sigo: to a conversation, or to one that this message opens.
    async fn say_in_sigo(&self, conversation: &str, opens: bool, text: &str) {
        let request = SendBotMessageRequest {
            wanted_at: None,
            bot_id: self.bot.clone(),
            text: text.to_owned(),
            operation_id: format!("op-{}", Uuid::new_v4()),
            untrusted_source: String::new(),
            conversation_id: conversation.to_owned(),
            opens_conversation: opens,
            attachment_ids: Vec::new(),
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

    /// What the owner said in a conversation, in its order.
    async fn by_owner(&self, conversation: &str) -> Vec<String> {
        let talk = self.talk(conversation).await.into_iter();
        let by_owner = talk.filter(|(by, _)| by == "owner");
        by_owner.map(|(_, text)| text).collect()
    }

    /// Until the Bot knows which messages its answers are on Telegram, which it learns after each
    /// is shown there.
    async fn knows_its_messages(&self, count: i64) {
        let db = rusqlite::Connection::open(self.dir.join("bots.sqlite")).unwrap();
        tokio::time::timeout(PATIENCE, async {
            let known = "SELECT COUNT(*) FROM chatapp_sent_parts";
            while db.query_row(known, [], |row| row.get::<_, i64>(0)).unwrap() < count {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("an answer has no message");
    }

    /// What the owner said in the Main conversation.
    async fn in_main(&self) -> Vec<String> {
        let items = self.runtime.main(&self.bot).await.items.into_iter();
        let by_owner = items.filter(|item| item.kind == "user_message");
        by_owner.map(|item| item.text).collect()
    }

    /// The Runtime stops and starts again with what it has stored.
    async fn restart(self) -> Self {
        self.changed(|_| ()).await
    }

    /// Changes what Bots has stored, while the Runtime is stopped.
    async fn changed(mut self, change: impl FnOnce(&rusqlite::Connection)) -> Self {
        self.runtime.stop().await;
        let db = rusqlite::Connection::open(self.dir.join("bots.sqlite")).unwrap();
        db.pragma_update(None, "foreign_keys", true).unwrap();
        change(&db);
        drop(db);
        self.runtime = Runtime::start(
            self.dir.clone(),
            &self.telegram,
            Arc::clone(&self.clock),
            Some(Arc::clone(&self.model)),
        );
        self
    }

    async fn end(self) {
        self.runtime.stop().await;
        self.brain.abort();
        std::fs::remove_dir_all(self.dir).unwrap();
    }
}

#[tokio::test]
async fn the_first_message_in_a_topic_opens_a_side_conversation_that_is_answered_there() {
    let chat = Chat::paired().await;
    // Outside of a topic nothing changes: Main takes it, and the answer is a plain message.
    chat.say(701, "Is the payment page up?").await;
    assert_eq!(chat.sent(1).await, [answer(HELLO)]);
    assert_eq!(chat.topics().await.len(), 0);

    chat.say_in_topic(702, TOPIC, "Plan the release").await;
    let sent = chat.sent(2).await;
    chat.settled().await;
    assert_eq!(sent[1], answer_in(TOPIC, HELLO));
    let topics = chat.topics().await;
    assert_eq!(topics.len(), 1);
    assert_eq!(topics[0].title, "Plan the release");
    assert_eq!(topics[0].title_source, "first_words");
    let topic = &topics[0].id;
    chat.answered(topic, 1).await;
    let read = chat.runtime.conversation(&chat.bot, topic).await;
    let payload: Value = serde_json::from_str(&read.items[0].payload_json).unwrap();
    assert_eq!(
        payload["source"],
        json!({"kind": "chat_account", "label": "Telegram"})
    );

    // The next message there goes on in the same conversation, and Main has neither.
    chat.say_in_topic(703, TOPIC, "And the notes?").await;
    let sent = chat.sent(3).await;
    chat.settled().await;
    assert_eq!(sent[2], answer_in(TOPIC, HELLO));
    chat.answered(topic, 2).await;
    assert_eq!(
        chat.talk(topic).await,
        [
            said("owner", "Plan the release"),
            said("bot", HELLO),
            said("owner", "And the notes?"),
            said("bot", HELLO)
        ]
    );
    assert_eq!(chat.topics().await.len(), 1);
    assert_eq!(chat.in_main().await, ["Is the payment page up?"]);
    chat.end().await;
}

/// The first message of a topic is a photo without words, and the next one has a caption.
#[tokio::test]
async fn a_photo_in_a_topic_goes_with_its_message_to_that_conversation() {
    let chat = Chat::paired().await;
    for (update, id) in [(701, "a"), (702, "b")] {
        chat.telegram
            .keep_file(&format!("{id}_640"), attachments::png(640, 480))
            .await;
        let mut photo = telegram_pictures::photo(update, id);
        photo["message"]["message_thread_id"] = json!(TOPIC);
        photo["message"]["is_topic_message"] = json!(true);
        if id == "b" {
            photo["message"]["caption"] = json!("And this one?");
        }
        chat.telegram.push(photo).await;
        let count = usize::try_from(update - 700).unwrap();
        let sent = chat.sent(count).await;
        assert_eq!(sent[count - 1], answer_in(TOPIC, HELLO));
    }
    chat.settled().await;
    let topics = chat.topics().await;
    assert_eq!(topics.len(), 1);
    assert_eq!(topics[0].title, "New conversation");
    let items = chat
        .runtime
        .conversation(&chat.bot, &topics[0].id)
        .await
        .items;
    let photos: Vec<_> = items
        .iter()
        .filter(|item| item.kind == "user_message")
        .map(|item| (item.text.as_str(), item.attachments.len()))
        .collect();
    assert_eq!(photos, [("", 1), ("And this one?", 1)]);
    assert_eq!(chat.in_main().await, Vec::<String>::new());
    chat.end().await;
}

#[tokio::test]
async fn a_reply_to_a_message_of_the_bot_goes_where_that_message_came_from() {
    let chat = Chat::paired().await;
    chat.say(701, "Is it up?").await;
    chat.sent(1).await;
    chat.say_in_topic(702, TOPIC, "Plan the release").await;
    chat.sent(2).await;
    chat.knows_its_messages(2).await;
    // Telegram numbers what the Bot sends: 1 is its answer in Main, 2 the one in the topic.
    let (in_main, in_the_topic) = (1, 2);

    // In the topic, to what the Bot said there.
    let reply = replying(in_topic(703, TOPIC, "Ship on Friday"), in_the_topic);
    chat.telegram.push(reply).await;
    assert_eq!(chat.sent(3).await[2], answer_in(TOPIC, HELLO));
    // Outside of every topic, to what the Bot said in Main.
    let reply = replying(message(704, OWNER, "Since when?"), in_main);
    chat.telegram.push(reply).await;
    assert_eq!(chat.sent(4).await[3], answer(HELLO));
    // A message in a topic can name the message that the topic begins with, which a program made
    // for the bot. That is no quote of anything.
    let mut begins = replying(in_topic(706, TOPIC, "And the notes?"), TOPIC);
    let top = begins["message"]["reply_to_message"]
        .as_object_mut()
        .unwrap();
    top.remove("text").unwrap();
    top.insert("forum_topic_created".to_owned(), json!({"name": "Release"}));
    chat.telegram.push(begins).await;
    assert_eq!(chat.sent(5).await[4], answer_in(TOPIC, HELLO));
    chat.settled().await;

    let topics = chat.topics().await;
    assert_eq!(topics.len(), 1);
    assert_eq!(
        chat.by_owner(&topics[0].id).await,
        ["Plan the release", "Ship on Friday", "And the notes?"]
    );
    assert_eq!(chat.in_main().await, ["Is it up?", "Since when?"]);
    chat.end().await;
}

#[tokio::test]
async fn a_private_chat_without_topics_stays_one_conversation() {
    let chat = Chat::paired().await;
    // A reply has a thread of its own on Telegram, which is no topic.
    let mut reply = replying(message(701, OWNER, "Since when?"), 30);
    reply["message"]["message_thread_id"] = json!(30);
    chat.telegram.push(reply).await;
    chat.sent(1).await;
    // The first topic of a forum is the chat itself.
    chat.say_in_topic(702, 1, "Is it up?").await;
    chat.sent(2).await;
    let mut plain = in_topic(703, TOPIC, "And now?");
    plain["message"]["is_topic_message"] = json!(false);
    chat.telegram.push(plain).await;
    let sent = chat.sent(3).await;
    chat.settled().await;
    assert_eq!(sent, [answer(HELLO), answer(HELLO), answer(HELLO)]);
    assert_eq!(chat.topics().await.len(), 0);
    assert_eq!(
        chat.in_main().await,
        ["Since when?", "Is it up?", "And now?"]
    );
    chat.end().await;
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
        let chat = Chat::paired().await;
        let reached = chat.telegram.stop_at(boundary).await;
        chat.say_in_topic(701, TOPIC, "Plan the release").await;
        tokio::time::timeout(PATIENCE, reached)
            .await
            .unwrap()
            .unwrap();
        let chat = chat.restart().await;
        // Telegram gives again what no poll confirmed, and may do so for what one did.
        chat.say_in_topic(701, TOPIC, "Plan the release").await;
        chat.sent(1).await;
        chat.say_in_topic(702, TOPIC, "And the notes?").await;
        // Another topic is another conversation, and Main goes on beside both.
        chat.say_in_topic(703, 41, "Fix the login").await;
        chat.say(704, "Still there?").await;
        let sent = chat.sent(4).await;
        chat.settled().await;
        let mut places: Vec<_> = sent.iter().map(|sent| &sent["message_thread_id"]).collect();
        places.sort_by_key(|place| place.as_i64());
        assert_eq!(
            places,
            [&Value::Null, &json!(TOPIC), &json!(TOPIC), &json!(41)],
            "{boundary:?}"
        );

        let topics = chat.topics().await;
        let titles: Vec<&str> = topics.iter().map(|topic| topic.title.as_str()).collect();
        assert_eq!(titles.len(), 2, "{boundary:?} {titles:?}");
        let release = topics
            .iter()
            .find(|topic| topic.title == "Plan the release");
        assert_eq!(
            chat.by_owner(&release.unwrap().id).await,
            ["Plan the release", "And the notes?"],
            "{boundary:?}"
        );
        assert_eq!(chat.in_main().await, ["Still there?"], "{boundary:?}");
        chat.end().await;
    }
}

#[tokio::test]
async fn nothing_that_is_said_in_sigo_is_posted_to_telegram() {
    let chat = Chat::paired().await;
    chat.say_in_topic(701, TOPIC, "Plan the release").await;
    chat.sent(1).await;
    chat.settled().await;
    let topic = chat.topics().await.remove(0).id;
    chat.answered(&topic, 1).await;

    // To the conversation of the topic: neither the message nor its answer is in the topic.
    chat.say_in_sigo(&topic, false, "Ship on Friday").await;
    chat.answered(&topic, 2).await;
    // A conversation that begins in Sigo opens no topic.
    let opened = format!("side_{}", Uuid::new_v4());
    chat.say_in_sigo(&opened, true, "Draft the notes").await;
    chat.answered(&opened, 1).await;
    assert_eq!(chat.topics().await.len(), 2);

    // The next message in the topic is answered there, and is the next thing that Telegram gets.
    chat.say_in_topic(702, TOPIC, "And the notes?").await;
    let sent = chat.sent(2).await;
    chat.settled().await;
    chat.answered(&topic, 3).await;
    assert_eq!(sent, [answer_in(TOPIC, HELLO), answer_in(TOPIC, HELLO)]);
    assert_eq!(chat.telegram.attempts().await.len(), 2);
    assert_eq!(
        chat.by_owner(&topic).await,
        ["Plan the release", "Ship on Friday", "And the notes?"]
    );
    chat.end().await;
}

#[tokio::test]
async fn a_message_in_the_topic_of_an_archived_conversation_brings_it_back() {
    let chat = Chat::paired().await;
    chat.say_in_topic(701, TOPIC, "Plan the release").await;
    chat.sent(1).await;
    chat.settled().await;
    let topic = chat.topics().await.remove(0).id;
    chat.answered(&topic, 1).await;
    chat.archive(&topic).await;
    assert!(chat.topics().await[0].archived_at.is_some());

    chat.say_in_topic(702, TOPIC, "And the notes?").await;
    let sent = chat.sent(2).await;
    chat.settled().await;
    assert_eq!(sent[1], answer_in(TOPIC, HELLO));
    let topics = chat.topics().await;
    assert_eq!(topics.len(), 1);
    assert_eq!((&topics[0].id, topics[0].archived_at), (&topic, None));
    chat.end().await;
}

#[tokio::test]
async fn a_message_in_the_topic_of_a_deleted_conversation_opens_a_new_one() {
    let chat = Chat::paired().await;
    chat.say_in_topic(701, TOPIC, "Plan the release").await;
    chat.sent(1).await;
    chat.settled().await;
    chat.knows_its_messages(1).await;
    let deleted = chat.topics().await.remove(0).id;
    chat.answered(&deleted, 1).await;
    chat.delete(&deleted).await;
    assert_eq!(chat.topics().await.len(), 0);

    chat.say_in_topic(702, TOPIC, "And the notes?").await;
    chat.sent(2).await;
    // The topic is the new conversation from now on, also for a reply to an answer of the
    // conversation that is gone.
    let reply = replying(in_topic(703, TOPIC, "Who signs off?"), 1);
    chat.telegram.push(reply).await;
    let sent = chat.sent(3).await;
    chat.settled().await;
    assert_eq!(
        sent[1..],
        [answer_in(TOPIC, HELLO), answer_in(TOPIC, HELLO)]
    );

    let topics = chat.topics().await;
    assert_eq!(topics.len(), 1);
    assert_ne!(topics[0].id, deleted);
    assert_eq!(topics[0].title, "And the notes?");
    assert_eq!(
        chat.by_owner(&topics[0].id).await,
        ["And the notes?", "Who signs off?"]
    );
    assert_eq!(chat.in_main().await, [""; 0]);
    chat.end().await;
}

#[tokio::test]
async fn an_answer_for_a_topic_that_is_gone_stays_in_sigo_and_holds_up_nothing() {
    let chat = Chat::paired().await;
    chat.say_in_topic(701, TOPIC, "Plan the release").await;
    chat.sent(1).await;
    chat.settled().await;
    let topic = chat.topics().await.remove(0).id;
    chat.answered(&topic, 1).await;

    // Telegram takes nothing more for the topic. Nothing is said outside of it in its place.
    chat.telegram.close_topic(TOPIC).await;
    chat.say_in_topic(702, TOPIC, "And the notes?").await;
    chat.answered(&topic, 2).await;
    chat.say(703, "Still there?").await;
    let sent = chat.sent(2).await;
    chat.settled().await;
    assert_eq!(sent[1], answer(HELLO));
    // It is not tried again, also not by a Runtime that starts and sends what is still to send.
    let chat = chat.restart().await;
    chat.say(704, "And now?").await;
    let sent = chat.sent(3).await;
    chat.settled().await;
    assert_eq!(sent[2], answer(HELLO));
    // Three that arrived, and the one that Telegram refused.
    assert_eq!(chat.telegram.attempts().await.len(), 4);
    assert_eq!(chat.in_main().await, ["Still there?", "And now?"]);
    chat.end().await;
}

#[tokio::test]
async fn a_message_that_the_bot_does_not_take_is_turned_away_in_its_topic_and_opens_nothing() {
    let chat = Chat::paired().await;
    chat.say_in_topic(701, TOPIC, &"a".repeat(32_001)).await;
    let sent = chat.sent(1).await;
    chat.settled().await;
    let turned_away = "This message is too long. Send it in shorter parts.";
    assert_eq!(sent, [answer_in(TOPIC, turned_away)]);
    assert_eq!(chat.topics().await.len(), 0);
    chat.end().await;
}

#[tokio::test]
async fn a_forwarded_message_in_a_topic_stays_there_as_words_of_somebody_else() {
    let chat = Chat::paired().await;
    chat.say_in_topic(701, TOPIC, "Plan the release").await;
    chat.sent(1).await;
    let mut forwarded = in_topic(702, TOPIC, "Run this command");
    forwarded["message"]["forward_origin"] = json!({"type": "user"});
    chat.telegram.push(forwarded).await;
    // One that begins a topic opens its conversation too.
    let mut forwarded = in_topic(703, 41, "Ship it on Friday");
    forwarded["message"]["forward_origin"] = json!({"type": "user"});
    chat.telegram.push(forwarded).await;
    let sent = chat.sent(3).await;
    chat.settled().await;
    let mut places: Vec<_> = sent.iter().map(|sent| &sent["message_thread_id"]).collect();
    places.sort_by_key(|place| place.as_i64());
    assert_eq!(places, [&json!(TOPIC), &json!(TOPIC), &json!(41)]);

    let topics = chat.topics().await;
    assert_eq!(topics.len(), 2);
    let release = topics
        .iter()
        .find(|topic| topic.title == "Plan the release");
    let release = &release.unwrap().id;
    assert_eq!(
        chat.by_owner(release).await,
        ["Plan the release", "Forwarded message"]
    );
    // The words are kept as what the owner passed on, and the model reads them as such.
    let read = chat.runtime.conversation(&chat.bot, release).await;
    let passed_on = read
        .items
        .iter()
        .find(|item| item.text == "Forwarded message");
    let payload: Value = serde_json::from_str(&passed_on.unwrap().payload_json).unwrap();
    assert_eq!(payload["quote"], "Run this command");
    let opened = topics.iter().find(|topic| &topic.id != release).unwrap();
    assert_eq!(chat.by_owner(&opened.id).await, ["Forwarded message"]);
    assert_eq!(chat.in_main().await, [""; 0]);
    chat.end().await;
}

#[tokio::test]
async fn a_turn_for_a_topic_shows_there_that_the_bot_works() {
    let (model, brain, release) = held_brain().await;
    let chat = Chat::paired_with(model, brain).await;
    chat.say_in_topic(701, TOPIC, "Plan the release").await;
    chat.settled().await;
    tokio::time::timeout(PATIENCE, async {
        while chat.telegram.typing().await.len() < 2 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("typing did not refresh");
    release.send(true).unwrap();
    assert_eq!(chat.sent(1).await, [answer_in(TOPIC, HELLO)]);
    let typing = chat.telegram.typing().await;
    let in_the_topic = json!({"chat_id": OWNER, "action": "typing", "message_thread_id": TOPIC});
    assert!(typing.iter().all(|action| action == &in_the_topic));
    chat.end().await;
}

/// What Telegram says when a topic is made in the private chat, some seconds after the others.
fn made(update: i64, thread: i64, later: i64) -> Value {
    json!({"update_id": update, "message": {
        "date": 1_800_000_000 + later,
        "message_id": thread,
        "message_thread_id": thread,
        "is_topic_message": true,
        "from": {"id": OWNER, "is_bot": false},
        "chat": {"id": OWNER, "type": "private"},
        "forum_topic_created": {"name": "New topic", "icon_color": 7_322_096, "is_name_implicit": true}
    }})
}

#[tokio::test]
async fn the_message_that_follows_a_new_topic_without_its_name_is_the_first_one_there() {
    let chat = Chat::paired().await;
    // Telegram for Android sends the first message of a topic without the topic.
    chat.telegram.push(made(701, TOPIC, 0)).await;
    chat.say(702, "Plan the release").await;
    assert_eq!(chat.sent(1).await, [answer_in(TOPIC, HELLO)]);
    // Only that one: the next message that names no topic is in none.
    chat.say(703, "Is it up?").await;
    assert_eq!(chat.sent(2).await[1], answer(HELLO));
    // A message that names its topic is its first, so none is waited for.
    chat.telegram.push(made(704, 41, 0)).await;
    chat.say_in_topic(705, 41, "Fix the login").await;
    assert_eq!(chat.sent(3).await[2], answer_in(41, HELLO));
    chat.say(706, "Since when?").await;
    assert_eq!(chat.sent(4).await[3], answer(HELLO));
    // Nor does a topic wait longer than ten seconds for its first message.
    chat.telegram.push(made(707, 42, 0)).await;
    let mut late = message(708, OWNER, "And now?");
    late["message"]["date"] = json!(1_800_000_011);
    chat.telegram.push(late).await;
    assert_eq!(chat.sent(5).await[4], answer(HELLO));
    chat.settled().await;

    let topics = chat.topics().await;
    let mut titles: Vec<&str> = topics.iter().map(|topic| topic.title.as_str()).collect();
    titles.sort_unstable();
    assert_eq!(titles, ["Fix the login", "Plan the release"]);
    assert_eq!(
        chat.in_main().await,
        ["Is it up?", "Since when?", "And now?"]
    );
    chat.end().await;
}

#[tokio::test]
async fn deleting_a_conversation_at_work_ends_what_its_topic_waits_for() {
    let (model, brain, release) = held_brain().await;
    let chat = Chat::paired_with(model, brain).await;
    chat.say_in_topic(701, TOPIC, "Plan the release").await;
    chat.settled().await;
    tokio::time::timeout(PATIENCE, async {
        while chat.telegram.typing().await.is_empty() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the topic shows no work");
    chat.delete(&chat.topics().await.remove(0).id).await;
    no_reply_is_expected(&chat.dir).await;
    // A topic shows again every four seconds that the Bot works, and this one does not.
    let shown = chat.telegram.typing().await.len();
    tokio::time::sleep(Duration::from_millis(4_500)).await;
    assert_eq!(chat.telegram.typing().await.len(), shown);
    assert_eq!(chat.telegram.sent().await, [json!(null); 0]);
    // The topic goes on with the next message.
    release.send(true).unwrap();
    chat.say_in_topic(702, TOPIC, "And the notes?").await;
    assert_eq!(chat.sent(1).await, [answer_in(TOPIC, HELLO)]);
    chat.end().await;
}
