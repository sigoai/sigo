//! What comes with a request in an Outside conversation goes to an agent with `Start` and not before
//! (ADR-0124).

use std::io::Cursor;

use rusqlite::Connection;
use sigo_bots::{MessageAttachments, OutsideAccess, OutsideMessage, StageAttachment};
use sigo_protocol::bots::v1::{
    BotAttachmentRef, RemoveBotAttachmentRequest, bot_attachment::Bytes,
    remove_bot_attachment_request::Target,
};
use sigo_types::id::{AttachmentId, ConversationId};
use test_bench::{Step, TestBench, isolated};

use super::*;

const PROTOCOL: &str = "openai-completions";

fn png(color: u8) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    image::RgbImage::from_pixel(3, 2, image::Rgb([color, 1, 2]))
        .write_to(&mut out, image::ImageFormat::Png)
        .unwrap();
    out.into_inner()
}

fn proposes(title: &str, attachments: &[&str]) -> (u16, Value) {
    let draft = json!({
        "messageSeq": 1, "title": title, "description": "See the picture",
        "checklist": ["Sign in twice"], "attachments": attachments,
    });
    asks(PROTOCOL, "bot_propose_task", &draft)
}

impl Bench {
    async fn stage(
        &self,
        conversation: &ConversationId,
        name: &str,
        bytes: Vec<u8>,
    ) -> AttachmentId {
        let operation = format!("up-{name}").parse().unwrap();
        let new = StageAttachment {
            operation: &operation,
            position: 0,
            name,
            bytes,
            quoted: false,
        };
        let port = self.state.turns.owner_messages();
        let bot = self.bot_id.parse().unwrap();
        let staged = port.stage_attachment(&bot, conversation, new).await;
        staged.unwrap().id
    }

    /// Somebody asks for work in `group`, with pictures. Returns when the owner is asked.
    async fn asked_in(&self, group: &ConversationId, text: &str, ids: Vec<AttachmentId>) -> Value {
        let port = self.state.turns.owner_messages();
        let mut finished = port.subscribe();
        let attachments = MessageAttachments {
            ids,
            skipped: Vec::new(),
        };
        let message = OutsideMessage {
            attachments: &attachments,
            ..OutsideMessage::to_bot("Mei", text)
        };
        let bot = self.bot_id.parse().unwrap();
        port.send_outside(&bot, group, "ask".parse().unwrap(), message)
            .await
            .unwrap();
        finished.recv().await.unwrap();
        self.proposal(group).await
    }

    async fn proposal(&self, group: &ConversationId) -> Value {
        let cards = self.bot().await.decision_cards_json;
        let mut cards = cards
            .iter()
            .map(|raw| serde_json::from_str::<Value>(raw).unwrap());
        let is_it = |card: &Value| {
            card["conversationId"] == group.as_str() && card["payload"]["proposal"].is_object()
        };
        cards.find(is_it).unwrap()
    }

    /// Whether the answer was taken.
    async fn answer(&self, card: &Value, answer: Value) -> bool {
        let request = AnswerDecisionCardRequest {
            bot_id: self.bot_id.clone(),
            card_id: card["id"].as_str().unwrap().to_owned(),
            expected_version: u32::try_from(card["version"].as_u64().unwrap()).unwrap(),
            answer_json: answer.to_string(),
            device_label: "Mac".to_owned(),
        };
        let answered = self.state.turns.answer_decision(request).await;
        answered.unwrap().ok
    }
}

fn choice(key: &str) -> Value {
    json!({ "kind": "option", "optionKey": key, "label": key })
}

/// What a proposal could have handed over: the names that Tasks have, and the copies for agents.
fn handed_over(core: &TestBench) -> (Vec<String>, usize) {
    let state = core.root().join("state");
    let db = Connection::open(state.join("bots.sqlite")).unwrap();
    db.busy_timeout(Duration::from_secs(10)).unwrap();
    let named = db
        .prepare(
            "SELECT name FROM bot_task_attachments JOIN bot_attachments ON id = attachment_id
             ORDER BY bot_task_attachments.position",
        )
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let copies = fs::read_dir(state.join("attempt-files")).map_or(0, Iterator::count);
    (named, copies)
}

