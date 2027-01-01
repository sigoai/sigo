//! What becomes of a conversation whose older messages cannot be summed up (decision 0272).

use super::*;
use sigo_protocol::bots::v1::{
    BotConversationSummary, CompactBotContextRequest, ListBotConversationsRequest,
    StartCleanBotContextRequest,
};

const PROTOCOL: &str = "openai-completions";

fn summary(words: &str) -> (u16, Value) {
    replies(
        PROTOCOL,
        &json!({ "summary": words, "constraints": [] }).to_string(),
    )
}

fn broken() -> (u16, Value) {
    (500, json!({"error": {"message": "Overloaded"}}))
}

/// An answer that tells how much of the context window was used for it.
fn used(text: &str, input: u32, window: u32) -> (u16, Value) {
    let mut answer = replies(PROTOCOL, text);
    answer.1["usage"] = json!({"prompt_tokens": input, "context_window": window});
    answer
}

async fn bench(root: &Root, answers: Vec<(u16, Value)>) -> (Bench, Arc<Mutex<Vec<Value>>>) {
    let (base_url, requests) = model_endpoint(answers).await;
    let brain = Arc::new(HttpModelAccess {
        protocol: PROTOCOL,
        base_url,
    });
    (Bench::create(&root.0, brain).await, requests)
}

impl Bench {
    async fn tell(&self, text: &str) {
        self.state
            .turns
            .send_message(SendBotMessageRequest {
                wanted_at: None,
                conversation_id: self.bot_id.clone(),
                bot_id: self.bot_id.clone(),
                text: text.to_owned(),
                operation_id: Uuid::new_v4().to_string(),
                untrusted_source: String::new(),
                opens_conversation: false,
                attachment_ids: Vec::new(),
            })
            .await
            .unwrap();
    }

    /// Two turns, the second of which fills more than half of the window, so that the next message
    /// needs a summary first. Each has `tokens`, more than stay as they are after a summary.
    async fn fill(&self, tokens: usize) {
        let long = "and ".repeat(tokens);
        self.tell(&format!("The launch is on Friday. {long}")).await;
        self.says("Noted the launch.").await;
        self.tell(&format!("The budget is 40. {long}")).await;
        self.says("Noted the budget.").await;
        self.state.wait_for_active_turns().await;
    }

    async fn listed(&self) -> BotConversationSummary {
        let request = ListBotConversationsRequest {
            bot_id: self.bot_id.clone(),
        };
        let listed = self.state.list_bot_conversations(&request).await.unwrap();
        listed.conversations.into_iter().next().unwrap()
    }

