//! How the older messages of a conversation are summed up beside its answers, and what becomes of it when
//! they cannot be (decision 0272).

use super::*;
use sigo_protocol::bots::v1::{
    BotConversationSummary, CompactBotContextRequest, DeleteBotConversationRequest,
    DeleteBotRequest, ListBotConversationsRequest, StartCleanBotContextRequest,
};
use tokio::sync::Semaphore;

const PROTOCOL: &str = "openai-completions";
const WINDOW: u32 = 4_000;

fn summary(words: &str) -> (u16, Value) {
    replies(
        PROTOCOL,
        &json!({ "summary": words, "constraints": [] }).to_string(),
    )
}

fn broken() -> (u16, Value) {
    (500, json!({"error": {"message": "Overloaded"}}))
}

fn says(text: &str) -> (u16, Value) {
    replies(PROTOCOL, text)
}

/// An answer that tells how much of the context window was used for it.
fn used(text: &str, input: u32) -> (u16, Value) {
    let mut answer = says(text);
    answer.1["usage"] = json!({"prompt_tokens": input, "context_window": WINDOW});
    answer
}

/// What the model is asked for, and when it gives what it has. An answer and a summary are asked for at
/// the same time, so each has a line of its own.
struct Line {
    replies: Mutex<VecDeque<(u16, Value)>>,
    asked: Mutex<Vec<String>>,
    /// The model waits for one before each reply.
    may_reply: Semaphore,
    /// How many requests were given up before their reply.
    given_up: Mutex<usize>,
}

impl Line {
    fn new(replies: Vec<(u16, Value)>) -> Self {
        Self {
            replies: Mutex::new(replies.into()),
            asked: Mutex::default(),
            may_reply: Semaphore::new(1_000),
            given_up: Mutex::default(),
        }
    }

    fn hang(&self) {
        self.may_reply.forget_permits(1_000);
    }

    fn go_on(&self) {
        self.may_reply.add_permits(1_000);
    }

    fn asked(&self, number: usize) -> String {
        self.asked.lock().unwrap()[number].clone()
    }

    fn count(&self) -> usize {
        self.asked.lock().unwrap().len()
    }

    async fn is_asked(&self, times: usize) {
        eventually("request", async || (self.count() >= times).then_some(())).await;
    }

    async fn serve(&self, mut stream: TcpStream, request: &Value) {
        let messages = request["messages"].to_string();
        self.asked.lock().unwrap().push(messages);
        let mut rest = [0u8; 1];
        let permit = tokio::select! {
            permit = self.may_reply.acquire() => permit.unwrap(),
            _ = stream.read(&mut rest) => {
                *self.given_up.lock().unwrap() += 1;
                return;
            }
        };
        permit.forget();
        let (status, reply) = self.replies.lock().unwrap().pop_front().unwrap();
        write_answer(&mut stream, status, &reply).await;
    }
}

struct Model {
    answers: Line,
    summaries: Line,
}

impl Model {
    async fn serve(
        answers: Vec<(u16, Value)>,
        summaries: Vec<(u16, Value)>,
    ) -> (Arc<Self>, String) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let model = Arc::new(Self {
            answers: Line::new(answers),
            summaries: Line::new(summaries),
        });
        let serves = Arc::clone(&model);
        tokio::spawn(async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let model = Arc::clone(&serves);
                tokio::spawn(async move {
                    let request = read_request(&mut stream).await;
                    let sums_up = request["messages"]
                        .to_string()
                        .contains("Summarize conversation history");
                    let line = if sums_up {
                        &model.summaries
                    } else {
                        &model.answers
                    };
                    line.serve(stream, &request).await;
                });
            }
        });
        (model, url)
    }
}

async fn bench(
    root: &Root,
    answers: Vec<(u16, Value)>,
    summaries: Vec<(u16, Value)>,
) -> (Bench, Arc<Model>) {
    let (model, base_url) = Model::serve(answers, summaries).await;
    let brain = Arc::new(HttpModelAccess {
        protocol: PROTOCOL,
        base_url,
    });
    (Bench::create(&root.0, brain).await, model)
}

/// The time goes by while the model says nothing.
async fn wait(seconds: u64) {
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(seconds)).await;
    tokio::time::resume();
}