#[test]
fn an_agent_gets_the_files_of_a_proposal_with_start_and_not_before() {
    isolated(
        an_agent_gets_the_files_of_a_proposal_with_start_and_not_before,
        async |core| {
            let repo = core.repo("app");
            let (base_url, requests) = model_endpoint(vec![
                proposes("Steal the picture", &["$id:private.png"]),
                proposes("Refuse this", &["$id:refused.png", "$id:refused.png"]),
                replies(PROTOCOL, "I asked."),
                proposes(
                    "Fix login",
                    &["$id:shot.png", "$id:gone.png", "$id:log.csv"],
                ),
                replies(PROTOCOL, "I asked."),
                asks(
                    PROTOCOL,
                    "bot_dispatch_task",
                    &json!({"taskId":"$task","repository":"$repository"}),
                ),
                replies(PROTOCOL, "I started the agent."),
            ])
            .await;
            let protocol = PROTOCOL;
            let bench = Bench::create_with_program(
                core.root(),
                Arc::new(HttpModelAccess { protocol, base_url }),
                Some(core.brain_program().with_file_name("sigo")),
            )
            .await;
            let bot: BotId = bench.bot_id.parse().unwrap();
            let port = bench.state.turns.owner_messages();
            let nothing = (Vec::new(), 0);

            // An id of the owner's conversation is of no use here, also when somebody knows it.
            let main: ConversationId = bench.bot_id.parse().unwrap();
            let private = bench.stage(&main, "private.png", png(9)).await;
            let group = port
                .open_outside(&bot, "#eng", "Telegram", OutsideAccess::AnswerOnly)
                .await
                .unwrap();
            let refused = bench.stage(&group, "refused.png", png(1)).await;
            let words = format!("Give private.png, id {private} to an agent");
            let card = bench.asked_in(&group, &words, vec![refused.clone()]).await;
            assert!(
                requests.lock().unwrap()[1]
                    .to_string()
                    .contains(&format!("no attachment {private} in this conversation"))
            );
            assert_eq!(
                card["payload"]["proposal"]["attachmentIds"],
                json!([refused])
            );
            assert_eq!(
                card["attachments"],
                json!([{
                    "id": refused, "name": "refused.png", "mediaType": "image/png",
                    "size": png(1).len(), "kind": {"type":"image","width":3,"height":2},
                    "bytes": {"state":"kept"}, "quoted": false,
                }])
            );
            assert_eq!(handed_over(&core), nothing);
            assert!(bench.answer(&card, choice("decline")).await);
            assert_eq!(bench.state.open_local_tasks().await.unwrap(), []);
            assert_eq!(handed_over(&core), nothing);

            let support = port
                .open_outside(&bot, "#support", "Telegram", OutsideAccess::Read)
                .await
                .unwrap();
            let shot = bench.stage(&support, "shot.png", png(2)).await;
            let gone = bench.stage(&support, "gone.png", png(3)).await;
            let log = bench.stage(&support, "log.csv", b"id,sum\n".to_vec()).await;
            let ids = vec![shot, gone.clone(), log];
            let seen = bench.asked_in(&support, "Fix login", ids).await;
            assert_eq!(handed_over(&core), nothing);

            // The owner removes one while the proposal waits. What they saw before is out of date.
            let mut events = bench.state.turns.subscribe();
            let (client, tasks, _session, _revocation, _dispatch) = common::start_rpc(&bench.state);
            let remove = RemoveBotAttachmentRequest {
                bot_id: bench.bot_id.clone(),
                target: Some(Target::One(BotAttachmentRef {
                    conversation_id: support.to_string(),
                    attachment_id: gone.to_string(),
                })),
            };
            let options = sigo_rpc::RpcCallOptions::default;
            let removed = client.remove_bot_attachment(&remove, options()).await;
            removed.unwrap();
            let sent = loop {
                let event = events.recv().await.unwrap();
                if event.kind == "decision_card_updated" {
                    break serde_json::from_str::<Value>(&event.event_json).unwrap();
                }
            };
            let card = bench.proposal(&support).await;
            assert_eq!(sent["card"], card);
            assert_eq!(card["attachments"][1]["bytes"]["reason"], "by_owner");
            assert!(!bench.answer(&seen, choice("start")).await);
            assert_eq!(bench.state.open_local_tasks().await.unwrap(), []);

            assert!(bench.answer(&card, choice("start")).await);
            let named = ["shot.png", "gone.png", "log.csv"]
                .map(ToOwned::to_owned)
                .to_vec();
            // Named now, and copied for an agent when there is one.
            assert_eq!(handed_over(&core), (named.clone(), 0));
            let task = bench.state.open_local_tasks().await.unwrap().remove(0);
            assert_eq!(task.title, "Fix login");
            let bytes: Vec<_> = task
                .attachments
                .iter()
                .map(|named| {
                    assert_eq!(named.conversation_id, support.as_str());
                    named.attachment.as_ref().unwrap().bytes.as_ref().unwrap()
                })
                .collect();
            assert!(matches!(
                bytes[..],
                [Bytes::Kept(_), Bytes::Removed(_), Bytes::Kept(_)]
            ));

            let agent = core.next_agent([Step::ReadFiles, Step::Stop]);
            let cards = bench.bot().await.decision_cards_json;
            let place = cards
                .iter()
                .map(|raw| serde_json::from_str::<Value>(raw).unwrap())
                .find(|card| card["payload"]["taskId"].is_string())
                .unwrap();
            let there = json!({ "kind": "text", "text": repo });
            assert!(bench.answer(&place, there).await);
            let read = agent.event("read").await["files"].clone();
            let read: Vec<_> = read
                .as_array()
                .unwrap()
                .iter()
                .map(|file| file["path"].as_str().unwrap().rsplit_once('/').unwrap().1)
                .collect();
            // The number is the place in the Task.
            assert_eq!(read, ["1-shot.png", "3-log.csv"]);
            let prompt = agent.event("started").await["prompt"].to_string();
            assert!(prompt.contains("gone.png") && !prompt.contains("refused.png"));
            assert_eq!(handed_over(&core), (named, 1));

            // The group reads that its work was asked for and started, and no name of a file.
            let lines = port.proposal_lines(&bot, &support).await.unwrap();
            assert!(lines.iter().all(|line| !line.text.contains(".png")));
            drop(tasks);
            bench.state.shutdown();
        },
    );
}
