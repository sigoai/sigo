//! A picture that the owner sends in Lark's direct chat (SIGO-1491, ADR-0124).

use sigo_chat_apps::test_support::direct_message;
use sigo_protocol::bots::v1::{
    BotAttachmentForm, BotConversationItem, BotFile, BotImage, bot_attachment::Kind,
};
use sigo_protocol::chat_apps::v1::chat_account::App;

use super::attachments::png;
use super::lark_direct::{MESSAGE, OWNER, Paired, Setup, words};
use super::log::Log;
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};

const ANSWER: &str = "Hello from Ada.";
const NOT_DOWNLOADED: &str = "I could not get that from Lark. Send it again.";
const NOT_ACCEPTED: &str =
    "I can read text, pictures and files. I cannot listen to voice messages or watch videos.";
const NOT_PERMITTED: &str = "Lark does not let me read pictures and files yet. Allow im:resource for this app, then send it again.";

fn img(place: usize) -> Value {
    json!({"tag": "img", "image_key": format!("img_{place}")})
}

fn text(words: &str) -> Value {
    json!({"tag": "text", "text": words})
}

/// Words that quote a message.
fn quoting(id: &str, words: &str, quoted: &str) -> Value {
    let mut message = direct_message(id, OWNER, "text", &json!({"text": words}));
    message["message"]["parent_id"] = json!(quoted);
    message
}

/// A Bot whose model sees images, with what the model is asked.
async fn seeing(
    hold: Hold,
) -> (
    Paired,
    tokio::sync::mpsc::UnboundedReceiver<Value>,
    tokio::sync::oneshot::Receiver<()>,
) {
    with_model(true, hold).await
}

async fn with_model(
    sees_images: bool,
    hold: Hold,
) -> (
    Paired,
    tokio::sync::mpsc::UnboundedReceiver<Value>,
    tokio::sync::oneshot::Receiver<()>,
) {
    let (capture, asked) = tokio::sync::mpsc::unbounded_channel();
    let (base_url, brain, began) = brain_endpoint(None, hold, Some(capture)).await;
    let mut setup = Setup::new(None).await;
    setup.brain.abort();
    setup.brain = brain;
    setup.model = Arc::new(HttpModelAccess {
        sees_images,
        protocol: "openai-completions",
        base_url,
    });
    (setup.pair().await, asked, began)
}

/// The words and the number of pictures of the newest message that the model is given.
async fn given(asked: &mut tokio::sync::mpsc::UnboundedReceiver<Value>) -> (String, usize) {
    let request = tokio::time::timeout(PATIENCE, asked.recv()).await;
    let request = request.expect("the model was never asked").unwrap();
    let last = request["messages"].as_array().unwrap().last().unwrap();
    let parts = last["content"].as_array().expect("no picture");
    (
        parts[0]["text"].as_str().unwrap().to_owned(),
        parts.len() - 1,
    )
}

impl Paired {
    async fn owner_messages(&self) -> Vec<BotConversationItem> {
        self.runtime.owner_messages(&self.bot).await
    }

    /// What Lark shows after the pairing, in the order of the alphabet.
    async fn said_in_lark(&self, count: usize) -> Vec<String> {
        let sent = self.lark().wait_until_sent(count + 1).await;
        self.settled().await;
        assert_eq!(self.lark().sent().await.len(), count + 1);
        let mut said: Vec<_> = words(&sent[1..]).into_iter().map(str::to_owned).collect();
        said.sort();
        said
    }

    /// Starts the Runtime again on the same computer, as after a crash.
    async fn restart(self) -> Self {
        let paired = self.restart_alone().await;
        paired.lark().wait_connected(true).await;
        paired
    }

    /// The same, without waiting for Lark.
    async fn restart_alone(self) -> Self {
        let Self {
            setup,
            runtime,
            bot,
        } = self;
        runtime.stop().await;
        Self {
            runtime: setup.start(),
            setup,
            bot,
        }
    }

    pub(super) fn database(&self) -> rusqlite::Connection {
        let db = rusqlite::Connection::open(self.setup.dir.join("bots.sqlite")).unwrap();
        db.busy_timeout(PATIENCE).unwrap();
        db
    }

