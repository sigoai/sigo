//! Attachments of the conversations that the owner opens (ADR-0116, ADR-0124).

use sigo_protocol::bots::v1::{DeleteBotConversationRequest, ListBotConversationsRequest};

use super::*;

impl Runtime {
    /// Sends the first message of a Side conversation.
    async fn open(
        &self,
        bot: &str,
        conversation: &str,
        operation: &str,
        text: &str,
        attachments: &[&str],
    ) -> Result<SendBotMessageResponse, RpcError> {
        let request = SendBotMessageRequest {
            bot_id: bot.into(),
            conversation_id: conversation.into(),
            text: text.into(),
            operation_id: operation.into(),
            opens_conversation: true,
            attachment_ids: attachments.iter().map(ToString::to_string).collect(),
            ..Default::default()
        };
        self.bots()
            .send_bot_message(&request, RpcCallOptions::default())
            .await
    }

    /// The id and the title of each Side conversation.
    async fn sides(&self, bot: &str) -> Vec<(String, String)> {
        let request = ListBotConversationsRequest { bot_id: bot.into() };
        let options = RpcCallOptions::default();
        let list = self.bots().list_bot_conversations(&request, options).await;
        let sides = list.unwrap().conversations.into_iter();
        sides
            .filter(|one| one.scope == "side")
            .map(|one| (one.id, one.title))
            .collect()
    }
}

fn files_of(id: &str) -> [String; 3] {
    [
        id.to_owned(),
        format!("{id}.model"),
        format!("{id}.preview"),
    ]
}

#[tokio::test]
async fn an_attachment_of_a_side_conversation_is_read_and_streamed_there_only() {
    let setup = Setup::new().await;
    let runtime = setup.start();
    let bot = runtime.create_bot().await;
    let opened = runtime.open(&bot, "side_a", "op-1", "Plan the week", &[]);
    opened.await.unwrap();
    let original = png(8, 6);
    let put = runtime.put_in(&bot, "side_a", "up-1", "week.png", original.clone());
    let attachment = put.await.unwrap();
    let id = attachment.id.clone();

    let watch = StreamBotsRequest {
        protocol_version: sigo_bots::BOT_CONVERSATION_PROTOCOL_VERSION,
        ..Default::default()
    };
    let mut events = runtime
        .bots()
        .stream_bots(&watch, RpcCallOptions::default())
        .await
        .unwrap();
    let sent = runtime.say_in(&bot, "side_a", "op-2", "", &[&id]).await;
    let item = sent.unwrap().user_item.unwrap();
    assert_eq!(item.conversation_id, "side_a");
    assert_eq!(item.attachments, std::slice::from_ref(&attachment));
    let told = tokio::time::timeout(PATIENCE, async {
        loop {
            let event = events.recv().await.unwrap().unwrap();
            let event: Value = serde_json::from_str(&event.event_json).unwrap();
            if event["kind"] == "conversation_item" && event["item"]["id"] == item.id.as_str() {
                return event["item"].clone();
            }
        }
    });
    let told = told.await.unwrap();
    assert_eq!(told["conversationId"], "side_a");
    assert_eq!(told["attachments"][0]["id"], id.as_str());

    let items = runtime.conversation(&bot, "side_a").await.items;
    let read = items.iter().find(|one| one.id == item.id).unwrap();
    assert_eq!(read.attachments, [attachment]);
    let form = BotAttachmentForm::Original;
    let read = runtime.read_in(&bot, "side_a", &id, form).await.unwrap();
    assert_eq!(read.data, original);
    // Main has neither the message nor the picture.
    assert_eq!(runtime.owner_messages(&bot).await, []);
    let read = runtime.read(&bot, &id, form).await;
    assert_eq!(refusal(read), codes::ATTACHMENT_NOT_FOUND);
    setup.end(runtime).await;
}

