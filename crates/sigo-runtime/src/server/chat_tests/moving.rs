//! A Bot moves while people write to it (SIGO-1505): each message is answered once, on one of the
//! two computers, and a move that fails leaves the Bot at work where it is.

use sigo_protocol::bots::v1::{
    BotSnapshotsServiceClient, ExportMigrationRequest, ExportMigrationResponse,
};

use super::attachments::png;
use super::inbox::{Setup, said_by_the_owner};
use super::telegram_pictures::photo;
use super::*;

const ANSWER: &str = "Hello from Ada.";

/// A photo in the group with a mention of the Bot.
fn photo_in_group(update: i64) -> Value {
    let mut message = groups::addressed(update, "@ada_bot look");
    let fields = message["message"].as_object_mut().unwrap();
    let (text, entities) = (fields.remove("text"), fields.remove("entities"));
    fields.insert("caption".to_owned(), text.unwrap());
    fields.insert("caption_entities".to_owned(), entities.unwrap());
    let photo = photo(update, "a")["message"]["photo"].take();
    fields.insert("photo".to_owned(), photo);
    message
}

/// The chat of each message that was sent, in the order of the numbers.
async fn chats(telegram: &FakeTelegram) -> Vec<i64> {
    let sent = telegram.sent().await;
    let mut chats: Vec<_> = sent
        .iter()
        .map(|sent| sent["chat_id"].as_i64().unwrap())
        .collect();
    chats.sort_unstable();
    chats
}

/// Until the chat accounts go on after an export, because the Bot was not deleted.
pub(super) async fn move_failed() {
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(301)).await;
    tokio::time::resume();
}

async fn ask_to_move(runtime: &Runtime, bot: &str, check_only: bool) -> ExportMigrationResponse {
    BotSnapshotsServiceClient::new(runtime.rpc.clone())
        .export_migration(
            &ExportMigrationRequest {
                bot_id: bot.into(),
                target_environment_id: "env-destination".into(),
                target_runtime: "local".into(),
                check_only,
                ..Default::default()
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
}

/// The computer that the Bot leaves goes on running, as in a real move.
#[tokio::test]
async fn a_message_is_answered_once_wherever_it_was_when_the_bot_moved() {
    for boundary in [
        Boundary::Stored,
        Boundary::BeforeDownload,
        Boundary::BeforeTurn,
        Boundary::BotCommitted,
    ] {
        let setup = Setup::new().await;
        let telegram = &setup.telegram;
        telegram.keep_file("a_640", png(4, 4)).await;
        let old = setup.start();
        let (bot, _, _) = pair(&old, telegram).await;
        telegram.push(groups::added(9)).await;
        old.settled(telegram).await;
        let reached = telegram.stop_at(boundary).await;
        telegram.push(photo_in_group(702)).await;
        telegram.push(message(703, 9, "Take this along")).await;
        tokio::time::timeout(PATIENCE, reached)
            .await
            .unwrap()
            .unwrap();
        let bundle = old.export(&bot).await;

        // What is written now is for the other computer, and Telegram keeps it until then.
        telegram.push(message(704, 9, "Written later")).await;
        tokio::time::sleep(Duration::from_millis(500)).await;
        let before = said_by_the_owner(&old, &bot).await;
        assert!(!before.contains(&"Written later".to_owned()));

        let (new, destination) = setup.start_moved(&bundle).await;
        new.submit(&bot, TOKEN).await.unwrap();
        // Two messages of the owner can have one answer, when the second joins the turn.
        new.settled(telegram).await;
        wait_for_replies(telegram, 2).await;
        tokio::time::sleep(Duration::from_millis(500)).await;
        let chats = chats(telegram).await;
        let to_group = chats.iter().filter(|chat| **chat == -100).count();
        assert_eq!(to_group, 1, "{boundary:?}: {chats:?}");
        assert!((2..=3).contains(&chats.len()), "{boundary:?}: {chats:?}");
        assert_eq!(
            said_by_the_owner(&new, &bot).await,
            ["Take this along", "Written later"],
            "{boundary:?}"
        );
        let outside = new.bot(&bot).await.outside_conversations;
        assert_eq!(outside.len(), 1, "{boundary:?}");
        old.stop().await;
        setup.end(new).await;
        std::fs::remove_dir_all(destination).unwrap();
    }
}

#[tokio::test]
async fn a_bot_that_does_not_move_yet_goes_on_at_once() {
    let mut setup = Setup::new().await;
    let (model, brain, release) = held_brain().await;
    setup.model = model;
    let telegram = &setup.telegram;
    let runtime = setup.start();
    let (bot, _, _) = pair(&runtime, telegram).await;
    telegram.push(message(702, 9, "Take your time")).await;
    runtime.settled(telegram).await;
    for check_only in [true, false] {
        let asked = ask_to_move(&runtime, &bot, check_only).await;
        assert_eq!(asked.status, "active_tasks_running");
    }
    release.send(true).unwrap();
    wait_for_replies(telegram, 1).await;
    assert_eq!(telegram.sent().await[0]["text"], ANSWER);
    telegram.push(message(703, 9, "Still here?")).await;
    wait_for_replies(telegram, 2).await;
    brain.abort();
    setup.end(runtime).await;
}

#[tokio::test]
async fn a_bot_whose_move_failed_answers_again_after_a_while() {
    let setup = Setup::new().await;
    let telegram = &setup.telegram;
    let runtime = setup.start();
    let (bot, _, _) = pair(&runtime, telegram).await;
    // The second export has the only wait that counts.
    for _ in 0..2 {
        runtime.export(&bot).await;
    }
    telegram.push(message(702, 9, "Anybody?")).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(
        said_by_the_owner(&runtime, &bot).await,
        Vec::<String>::new()
    );
    move_failed().await;
    wait_for_replies(telegram, 1).await;
    assert_eq!(said_by_the_owner(&runtime, &bot).await, ["Anybody?"]);
    setup.end(runtime).await;
}
