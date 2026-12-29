//! Pictures that the owner sends in Telegram's direct chat (SIGO-1501, ADR-0124).

use sigo_protocol::bots::v1::{
    BotAttachmentForm, BotConversationItem, BotFile, BotImage, bot_attachment::Kind,
};

use super::attachments::png;
use super::inbox::Setup;
use super::log::Log;
use super::*;

const ANSWER: &str = "Hello from Ada.";
const NOT_ACCEPTED: &str =
    "I can read text, pictures and files. I cannot listen to voice messages or watch videos.";
const TOO_LARGE: &str = "That one is over 20 MB. Send a smaller one.";
const NOT_DOWNLOADED: &str = "I could not get that from Telegram. Send it again.";

/// A message of the owner without words, which holds `content` under `field`.
fn holding(update: i64, field: &str, content: Value) -> Value {
    let mut message = message(update, 9, "");
    let fields = message["message"].as_object_mut().unwrap();
    fields.remove("text");
    fields.insert(field.to_owned(), content);
    message
}

/// A photo as Telegram describes it: the same one in several sizes, whose ids end with their width.
pub(super) fn photo(update: i64, id: &str) -> Value {
    let size = |width: i64| {
        json!({"file_id": format!("{id}_{width}"), "file_unique_id": "u", "file_size": 900,
            "width": width, "height": width * 3 / 4})
    };
    holding(update, "photo", json!([size(90), size(640), size(320)]))
}

fn document(update: i64, id: &str, name: &str, size: usize) -> Value {
    let content = json!({"file_id": id, "file_unique_id": "u", "file_name": name,
        "mime_type": "application/octet-stream", "file_size": size});
    holding(update, "document", content)
}

fn with(mut update: Value, field: &str, content: Value) -> Value {
    update["message"][field] = content;
    update
}

fn item(update: i64, id: &str) -> Value {
    with(photo(update, id), "media_group_id", json!("album"))
}

struct Paired {
    setup: Setup,
    runtime: Runtime,
    bot: String,
}

impl Paired {
    async fn new() -> Self {
        let setup = Setup::new().await;
        let runtime = setup.start();
        let (bot, _, _) = pair(&runtime, &setup.telegram).await;
        Self {
            setup,
            runtime,
            bot,
        }
    }

    fn telegram(&self) -> &FakeTelegram {
        &self.setup.telegram
    }

    async fn messages(&self) -> Vec<BotConversationItem> {
        self.runtime.owner_messages(&self.bot).await
    }

    /// What Telegram shows after the pairing, in the order of the alphabet.
    async fn said(&self, count: usize) -> Vec<String> {
        wait_for_replies(self.telegram(), count).await;
        self.runtime.settled(self.telegram()).await;
        let sent = self.telegram().sent().await;
        assert_eq!(sent.len(), count, "{sent:?}");
        let text = |sent: &Value| sent["text"].as_str().unwrap().to_owned();
        let mut said: Vec<_> = sent.iter().map(text).collect();
        said.sort();
        said
    }

    async fn end(self) {
        self.setup.end(self.runtime).await;
    }
}

#[tokio::test]
async fn a_photo_becomes_an_attachment_in_its_largest_size_and_starts_a_turn() {
    let paired = Paired::new().await;
    let telegram = paired.telegram();
    let original = png(640, 480);
    telegram.keep_file("a_640", original.clone()).await;
    telegram.push(photo(701, "a")).await;
    assert_eq!(paired.said(1).await, [ANSWER]);

    let messages = paired.messages().await;
    assert_eq!(messages.len(), 1);
    assert_eq!(
        (messages[0].text.as_str(), messages[0].attachments.len()),
        ("", 1)
    );
    let payload: Value = serde_json::from_str(&messages[0].payload_json).unwrap();
    assert_eq!(
        payload["source"],
        json!({"kind": "chat_account", "label": "Telegram"})
    );
    let attachment = &messages[0].attachments[0];
    let size = BotImage {
        width: 640,
        height: 480,
    };
    assert_eq!(attachment.kind, Some(Kind::Image(size)));
    assert!(!attachment.quoted);
    let form = BotAttachmentForm::Original;
    let read = paired.runtime.read(&paired.bot, &attachment.id, form).await;
    assert_eq!(read.unwrap().data, original);
    assert_eq!(telegram.downloaded().await, ["a_640"]);
    paired.end().await;
}

#[tokio::test]
async fn the_caption_is_the_words_of_the_message() {
    let paired = Paired::new().await;
    let telegram = paired.telegram();
    telegram.keep_file("a_640", png(4, 4)).await;
    let asked = with(photo(701, "a"), "caption", json!("What is wrong here?"));
    telegram.push(asked).await;
    assert_eq!(paired.said(1).await, [ANSWER]);
    let messages = paired.messages().await;
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].text, "What is wrong here?");
    assert_eq!(messages[0].attachments.len(), 1);
    paired.end().await;
}