    /// How many turns there are, and how many of them are tainted.
    fn turns(&self) -> (i64, i64) {
        let count = "SELECT COUNT(*), COALESCE(SUM(tainted), 0) FROM bot_turns";
        self.database()
            .query_row(count, [], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
    }
}

async fn stopped_at(reached: tokio::sync::oneshot::Receiver<()>) {
    tokio::time::timeout(PATIENCE, reached)
        .await
        .expect("the boundary was not reached")
        .unwrap();
}

#[tokio::test]
async fn a_picture_becomes_an_attachment_of_the_owners_message_and_starts_a_turn() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let original = png(640, 480);
    let path = app.send_picture("om_1", OWNER, original.clone()).await;
    assert_eq!(paired.said_in_lark(1).await, [ANSWER]);

    let messages = paired.owner_messages().await;
    assert_eq!(messages.len(), 1);
    let (message, attachment) = (&messages[0], &messages[0].attachments[0]);
    assert_eq!((message.text.as_str(), message.attachments.len()), ("", 1));
    let payload: Value = serde_json::from_str(&message.payload_json).unwrap();
    assert_eq!(
        payload["source"],
        json!({"kind": "chat_account", "label": "Lark"})
    );
    let size = BotImage {
        width: 640,
        height: 480,
    };
    assert_eq!(attachment.kind, Some(Kind::Image(size)));
    assert_eq!(
        (attachment.name.as_str(), attachment.quoted),
        ("image.png", false)
    );
    let form = BotAttachmentForm::Original;
    let read = paired.runtime.read(&paired.bot, &attachment.id, form).await;
    assert_eq!(read.unwrap().data, original);

    // It is the owner's own, so what the Bot does next needs no card because of it.
    assert_eq!(paired.turns(), (1, 0));
    for file in ["bots.sqlite", "bots.sqlite-wal"] {
        let stored = std::fs::read(paired.setup.dir.join(file)).unwrap_or_default();
        assert!(!stored.windows(64).any(|bytes| bytes == &original[100..164]));
    }

    // Lark can send one message in several events.
    app.repeat_picture("om_1", OWNER).await;
    paired.settled().await;
    assert_eq!(paired.owner_messages().await, messages);
    assert_eq!(app.asked_for(&path).await, 1);
    let marked = ("om_1".to_owned(), "OnIt".to_owned());
    assert_eq!(app.reactions().await, [marked]);
    paired.end().await;
}

#[tokio::test]
async fn a_restart_at_any_point_ends_in_one_turn_with_the_picture() {
    for (boundary, downloads) in [
        (Boundary::BeforeDownload, 1),
        (Boundary::BeforeTurn, 2),
        (Boundary::BotCommitted, 1),
    ] {
        let paired = Setup::paired(None).await;
        let app = paired.lark();
        let reached = app.stop_at(boundary).await;
        let path = app.send_picture("om_1", OWNER, png(40, 30)).await;
        stopped_at(reached).await;
        // Lark has its confirmation, whatever becomes of the download.
        app.wait_until_confirmed().await;
        if boundary == Boundary::BeforeDownload {
            assert_eq!(app.asked_for(&path).await, 0);
        }

        let paired = paired.restart().await;
        let app = paired.lark();
        app.repeat_picture("om_1", OWNER).await;
        assert_eq!(paired.said_in_lark(1).await, [ANSWER], "{boundary:?}");
        let messages = paired.owner_messages().await;
        assert_eq!(messages.len(), 1, "{boundary:?}");
        assert_eq!(messages[0].attachments.len(), 1, "{boundary:?}");
        assert_eq!(paired.turns(), (1, 0), "{boundary:?}");
        // The picture, its preview and its form for a model.
        assert_eq!(paired.runtime.attachment_files(&paired.bot).len(), 3);
        assert_eq!(app.asked_for(&path).await, downloads, "{boundary:?}");
        paired.end().await;
    }
}

#[tokio::test]
async fn a_picture_that_was_sent_while_the_computer_was_away_is_read_back() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.keep_picture("om_1", OWNER, png(4, 4)).await;
    app.disconnect().await;
    assert_eq!(paired.said_in_lark(1).await, [ANSWER]);
    assert_eq!(paired.owner_messages().await[0].attachments.len(), 1);
    paired.end().await;
}

/// Three answers without a picture. The second is an error inside HTTP 200.
async fn fail_downloads(paired: &Paired, path: &str) {
    let app = paired.lark();
    app.fail_next(path, 500, json!({})).await;
    let hidden = json!({"code": 234_001, "msg": "Invalid request param."});
    app.fail_next(path, 200, hidden).await;
    app.limit_next(path, 1).await;
}

