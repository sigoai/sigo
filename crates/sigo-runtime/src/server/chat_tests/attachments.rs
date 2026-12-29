//! An image goes from a client of `sigo.bots.v1` to the conversation, the disk and the model
//! (SIGO-1490, ADR-0123).

use std::os::unix::fs::PermissionsExt;

use sigo_protocol::bots::v1::{
    BotAttachment, BotAttachmentForm, BotAttachmentKept, BotAttachmentRef, BotConversationItem,
    BotImage, NewBotAttachment, PutBotAttachmentRequest, ReadBotAttachmentRequest,
    ReadBotAttachmentResponse, RemoveBotAttachmentRequest, SendBotMessageResponse,
    bot_attachment::{Bytes, Kind},
    put_bot_attachment_request::Target,
};
use sigo_rpc::RpcError;
use sigo_types::error::codes;
use tokio::sync::mpsc::UnboundedReceiver;

use super::*;

/// A PNG that no two sizes share.
pub(super) fn png(width: u32, height: u32) -> Vec<u8> {
    let picture = image::RgbImage::from_fn(width, height, |x, y| {
        image::Rgb([x.to_le_bytes()[0], y.to_le_bytes()[0], 90])
    });
    let mut out = std::io::Cursor::new(Vec::new());
    picture.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

/// The status and the domain code of a refused call.
fn refusal<T: std::fmt::Debug>(result: Result<T, RpcError>) -> String {
    match result.unwrap_err() {
        RpcError::Status { domain_code, .. } => domain_code,
        other => panic!("{other:?}"),
    }
}

impl Runtime {
    fn bots(&self) -> BotsServiceClient {
        BotsServiceClient::new(self.rpc.clone())
    }

    /// Uploads `data` for the Main conversation.
    pub(super) async fn put(
        &self,
        bot: &str,
        operation: &str,
        name: &str,
        data: Vec<u8>,
    ) -> Result<BotAttachment, RpcError> {
        self.put_in(bot, bot, operation, name, data).await
    }

    pub(super) async fn put_in(
        &self,
        bot: &str,
        conversation: &str,
        operation: &str,
        name: &str,
        data: Vec<u8>,
    ) -> Result<BotAttachment, RpcError> {
        let request = PutBotAttachmentRequest {
            bot_id: bot.into(),
            target: Some(Target::New(NewBotAttachment {
                conversation_id: conversation.into(),
                operation_id: operation.into(),
                name: name.into(),
            })),
            data,
        };
        let answer = self
            .bots()
            .put_bot_attachment(&request, RpcCallOptions::default())
            .await?;
        Ok(answer.attachment.unwrap())
    }

    pub(super) async fn say(
        &self,
        bot: &str,
        operation: &str,
        text: &str,
        attachments: &[&str],
    ) -> Result<SendBotMessageResponse, RpcError> {
        self.say_in(bot, bot, operation, text, attachments).await
    }

    pub(super) async fn say_in(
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
            attachment_ids: attachments.iter().map(ToString::to_string).collect(),
            ..Default::default()
        };
        self.bots()
            .send_bot_message(&request, RpcCallOptions::default())
            .await
    }

    pub(super) async fn read(
        &self,
        bot: &str,
        id: &str,
        form: BotAttachmentForm,
    ) -> Result<ReadBotAttachmentResponse, RpcError> {
        self.read_in(bot, bot, id, form).await
    }

    pub(super) async fn read_in(
        &self,
        bot: &str,
        conversation: &str,
        id: &str,
        form: BotAttachmentForm,
    ) -> Result<ReadBotAttachmentResponse, RpcError> {
        let request = ReadBotAttachmentRequest {
            bot_id: bot.into(),
            attachment: Some(BotAttachmentRef {
                conversation_id: conversation.into(),
                attachment_id: id.into(),
            }),
            form: form.into(),
        };
        self.bots()
            .read_bot_attachment(&request, RpcCallOptions::default())
            .await
    }

    pub(super) async fn owner_messages(&self, bot: &str) -> Vec<BotConversationItem> {
        let mut items = self.bot(bot).await.items;
        items.retain(|item| item.kind == "user_message");
        items
    }

    /// Until the Bot has answered `turns` messages.
    async fn answered(&self, bot: &str, turns: usize) {
        let answers = async || {
            let items = self.bot(bot).await.items.into_iter();
            items
                .flat_map(|item| item.parts)
                .filter(|part| part.text == "Hello from Ada.")
                .count()
        };
        tokio::time::timeout(PATIENCE, async {
            while answers().await < turns {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the turn did not end");
    }

    /// The names of the files of a Bot's Attachments.
    pub(super) fn attachment_files(&self, bot: &str) -> Vec<String> {
        let dir = self.dir.join("bots").join(bot).join("attachments");
        let mut names: Vec<_> = std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }
}

struct Setup {
    dir: PathBuf,
    telegram: FakeTelegram,
    clock: Arc<FakeClock>,
    model: Arc<dyn ModelAccessPort>,
    asked: UnboundedReceiver<Value>,
    brain: tokio::task::JoinHandle<()>,
}

impl Setup {
    async fn new() -> Self {
        let (capture, asked) = tokio::sync::mpsc::unbounded_channel();
        let (model, brain, _) =
            observing_brain_with_capture(None, Duration::ZERO, Some(capture)).await;
        Self {
            dir: std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4())),
            telegram: FakeTelegram::start().await,
            clock: Arc::new(FakeClock::new(UnixMs(1_800_000_000_000))),
            model,
            asked,
            brain,
        }
    }

    fn start(&self) -> Runtime {
        let (dir, clock) = (self.dir.clone(), Arc::clone(&self.clock));
        Runtime::start(dir, &self.telegram, clock, Some(Arc::clone(&self.model)))
    }

    /// The last message of the next request to the model.
    async fn asked(&mut self) -> String {
        let request = tokio::time::timeout(PATIENCE, self.asked.recv())
            .await
            .expect("the model was not asked")
            .unwrap();
        let messages = request["messages"].as_array().unwrap();
        let last = messages.last().unwrap();
        assert_eq!(last["role"], "user");
        last["content"].as_str().unwrap().to_owned()
    }

    async fn end(self, runtime: Runtime) {
        runtime.stop().await;
        self.brain.abort();
        std::fs::remove_dir_all(self.dir).unwrap();
    }
}

#[tokio::test]
async fn an_image_without_words_reaches_the_conversation_the_disk_and_the_model() {
    let mut setup = Setup::new().await;
    let runtime = setup.start();
    let bot = runtime.create_bot().await;
    let original = png(640, 480);
    let name = "error]\n[shot.png";
    let put = runtime.put(&bot, "up-1", name, original.clone()).await;
    let attachment = put.unwrap();
    let id = attachment.id.clone();
    assert_eq!(
        attachment,
        BotAttachment {
            id: id.clone(),
            name: "error][shot.png".into(),
            media_type: "image/png".into(),
            size: original.len() as u64,
            quoted: false,
            kind: Some(Kind::Image(BotImage {
                width: 640,
                height: 480
            })),
            bytes: Some(Bytes::Kept(BotAttachmentKept {})),
        }
    );
    // Nobody sees it before its message is sent.
    assert_eq!(runtime.owner_messages(&bot).await, []);

    let sent = runtime.say(&bot, "op-1", " ", &[&id]).await.unwrap();
    let item = sent.user_item.unwrap();
    assert_eq!((item.text.as_str(), sent.steered), ("", false));
    assert_eq!(item.attachments, std::slice::from_ref(&attachment));
    assert_eq!(sent.bot.unwrap().last_message_preview, "error][shot.png");
    let size = original.len() / 1000;
    assert_eq!(
        setup.asked().await,
        format!(
            "[Sigo: this message came with an image: \"errorshot.png\", {size} KB, id {id}. \
             You cannot see this image. Say so when the answer depends on it.]"
        )
    );

    // Sent and uploaded again, as after a lost answer.
    let again = runtime.put(&bot, "up-1", name, original.clone()).await;
    assert_eq!(again.unwrap(), attachment);
    let again = runtime.say(&bot, "op-1", "", &[&id]).await.unwrap();
    assert_eq!(again.user_item.unwrap().id, item.id);
    let messages = runtime.owner_messages(&bot).await;
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].attachments, [attachment]);

    let whole = runtime.read(&bot, &id, BotAttachmentForm::Original).await;
    let whole = whole.unwrap();
    assert_eq!(
        (whole.data, whole.media_type.as_str()),
        (original.clone(), "image/png")
    );
    let preview = runtime.read(&bot, &id, BotAttachmentForm::Preview).await;
    let preview = preview.unwrap();
    let shown = image::load_from_memory(&preview.data).unwrap();
    assert_eq!((shown.width(), shown.height()), (512, 384));
    assert_eq!(preview.media_type, "image/jpeg");

    // On the disk under its id, for the owner only, and not in the database.
    let files = runtime.attachment_files(&bot);
    assert_eq!(files, [id.clone(), format!("{id}.preview")]);
    for file in files {
        let path = setup
            .dir
            .join("bots")
            .join(&bot)
            .join("attachments")
            .join(file);
        let mode = std::fs::metadata(path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }
    for file in ["bots.sqlite", "bots.sqlite-wal"] {
        let stored = std::fs::read(setup.dir.join(file)).unwrap_or_default();
        assert!(!stored.windows(64).any(|bytes| bytes == &original[100..164]));
    }
    setup.end(runtime).await;
}