#[tokio::test]
async fn a_document_is_a_picture_when_its_bytes_are_one_and_a_file_otherwise() {
    let paired = Paired::new().await;
    let telegram = paired.telegram();
    telegram.keep_file("doc_1", png(8, 6)).await;
    telegram.push(document(701, "doc_1", "shot.png", 900)).await;
    assert_eq!(paired.said(1).await, [ANSWER]);
    let messages = paired.messages().await;
    let attachment = &messages[0].attachments[0];
    let size = BotImage {
        width: 8,
        height: 6,
    };
    assert_eq!(attachment.kind, Some(Kind::Image(size)));
    assert_eq!(attachment.name, "shot.png");

    telegram.keep_file("doc_2", b"%PDF-1.7".to_vec()).await;
    telegram.push(document(702, "doc_2", "plan.pdf", 8)).await;
    assert_eq!(paired.said(2).await, [ANSWER, ANSWER]);
    let messages = paired.messages().await;
    assert_eq!(messages.len(), 2);
    let file = &messages[1].attachments[0];
    assert_eq!(
        (file.kind, file.name.as_str(), file.size),
        (Some(Kind::File(BotFile {})), "plan.pdf", 8)
    );
    paired.end().await;
}

#[tokio::test]
async fn a_file_over_the_limit_is_told_from_the_message_and_never_asked_for() {
    let paired = Paired::new().await;
    let telegram = paired.telegram();
    let large = document(701, "doc_1", "scan.png", 21 * 1024 * 1024);
    telegram.push(large).await;
    assert_eq!(paired.said(1).await, [TOO_LARGE]);
    assert_eq!(telegram.asked_for().await, Vec::<String>::new());

    // A message does not have to say the size. Then Telegram does, once.
    telegram.refuse_as_too_big("doc_2").await;
    let mut silent = document(702, "doc_2", "scan.png", 0);
    let fields = silent["message"]["document"].as_object_mut().unwrap();
    fields.remove("file_size");
    telegram.push(silent).await;
    assert_eq!(paired.said(2).await, [TOO_LARGE, TOO_LARGE]);
    assert_eq!(telegram.asked_for().await, ["doc_2"]);
    assert_eq!(telegram.downloaded().await, Vec::<String>::new());
    assert_eq!(paired.messages().await, []);
    paired.end().await;
}

#[tokio::test]
async fn what_the_bot_cannot_take_is_answered_and_asked_for_never() {
    let paired = Paired::new().await;
    let telegram = paired.telegram();
    let file = json!({"file_id": "never", "file_size": 5});
    let kinds = [
        "voice",
        "audio",
        "video",
        "video_note",
        "sticker",
        "location",
    ];
    let mut count = 0;
    for (update, kind) in (701..).zip(kinds) {
        telegram.push(holding(update, kind, file.clone())).await;
        count += 1;
        assert_eq!(
            paired.said(count).await,
            vec![NOT_ACCEPTED; count],
            "{kind}"
        );
    }
    // An animation comes as a document too.
    let animation = holding(720, "animation", file.clone());
    telegram
        .push(with(animation, "document", file.clone()))
        .await;
    assert_eq!(paired.said(count + 1).await.len(), count + 1);
    // What Telegram itself notes in the chat is no message of the owner.
    telegram
        .push(holding(721, "pinned_message", json!({"message_id": 1})))
        .await;
    assert_eq!(paired.said(count + 1).await.len(), count + 1);
    assert_eq!(paired.messages().await, []);

    // Words with it start a turn, and it is not passed over in silence.
    let video = with(holding(722, "video", file), "caption", json!("Look"));
    telegram.push(video).await;
    assert_eq!(paired.said(count + 3).await[0], ANSWER);
    let messages = paired.messages().await;
    assert_eq!(messages[0].text, "Look");
    assert_eq!(messages[0].skipped_attachments[0].name, "Video");
    assert_eq!(telegram.asked_for().await, Vec::<String>::new());
    paired.end().await;
}

#[tokio::test]
async fn a_restart_at_any_point_ends_in_one_turn_with_the_picture() {
    for boundary in [
        Boundary::BeforeStored,
        Boundary::Stored,
        Boundary::BeforeDownload,
        Boundary::BeforeTurn,
        Boundary::BotCommitted,
    ] {
        let Paired {
            setup,
            runtime,
            bot,
        } = Paired::new().await;
        setup.telegram.keep_file("a_640", png(40, 30)).await;
        let asked = with(photo(701, "a"), "caption", json!("Look"));
        setup.crash_at(runtime, boundary, asked.clone()).await;
        if boundary == Boundary::BeforeDownload {
            assert_eq!(setup.telegram.downloaded().await, Vec::<String>::new());
        }
        let paired = Paired {
            runtime: setup.start(),
            setup,
            bot,
        };
        paired.telegram().push(asked).await;
        assert_eq!(paired.said(1).await, [ANSWER], "{boundary:?}");
        let messages = paired.messages().await;
        assert_eq!(messages.len(), 1, "{boundary:?}");
        assert_eq!(messages[0].attachments.len(), 1, "{boundary:?}");
        // The picture, its preview and its form for a model.
        assert_eq!(paired.runtime.attachment_files(&paired.bot).len(), 3);
        paired.end().await;
    }
}