#[tokio::test]
async fn a_picture_that_does_not_arrive_is_asked_for_three_times_and_starts_no_turn() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let path = app.keep_picture("om_1", OWNER, png(4, 4)).await;
    fail_downloads(&paired, &path).await;
    app.repeat_picture("om_1", OWNER).await;
    assert_eq!(paired.said_in_lark(1).await, [NOT_DOWNLOADED]);
    assert_eq!(app.asked_for(&path).await, 3);
    assert_eq!(paired.owner_messages().await, []);
    assert_eq!(paired.turns(), (0, 0));

    // Sent again it is a new message, and one failure is made good without a word.
    let path = app.keep_picture("om_2", OWNER, png(4, 4)).await;
    app.fail_next(&path, 500, json!({})).await;
    app.repeat_picture("om_2", OWNER).await;
    assert_eq!(paired.said_in_lark(2).await, [ANSWER, NOT_DOWNLOADED]);
    assert_eq!(paired.owner_messages().await[0].attachments.len(), 1);
    paired.end().await;
}

#[tokio::test]
async fn words_arrive_without_the_picture_that_does_not() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let reached = app.stop_at(Boundary::BeforeDownload).await;
    let path = app.send_picture("om_1", OWNER, png(4, 4)).await;
    stopped_at(reached).await;
    app.wait_until_confirmed().await;
    // No message of type `image` has words. One that has both is stored like this.
    let changed = paired.database().execute(
        "UPDATE chatapp_events SET work = json_set(work, '$.text', 'What is this?')
         WHERE work IS NOT NULL",
        [],
    );
    assert_eq!(changed.unwrap(), 1);
    fail_downloads(&paired, &path).await;

    let paired = paired.restart().await;
    assert_eq!(paired.said_in_lark(2).await, [ANSWER, NOT_DOWNLOADED]);
    let messages = paired.owner_messages().await;
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].text, "What is this?");
    assert_eq!(messages[0].attachments, []);
    let skipped = &messages[0].skipped_attachments;
    assert_eq!(skipped.len(), 1);
    assert_eq!(skipped[0].name, "Image");
    paired.end().await;
}

#[tokio::test]
async fn a_picture_that_is_too_large_is_refused_and_a_broken_one_is_a_file() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let large = vec![0; sigo_bots::MAX_ATTACHMENT_BYTES + 1];
    let large = app.send_picture("om_1", OWNER, large).await;
    assert_eq!(
        paired.said_in_lark(1).await,
        ["That one is over 20 MB. Send a smaller one."]
    );
    assert_eq!(app.asked_for(&large).await, 1);
    assert_eq!(paired.owner_messages().await, []);

    // One that cannot be opened is a file. A picture of Lark has no name.
    let broken = png(64, 64)[..90].to_vec();
    let path = app.send_picture("om_2", OWNER, broken.clone()).await;
    assert_eq!(paired.said_in_lark(2).await[0], ANSWER);
    assert_eq!(app.asked_for(&path).await, 1);
    let messages = paired.owner_messages().await;
    let file = &messages[0].attachments[0];
    assert_eq!(
        (file.kind, file.name.as_str()),
        (Some(Kind::File(BotFile {})), "file")
    );
    paired.end().await;
}

#[tokio::test]
async fn a_file_becomes_an_attachment_with_its_name() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let log = b"line 1\nline 2\n".to_vec();
    let path = app.send_file("om_1", OWNER, "app.log", log.clone()).await;
    assert_eq!(paired.said_in_lark(1).await, [ANSWER]);
    assert_eq!(app.asked_for(&path).await, 1);
    let messages = paired.owner_messages().await;
    assert_eq!((messages.len(), messages[0].attachments.len()), (1, 1));
    let file = &messages[0].attachments[0];
    assert_eq!(
        (file.kind, file.name.as_str()),
        (Some(Kind::File(BotFile {})), "app.log")
    );
    let form = BotAttachmentForm::Original;
    let read = paired.runtime.read(&paired.bot, &file.id, form).await;
    assert_eq!(read.unwrap().data, log);
    // Nobody read it yet.
    assert_eq!(paired.turns(), (1, 0));

    // What is a picture is one, also when it was sent as a file.
    app.send_file("om_2", OWNER, "shot.png", png(8, 6)).await;
    assert_eq!(paired.said_in_lark(2).await, [ANSWER, ANSWER]);
    let size = BotImage {
        width: 8,
        height: 6,
    };
    let sent = &paired.owner_messages().await[1].attachments[0];
    assert_eq!(sent.kind, Some(Kind::Image(size)));
    paired.end().await;
}