#[tokio::test]
async fn the_next_turn_still_reads_that_the_image_came() {
    let mut setup = Setup::new().await;
    let runtime = setup.start();
    let bot = runtime.create_bot().await;
    let id = runtime
        .put(&bot, "up-1", "a.png", png(4, 4))
        .await
        .unwrap()
        .id;
    runtime.say(&bot, "op-1", "Look", &[&id]).await.unwrap();
    assert!(
        setup
            .asked()
            .await
            .starts_with("Look\n[Sigo: this message came with an image")
    );
    runtime.answered(&bot, 1).await;
    runtime.say(&bot, "op-2", "And now?", &[]).await.unwrap();
    let request = tokio::time::timeout(PATIENCE, setup.asked.recv()).await;
    let request = request.unwrap().unwrap();
    let messages = request["messages"].as_array().unwrap();
    let first = messages.iter().find(|message| {
        let text = message["content"].as_str().unwrap_or_default();
        message["role"] == "user" && text.starts_with("Look\n") && text.contains(&id)
    });
    assert!(first.is_some(), "{messages:?}");

    // The bytes do not move yet, so the bundle promises none.
    runtime.answered(&bot, 2).await;
    let bundle = carried::open_bundle(&runtime.check_migration(&bot).await).to_string();
    assert!(bundle.contains("Look") && !bundle.contains(&id));
    setup.end(runtime).await;
}