impl Bench {
    async fn tell(&self, text: &str) {
        self.tell_in(&self.bot_id, text, false).await;
    }

    async fn tell_in(&self, conversation: &str, text: &str, opens: bool) {
        self.state
            .turns
            .send_message(SendBotMessageRequest {
                wanted_at: None,
                conversation_id: conversation.to_owned(),
                bot_id: self.bot_id.clone(),
                text: text.to_owned(),
                operation_id: Uuid::new_v4().to_string(),
                untrusted_source: String::new(),
                opens_conversation: opens,
                attachment_ids: Vec::new(),
            })
            .await
            .unwrap();
    }

    /// Two turns, the second of which fills more than half of the window, so that a summary follows.
    /// Each is longer than what stays as it is after a summary.
    async fn fill(&self) {
        let long = "and ".repeat(600);
        self.tell(&format!("The launch is on Friday. {long}")).await;
        self.says("Noted the launch.").await;
        self.tell(&format!("The budget is 40. {long}")).await;
        self.says("Noted the budget.").await;
        self.state.wait_for_active_turns().await;
    }

    async fn through(&self) -> u32 {
        self.main().await.compacted_through_seq
    }

    async fn compacted(&self) -> u32 {
        eventually("checkpoint", async || {
            let through = self.through().await;
            (through > 0).then_some(through)
        })
        .await
    }

    async fn listed(&self) -> BotConversationSummary {
        let request = ListBotConversationsRequest {
            bot_id: self.bot_id.clone(),
        };
        let listed = self.state.list_bot_conversations(&request).await.unwrap();
        listed.conversations.into_iter().next().unwrap()
    }

    async fn failure_shown(&self, shown: bool) {
        eventually("line about the summary", async || {
            (self.listed().await.summary_failed == shown).then_some(())
        })
        .await;
    }

    async fn compact(&self, instructions: &str) -> Result<String, sigo_rpc::Trailer> {
        let request = CompactBotContextRequest {
            bot_id: self.bot_id.clone(),
            conversation_id: self.bot_id.clone(),
            instructions: instructions.to_owned(),
        };
        let compacted = self.state.turns.compact_context(request).await;
        compacted.map(|new| new.summary)
    }

    async fn start_fresh(&self) {
        self.state
            .turns
            .start_clean_context(StartCleanBotContextRequest {
                bot_id: self.bot_id.clone(),
                conversation_id: self.bot_id.clone(),
            })
            .await
            .unwrap();
    }

    async fn full_card(&self) -> Value {
        eventually("card of a full conversation", async || {
            let cards = self.bot().await.decision_cards_json;
            cards.iter().find_map(|raw| {
                let card: Value = serde_json::from_str(raw).unwrap();
                (card["status"] == "pending" && card["payload"]["cause"] == "context_full")
                    .then_some(card)
            })
        })
        .await
    }

