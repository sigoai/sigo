//! A picture that the owner sends in Lark's direct chat (SIGO-1491, ADR-0124).

use sigo_chat_apps::test_support::direct_message;
use sigo_protocol::bots::v1::{
    BotAttachmentForm, BotConversationItem, BotImage, bot_attachment::Kind,
};

use super::attachments::png;
use super::lark_direct::{MESSAGE, OWNER, Paired, Setup, words};
use super::*;

const ANSWER: &str = "Hello from Ada.";
const NOT_DOWNLOADED: &str = "I could not get that from Lark. Send it again.";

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
        let Self {
            setup,
            runtime,
            bot,
        } = self;
        runtime.stop().await;
        let runtime = setup.start();
        setup.lark.wait_connected(true).await;
        Self {
            setup,
            runtime,
            bot,
        }
    }

    fn database(&self) -> rusqlite::Connection {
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
async fn a_picture_that_is_too_large_or_broken_is_not_asked_for_again() {
    let paired = Setup::paired(None).await;
    let app = paired.lark();
    let large = vec![0; sigo_bots::MAX_ATTACHMENT_BYTES + 1];
    let large = app.send_picture("om_1", OWNER, large).await;
    assert_eq!(
        paired.said_in_lark(1).await,
        ["That one is over 20 MB. Send a smaller one."]
    );
    let broken = png(64, 64)[..90].to_vec();
    let broken = app.send_picture("om_2", OWNER, broken).await;
    assert_eq!(
        paired.said_in_lark(2).await[0],
        "I could not open that picture. Send it again."
    );
    for path in [large, broken] {
        assert_eq!(app.asked_for(&path).await, 1);
    }
    assert_eq!(paired.owner_messages().await, []);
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