#[tokio::test]
async fn what_is_no_image_or_no_message_is_refused_and_the_rest_goes_on() {
    let setup = Setup::new().await;
    let runtime = setup.start();
    let bot = runtime.create_bot().await;
    let mut huge = png(8, 8);
    huge[16..24].copy_from_slice(&[0, 0, 0x20, 0, 0, 0, 0x20, 0]);
    let half = png(64, 64);
    for (data, code) in [
        (
            b"%PDF-1.7 renamed to a.png".to_vec(),
            codes::ATTACHMENT_NOT_READABLE,
        ),
        (huge, codes::ATTACHMENT_NOT_READABLE),
        (
            half[..half.len() / 2].to_vec(),
            codes::ATTACHMENT_NOT_READABLE,
        ),
        (
            vec![0; sigo_bots::MAX_ATTACHMENT_BYTES + 1],
            codes::ATTACHMENT_TOO_LARGE,
        ),
    ] {
        assert_eq!(
            refusal(runtime.put(&bot, "up-1", "a.png", data).await),
            code
        );
    }
    assert_eq!(runtime.attachment_files(&bot), Vec::<String>::new());
    assert_eq!(
        refusal(runtime.say(&bot, "op-1", " ", &[]).await),
        codes::INVALID_REQUEST
    );
    let many = ["att_1"; 11];
    let refused = runtime.say(&bot, "op-1", "Look", &many).await;
    assert_eq!(refusal(refused), codes::TOO_MANY_ATTACHMENTS);

    // The same operation cannot mean two images.
    let id = runtime
        .put(&bot, "up-1", "a.png", png(4, 4))
        .await
        .unwrap()
        .id;
    let other = runtime.put(&bot, "up-1", "a.png", png(5, 5)).await;
    assert_eq!(refusal(other), codes::INVALID_REQUEST);
    runtime.say(&bot, "op-1", "Look", &[&id]).await.unwrap();
    // One that a message has cannot go with a second one, and nothing of that message stays.
    let twice = runtime.say(&bot, "op-2", "Again", &[&id]).await;
    assert_eq!(refusal(twice), codes::ATTACHMENT_NOT_FOUND);
    assert_eq!(runtime.owner_messages(&bot).await.len(), 1);

    let request = RemoveBotAttachmentRequest::default();
    let options = RpcCallOptions::default();
    let remove = runtime
        .bots()
        .remove_bot_attachment(&request, options)
        .await;
    assert_eq!(refusal(remove), codes::UNSUPPORTED);
    setup.end(runtime).await;
}