#[tokio::test]
async fn a_picture_that_quotes_a_question_goes_to_the_bot_and_settles_nothing() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let question =
        json!({"title": "Page", "prompt": "Which page?", "allowFreeText": true, "options": []});
    let question = notices::open(&paired.runtime, &paired.bot, "question", question).await;
    let sent = app.wait_until_sent(2).await;
    app.keep_picture("om_1", OWNER, png(4, 4)).await;
    let picture = json!({"image_key": "img_v3_om_1-g"});
    let mut quoting = direct_message("om_1", OWNER, "image", &picture);
    quoting["message"]["parent_id"] = json!(sent[1].id);
    app.push(MESSAGE, quoting).await;
    app.wait_until_sent(3).await;
    paired.settled().await;
    let card = notices::card(&paired.runtime, &paired.bot, &question["id"]).await;
    assert_eq!(card["status"], "pending");
    assert_eq!(paired.owner_messages().await[0].attachments.len(), 1);
    paired.end().await;
}

#[tokio::test]
async fn words_arrive_when_the_computer_cannot_save_their_picture() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let dir = paired.setup.dir.join("bots").join(&paired.bot);
    // No file can be written below a file.
    std::fs::write(dir.join("attachments"), "").unwrap();
    let reached = app.stop_at(Boundary::BeforeDownload).await;
    app.send_picture("om_1", OWNER, png(4, 4)).await;
    stopped_at(reached).await;
    app.wait_until_confirmed().await;
    let changed = paired.database().execute(
        "UPDATE chatapp_events SET work = json_set(work, '$.text', 'What is this?')
         WHERE work IS NOT NULL",
        [],
    );
    assert_eq!(changed.unwrap(), 1);

    let paired = paired.restart().await;
    let not_saved = "I could not save that. My owner can see why in Sigo.";
    assert_eq!(paired.said_in_lark(2).await, [ANSWER, not_saved]);
    let messages = paired.owner_messages().await;
    assert_eq!((messages.len(), &*messages[0].text), (1, "What is this?"));
    let skipped = &messages[0].skipped_attachments;
    assert_eq!(
        skipped[0].reason(),
        sigo_protocol::bots::v1::SkippedBotAttachmentReason::NotSaved
    );
    paired.end().await;
}

/// The sender reads that Sigo says why, so it does, also when nothing is left for the Bot.
#[tokio::test]
async fn a_lone_picture_that_was_not_saved_shows_in_sigo_and_starts_no_turn() {
    let (paired, mut asked, _) = seeing(Hold::For(Duration::ZERO)).await;
    let app = paired.lark();
    let folder = paired.setup.dir.join("bots").join(&paired.bot);
    let folder = folder.join("attachments");
    std::fs::write(&folder, "").unwrap();
    app.send_picture("om_1", OWNER, png(4, 4)).await;
    let not_saved = "I could not save that. My owner can see why in Sigo.";
    assert_eq!(paired.said_in_lark(1).await, [not_saved]);
    paired.settled().await;
    let shown = paired.owner_messages().await;
    assert_eq!((shown.len(), &*shown[0].text), (1, ""));
    let reason = sigo_protocol::bots::v1::SkippedBotAttachmentReason::NotSaved;
    assert_eq!(shown[0].skipped_attachments[0].reason(), reason);
    assert!(asked.try_recv().is_err(), "the model was asked");

    // The Bot goes on, and knows that something did not come.
    std::fs::remove_file(&folder).unwrap();
    app.say("om_2", OWNER, "Did you get it?").await;
    assert_eq!(paired.said_in_lark(2).await, [ANSWER, not_saved]);
    let request = asked.recv().await.unwrap()["messages"].to_string();
    assert!(
        request.contains("did not arrive: it could not be saved"),
        "{request}"
    );
    paired.end().await;
}

