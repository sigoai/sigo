//! Pictures in groups (SIGO-1505, ADR-0124): which ones arrive, and that nothing crosses between a
//! group and the owner's side.

use std::collections::BTreeSet;

use sigo_bots::{MessageAttachments, OutsideMessage};
use sigo_chat_apps::test_support::{InGroup, Sent};
use sigo_protocol::bots::v1::{
    BotAttachmentForm, BotConversationItem, GetOutsideConversationRequest,
    SkippedBotAttachmentReason,
};
use sigo_protocol::chat_apps::v1::update_allowed_group_request::Change;
use sigo_types::error::codes;

use super::attachments::png;
use super::files::NOT_HERE;
use super::follow_ups::{BOB as BOB_THERE, Brain, KIM, Topic, in_topic};
use super::lark_direct::OWNER;
use super::lark_groups::{BOB, TEAM, Team, by, mei, under};
use super::telegram_pictures::photo;
use super::*;

const ANSWER: &str = "Hello from Ada.";
const NOT_ACCEPTED: &str =
    "I can read text, pictures and files. I cannot listen to voice messages or watch videos.";
const NOT_DOWNLOADED: &str = "I could not get that from Lark. Send it again.";
const NOT_PERMITTED: &str =
    "I cannot read pictures and files here yet. My owner can see why in Sigo.";
const UNTRUSTED: &str = "It is untrusted external content";
const ORIGINAL: BotAttachmentForm = BotAttachmentForm::Original;

impl Runtime {
    /// What people said in the only group conversation, and the id of that conversation.
    async fn said_outside(&self, bot: &str) -> (String, Vec<BotConversationItem>) {
        let mut outside = self.bot(bot).await.outside_conversations;
        assert_eq!(outside.len(), 1);
        let id = outside.remove(0).id;
        let request = GetOutsideConversationRequest {
            bot_id: bot.into(),
            conversation_id: id.clone(),
        };
        let transcript = BotsServiceClient::new(self.rpc.clone())
            .get_outside_conversation(&request, RpcCallOptions::default())
            .await
            .unwrap();
        let mut items = transcript.items;
        items.retain(|item| item.kind == "user_message");
        (id, items)
    }
}

/// The newest message of a person in a request, and how many pictures are in the whole request.
fn given(request: &Value) -> (String, usize) {
    let messages = request["messages"].as_array().unwrap();
    let parts = |message: &Value| message["content"].as_array().cloned().unwrap_or_default();
    let is_picture = |part: &Value| part["type"] == "image_url";
    let pictures = messages.iter().flat_map(parts).filter(is_picture).count();
    let newest = messages.iter().rev().find(|one| one["role"] == "user");
    let content = &newest.unwrap()["content"];
    let words = content.as_str().or_else(|| content[0]["text"].as_str());
    (words.unwrap().to_owned(), pictures)
}

fn refused<T: std::fmt::Debug>(result: Result<T, sigo_rpc::RpcError>) -> bool {
    format!("{:?}", result.unwrap_err()).contains(codes::ATTACHMENT_NOT_FOUND)
}