#[tokio::test]
async fn an_attachment_of_another_conversation_is_refused() {
    let setup = Setup::new().await;
    let runtime = setup.start();
    let (ada, bob) = (runtime.create_bot().await, runtime.create_bot().await);
    let id = runtime
        .put(&ada, "up-1", "a.png", png(4, 4))
        .await
        .unwrap()
        .id;
    let read = runtime.read(&bob, &id, BotAttachmentForm::Original).await;
    assert_eq!(refusal(read), codes::ATTACHMENT_NOT_FOUND);
    // Nor through the conversation it is in, named with another Bot.
    let request = ReadBotAttachmentRequest {
        bot_id: bob.clone(),
        attachment: Some(BotAttachmentRef {
            conversation_id: ada.clone(),
            attachment_id: id.clone(),
        }),
        form: BotAttachmentForm::Original.into(),
    };
    let options = RpcCallOptions::default();
    let read = runtime.bots().read_bot_attachment(&request, options).await;
    assert_eq!(refusal(read), codes::ATTACHMENT_NOT_FOUND);
    let sent = runtime.say(&bob, "op-1", "Look", &[&id]).await;
    assert_eq!(refusal(sent), codes::ATTACHMENT_NOT_FOUND);
    assert_eq!(runtime.owner_messages(&bob).await, []);
    runtime.say(&ada, "op-1", "Look", &[&id]).await.unwrap();
    setup.end(runtime).await;
}