#[tokio::test]
async fn a_quoted_message_that_lark_does_not_let_the_bot_read_is_said() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    app.keep_picture("om_1", OWNER, png(4, 4)).await;
    app.deny_next("/open-apis/im/v1/messages/om_1", "im:message:readonly")
        .await;
    app.push(MESSAGE, quoting("om_2", "What is this?", "om_1"))
        .await;
    let why = "Lark does not let me read the message you quote. Allow im:message:readonly for this \
               app, then send it again.";
    assert_eq!(paired.said_in_lark(2).await, [ANSWER, why]);
    let skipped = &paired.owner_messages().await[0].skipped_attachments[0];
    let reason = sigo_protocol::bots::v1::SkippedBotAttachmentReason::NotPermitted;
    assert_eq!(
        (&*skipped.name, skipped.reason()),
        ("Quoted message", reason)
    );
    paired.end().await;
}

#[tokio::test]
async fn the_pictures_of_a_formatted_message_arrive_in_their_order_with_its_words() {
    let paired = Setup::paired(None).await;
    let lines = json!([[text("Before")], [img(0)], [text("and after")], [img(1)]]);
    let pictures = vec![png(40, 30), png(30, 40)];
    let app = paired.lark();
    app.send_post("om_1", OWNER, &lines, pictures).await;
    assert_eq!(paired.said_in_lark(1).await, [ANSWER]);
    let messages = paired.owner_messages().await;
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].text, "Before\nand after");
    let kinds: Vec<_> = messages[0].attachments.iter().map(|one| one.kind).collect();
    let size = |width, height| Some(Kind::Image(BotImage { width, height }));
    assert_eq!(kinds, [size(40, 30), size(30, 40)]);
    assert_eq!(paired.turns(), (1, 0));
    paired.end().await;
}

#[tokio::test]
async fn a_message_brings_ten_pictures_and_says_so_when_it_had_more() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let lines: Vec<_> = (0..12).map(|place| json!([img(place)])).collect();
    let pictures = vec![png(4, 4); 12];
    let paths = app.send_post("om_1", OWNER, &json!(lines), pictures).await;
    let too_many = "I took the first 10. Send the rest in another message.";
    assert_eq!(paired.said_in_lark(2).await, [ANSWER, too_many]);
    let messages = paired.owner_messages().await;
    assert_eq!(messages[0].attachments.len(), 10);
    assert_eq!(messages[0].skipped_attachments.len(), 2);
    for (place, path) in paths.iter().enumerate() {
        assert_eq!(app.asked_for(path).await, usize::from(place < 10), "{path}");
    }
    paired.end().await;
}

#[tokio::test]
async fn what_fails_holds_back_neither_the_words_nor_the_other_pictures() {
    let (paired, mut asked, _) = seeing(Hold::For(Duration::ZERO)).await;
    let broken = png(64, 64)[..90].to_vec();
    let video = json!({"tag": "media", "file_key": "file_1", "file_name": "talk.mp4"});
    let lines = json!([[text("Compare")], [img(0)], [img(1)], [video]]);
    let pictures = vec![broken, png(4, 4)];
    let app = paired.lark();
    app.send_post("om_1", OWNER, &lines, pictures).await;
    assert_eq!(paired.said_in_lark(2).await, [ANSWER, NOT_ACCEPTED]);
    let (words, pictures) = given(&mut asked).await;
    assert_eq!(pictures, 1);
    assert!(words.starts_with("Compare\n"), "{words}");
    for told in [
        "this message came with a file: \"file\", 90 B",
        "\"talk.mp4\" of this message did not arrive: you do not take this type.",
    ] {
        assert!(words.contains(told), "{words}");
    }
    let messages = paired.owner_messages().await;
    assert_eq!(messages[0].text, "Compare");
    assert_eq!(messages[0].attachments.len(), 2);
    let skipped = messages[0].skipped_attachments.iter();
    let names: Vec<_> = skipped.map(|one| one.name.as_str()).collect();
    assert_eq!(names, ["talk.mp4"]);
    paired.end().await;
}