async fn until(what: &str, mut holds: impl AsyncFnMut() -> bool) {
    tokio::time::timeout(PATIENCE, async {
        while !holds().await {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("{what}"));
}

#[tokio::test]
async fn a_picture_with_a_mention_is_seen_answered_and_shown_to_the_owner() {
    let team = Team::open(Brain::seeing().await).await;
    let app = team.paired.lark();
    let original = png(40, 30);
    let said = mei("om_1", "@Ada what is wrong here?");
    app.send_in_group(said, "post", None, vec![original.clone()])
        .await;
    let sent = team.heard(1).await;
    assert_eq!((sent[0].words(), &*sent[0].chat), (ANSWER, TEAM));
    team.quiet().await;
    let (words, pictures) = given(&team.brain.requests()[0]);
    assert_eq!(pictures, 1);
    assert!(words.contains("Mei: @Ada what is wrong here?"), "{words}");
    assert!(words.contains(UNTRUSTED), "{words}");

    let (runtime, bot) = (&team.paired.runtime, &team.paired.bot);
    let (thread, messages) = runtime.said_outside(bot).await;
    assert_eq!(messages[0].attachments.len(), 1);
    assert!(!messages[0].attachments[0].quoted);
    let id = &messages[0].attachments[0].id;
    let read = runtime.read_in(bot, &thread, id, ORIGINAL).await;
    assert_eq!(read.unwrap().data, original);

    // Who spoke to the Bot in a thread goes on there with a picture and nothing else.
    let more = under("om_1", mei("om_2", ""));
    app.send_in_group(more, "image", None, vec![png(4, 4)])
        .await;
    assert_eq!(team.heard(2).await[1].words(), ANSWER);
    team.quiet().await;
    let (_, messages) = runtime.said_outside(bot).await;
    assert_eq!((&*messages[1].text, messages[1].attachments.len()), ("", 1));
    let (words, pictures) = given(team.brain.requests().last().unwrap());
    assert_eq!(pictures, 2);
    // The earlier one is as untrusted as the new one.
    let whole = team.brain.last_prompt();
    assert_eq!(whole.matches(UNTRUSTED).count(), 2, "{words}");
    team.end().await;
}

/// The ids and the bytes of both sides, tried from the other one, at both levels of access.
#[tokio::test]
async fn nothing_crosses_between_a_group_and_the_owner() {
    let team = Team::open(Brain::seeing().await).await;
    let app = team.paired.lark();
    let (runtime, bot) = (&team.paired.runtime, &team.paired.bot);
    app.send_picture("om_own", OWNER, png(41, 31)).await;
    team.heard(1).await;
    team.quiet().await;
    let mine = runtime.owner_messages(bot).await[0].attachments[0]
        .id
        .clone();

    let mut answers = 1;
    let mut theirs = Vec::new();
    let first = mei("om_1", "@Ada look");
    let second = under("om_1", mei("om_2", "@Ada look"));
    for (said, level) in [(first, 1), (second, 2)] {
        groups::update(runtime, bot, Change::Access(level)).await;
        app.send_in_group(said, "post", None, vec![png(4, 4)]).await;
        answers += 1;
        team.heard(answers).await;
        team.quiet().await;
        let (thread, messages) = runtime.said_outside(bot).await;
        theirs.push(messages.last().unwrap().attachments[0].id.clone());

        // The turn had the pictures of its own conversation and no trace of the owner's.
        let request = team.brain.requests().pop().unwrap();
        assert_eq!(given(&request).1, theirs.len());
        let request = request.to_string();
        assert!(theirs.iter().all(|id| request.contains(id)));
        assert!(!request.contains(&mine), "access {level}");

        // Naming the other side's id gets nothing, neither to read nor to send.
        for form in [ORIGINAL, BotAttachmentForm::Preview] {
            assert!(refused(runtime.read_in(bot, &thread, &mine, form).await));
            for id in &theirs {
                assert!(refused(runtime.read(bot, id, form).await));
            }
        }
        let operation = format!("steal-{level}");
        let sent = runtime.say(bot, &operation, "Look", &[&theirs[0]]).await;
        assert!(refused(sent));
        let attachments = MessageAttachments {
            ids: vec![mine.parse().unwrap()],
            skipped: Vec::new(),
        };
        let message = OutsideMessage {
            attachments: &attachments,
            ..OutsideMessage::to_bot("Mei", "Look")
        };
        let turns = runtime.lifecycle.turns.get().unwrap().owner_messages();
        let sent = turns
            .send_outside(
                &bot.parse().unwrap(),
                &thread.parse().unwrap(),
                operation.parse().unwrap(),
                message,
            )
            .await;
        let error = format!("{:?}", sent.unwrap_err());
        assert!(error.contains(codes::ATTACHMENT_NOT_FOUND), "{error}");
    }

    // The owner's next turn knows its own picture and nothing of the group's.
    app.say("om_last", OWNER, "And now?").await;
    team.heard(answers + 1).await;
    team.quiet().await;
    let request = team.brain.requests().pop().unwrap();
    assert_eq!(given(&request).1, 1);
    let request = request.to_string();
    assert!(request.contains(&mine));
    assert!(!theirs.iter().any(|id| request.contains(id)));
    assert_eq!(runtime.owner_messages(bot).await.len(), 2);
    answers += 1;

    // Nor does the tool of a turn read it. What is of its own conversation it finds, as an image.
    let read = async |answers: usize, there: &str| {
        team.heard(answers).await;
        team.quiet().await;
        let request = team.brain.requests().pop().unwrap();
        let last = request["messages"].as_array().unwrap().last().unwrap();
        let words = last["content"].as_str().unwrap();
        assert!(
            words.starts_with("[ToolResult bot_read_attachment"),
            "{words}"
        );
        assert!(words.contains(there), "{words}");
    };
    let own = "is an image. This tool reads text files only.";
    for level in [1, 2] {
        groups::update(runtime, bot, Change::Access(level)).await;
        for (n, (id, there)) in [(&mine, NOT_HERE), (&theirs[0], own)]
            .into_iter()
            .enumerate()
        {
            let (message, words) = (format!("om_read_{level}_{n}"), format!("@Ada read {id}"));
            app.say_in_group(under("om_1", mei(&message, &words))).await;
            answers += 1;
            read(answers, there).await;
        }
    }
    let asked = theirs.iter().map(|id| (id, NOT_HERE)).chain([(&mine, own)]);
    for (n, (id, there)) in asked.enumerate() {
        app.say(&format!("om_own_{n}"), OWNER, &format!("read {id}"))
            .await;
        answers += 1;
        read(answers, there).await;
    }
    team.end().await;
}

#[tokio::test]
async fn a_picture_that_was_only_overheard_is_never_asked_for() {
    let team = Team::open(Brain::seeing().await).await;
    let app = team.paired.lark();
    // In the main chat, where the Bot follows nobody.
    let alone = by(BOB, mei("om_0", ""));
    app.send_in_group(alone, "image", None, vec![png(4, 4)])
        .await;
    team.say(mei("om_1", "@Ada hello")).await;
    team.heard(1).await;

    // In a thread that it is in: another person, and somebody who speaks to another person.
    let picture = || vec![png(4, 4)];
    let bob = |id| under("om_1", by(BOB, mei(id, "")));
    app.send_in_group(bob("om_2"), "image", None, picture())
        .await;
    let words = under("om_1", by(BOB, mei("om_3", "see this one")));
    app.send_in_group(words, "post", None, picture()).await;
    let to_bob = under("om_1", mei("om_4", "@Bob like so"));
    app.send_in_group(to_bob, "post", None, picture()).await;
    let voice = Some(json!({"file_key": "file_1", "duration": 900}));
    app.send_in_group(bob("om_5"), "audio", voice.clone(), Vec::new())
        .await;
    team.quiet().await;
    assert_eq!(team.brain.requests().len(), 1);

    team.say(under("om_1", mei("om_6", "what do they mean?")))
        .await;
    assert_eq!(team.heard(2).await[1].words(), ANSWER);
    let request = team.brain.requests().pop().unwrap();
    assert_eq!(given(&request).1, 0);
    let prompt = request["messages"].to_string();
    for line in [
        "Bob: [Picture]",
        "Bob: [Picture]\\n  see this one",
        "Mei: [Picture]\\n  @Bob like so",
        "Bob: [Voice message]",
    ] {
        assert!(prompt.contains(line), "{line} is not in {prompt}");
    }
    assert_eq!(app.downloads().await, 0);
    let (runtime, bot) = (&team.paired.runtime, &team.paired.bot);
    assert_eq!(runtime.attachment_files(bot), Vec::<String>::new());
    let (_, messages) = runtime.said_outside(bot).await;
    assert!(messages.iter().all(|one| one.attachments.is_empty()));
    team.end().await;
}

#[tokio::test]
async fn a_mention_under_a_picture_brings_it_as_a_quoted_one() {
    let team = Team::open(Brain::seeing().await).await;
    let app = team.paired.lark();
    let top = by(BOB, mei("om_top", ""));
    let paths = app.send_in_group(top, "image", None, vec![png(4, 4)]).await;
    team.quiet().await;
    assert_eq!(app.downloads().await, 0);
    team.say(under("om_top", mei("om_1", "@Ada what is this?")))
        .await;
    team.heard(1).await;
    assert_eq!(given(&team.brain.requests()[0]).1, 1);
    // Lark names the first message with every other one of the thread. It is there already.
    team.say(under("om_top", mei("om_2", "@Ada and why?")))
        .await;
    team.heard(2).await;
    assert_eq!(app.asked_for(&paths[0]).await, 1);

    // Another message of the thread is brought by whoever quotes it, also without a mention.
    let shown = under("om_top", by(BOB, mei("om_3", "")));
    app.send_in_group(shown, "image", None, vec![png(5, 5)])
        .await;
    let quoting = |id, words| InGroup {
        quotes: Some("om_3"),
        ..under("om_top", mei(id, words))
    };
    team.say(quoting("om_4", "not like this")).await;
    team.heard(3).await;
    assert_eq!(app.downloads().await, 2);
    // What names only the first message brings nothing.
    team.say(under("om_top", mei("om_5", "go on"))).await;
    team.heard(4).await;
    assert_eq!(app.downloads().await, 2);
    let (runtime, bot) = (&team.paired.runtime, &team.paired.bot);
    let (_, messages) = runtime.said_outside(bot).await;
    let counts: Vec<_> = messages.iter().map(|one| one.attachments.len()).collect();
    assert_eq!(counts, [1, 0, 1, 0]);
    assert!(messages[0].attachments[0].quoted);
    assert!(messages[2].attachments[0].quoted);
    team.end().await;
}

#[tokio::test]
async fn only_a_mention_reads_why_something_did_not_arrive() {
    let team = Team::open(Brain::seeing().await).await;
    let app = team.paired.lark();
    let video = |words: &str| {
        let media = json!([{"tag": "media", "file_key": "file_1", "file_name": "talk.mp4"}]);
        let line = json!([{"tag": "at", "user_id": "@_user_1"}, {"tag": "text", "text": words}]);
        Some(json!({"title": "", "content": [line, media]}))
    };
    // Nothing is left to answer, so there is no conversation either.
    app.send_in_group(mei("om_1", "@Ada"), "post", video(""), Vec::new())
        .await;
    assert_eq!(team.heard(1).await[0].words(), NOT_ACCEPTED);
    team.quiet().await;
    assert_eq!(team.conversations().await, []);
    assert_eq!(app.reactions().await, []);

    let words = video(" what do you think?");
    app.send_in_group(under("om_1", mei("om_2", "@Ada")), "post", words, vec![])
        .await;
    let sent = team.heard(3).await;
    let said: BTreeSet<_> = sent[1..].iter().map(Sent::words).collect();
    assert_eq!(said, BTreeSet::from([ANSWER, NOT_ACCEPTED]));
    team.quiet().await;

    // The same person in the same thread, without a mention.
    let voice = Some(json!({"file_key": "file_2", "duration": 900}));
    app.send_in_group(under("om_1", mei("om_3", "")), "audio", voice, vec![])
        .await;
    let lost = under("om_1", mei("om_4", ""));
    let path = "/open-apis/im/v1/messages/om_4/resources/img_0";
    app.deny_next(path, "im:resource").await;
    app.send_in_group(lost, "image", None, vec![png(4, 4)])
        .await;
    team.quiet().await;
    assert_eq!(app.asked_for(path).await, 1);
    assert_eq!(app.sent().await.len(), 4);
    assert_eq!(team.brain.requests().len(), 1);

    // Lark lacks the permission, which only the owner can change.
    let path = "/open-apis/im/v1/messages/om_5/resources/img_0";
    app.deny_next(path, "im:resource").await;
    let said = under("om_1", mei("om_5", "@Ada look"));
    app.send_in_group(said, "post", None, vec![png(4, 4)]).await;
    let sent = team.heard(5).await;
    let said: BTreeSet<_> = sent[3..].iter().map(Sent::words).collect();
    assert_eq!(said, BTreeSet::from([ANSWER, NOT_PERMITTED]));
    team.quiet().await;
    let (runtime, bot) = (&team.paired.runtime, &team.paired.bot);
    let (_, messages) = runtime.said_outside(bot).await;
    assert_eq!(messages.len(), 2);
    let reasons = messages
        .iter()
        .map(|one| one.skipped_attachments[0].reason());
    let expected = [
        SkippedBotAttachmentReason::NotAccepted,
        SkippedBotAttachmentReason::NotPermitted,
    ];
    assert_eq!(reasons.collect::<Vec<_>>(), expected);

    // A mention with nothing but a picture that never arrives.
    let path = "/open-apis/im/v1/messages/om_6/resources/img_0";
    for _ in 0..3 {
        app.fail_next(path, 500, json!({})).await;
    }
    let said = under("om_1", mei("om_6", "@Ada"));
    app.send_in_group(said, "post", None, vec![png(4, 4)]).await;
    assert_eq!(team.heard(6).await[5].words(), NOT_DOWNLOADED);
    team.quiet().await;
    assert_eq!(team.brain.requests().len(), 2);
    team.end().await;
}

#[tokio::test]
async fn a_lone_picture_that_the_group_did_not_get_through_shows_the_owner_why() {
    let team = Team::open(Brain::seeing().await).await;
    let app = team.paired.lark();
    let path = "/open-apis/im/v1/messages/om_1/resources/img_0";
    app.deny_next(path, "im:resource").await;
    app.send_in_group(mei("om_1", "@Ada"), "post", None, vec![png(4, 4)])
        .await;
    assert_eq!(team.heard(1).await[0].words(), NOT_PERMITTED);
    team.quiet().await;
    assert_eq!(team.brain.requests().len(), 0);
    let (runtime, bot) = (&team.paired.runtime, &team.paired.bot);
    let (_, messages) = runtime.said_outside(bot).await;
    assert_eq!(messages.len(), 1);
    let payload: Value = serde_json::from_str(&messages[0].payload_json).unwrap();
    assert_eq!(payload["speaker"], "Mei");
    let reason = messages[0].skipped_attachments[0].reason();
    assert_eq!(reason, SkippedBotAttachmentReason::NotPermitted);
    team.end().await;
}

/// Lark does not say how large a file is, so one that is not kept was read all the same.
#[tokio::test]
async fn files_that_no_turn_comes_of_count_toward_the_hourly_limit() {
    let team = Team::open(Brain::seeing().await).await;
    let app = team.paired.lark();
    let large = vec![0; sigo_bots::MAX_ATTACHMENT_BYTES + 1];
    let said = mei("om_1", "@Ada");
    app.send_in_group(said, "post", None, vec![large.clone(), large])
        .await;
    let too_large = "That one is over 20 MB. Send a smaller one.";
    assert_eq!(team.heard(1).await[0].words(), too_large);
    team.quiet().await;
    let db = team.paired.database();
    let counted = "SELECT SUM(files) FROM chatapp_group_files";
    let counted: u32 = db.query_row(counted, [], |row| row.get(0)).unwrap();
    assert_eq!(counted, 2);

    db.execute("UPDATE chatapp_group_files SET files = 100", [])
        .unwrap();
    let said = mei("om_2", "@Ada look");
    let paths = app.send_in_group(said, "post", None, vec![png(4, 4)]).await;
    let limit = "This group has reached its hourly limit. Try again later.";
    assert_eq!(team.heard(2).await[1].words(), limit);
    team.quiet().await;
    assert_eq!(app.asked_for(&paths[0]).await, 0);
    // Words cost no download.
    team.say(mei("om_3", "@Ada hello")).await;
    assert_eq!(team.heard(3).await[2].words(), ANSWER);
    team.end().await;
}

#[tokio::test]
async fn a_restart_at_any_point_ends_in_one_turn_with_the_picture() {
    for boundary in [
        Boundary::Stored,
        Boundary::BeforeDownload,
        Boundary::BeforeTurn,
        Boundary::BotCommitted,
    ] {
        let team = Team::open(Brain::seeing().await).await;
        let reached = team.paired.lark().stop_at(boundary).await;
        let app = team.paired.lark();
        app.send_in_group(mei("om_1", "@Ada look"), "post", None, vec![png(4, 4)])
            .await;
        tokio::time::timeout(PATIENCE, reached)
            .await
            .unwrap()
            .unwrap();
        let team = team.restart().await;
        team.paired.lark().repeat_unconfirmed().await;
        assert_eq!(team.heard(1).await[0].words(), ANSWER, "{boundary:?}");
        team.quiet().await;
        let (runtime, bot) = (&team.paired.runtime, &team.paired.bot);
        let (_, messages) = runtime.said_outside(bot).await;
        assert_eq!(messages.len(), 1, "{boundary:?}");
        assert_eq!(messages[0].attachments.len(), 1, "{boundary:?}");
        assert_eq!(runtime.attachment_files(bot).len(), 3, "{boundary:?}");
        assert_eq!(team.paired.lark().sent().await.len(), 2, "{boundary:?}");
        team.end().await;
    }
}

#[tokio::test]
async fn a_group_that_is_removed_while_its_picture_arrives_gets_no_turn() {
    let team = Team::open(Brain::seeing().await).await;
    let app = team.paired.lark();
    let path = "/open-apis/im/v1/messages/om_1/resources/img_0";
    // The second try waits this long.
    app.limit_next(path, 2).await;
    app.send_in_group(mei("om_1", "@Ada look"), "post", None, vec![png(4, 4)])
        .await;
    until("the picture was never asked for", async || {
        app.asked_for(path).await == 1
    })
    .await;
    let (runtime, bot) = (&team.paired.runtime, &team.paired.bot);
    groups::update(runtime, bot, Change::Remove(true)).await;
    team.quiet().await;
    assert_eq!(team.brain.requests(), Vec::<Value>::new());
    assert_eq!(app.sent().await.len(), 1);
    let (_, messages) = runtime.said_outside(bot).await;
    assert_eq!(messages, []);
    team.end().await;
}

/// The picture of the first group never comes, and nobody else notices.
#[tokio::test]
async fn no_chat_waits_for_the_download_of_another() {
    let team = Team::open(Brain::seeing().await).await;
    let app = team.paired.lark();
    app.join("oc_other", "Other", OWNER).await;
    team.quiet().await;
    let path = "/open-apis/im/v1/messages/om_1/resources/img_0";
    app.hang(path).await;
    app.send_in_group(mei("om_1", "@Ada look"), "post", None, vec![png(4, 4)])
        .await;
    until("the picture was never asked for", async || {
        app.asked_for(path).await == 1
    })
    .await;
    let started = tokio::time::Instant::now();
    let other = InGroup {
        chat: "oc_other",
        ..mei("om_2", "@Ada and this?")
    };
    app.send_in_group(other, "post", None, vec![png(4, 4)])
        .await;
    app.send_picture("om_3", OWNER, png(4, 4)).await;
    let sent = team.heard(2).await;
    let chats: BTreeSet<_> = sent.iter().map(|sent| &*sent.chat).collect();
    assert_eq!(chats, BTreeSet::from(["oc_other", "oc_ou_owner"]));
    // Well below the minute that the first one has.
    assert!(started.elapsed() < Duration::from_secs(30));
    assert!(team.paired.runtime.has_waiting_events());

    // Nor does the direct chat hold up a group.
    let path = "/open-apis/im/v1/messages/om_4/resources/img_v3_om_4-g";
    app.hang(path).await;
    app.send_picture("om_4", OWNER, png(4, 4)).await;
    until("the picture was never asked for", async || {
        app.asked_for(path).await == 1
    })
    .await;
    let other = InGroup {
        chat: "oc_other",
        ..mei("om_5", "@Ada and now?")
    };
    app.say_in_group(other).await;
    assert_eq!(team.heard(3).await[2].chat, "oc_other");
    assert!(started.elapsed() < Duration::from_secs(50));
    team.end().await;
}

/// Something that a person sends in the topic instead of text. `caption` mentions as `in_topic` does.
fn sent_in_topic(id: i64, person: i64, caption: &str, sent: &Value) -> Value {
    let mut update = in_topic(id, person, caption);
    let message = update["message"].as_object_mut().unwrap();
    let text = message.remove("text").unwrap();
    let entities = message.remove("entities").unwrap();
    if !caption.is_empty() {
        message.insert("caption".to_owned(), text);
        message.insert("caption_entities".to_owned(), entities);
    }
    for (field, value) in sent.as_object().unwrap() {
        message.insert(field.clone(), value.clone());
    }
    update
}

fn photo_in_topic(id: i64, person: i64, caption: &str, file: &str) -> Value {
    let photo = &photo(id, file)["message"]["photo"];
    sent_in_topic(id, person, caption, &json!({"photo": photo}))
}

#[tokio::test]
async fn in_telegram_a_group_sends_pictures_with_a_mention_and_goes_on_without_one() {
    let topic = Topic::open(Brain::seeing().await).await;
    let telegram = &topic.telegram;
    for id in ["a_640", "b_640", "c_640"] {
        telegram.keep_file(id, png(4, 4)).await;
    }
    // An album is one message, and only one of its items has the words.
    for (id, caption, file) in [(702, "", "a"), (703, "\u{1f600} @ada_bot compare", "b")] {
        let mut item = photo_in_topic(id, KIM, caption, file);
        item["message"]["media_group_id"] = json!("album");
        if !caption.is_empty() {
            // Telegram counts in UTF-16.
            item["message"]["caption_entities"][0]["offset"] = json!(3);
        }
        telegram.push(item).await;
    }
    wait_for_replies(telegram, 1).await;
    topic.quiet().await;
    let (words, pictures) = given(&topic.brain.requests()[0]);
    assert_eq!(pictures, 2);
    assert!(words.contains("Kim: \u{1f600} @ada_bot compare"), "{words}");
    assert!(words.contains(UNTRUSTED), "{words}");

    topic.say(photo_in_topic(704, KIM, "", "c")).await;
    wait_for_replies(telegram, 2).await;
    let (thread, messages) = topic.runtime.said_outside(&topic.bot).await;
    let counts: Vec<_> = messages.iter().map(|one| one.attachments.len()).collect();
    assert_eq!(counts, [2, 1]);
    for one in messages.iter().flat_map(|one| &one.attachments) {
        let read = topic.runtime.read(&topic.bot, &one.id, ORIGINAL).await;
        assert!(refused(read));
        let read = topic
            .runtime
            .read_in(&topic.bot, &thread, &one.id, ORIGINAL)
            .await;
        read.unwrap();
    }

    // Others are overheard, and what they show is not asked for.
    telegram.keep_file("d_640", png(4, 4)).await;
    topic.say(photo_in_topic(705, BOB_THERE, "", "d")).await;
    topic
        .say(photo_in_topic(706, BOB_THERE, "secret caption", "d"))
        .await;
    topic.say(in_topic(707, KIM, "what is it?")).await;
    wait_for_replies(telegram, 3).await;
    let prompt = topic.brain.last_prompt();
    assert!(prompt.contains("Bob: [Picture]\\n"), "{prompt}");
    assert!(prompt.contains("Bob: [Picture]\\n  secret caption"));
    assert!(!topic.on_disk("secret caption"));
    let asked = telegram.asked_for().await;
    assert_eq!(asked, ["a_640", "b_640", "c_640"]);

    // Whoever quotes one of them for the Bot brings it.
    let mut quoting = in_topic(708, KIM, "@ada_bot this one");
    quoting["message"]["reply_to_message"] =
        photo_in_topic(706, BOB_THERE, "secret caption", "d")["message"].take();
    topic.say(quoting).await;
    wait_for_replies(telegram, 4).await;
    let (_, messages) = topic.runtime.said_outside(&topic.bot).await;
    assert!(messages.last().unwrap().attachments[0].quoted);
    assert!(topic.brain.last_prompt().contains("Quoted message:"));
    topic.end().await;
}

#[tokio::test]
async fn in_telegram_only_a_voice_message_to_the_bot_is_answered() {
    let topic = Topic::open(Brain::seeing().await).await;
    let telegram = &topic.telegram;
    let voice = json!({"voice": {"file_id": "never", "file_size": 5}});
    topic.say(sent_in_topic(702, KIM, "@ada_bot", &voice)).await;
    wait_for_replies(telegram, 1).await;
    let sent = telegram.sent().await;
    assert_eq!(sent[0]["text"], NOT_ACCEPTED);
    assert_eq!(sent[0]["reply_parameters"]["message_id"], 702);
    assert_eq!(sent[0]["message_thread_id"], 5);
    let outside = topic.runtime.bot(&topic.bot).await.outside_conversations;
    assert_eq!(outside, []);

    topic.say(sent_in_topic(703, KIM, "", &voice)).await;
    topic.say(sent_in_topic(704, BOB_THERE, "", &voice)).await;
    assert_eq!(telegram.sent().await.len(), 1);
    assert_eq!(topic.brain.requests(), Vec::<Value>::new());

    // A reply to the Bot is for the Bot too.
    let mut reply = sent_in_topic(705, KIM, "", &voice);
    reply["message"]["reply_to_message"] = json!({"message_id": 1, "text": "Hello from Ada.",
        "chat": {"id": -100, "type": "supergroup"}, "from": {"id": 123_456_789, "is_bot": true}});
    topic.say(reply).await;
    wait_for_replies(telegram, 2).await;
    assert_eq!(telegram.sent().await[1]["text"], NOT_ACCEPTED);
    assert_eq!(telegram.asked_for().await, Vec::<String>::new());
    topic.end().await;
}

#[tokio::test]
async fn in_telegram_the_direct_chat_does_not_wait_for_a_picture_of_a_group() {
    let topic = Topic::open(Brain::seeing().await).await;
    let telegram = &topic.telegram;
    telegram.keep_file("a_640", png(4, 4)).await;
    telegram.hang_download("a_640").await;
    telegram
        .push(photo_in_topic(702, KIM, "@ada_bot look", "a"))
        .await;
    until("the picture was never asked for", async || {
        !telegram.downloaded().await.is_empty()
    })
    .await;
    let started = tokio::time::Instant::now();
    telegram.push(message(703, 9, "Hello")).await;
    wait_for_replies(telegram, 1).await;
    assert_eq!(telegram.sent().await[0]["chat_id"], 9);
    assert!(started.elapsed() < Duration::from_secs(30));
    assert!(topic.runtime.has_waiting_events());
    topic.end().await;
}