#[tokio::test]
async fn a_photo_that_does_not_arrive_is_asked_for_three_times() {
    let paired = Paired::new().await;
    let telegram = paired.telegram();
    telegram.keep_file("a_640", png(4, 4)).await;
    // An address that Telegram forgot is no refused token.
    telegram.fail_downloads(&[404, 500, 404]).await;
    telegram.push(photo(701, "a")).await;
    assert_eq!(paired.said(1).await, [NOT_DOWNLOADED]);
    assert_eq!(telegram.downloaded().await, ["a_640"; 3]);
    // Each try asks for the address again.
    assert_eq!(telegram.asked_for().await, ["a_640"; 3]);
    assert_eq!(paired.messages().await, []);
    telegram.push(photo(702, "a")).await;
    assert_eq!(paired.said(2).await, [ANSWER, NOT_DOWNLOADED]);
    paired.end().await;
}

#[tokio::test]
async fn the_photo_of_a_quoted_message_comes_with_the_words() {
    let paired = Paired::new().await;
    let telegram = paired.telegram();
    telegram.keep_file("a_640", png(4, 4)).await;
    let quoted = photo(650, "a")["message"].take();
    let asked = with(message(701, 9, "What is this?"), "reply_to_message", quoted);
    telegram.push(asked).await;
    assert_eq!(paired.said(1).await, [ANSWER]);
    let messages = paired.messages().await;
    assert_eq!(messages[0].text, "What is this?");
    assert_eq!(messages[0].attachments.len(), 1);
    assert!(messages[0].attachments[0].quoted);
    paired.end().await;
}

#[tokio::test]
async fn an_album_is_one_message_however_its_items_arrive() {
    let paired = Paired::new().await;
    let telegram = paired.telegram();
    for (id, width) in [("a_640", 4), ("b_640", 5), ("c_640", 6)] {
        telegram.keep_file(id, png(width, 4)).await;
    }
    telegram
        .push(with(item(701, "a"), "caption", json!("Compare")))
        .await;
    telegram.wait_until_delivered(701).await;
    telegram.push(item(702, "b")).await;
    telegram.wait_until_delivered(702).await;
    telegram.push(item(703, "c")).await;
    telegram.push(message(704, 9, "And this?")).await;
    // The words can still join the turn that the album began, and then there is one answer.
    wait_for_replies(telegram, 1).await;
    paired.runtime.settled(telegram).await;
    let messages = paired.messages().await;
    let said: Vec<_> = messages.iter().map(|one| one.text.as_str()).collect();
    assert_eq!(said, ["Compare", "And this?"]);
    let kinds: Vec<_> = messages[0].attachments.iter().map(|one| one.kind).collect();
    let size = |width| Some(Kind::Image(BotImage { width, height: 4 }));
    assert_eq!(kinds, [size(4), size(5), size(6)]);
    assert_eq!(telegram.downloaded().await, ["a_640", "b_640", "c_640"]);
    paired.end().await;
}

#[tokio::test]
async fn a_restart_while_an_album_arrives_loses_none_of_it() {
    let Paired {
        setup,
        runtime,
        bot,
    } = Paired::new().await;
    for id in ["a_640", "b_640", "c_640"] {
        setup.telegram.keep_file(id, png(4, 4)).await;
    }
    setup.telegram.push(item(701, "a")).await;
    setup.telegram.wait_until_delivered(701).await;
    setup.telegram.push(item(702, "b")).await;
    runtime.stop().await;
    setup.telegram.push(item(703, "c")).await;
    let paired = Paired {
        runtime: setup.start(),
        setup,
        bot,
    };
    assert_eq!(paired.said(1).await, [ANSWER]);
    let messages = paired.messages().await;
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].attachments.len(), 3);
    paired.end().await;
}

#[tokio::test]
async fn the_address_of_a_file_is_neither_stored_nor_logged() {
    let log = Log::begin();
    let paired = Paired::new().await;
    let telegram = paired.telegram();
    telegram.keep_file("a_640", png(4, 4)).await;
    telegram.fail_downloads(&[404]).await;
    telegram.push(photo(701, "a")).await;
    assert_eq!(paired.said(1).await, [ANSWER]);
    // One that waits, as it is stored, and one that never arrives.
    telegram.fail_downloads(&[500; 3]).await;
    let reached = telegram.stop_at(Boundary::BeforeDownload).await;
    telegram.push(photo(702, "a")).await;
    tokio::time::timeout(PATIENCE, reached)
        .await
        .unwrap()
        .unwrap();
    assert!(paired.setup.on_disk("a_640"));
    let Paired {
        setup,
        runtime,
        bot,
    } = paired;
    runtime.stop().await;
    let paired = Paired {
        runtime: setup.start(),
        setup,
        bot,
    };
    assert_eq!(paired.said(2).await, [ANSWER, NOT_DOWNLOADED]);

    let secret = TOKEN.split_once(':').unwrap().1;
    for part in [secret, "files/a_640", "/file/bot"] {
        assert!(!paired.setup.on_disk(part), "{part} is stored");
        assert!(!log.holds(part.as_bytes()), "{part} is logged");
    }
    assert!(log.holds(b"A file of a message did not arrive"));
    paired.end().await;
}