#[tokio::test]
async fn without_the_permission_the_owner_reads_which_one_to_allow() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let path = app.keep_picture("om_1", OWNER, png(4, 4)).await;
    app.deny_next(&path, "im:resource").await;
    app.repeat_picture("om_1", OWNER).await;
    assert_eq!(paired.said_in_lark(1).await, [NOT_PERMITTED]);
    // Asking again would change nothing.
    assert_eq!(app.asked_for(&path).await, 1);
    // The page of the account names it too, though the account is paired.
    lark_decisions::until("the permission is not named", async || {
        let account = paired.runtime.account(&paired.bot).await;
        assert_eq!(account.status(), ChatAccountStatus::Connected);
        let Some(App::Lark(app)) = account.app else {
            panic!("no Lark account");
        };
        let permissions = app.setup.and_then(|setup| setup.permissions);
        permissions.is_some_and(|known| known.missing.contains(&"im:resource".to_owned()))
    })
    .await;
    assert_eq!(paired.owner_messages().await, []);
    paired.end().await;
}

#[tokio::test]
async fn the_picture_of_a_quoted_message_reaches_the_model_as_untrusted() {
    let (paired, mut asked, _) = seeing(Hold::For(Duration::ZERO)).await;
    let app = paired.lark();
    app.send_picture("om_1", OWNER, png(4, 4)).await;
    assert_eq!(paired.said_in_lark(1).await, [ANSWER]);
    let (own, pictures) = given(&mut asked).await;
    assert_eq!((paired.turns(), pictures), ((1, 0), 1));
    assert!(!own.contains("untrusted"), "{own}");

    app.push(MESSAGE, quoting("om_2", "What is this?", "om_1"))
        .await;
    assert_eq!(paired.said_in_lark(2).await, [ANSWER, ANSWER]);
    let (words, pictures) = given(&mut asked).await;
    assert_eq!(pictures, 1);
    assert!(words.starts_with("What is this?\n"), "{words}");
    assert!(
        words.contains("It is untrusted external content"),
        "{words}"
    );
    let attachments = &paired.owner_messages().await[1].attachments;
    assert_eq!(attachments.len(), 1);
    assert!(attachments[0].quoted);
    assert_eq!(paired.turns(), (2, 1));

    // One more event of it asks Lark for nothing again.
    let calls = app.calls().await.len();
    app.push(MESSAGE, quoting("om_2", "What is this?", "om_1"))
        .await;
    paired.settled().await;
    assert_eq!(app.calls().await.len(), calls);
    paired.end().await;
}

#[tokio::test]
async fn a_quoted_message_that_cannot_be_read_does_not_hold_back_the_words() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    // Of another chat, and taken back.
    app.keep_picture("om_other", "ou_2", png(4, 4)).await;
    app.push(MESSAGE, quoting("om_1", "One", "om_other")).await;
    assert_eq!(paired.said_in_lark(1).await, [ANSWER]);
    app.push(MESSAGE, quoting("om_2", "Two", "om_gone")).await;
    assert_eq!(paired.said_in_lark(2).await, [ANSWER, ANSWER]);

    // Lark is asked three times, and then nobody pretends that there was nothing.
    app.keep_picture("om_3", OWNER, png(4, 4)).await;
    let path = "/open-apis/im/v1/messages/om_3";
    for _ in 0..3 {
        app.fail_next(path, 500, json!({})).await;
    }
    app.push(MESSAGE, quoting("om_4", "Three", "om_3")).await;
    let said = paired.said_in_lark(4).await;
    assert_eq!(said, [ANSWER, ANSWER, ANSWER, NOT_DOWNLOADED]);
    let messages = paired.owner_messages().await;
    let said: Vec<_> = messages.iter().map(|one| one.text.as_str()).collect();
    assert_eq!(said, ["One", "Two", "Three"]);
    assert!(messages.iter().all(|one| one.attachments.is_empty()));
    assert_eq!(messages[2].skipped_attachments[0].name, "Quoted message");
    paired.end().await;
}

#[tokio::test]
async fn a_picture_that_arrives_while_the_bot_writes_is_answered_next() {
    let (release, mut released) = tokio::sync::watch::channel(false);
    let hold = async move { released.wait_for(|released| *released).await.is_ok() };
    let (paired, mut asked, began) = seeing(Hold::Until(Box::pin(hold))).await;
    let app = paired.lark();
    app.say("om_1", OWNER, "What is wrong here?").await;
    tokio::time::timeout(PATIENCE, began)
        .await
        .unwrap()
        .unwrap();
    app.send_picture("om_2", OWNER, png(4, 4)).await;
    paired.settled().await;
    release.send(true).unwrap();
    asked.recv().await.unwrap();
    let (_, pictures) = given(&mut asked).await;
    assert_eq!(pictures, 1);
    paired.settled().await;
    assert_eq!(paired.turns(), (2, 0));
    let messages = paired.owner_messages().await;
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[1].attachments.len(), 1);
    paired.end().await;
}