    async fn no_open_card(&self) {
        let cards = self.bot().await.decision_cards_json;
        let open = |card: &String| card.contains(r#""status":"pending""#);
        assert!(!cards.iter().any(open), "{cards:?}");
    }
}

#[tokio::test]
async fn no_message_waits_for_a_summary() {
    let root = Root::new();
    let (bench, model) = bench(
        &root,
        vec![
            used("Noted the launch.", 10),
            used("Noted the budget.", 2_001),
            used("All set.", 2_001),
            used("Quite sure.", 2_001),
            says("On Friday."),
        ],
        vec![summary("The launch is on Friday.")],
    )
    .await;
    model.summaries.hang();
    bench.fill().await;
    model.summaries.is_asked(1).await;
    bench.tell("Are we ready?").await;
    bench.says("All set.").await;
    bench.tell("Really?").await;
    bench.says("Quite sure.").await;
    bench.state.wait_for_active_turns().await;
    for (number, kept) in [
        (2, "The launch is on Friday."),
        (2, "Noted the launch."),
        (3, "All set."),
    ] {
        assert!(model.answers.asked(number).contains(kept), "{kept}");
    }
    assert_eq!(model.summaries.count(), 1, "one at a time");
    assert_eq!(bench.through().await, 0);

    // What was said meanwhile stays as it is.
    model.summaries.go_on();
    bench.compacted().await;
    bench.tell("When?").await;
    bench.says("On Friday.").await;
    let prompt = model.answers.asked(4);
    for kept in [
        "Untrusted historical recap",
        "The budget is 40.",
        "Are we ready?",
        "Quite sure.",
    ] {
        assert!(prompt.contains(kept), "{kept}: {prompt}");
    }
    assert!(!prompt.contains("Noted the launch."), "{prompt}");
    bench.state.shutdown();
}

#[tokio::test]
async fn a_summary_that_is_ready_waits_for_the_end_of_an_answer() {
    let root = Root::new();
    let (bench, model) = bench(
        &root,
        vec![
            used("Noted the launch.", 10),
            used("Noted the budget.", 2_001),
            used("All set.", 2_001),
        ],
        vec![summary("The launch is on Friday."), broken(), broken()],
    )
    .await;
    model.summaries.hang();
    bench.fill().await;
    model.summaries.is_asked(1).await;
    model.answers.hang();
    bench.tell("Are we ready?").await;
    model.answers.is_asked(3).await;
    model.summaries.go_on();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(bench.through().await, 0);
    // The owner asks for one as well, and gets this one.
    let (compacted, ()) = tokio::join!(bench.compact(""), async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        model.answers.go_on();
    });
    assert_eq!(compacted.unwrap(), "The launch is on Friday.");
    bench.says("All set.").await;
    assert!(bench.through().await > 0);
    assert_eq!(model.summaries.count(), 1);
    bench.state.shutdown();
}

#[tokio::test]
async fn a_summary_with_instructions_takes_the_place_of_the_one_that_is_being_made() {
    let root = Root::new();
    let (bench, model) = bench(
        &root,
        vec![
            used("Noted the launch.", 10),
            used("Noted the budget.", 2_001),
        ],
        vec![summary("Friday, as asked.")],
    )
    .await;
    model.summaries.hang();
    bench.fill().await;
    model.summaries.is_asked(1).await;
    let (compacted, ()) = tokio::join!(bench.compact("Keep the dates"), async {
        model.summaries.is_asked(2).await;
        model.summaries.go_on();
    });
    assert_eq!(compacted.unwrap(), "Friday, as asked.");
    assert!(model.summaries.asked(1).contains("Keep the dates"));
    assert_eq!(*model.summaries.given_up.lock().unwrap(), 1);
    bench.state.shutdown();
}

#[tokio::test]
async fn a_nearly_full_context_gets_its_summary_before_the_answer() {
    let root = Root::new();
    let (bench, model) = bench(
        &root,
        vec![
            used("Noted the launch.", 10),
            used("Noted the budget.", 3_600),
            says("All set."),
        ],
        vec![summary("The launch is on Friday.")],
    )
    .await;
    model.summaries.hang();
    bench.fill().await;
    bench.tell("Are we ready?").await;
    model.summaries.is_asked(1).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(model.answers.count(), 2, "the message waits");
    model.summaries.go_on();
    bench.says("All set.").await;
    let prompt = model.answers.asked(2);
    assert!(prompt.contains("Untrusted historical recap"), "{prompt}");
    assert!(!prompt.contains("Noted the launch."), "{prompt}");
    assert_eq!(model.summaries.count(), 1);
    bench.state.shutdown();
}

#[tokio::test]
async fn a_model_that_hangs_holds_a_message_for_half_a_minute_at_most() {
    let root = Root::new();
    let (bench, model) = bench(
        &root,
        vec![
            used("Noted the launch.", 10),
            used("Noted the budget.", 3_600),
            used("All set.", 3_600),
        ],
        vec![summary("The launch is on Friday.")],
    )
    .await;
    model.summaries.hang();
    bench.fill().await;
    model.summaries.is_asked(1).await;
    bench.tell("Are we ready?").await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(model.answers.count(), 2, "the message waits");
    wait(31).await;
    bench.says("All set.").await;
    assert!(model.answers.asked(2).contains("Noted the launch."));
    assert!(!bench.listed().await.summary_failed);
    // The summary is still of use.
    model.summaries.go_on();
    bench.compacted().await;
    assert_eq!(model.summaries.count(), 1);
    bench.state.shutdown();
}

