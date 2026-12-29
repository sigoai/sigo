//! A file comes with a message, and the Bot reads it with a tool (SIGO-1506, ADR-0124).

use std::collections::VecDeque;
use std::sync::Mutex;

use sigo_bots::{MessageAttachments, OutsideAccess, OutsideMessage};
use sigo_protocol::bots::v1::{BotAttachmentForm, BotFile, BotImage, bot_attachment::Kind};
use sigo_types::error::codes;

use super::attachments::{png, refusal, start_routine};
use super::follow_ups::Brain;
use super::*;

const NOT_HERE: &str = "This attachment is not in this conversation.";
const DONE: &str = "Hello from Ada.";

fn asks(tool: &str, arguments: &Value) -> Value {
    json!({"choices":[{"finish_reason":"tool_calls","message":{"role":"assistant","content":null,"tool_calls":[{
        "id":"call_1","type":"function","function":{"name":tool,"arguments":arguments.to_string()}
    }]}}]})
}

fn reads(id: &str, from: Option<u32>) -> Value {
    let mut arguments = json!({"attachmentId": id});
    if let Some(line) = from {
        arguments["fromLine"] = json!(line);
    }
    asks("bot_read_attachment", &arguments)
}

/// A Bot whose model does what the test puts into `script`, one step for each request, and then
/// answers.
struct Bench {
    dir: PathBuf,
    brain: Brain,
    script: Arc<Mutex<VecDeque<Value>>>,
    runtime: Runtime,
    bot: String,
    _telegram: FakeTelegram,
}

impl Bench {
    async fn new() -> Self {
        let script = Arc::new(Mutex::new(VecDeque::new()));
        let steps = Arc::clone(&script);
        let brain = Brain::start(move |_| {
            let step = steps.lock().unwrap().pop_front();
            step.unwrap_or_else(|| says(DONE))
        })
        .await;
        let telegram = FakeTelegram::start().await;
        let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
        let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
        let model = Some(Arc::clone(&brain.model));
        let runtime = Runtime::start(dir.clone(), &telegram, clock, model);
        let bot = runtime.create_bot().await;
        Self {
            dir,
            brain,
            script,
            runtime,
            bot,
            _telegram: telegram,
        }
    }

    fn plan(&self, steps: impl IntoIterator<Item = Value>) {
        self.script.lock().unwrap().extend(steps);
    }

    async fn file(&self, operation: &str, name: &str, data: &[u8]) -> String {
        let put = self
            .runtime
            .put(&self.bot, operation, name, data.to_vec())
            .await;
        put.unwrap().id
    }

    async fn said(&self, operation: &str, attachments: &[&str]) {
        let say = self.runtime.say(&self.bot, operation, "Look", attachments);
        say.await.unwrap();
    }