    async fn compact(&self) -> Result<String, sigo_rpc::Trailer> {
        let request = CompactBotContextRequest {
            bot_id: self.bot_id.clone(),
            conversation_id: self.bot_id.clone(),
            instructions: String::new(),
        };
        let compacted = self.state.turns.compact_context(request).await;
        compacted.map(|new| new.summary)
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
}

fn asked(requests: &Mutex<Vec<Value>>, number: usize) -> String {
    requests.lock().unwrap()[number]["messages"].to_string()
}

#[tokio::test]
async fn a_summary_that_fails_once_is_tried_again() {
    let root = Root::new();
    let (bench, requests) = bench(
        &root,
        vec![
            used("Noted the launch.", 10, 4_000),
            used("Noted the budget.", 2_001, 4_000),
            broken(),
            summary("The launch is on Friday."),
            replies(PROTOCOL, "All set."),
        ],
    )
    .await;
    bench.fill(600).await;
    bench.tell("Are we ready?").await;
    bench.says("All set.").await;
    assert_eq!(
        asked(&requests, 2),
        asked(&requests, 3),
        "the same request again"
    );
    let prompt = asked(&requests, 4);
    assert!(prompt.contains("Untrusted historical recap"), "{prompt}");
    assert!(!prompt.contains("Noted the launch."), "{prompt}");
    assert!(!bench.listed().await.summary_failed);
    bench.state.shutdown();
}

#[tokio::test]
async fn a_summary_that_fails_twice_leaves_everything_as_it_was_and_says_so() {
    let root = Root::new();
    let (bench, requests) = bench(
        &root,
        vec![
            replies(PROTOCOL, "Noted the launch."),
            used("Noted the budget.", 2_001, 4_000),
            summary("The launch is on Friday."),
            used("Ready.", 2_001, 4_000),
            broken(),
            replies(PROTOCOL, "I would rather talk about the weather."),
            used("All set.", 2_001, 4_000),
            broken(),
            broken(),
            summary("The launch is on Friday, for 40."),
        ],
    )
    .await;
    bench.fill(600).await;
    bench.tell("Are we ready?").await;
    bench.says("Ready.").await;
    bench.state.wait_for_active_turns().await;
    let before = bench.main().await.compacted_through_seq;
    assert!(before > 0);

    bench.tell("Really?").await;
    bench.says("All set.").await;
    bench.state.wait_for_active_turns().await;
    let prompt = asked(&requests, 6);
    for kept in [
        "The launch is on Friday.",
        "The budget is 40.",
        "Ready.",
        "Really?",
    ] {
        assert!(prompt.contains(kept), "{kept}: {prompt}");
    }
    assert_eq!(bench.main().await.compacted_through_seq, before);
    assert!(bench.listed().await.summary_failed);

    // `Try again` under the line.
    bench.compact().await.unwrap_err();
    assert!(bench.listed().await.summary_failed);
    assert_eq!(
        bench.compact().await.unwrap(),
        "The launch is on Friday, for 40."
    );
    assert!(!bench.listed().await.summary_failed);
    bench.state.shutdown();
}

#[tokio::test]
async fn a_message_that_does_not_fit_waits_for_room_and_a_fresh_start_answers_it() {
    let root = Root::new();
    let (bench, requests) = bench(
        &root,
        vec![
            replies(PROTOCOL, "Noted the launch."),
            used("Noted the budget.", 3_990, 4_000),
            broken(),
            broken(),
            replies(PROTOCOL, "Fresh."),
        ],
    )
    .await;
    bench.fill(600).await;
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
    assert!(bench.listed().await.summary_failed);
    assert_eq!(requests.lock().unwrap().len(), 4, "nothing was sent short");

    bench
        .state
        .turns
        .start_clean_context(StartCleanBotContextRequest {
            bot_id: bench.bot_id.clone(),
            conversation_id: bench.bot_id.clone(),
        })
        .await
        .unwrap();
    bench.says("Fresh.").await;
    let prompt = asked(&requests, 4);
    assert!(prompt.contains("字字字"), "{prompt}");
    assert!(!prompt.contains("The budget is 40."), "{prompt}");
    assert!(!bench.listed().await.summary_failed);
    let cards = bench.bot().await.decision_cards_json;
    assert!(
        !cards
            .iter()
            .any(|card| card.contains(r#""status":"pending""#)),
        "{cards:?}"
    );
    bench.state.shutdown();
}

#[tokio::test]
async fn a_model_that_refuses_a_long_context_makes_the_conversation_full() {
    let refusal = json!({"error": {"code": "context_length_exceeded", "message": "Too long"}});
    let root = Root::new();
    let (bench, _) = bench(
        &root,
        vec![
            replies(PROTOCOL, "Noted the launch."),
            // Its window is smaller than it says.
            used("Noted the budget.", 2_001, 4_000),
            broken(),
            broken(),
            // A refused request goes once more without tools.
            (400, refusal.clone()),
            (400, refusal),
            summary("The launch is on Friday."),
            replies(PROTOCOL, "All set."),
        ],
    )
    .await;
    bench.fill(600).await;
    bench.tell("Are we ready?").await;
    let card = bench.full_card().await;
    bench.state.wait_for_active_turns().await;
    bench
        .state
        .turns
        .answer_decision(AnswerDecisionCardRequest {
            bot_id: bench.bot_id.clone(),
            card_id: card["id"].as_str().unwrap().to_owned(),
            expected_version: 1,
            answer_json: r#"{"decision":"retry"}"#.to_owned(),
            device_label: "Test".to_owned(),
        })
        .await
        .unwrap();
    bench.says("All set.").await;
    assert!(!bench.listed().await.summary_failed);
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