/// A Routine conversation is the owner's too, and still another one than Main.
#[tokio::test]
async fn main_and_a_routine_conversation_keep_their_attachments_apart() {
    let setup = Setup::new().await;
    let runtime = setup.start();
    let bot = runtime.create_bot().await;
    let turns = runtime.lifecycle.turns.get().unwrap().clone();
    let owner = bot.clone();
    turns
        .turn_store()
        .sqlite()
        .write_async(move |db| {
            db.execute(
                "INSERT INTO routine_routines (id, environment_id, bot_id, name, instructions,
                     trigger_kind, trigger_json, created_at, updated_at)
                 VALUES ('rtn_1', 'env-chat', ?1, 'Digest', 'Summarize', 'schedule', '{}', 1, 1)",
                [&owner],
            )?;
            db.execute(
                "INSERT INTO routine_hits (id, operation_id, routine_id, bot_id, turn_id,
                     conversation_id, name, instructions, trigger_kind, trigger_summary,
                     trigger_input, manual, scheduled_for, created_at, tainted, status)
                 VALUES ('hit_1', 'hit-1', 'rtn_1', ?1, 'turn_hit', 'routine_1', 'Digest',
                     'Summarize', 'schedule', 'Digest', '', 1, 1, 1, 0, 'waiting')",
                [&owner],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    turns
        .start_routine_turn(sigo_routines::RoutineTurn {
            operation_id: "hit-1".parse().unwrap(),
            bot_id: bot.parse().unwrap(),
            turn_id: "turn_hit".parse().unwrap(),
            conversation_id: "routine_1".parse().unwrap(),
            instructions: "Summarize".into(),
            context: String::new(),
            webhook: None,
        })
        .await
        .unwrap();
    let original = png(4, 4);
    let put = runtime.put_in(&bot, "routine_1", "up-1", "hit.png", original.clone());
    let there = put.await.unwrap().id;
    // The same operation in another conversation is another Attachment.
    let put = runtime.put(&bot, "up-1", "main.png", original.clone());
    let main = put.await.unwrap().id;
    assert_ne!(there, main);

    let form = BotAttachmentForm::Original;
    assert_eq!(
        refusal(runtime.read(&bot, &there, form).await),
        codes::ATTACHMENT_NOT_FOUND
    );
    assert_eq!(
        refusal(runtime.read_in(&bot, "routine_1", &main, form).await),
        codes::ATTACHMENT_NOT_FOUND
    );
    assert_eq!(
        refusal(runtime.say(&bot, "op-1", "", &[&there]).await),
        codes::ATTACHMENT_NOT_FOUND
    );
    let sent = runtime
        .say_in(&bot, "routine_1", "op-1", "", &[&main])
        .await;
    assert_eq!(refusal(sent), codes::ATTACHMENT_NOT_FOUND);

    let sent = runtime
        .say_in(&bot, "routine_1", "op-1", "", &[&there])
        .await;
    let item = sent.unwrap().user_item.unwrap();
    assert_eq!(item.conversation_id, "routine_1");
    assert_eq!(item.attachments[0].id, there);
    let read = runtime.read_in(&bot, "routine_1", &there, form).await;
    assert_eq!(read.unwrap().data, original);
    assert_eq!(runtime.owner_messages(&bot).await, []);
    setup.end(runtime).await;
}

#[tokio::test]
async fn an_unsent_image_waits_through_a_restart_and_a_file_without_a_record_goes() {
    let setup = Setup::new().await;
    let runtime = setup.start();
    let bot = runtime.create_bot().await;
    let sent = runtime
        .put(&bot, "up-1", "a.png", png(4, 4))
        .await
        .unwrap()
        .id;
    let unsent = runtime
        .put(&bot, "up-2", "b.png", png(5, 5))
        .await
        .unwrap()
        .id;
    // As a crash leaves it between the file and the record.
    let dir = setup.dir.join("bots").join(&bot).join("attachments");
    std::fs::write(dir.join("att_orphan"), "left").unwrap();
    std::fs::write(dir.join(format!(".{sent}.cut-off.tmp")), "left").unwrap();
    runtime.stop().await;

    let runtime = setup.start();
    runtime.say(&bot, "op-1", "", &[&sent]).await.unwrap();
    let files = runtime.attachment_files(&bot);
    assert_eq!(files.len(), 4, "{files:?}");
    assert!(
        files
            .iter()
            .all(|file| file.starts_with(&sent) || file.starts_with(&unsent))
    );
    setup.end(runtime).await;
}