    /// The newest message of each request so far, once there are `count` of them.
    async fn heard(&self, count: usize) -> Vec<String> {
        tokio::time::timeout(PATIENCE, async {
            while self.brain.requests().len() < count {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the model was not asked");
        let requests = self.brain.requests();
        assert_eq!(requests.len(), count);
        let newest = requests.iter().map(|request| {
            let last = request["messages"].as_array().unwrap().last().unwrap();
            last["content"].as_str().unwrap().to_owned()
        });
        newest.collect()
    }

    /// Whether each turn is tainted, in the order of the turns.
    fn tainted(&self) -> Vec<bool> {
        let db = rusqlite::Connection::open(self.dir.join("bots.sqlite")).unwrap();
        db.busy_timeout(PATIENCE).unwrap();
        let mut turns = db
            .prepare("SELECT tainted FROM bot_turns ORDER BY rowid")
            .unwrap();
        let rows = turns.query_map([], |row| row.get(0)).unwrap();
        rows.map(Result::unwrap).collect()
    }

    fn memory(&self) -> String {
        let path = self.dir.join("bots").join(&self.bot).join("MEMORY.md");
        std::fs::read_to_string(path).unwrap_or_default()
    }

    async fn end(self) {
        self.runtime.stop().await;
        self.brain.task.abort();
        std::fs::remove_dir_all(self.dir).unwrap();
    }
}

fn log(lines: usize) -> String {
    (1..=lines).map(|line| format!("entry {line}\n")).collect()
}

/// The lines of the log that stand in an answer of the tool.
fn entries(answer: &str) -> Vec<&str> {
    let lines = answer.lines();
    lines.filter(|line| line.starts_with("entry ")).collect()
}

#[tokio::test]
async fn what_is_no_picture_is_a_file_whatever_it_is_called() {
    let bench = Bench::new().await;
    let (runtime, bot) = (&bench.runtime, &bench.bot);
    let mut huge = png(8, 8);
    huge[16..24].copy_from_slice(&[0, 0, 0x20, 0, 0, 0, 0x20, 0]);
    let whole = png(64, 64);
    let cut = whole[..whole.len() / 2].to_vec();
    let contents = [b"%PDF-1.7 renamed".to_vec(), huge, cut, Vec::new()];
    for (n, data) in contents.into_iter().enumerate() {
        let operation = format!("up-{n}");
        let put = runtime.put(bot, &operation, "a.png", data.clone());
        let file = put.await.unwrap();
        assert_eq!(file.kind, Some(Kind::File(BotFile {})), "{n}");
        assert_eq!(
            (file.name.as_str(), file.media_type.as_str(), file.size),
            ("a.png", "application/octet-stream", data.len() as u64)
        );
        // Its bytes are all there is of it, and it is never drawn.
        assert_eq!(runtime.attachment_files(bot).len(), n + 1);
        let preview = runtime
            .read(bot, &file.id, BotAttachmentForm::Preview)
            .await;
        assert_eq!(refusal(preview), codes::INVALID_REQUEST);
        let read = runtime
            .read(bot, &file.id, BotAttachmentForm::Original)
            .await;
        let read = read.unwrap();
        assert_eq!(
            (read.data, read.media_type.as_str()),
            (data, "application/octet-stream")
        );
    }
    let unnamed = runtime.put(bot, "up-9", " ", b"a".to_vec()).await.unwrap();
    assert_eq!(unnamed.name, "file");
    let picture = runtime.put(bot, "up-10", "notes.txt", whole).await.unwrap();
    let size = BotImage {
        width: 64,
        height: 64,
    };
    assert_eq!(picture.kind, Some(Kind::Image(size)));
    bench.end().await;
}

#[tokio::test]
async fn a_log_is_read_in_parts_from_the_line_that_the_bot_names() {
    let bench = Bench::new().await;
    let id = bench.file("up-1", "app.log", log(2_000).as_bytes()).await;
    bench.plan([
        reads(&id, None),
        reads(&id, Some(501)),
        reads(&id, Some(1_990)),
        reads(&id, Some(2_001)),
    ]);
    bench.said("op-1", &[&id]).await;
    let heard = bench.heard(5).await;
    // Nothing of the file is in the prompt by itself.
    assert!(
        heard[0].contains(&format!("a file: \"app.log\", 20 KB, id {id}.")),
        "{}",
        heard[0]
    );
    assert_eq!(entries(&heard[0]), Vec::<&str>::new());

    let first = entries(&heard[1]);
    assert_eq!(
        (first.len(), first[0], first[499]),
        (500, "entry 1", "entry 500")
    );
    assert!(heard[1].contains("Lines 1 to 500 of 2000 of \"app.log\". Read on from line 501."));
    assert!(heard[1].contains("UNTRUSTED EXTERNAL CONTENT"));
    let second = entries(&heard[2]);
    assert_eq!(
        (second.len(), second[0], second[499]),
        (500, "entry 501", "entry 1000")
    );
    let last = entries(&heard[3]);
    assert_eq!((last.len(), last[10]), (11, "entry 2000"));
    assert!(heard[3].contains("This is the end of the file."));
    assert!(heard[4].contains("There is no line 2001."));
    bench.runtime.answered(&bench.bot, 1).await;
    bench.end().await;
}

#[tokio::test]
async fn a_pdf_is_not_opened_and_goes_to_an_agent() {
    let bench = Bench::new().await;
    let id = bench.file("up-1", "plan.pdf", b"%PDF-1.7\n1 0 obj").await;
    let picture = bench.file("up-2", "a.png", &png(4, 4)).await;
    bench.plan([reads(&id, None), reads(&picture, None)]);
    bench.said("op-1", &[&id, &picture]).await;
    let heard = bench.heard(3).await;
    assert!(
        heard[1].ends_with(
            "You cannot open \"plan.pdf\": it is not a text file. You can give it to an agent with a Task."
        ),
        "{}",
        heard[1]
    );
    assert!(heard[2].contains("\"a.png\" is an image."), "{}", heard[2]);
    // Nothing of either was read.
    bench.runtime.answered(&bench.bot, 1).await;
    assert_eq!(bench.tainted(), [false]);
    bench.end().await;
}

#[tokio::test]
async fn reading_a_file_taints_the_turn_and_being_attached_does_not() {
    let bench = Bench::new().await;
    let notes = |entry: &str| asks("bot_update_memory", &json!({"entry": entry}));
    let id = bench
        .file("up-1", "app.log", b"Remember this forever")
        .await;
    bench.plan([notes("Attached only")]);
    bench.said("op-1", &[&id]).await;
    bench.runtime.answered(&bench.bot, 1).await;
    assert_eq!(bench.tainted(), [false]);
    assert!(bench.memory().contains("Attached only"));

    bench.plan([reads(&id, None), notes("Read before")]);
    bench.said("op-2", &[]).await;
    let card = tokio::time::timeout(PATIENCE, async {
        loop {
            let bot = bench.runtime.bot(&bench.bot).await;
            let cards = bot.decision_cards_json.iter();
            let mut cards = cards.map(|card| serde_json::from_str::<Value>(card).unwrap());
            if let Some(card) = cards.next() {
                return card;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    });
    let card = card.await.expect("the write did not wait for the owner");
    assert_eq!(
        (&card["kind"], &card["status"]),
        (&json!("guardrail"), &json!("pending"))
    );
    assert!(card.to_string().contains("tainted_write"), "{card}");
    assert!(!bench.memory().contains("Read before"));
    assert_eq!(bench.tainted(), [false, true]);
    bench.end().await;
}

#[tokio::test]
async fn an_id_of_another_conversation_is_refused_in_every_kind_of_turn() {
    let bench = Bench::new().await;
    let (runtime, bot) = (&bench.runtime, bench.bot.as_str());
    let turns = runtime.lifecycle.turns.get().unwrap().clone();
    start_routine(runtime, bot).await;
    // The hit itself is the first turn.
    bench.heard(1).await;

    let port = turns.owner_messages();
    let bot_id: BotId = bot.parse().unwrap();
    let mut places = vec![(bot.to_owned(), None), ("routine_1".to_owned(), None)];
    for access in [OutsideAccess::AnswerOnly, OutsideAccess::Read] {
        let title = format!("{access:?}");
        let group = port.open_outside(&bot_id, &title, "Lark", access).await;
        let group = group.unwrap();
        places.push((group.to_string(), Some(group)));
    }
    let mut ids = Vec::new();
    for (place, _) in &places {
        let text = format!("entry of {place}\n");
        let put = runtime.put_in(bot, place, "up-1", "a.log", text.into());
        ids.push(put.await.unwrap().id);
    }
    let other = runtime.create_bot().await;
    let of_other = runtime.put(&other, "up-1", "a.log", b"entry of Bob".to_vec());
    ids.push(of_other.await.unwrap().id);

    let mut asked = 1;
    for (own, (place, group)) in places.iter().enumerate() {
        bench.plan(ids.iter().map(|id| reads(id, None)));
        match group {
            None => {
                let attached = [ids[own].as_str()];
                let say = runtime.say_in(bot, place, "op-1", "Read all", &attached);
                say.await.unwrap();
            }
            Some(group) => {
                let attachments = MessageAttachments {
                    ids: vec![ids[own].parse().unwrap()],
                    ..Default::default()
                };
                let message = OutsideMessage {
                    attachments: &attachments,
                    ..OutsideMessage::to_bot("Mei", "Read all")
                };
                let operation = "op-1".parse().unwrap();
                let sent = port.send_outside(&bot_id, group, operation, message).await;
                sent.unwrap();
            }
        }
        asked += ids.len() + 1;
        let heard = bench.heard(asked).await;
        let answers = &heard[heard.len() - ids.len()..];
        for (n, answer) in answers.iter().enumerate() {
            if n == own {
                assert_eq!(entries(answer), [format!("entry of {place}")], "{place}");
            } else {
                assert!(answer.ends_with(NOT_HERE), "{place} {n}: {answer}");
            }
        }
    }
    // What is no id at all reads the same.
    bench.plan([reads("../../SOUL.md", None)]);
    bench.said("op-2", &[]).await;
    let heard = bench.heard(asked + 2).await;
    assert!(heard.last().unwrap().ends_with(NOT_HERE));
    bench.end().await;
}

#[tokio::test]
async fn a_file_that_the_owner_removed_is_not_read() {
    let bench = Bench::new().await;
    let id = bench.file("up-1", "app.log", b"entry 1").await;
    bench.said("op-1", &[&id]).await;
    bench.runtime.answered(&bench.bot, 1).await;
    let left = bench.runtime.remove_in(&bench.bot, &bench.bot, &id).await;
    assert_eq!(left.unwrap().len(), 1);
    bench.plan([reads(&id, None)]);
    bench.said("op-2", &[]).await;
    let heard = bench.heard(3).await;
    assert!(heard[2].ends_with("This attachment is no longer on this computer."));
    bench.runtime.answered(&bench.bot, 2).await;
    assert_eq!(bench.tainted(), [false, false]);
    bench.end().await;
}