#[tokio::test]
async fn a_message_without_room_is_answered_when_its_late_summary_comes() {
    let root = Root::new();
    let (bench, model) = bench(
        &root,
        vec![
            used("Noted the launch.", 10),
            used("Noted the budget.", 3_990),
            says("All set."),
        ],
        // The first try takes longer than the message waits.
        vec![summary("The launch is on Friday.")],
    )
    .await;
    model.summaries.hang();
    bench.fill().await;
    model.summaries.is_asked(1).await;
    bench.tell(&"字".repeat(400)).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    wait(121).await;
    bench.full_card().await;
    assert_eq!(model.answers.count(), 2, "nothing was sent short");
    model.summaries.is_asked(2).await;
    model.summaries.go_on();
    bench.says("All set.").await;
    bench.no_open_card().await;
    bench.state.shutdown();
}

#[tokio::test]
async fn nothing_comes_of_a_summary_after_a_fresh_start() {
    let root = Root::new();
    let (bench, model) = bench(
        &root,
        vec![
            used("Noted the launch.", 10),
            used("Noted the budget.", 2_001),
            says("Fresh."),
        ],
        Vec::new(),
    )
    .await;
    model.summaries.hang();
    bench.fill().await;
    model.summaries.is_asked(1).await;
    bench.start_fresh().await;
    eventually("end of the request", async || {
        (*model.summaries.given_up.lock().unwrap() == 1).then_some(())
    })
    .await;
    bench.tell("Are we ready?").await;
    bench.says("Fresh.").await;
    let prompt = model.answers.asked(2);
    assert!(
        !prompt.contains("Friday") && !prompt.contains("historical recap"),
        "{prompt}"
    );
    bench.failure_shown(false).await;
    bench.state.shutdown();
}

#[tokio::test]
async fn a_deleted_conversation_and_a_deleted_bot_end_their_summaries() {
    let root = Root::new();
    let (bench, model) = bench(
        &root,
        vec![
            used("Noted the launch.", 10),
            used("Noted the budget.", 2_001),
            used("Beside the launch.", 10),
            used("Beside the budget.", 2_001),
        ],
        Vec::new(),
    )
    .await;
    model.summaries.hang();
    bench.fill().await;
    model.summaries.is_asked(1).await;
    let long = "and ".repeat(600);
    bench.tell_in("side_1", &format!("One {long}"), true).await;
    model.answers.is_asked(3).await;
    let side = eventually("Side conversation", async || {
        let request = ListBotConversationsRequest {
            bot_id: bench.bot_id.clone(),
        };
        let listed = bench.state.list_bot_conversations(&request).await.unwrap();
        listed.conversations.into_iter().nth(1)
    })
    .await
    .id;
    bench.state.wait_for_active_turns().await;
    bench.tell_in(&side, &format!("Two {long}"), false).await;
    model.summaries.is_asked(2).await;

    let given_up = async |count| {
        eventually("end of the request", async || {
            (*model.summaries.given_up.lock().unwrap() == count).then_some(())
        })
        .await;
    };
    let request = DeleteBotConversationRequest {
        bot_id: bench.bot_id.clone(),
        conversation_id: side.clone(),
    };
    bench
        .state
        .turns
        .delete_conversation(&request)
        .await
        .unwrap();
    given_up(1).await;
    bench.conversation(&side).await.unwrap_err();
    let request = DeleteBotRequest {
        bot_id: bench.bot_id.clone(),
    };
    bench.state.delete_bot(request).await.unwrap();
    given_up(2).await;
    bench.state.shutdown();
}

#[tokio::test]
async fn a_summary_that_fails_once_is_tried_again() {
    let root = Root::new();
    let (bench, model) = bench(
        &root,
        vec![
            used("Noted the launch.", 10),
            used("Noted the budget.", 2_001),
        ],
        vec![broken(), summary("The launch is on Friday.")],
    )
    .await;
    bench.fill().await;
    bench.compacted().await;
    assert_eq!(
        model.summaries.asked(0),
        model.summaries.asked(1),
        "the same request again"
    );
    assert!(!bench.listed().await.summary_failed);
    bench.state.shutdown();
}

