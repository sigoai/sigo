//! What becomes of pictures when their Bot moves to another computer (SIGO-1504, ADR-0124).

use sigo_protocol::bots::v1::{
    BotAttachment, BotAttachmentForm, BotAttachmentKept, BotAttachmentRemoved,
    BotAttachmentRemovedReason, BotSnapshotsServiceClient, bot_attachment::Bytes,
};
use sigo_types::error::codes;

use super::attachments::{png, refusal};
use super::inbox::Setup;
use super::telegram_pictures::photo;
use super::*;

fn removed(attachment: &BotAttachment, reason: BotAttachmentRemovedReason) -> BotAttachment {
    BotAttachment {
        bytes: Some(Bytes::Removed(BotAttachmentRemoved {
            reason: reason.into(),
        })),
        ..attachment.clone()
    }
}

#[tokio::test]
async fn a_moved_bot_keeps_the_records_and_says_that_the_pictures_did_not_move() {
    let setup = Setup::new().await;
    let runtime = setup.start();
    let bot = runtime.create_bot().await;
    let original = png(1024, 768);
    let put = async |operation: &str, name: &str, data: Vec<u8>| {
        let put = runtime.put(&bot, operation, name, data).await;
        put.unwrap()
    };
    let error = put("up-1", "error.png", original.clone()).await;
    let password = put("up-2", "password.png", png(64, 32)).await;
    let ids = [error.id.as_str(), password.id.as_str()];
    runtime.say(&bot, "op-1", "Look", &ids).await.unwrap();
    runtime.answered(&bot, 1).await;
    let gone = runtime.remove_in(&bot, &bot, &password.id).await;
    gone.unwrap();
    let unsent = put("up-3", "unsent.png", png(4, 4)).await;

    let request = runtime.check_migration(&bot).await;
    let bundle = carried::open_bundle(&request);
    let text = bundle.to_string();
    assert!(text.len() < original.len(), "{}", text.len());
    assert!(!text.contains(&unsent.id));
    let records = bundle["core"]["attachments"].as_array().unwrap();
    assert_eq!(records.len(), 2);
    assert_eq!(records[0]["record"]["id"], error.id.as_str());
    let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, &original);
    let digest: Vec<_> = digest.as_ref().iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(records[0]["sha256"], digest.concat());

    let (destination, dir) = setup.start_moved(&request).await;
    let messages = destination.owner_messages(&bot).await;
    assert_eq!(messages[0].text, "Look");
    assert_eq!(
        messages[0].attachments,
        [
            removed(&error, BotAttachmentRemovedReason::NotMoved),
            removed(&password, BotAttachmentRemovedReason::ByOwner),
        ]
    );
    let read = destination.read(&bot, &error.id, BotAttachmentForm::Preview);
    assert_eq!(refusal(read.await), codes::ATTACHMENT_NOT_KEPT);
    destination.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
    setup.end(runtime).await;
}

#[tokio::test]
async fn a_bot_that_comes_back_finds_the_pictures_that_are_still_there() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, brain) = brain(None).await;
    let runtime = Runtime::start_on(
        dir.clone(),
        &telegram,
        clock,
        Some(model),
        "env-destination",
    );
    let bot = runtime.create_bot().await;
    let original = png(64, 32);
    let stays = runtime.put(&bot, "up-1", "a.png", original.clone()).await;
    let gone = runtime.put(&bot, "up-2", "b.png", png(32, 64)).await;
    let (stays, gone) = (stays.unwrap(), gone.unwrap());
    let ids = [stays.id.as_str(), gone.id.as_str()];
    runtime.say(&bot, "op-1", "Look", &ids).await.unwrap();
    runtime.answered(&bot, 1).await;
    let copy = runtime.export(&bot).await;
    runtime.remove_in(&bot, &bot, &gone.id).await.unwrap();
    // Not sent, so it is of nobody once the Bot is replaced.
    let unsent = runtime.put(&bot, "up-3", "c.png", png(4, 4)).await;
    unsent.unwrap();

    BotSnapshotsServiceClient::new(runtime.rpc.clone())
        .import_migration(&copy, RpcCallOptions::default())
        .await
        .unwrap();
    let attachments = runtime.owner_messages(&bot).await.remove(0).attachments;
    assert_eq!(
        attachments[0].bytes,
        Some(Bytes::Kept(BotAttachmentKept {}))
    );
    let not_moved = removed(&gone, BotAttachmentRemovedReason::NotMoved);
    assert_eq!(attachments[1], not_moved);
    let read = runtime.read(&bot, &stays.id, BotAttachmentForm::Original);
    assert_eq!(read.await.unwrap().data, original);
    let id = &stays.id;
    assert_eq!(
        runtime.attachment_files(&bot),
        [id.clone(), format!("{id}.model"), format!("{id}.preview")]
    );
    runtime.stop().await;
    brain.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_picture_that_waits_in_a_chat_app_is_fetched_by_the_new_computer() {
    let setup = Setup::new().await;
    let runtime = setup.start();
    let (bot, _, _) = pair(&runtime, &setup.telegram).await;
    let original = png(640, 480);
    setup.telegram.keep_file("a_640", original.clone()).await;
    let reached = setup.telegram.stop_at(Boundary::BeforeDownload).await;
    setup.telegram.push(photo(702, "a")).await;
    tokio::time::timeout(PATIENCE, reached)
        .await
        .unwrap()
        .unwrap();
    setup.telegram.wait_for_ack().await;
    let request = runtime.check_migration(&bot).await;
    runtime.stop().await;

    let (destination, dir) = setup.start_moved(&request).await;
    destination.submit(&bot, TOKEN).await.unwrap();
    let message = tokio::time::timeout(PATIENCE, async {
        loop {
            if let Some(message) = destination.owner_messages(&bot).await.pop() {
                break message;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let id = &message.attachments[0].id;
    let read = destination.read(&bot, id, BotAttachmentForm::Original);
    assert_eq!(read.await.unwrap().data, original);
    destination.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
    let runtime = setup.start();
    setup.end(runtime).await;
}