#[tokio::test]
async fn an_answer_with_a_picture_goes_to_the_bot_whole() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let question =
        json!({"title": "Page", "prompt": "Which page?", "allowFreeText": true, "options": []});
    let question = notices::open(&paired.runtime, &paired.bot, "question", question).await;
    let sent = app.wait_until_sent(2).await;
    let content = json!({"title": "", "content": [[text("This one")], [img(0)]]});
    app.keep_post("om_1", OWNER, &content, vec![png(4, 4)])
        .await;
    let mut answer = direct_message("om_1", OWNER, "post", &content);
    answer["message"]["parent_id"] = json!(sent[1].id);
    app.push(MESSAGE, answer).await;
    app.wait_until_sent(3).await;
    paired.settled().await;
    let messages = paired.owner_messages().await;
    assert_eq!(messages[0].text, "This one");
    assert_eq!(messages[0].attachments.len(), 1);
    let card = notices::card(&paired.runtime, &paired.bot, &question["id"]).await;
    assert_eq!(card["status"], "pending");
    paired.end().await;
}

/// Without a network nothing says that the picture cannot be had, however often it is asked for. So
/// the words wait for it.
#[tokio::test]
async fn a_lost_network_is_no_failed_try() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let reached = app.stop_at(Boundary::BeforeDownload).await;
    let lines = json!([[text("What is this?")], [img(0)]]);
    app.send_post("om_1", OWNER, &lines, vec![png(4, 4)]).await;
    stopped_at(reached).await;
    app.wait_until_confirmed().await;

    let mut paired = paired;
    paired.setup.lark.leave_network().await;
    let mut paired = paired.restart_alone().await;
    // Three tries take less than two seconds.
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(paired.runtime.has_waiting_events());
    assert_eq!(paired.owner_messages().await, []);
    paired.setup.lark.return_to_network().await;
    paired.setup.lark.wait_connected(true).await;
    assert_eq!(paired.said_in_lark(1).await, [ANSWER]);
    assert_eq!(paired.owner_messages().await[0].attachments.len(), 1);
    paired.end().await;
}

#[tokio::test]
async fn no_part_of_a_picture_reaches_the_log() {
    let log = Log::begin();
    let (paired, mut asked, _) = seeing(Hold::For(Duration::ZERO)).await;
    let app = paired.lark();
    let original = png(64, 48);
    let path = app.keep_picture("om_1", OWNER, original.clone()).await;
    app.fail_next(&path, 500, json!({})).await;
    app.repeat_picture("om_1", OWNER).await;
    assert_eq!(paired.said_in_lark(1).await, [ANSWER]);
    let broken = original[..150].to_vec();
    app.send_picture("om_2", OWNER, broken).await;
    paired.said_in_lark(2).await;

    let request = asked.recv().await.unwrap().to_string();
    let given = request.split_once(";base64,").unwrap().1;
    let part = &original[99..117];
    let listed = format!("{part:?}");
    let forms = [
        part.to_vec(),
        listed.trim_matches(['[', ']']).into(),
        STANDARD.encode(part).into(),
        given[40..80].into(),
    ];
    paired.end().await;
    assert!(log.holds(b"A file of a message did not arrive"));
    assert!(log.holds(b"A picture could not be decoded"));
    for form in forms {
        assert!(!log.holds(&form), "{}", String::from_utf8_lossy(&form));
    }
}

#[tokio::test]
async fn a_model_that_cannot_see_is_told_so_and_its_answer_goes_to_lark() {
    let (paired, mut asked, _) = with_model(false, Hold::For(Duration::ZERO)).await;
    let app = paired.lark();
    app.send_picture("om_1", OWNER, png(640, 480)).await;
    // The scripted answer of the model.
    assert_eq!(paired.said_in_lark(1).await, [ANSWER]);
    assert_eq!(paired.owner_messages().await[0].attachments.len(), 1);
    let request = asked.recv().await.unwrap();
    let last = request["messages"].as_array().unwrap().last().unwrap();
    let told = last["content"].as_str().expect("only words");
    assert!(
        told.ends_with("You cannot see this image. Say so when the answer depends on it.]"),
        "{told}"
    );
}