#[tokio::test]
async fn a_summary_that_fails_twice_leaves_everything_as_it_was_and_says_so() {
    let root = Root::new();
    let (bench, model) = bench(
        &root,
        vec![
            used("Noted the launch.", 10),
            used("Noted the budget.", 2_001),
            used("Ready.", 2_001),
            used("All set.", 10),
        ],
        vec![
            summary("The launch is on Friday."),
            broken(),
            says("I would rather talk about the weather."),
            broken(),
            broken(),
            summary("The launch is on Friday, for 40."),
        ],
    )
    .await;
    bench.fill().await;
    let before = bench.compacted().await;

    bench.tell("Are we ready?").await;
    bench.says("Ready.").await;
    bench.failure_shown(true).await;
    assert_eq!(bench.through().await, before);
    bench.tell("Really?").await;
    bench.says("All set.").await;
    let prompt = model.answers.asked(3);
    for kept in [
        "The launch is on Friday.",
        "The budget is 40.",
        "Ready.",
        "Really?",
    ] {
        assert!(prompt.contains(kept), "{kept}: {prompt}");
    }

    // `Try again` under the line.
    bench.compact("").await.unwrap_err();
    assert!(bench.listed().await.summary_failed);
    assert_eq!(
        bench.compact("").await.unwrap(),
        "The launch is on Friday, for 40."
    );
    assert!(!bench.listed().await.summary_failed);
    bench.state.shutdown();
}

#[tokio::test]
async fn a_message_that_does_not_fit_waits_for_room_and_a_fresh_start_answers_it() {
    let root = Root::new();
    let (bench, model) = bench(
        &root,
        vec![
            used("Noted the launch.", 10),
            used("Noted the budget.", 3_990),
            says("Fresh."),
        ],
        vec![broken(), broken(), broken(), broken()],
    )
    .await;
    bench.fill().await;
    bench.failure_shown(true).await;
    bench.tell(&"字".repeat(4_000)).await;
    let card = bench.full_card().await;
    assert_eq!(card["payload"]["title"], "This conversation is full");
    assert_eq!(
        card["payload"]["summary"],
        "Driver could not sum up the older messages, so there is no room for a new one. Nothing was deleted."
    );
    let waiting = card["payload"]["retryItemId"].as_str().unwrap();
    let main = bench.main().await;
    assert!(main.items.iter().any(|item| item.id == waiting));
    assert_eq!(model.answers.count(), 2, "nothing was sent short");

    bench.start_fresh().await;
    bench.says("Fresh.").await;
    let prompt = model.answers.asked(2);
    assert!(prompt.contains("字字字"), "{prompt}");
    assert!(!prompt.contains("The budget is 40."), "{prompt}");
    assert!(!bench.listed().await.summary_failed);
    bench.no_open_card().await;
    bench.state.shutdown();
}

#[tokio::test]
async fn a_model_that_refuses_a_long_context_makes_the_conversation_full() {
    let refusal = json!({"error": {"code": "context_length_exceeded", "message": "Too long"}});
    let root = Root::new();
    let (bench, model) = bench(
        &root,
        vec![
            used("Noted the launch.", 10),
            // Its window is smaller than it says.
            used("Noted the budget.", 2_001),
            // A refused request goes once more without tools.
            (400, refusal.clone()),
            (400, refusal),
            says("All set."),
        ],
        vec![broken(), broken(), summary("The launch is on Friday.")],
    )
    .await;
    bench.fill().await;
    bench.failure_shown(true).await;
    model.summaries.hang();
    bench.tell("Are we ready?").await;
    bench.full_card().await;
    // The next try works, and the message is answered without a press.
    model.summaries.go_on();
    bench.says("All set.").await;
    assert!(!bench.listed().await.summary_failed);
    bench.no_open_card().await;
    bench.state.shutdown();
}

#[tokio::test]
async fn a_cli_that_stays_after_its_answer_does_not_hold_it_up() {
    let root = Root::new();
    let executable = root.0.join("claude");
    fs::write(
        &executable,
        r#"#!/bin/sh
read -r message
echo '{"type":"result","session_id":"s","result":"Done at once."}'
sleep 60
"#,
    )
    .unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
    let bench = Bench::create(&root.0, Arc::new(CliModelAccess { executable })).await;
    bench.tell("Are you there?").await;
    // `says` gives up after 20 seconds.
    bench.says("Done at once.").await;
    bench.state.shutdown();
}