#[tokio::test]
async fn the_message_that_opens_a_side_conversation_takes_what_waited_in_main_along() {
    let setup = Setup::new().await;
    let runtime = setup.start();
    let bot = runtime.create_bot().await;
    let of_main = runtime.put(&bot, "up-1", "main.png", png(4, 4)).await;
    let of_main = of_main.unwrap().id;
    runtime
        .say(&bot, "op-1", "Look", &[&of_main])
        .await
        .unwrap();

    // One that Main has in a message stays there, and no conversation is left of the try.
    let refused = runtime.open(&bot, "side_a", "op-2", "", &[&of_main]).await;
    assert_eq!(refusal(refused), codes::ATTACHMENT_NOT_FOUND);
    assert_eq!(runtime.sides(&bot).await, []);

    let put = runtime
        .put(&bot, "up-2", "secret-plan.png", png(8, 6))
        .await;
    let id = put.unwrap().id;
    let sent = runtime.open(&bot, "side_a", "op-2", "", &[&id]).await;
    let item = sent.unwrap().user_item.unwrap();
    assert_eq!(item.conversation_id, "side_a");
    // A title is read in other conversations, so it does not name the file.
    let sides = [("side_a".to_owned(), "New conversation".to_owned())];
    assert_eq!(runtime.sides(&bot).await, sides);
    // Sent again after a lost answer.
    let again = runtime.open(&bot, "side_b", "op-2", "", &[&id]).await;
    let again = again.unwrap().user_item.unwrap();
    assert_eq!(
        (again.id, again.conversation_id),
        (item.id, "side_a".into())
    );
    assert_eq!(runtime.sides(&bot).await, sides);

    let items = runtime.conversation(&bot, "side_a").await.items;
    let first = items.iter().find(|item| item.kind == "user_message");
    assert_eq!(first.unwrap().attachments[0].id, id);
    let form = BotAttachmentForm::Preview;
    runtime.read_in(&bot, "side_a", &id, form).await.unwrap();
    let read = runtime.read(&bot, &id, form).await;
    assert_eq!(refusal(read), codes::ATTACHMENT_NOT_FOUND);
    setup.end(runtime).await;
}

/// Only the message that opens a conversation takes something along from Main.
#[tokio::test]
async fn a_side_conversation_that_is_there_takes_nothing_from_main() {
    let setup = Setup::new().await;
    let runtime = setup.start();
    let bot = runtime.create_bot().await;
    let opened = runtime.open(&bot, "side_a", "op-1", "Plan", &[]).await;
    opened.unwrap();
    let id = runtime.put(&bot, "up-1", "a.png", png(4, 4)).await;
    let id = id.unwrap().id;
    let sent = runtime.say_in(&bot, "side_a", "op-2", "Look", &[&id]).await;
    assert_eq!(refusal(sent), codes::ATTACHMENT_NOT_FOUND);
    runtime.say(&bot, "op-3", "Look", &[&id]).await.unwrap();
    setup.end(runtime).await;
}

#[tokio::test]
async fn a_deleted_side_conversation_takes_its_files_and_leaves_those_of_main() {
    let setup = Setup::new().await;
    let runtime = setup.start();
    let bot = runtime.create_bot().await;
    let main = runtime.put(&bot, "up-1", "main.png", png(4, 4)).await;
    let main = main.unwrap().id;
    runtime.say(&bot, "op-1", "Look", &[&main]).await.unwrap();
    let side = runtime.put(&bot, "up-2", "side.png", png(5, 4)).await;
    let side = side.unwrap().id;
    let opened = runtime.open(&bot, "side_a", "op-2", "", &[&side]).await;
    opened.unwrap();
    // One that was never sent goes too.
    let put = runtime.put_in(&bot, "side_a", "up-3", "later.png", png(6, 4));
    put.await.unwrap();
    assert_eq!(runtime.attachment_files(&bot).len(), 9);

    let request = DeleteBotConversationRequest {
        bot_id: bot.clone(),
        conversation_id: "side_a".into(),
    };
    let options = RpcCallOptions::default();
    let bots = runtime.bots();
    let deleted = bots.delete_bot_conversation(&request, options).await;
    assert!(deleted.unwrap().deleted);
    // At once, and not with the next start.
    assert_eq!(runtime.attachment_files(&bot), files_of(&main));
    let db = rusqlite::Connection::open(setup.dir.join("bots.sqlite")).unwrap();
    let left: String = db
        .query_row("SELECT group_concat(id) FROM bot_attachments", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(left, main);
    setup.end(runtime).await;
}
