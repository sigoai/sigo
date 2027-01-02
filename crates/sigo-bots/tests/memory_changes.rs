//! A Bot adds, corrects and forgets what it remembers, and its owner undoes it (ADR-0133, SIGO-1573).
//! A fake CLI calls the tool, and the owner acts through the Bots service.

#![cfg(unix)]

mod common;

use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use common::connector_bot::{Fixture, READ_TOOL, open_bots_at};
use rusqlite::Connection;
use serde_json::{Value, json};
use sigo_protocol::bots::v1::{
    BotDocument, GetBotDocumentRequest, SaveBotDocumentRequest, UndoBotMemoryChangeRequest,
};
use sigo_rpc::Trailer;
use sigo_types::id::TurnId;

const NOTHING: [Value; 0] = [];
const SECOND: Duration = Duration::from_secs(1);

/// What a note said before and after, the conversation it came from, and when.
type Change = (Option<String>, Option<String>, Option<String>, i64);

/// A Bot whose turns run what `next` says.
struct Bot {
    fixture: Fixture,
    turns: std::cell::Cell<u32>,
}

/// The text of a call of the fake CLI.
fn update(args: &Value) -> String {
    format!("call bot_update_memory '{args}'")
}

impl Bot {
    async fn with_memory(memory: &str) -> Self {
        let fixture = Fixture::new(r#". "$(dirname "$0")/next"; say "Done.""#).await;
        let bot = Self {
            fixture,
            turns: std::cell::Cell::new(0),
        };
        bot.save(memory).await;
        bot
    }

    fn file(&self) -> PathBuf {
        let bot = self.fixture.bot_id.as_str();
        self.fixture
            .root
            .join("state/bots")
            .join(bot)
            .join("MEMORY.md")
    }

    fn text(&self) -> String {
        fs::read_to_string(self.file()).unwrap()
    }

    /// The owner writes `text`, and the Bot answers with `calls`.
    async fn starts(&self, text: &str, calls: &str) -> TurnId {
        self.fixture.clock.advance(SECOND);
        fs::write(self.fixture.root.join("next"), calls).unwrap();
        let _ = fs::remove_file(self.fixture.root.join("replies"));
        self.turns.set(self.turns.get() + 1);
        let operation = format!("op_{}", self.turns.get());
        self.fixture.write(text, &operation).await
    }

    /// The same, to the end of the turn. Returns the receipts.
    async fn hears(&self, text: &str, calls: &str) -> Vec<Value> {
        let turn = self.starts(text, calls).await;
        self.fixture.turn_reaches(&turn, "done").await;
        self.receipts(&turn).await
    }

    async fn receipts(&self, turn: &TurnId) -> Vec<Value> {
        let items = self.fixture.main().await.items;
        items
            .iter()
            .filter(|item| item.kind == "activity_summary" && item.turn_id == turn.as_str())
            .flat_map(|item| {
                let payload: Value = serde_json::from_str(&item.payload_json).unwrap();
                payload["entries"].as_array().unwrap().clone()
            })
            .collect()
    }

    async fn document(&self) -> BotDocument {
        let request = GetBotDocumentRequest {
            bot_id: self.fixture.bot_id.to_string(),
            kind: "memory".to_owned(),
        };
        let document = self.fixture.state.get_document(&request).await;
        document.unwrap().document.unwrap()
    }

    async fn save(&self, text: &str) {
        self.fixture.clock.advance(SECOND);
        let request = SaveBotDocumentRequest {
            bot_id: self.fixture.bot_id.to_string(),
            kind: "memory".to_owned(),
            content: text.to_owned(),
        };
        self.fixture.state.save_document(request).await.unwrap();
    }

    async fn undo(&self, receipt: &Value) -> Result<BotDocument, Trailer> {
        self.fixture.clock.advance(SECOND);
        let request = UndoBotMemoryChangeRequest {
            bot_id: self.fixture.bot_id.to_string(),
            change_id: id(receipt).to_owned(),
        };
        let undone = self.fixture.state.undo_memory(request).await?;
        Ok(undone.document.unwrap())
    }

    /// Every change, as the history has it.
    fn history(&self) -> Vec<Change> {
        let db = Connection::open(self.fixture.root.join("state/bots.sqlite")).unwrap();
        let mut stmt = db
            .prepare(
                "SELECT before_words, after_words, conversation_id, created_at
                 FROM bot_memory_changes ORDER BY seq",
            )
            .unwrap();
        stmt.query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
    }
}

fn id(receipt: &Value) -> &str {
    receipt["id"].as_str().unwrap()
}

fn words(receipts: &[Value]) -> Vec<(Option<&str>, Option<&str>)> {
    receipts
        .iter()
        .map(|it| {
            assert_eq!(it["kind"], "memory_receipt");
            (it["before"].as_str(), it["after"].as_str())
        })
        .collect()
}

const MEMORY: &str = "# Memory\n\n- Release on Fridays\n- Ken is away until January 12\n";

#[tokio::test]
async fn the_bot_adds_corrects_and_forgets_and_each_receipt_is_undone() {
    let bot = Bot::with_memory(MEMORY).await;

    let added = bot
        .hears(
            "We use pnpm",
            &update(&json!({"entry": "Use pnpm, never npm", "summary": "Saved nothing at all"})),
        )
        .await;
    assert_eq!(words(&added), [(None, Some("Use pnpm, never npm"))]);
    assert_eq!(bot.text(), format!("{MEMORY}- Use pnpm, never npm\n"));

    let corrected = bot
        .hears(
            "No, Thursdays",
            &update(&json!({"note": "release on fridays", "entry": "Release on Thursdays"})),
        )
        .await;
    assert_eq!(
        words(&corrected),
        [(Some("Release on Fridays"), Some("Release on Thursdays"))]
    );

    let forgot = bot
        .hears(
            "Forget that Ken is away until January 12",
            &update(&json!({"note": "Ken is away until January 12"})),
        )
        .await;
    assert_eq!(
        words(&forgot),
        [(Some("Ken is away until January 12"), None)]
    );
    assert_eq!(
        bot.text(),
        "# Memory\n\n- Release on Thursdays\n- Use pnpm, never npm\n"
    );
    let all = [&added[0], &corrected[0], &forgot[0]].map(|it| id(it).to_owned());
    assert_eq!(bot.document().await.undoable_changes, all);

    bot.undo(&corrected[0]).await.unwrap();
    bot.undo(&forgot[0]).await.unwrap();
    let document = bot.undo(&added[0]).await.unwrap();
    assert_eq!(document.content, MEMORY);
    assert_eq!(bot.text(), MEMORY);
    assert_eq!(document.undoable_changes, [""; 0]);
    assert_eq!(
        document.undone_changes,
        [&corrected[0], &forgot[0], &added[0]].map(|it| id(it).to_owned())
    );
    let again = bot.undo(&added[0]).await.unwrap_err();
    assert_eq!(again.domain_code, "memory_changed_again");
}

#[tokio::test]
async fn every_note_has_its_source_and_its_date() {
    let bot = Bot::with_memory("- Written by the owner\n").await;
    bot.hears("Use tabs", &update(&json!({"entry": "Use tabs"})))
        .await;
    let history = bot.history();
    let main = Some(bot.fixture.bot_id.to_string());
    let base = 1_760_000_000_000;
    assert_eq!(
        history,
        [
            (
                None,
                Some("Written by the owner".to_owned()),
                None,
                base + 1_000
            ),
            (None, Some("Use tabs".to_owned()), main, base + 2_000),
        ]
    );
}

#[tokio::test]
async fn undo_goes_when_the_note_was_changed_again() {
    let bot = Bot::with_memory(MEMORY).await;
    let added = bot
        .hears("Tabs", &update(&json!({"entry": "Use tabs"})))
        .await;
    let changed = bot
        .hears(
            "Spaces",
            &update(&json!({"note": "Use tabs", "entry": "Use two spaces"})),
        )
        .await;
    let forgot = bot
        .hears(
            "Forget Ken",
            &update(&json!({"note": "Ken is away until January 12"})),
        )
        .await;
    assert_eq!(
        bot.document().await.undoable_changes,
        [id(&changed[0]), id(&forgot[0])]
    );
    assert!(bot.undo(&added[0]).await.is_err());

    // The owner rewords one in Memory and writes the other one there again.
    let text = bot.text().replace("two spaces", "four spaces");
    bot.save(&format!("{text}- Ken is away until January 12\n"))
        .await;
    assert_eq!(bot.document().await.undoable_changes, [""; 0]);
    let before = bot.text();
    for receipt in [&changed[0], &forgot[0]] {
        assert!(bot.undo(receipt).await.is_err());
    }
    assert_eq!(bot.text(), before);
}

#[tokio::test]
async fn what_was_forgotten_comes_back_only_when_the_owner_asks_for_it() {
    let bot = Bot::with_memory(MEMORY).await;
    let forget = update(&json!({"note": "Ken is away until January 12"}));
    let add = update(&json!({"entry": "Ken will be away until January 12"}));

    // The owner named it to have it forgotten, and that is no request to keep it.
    let receipts = bot
        .hears(
            "Forget that Ken is away until January 12",
            &format!("{forget}; {add}"),
        )
        .await;
    assert_eq!(
        words(&receipts),
        [(Some("Ken is away until January 12"), None)]
    );
    assert!(
        bot.fixture
            .cli_saw()
            .contains("taken out of MEMORY.md on purpose")
    );

    // The session goes on, and hears that what its prompt says is over.
    let listens = format!(r#"echo "$input" > "$(dirname "$0")/heard"; {add}"#);
    assert_eq!(bot.hears("What is new?", &listens).await, NOTHING);
    let heard = fs::read_to_string(bot.fixture.root.join("heard")).unwrap();
    let (_, gone) = heard.split_once("no longer hold").unwrap();
    assert!(gone.contains("- Ken is away until January 12\n"), "{heard}");
    let reworded = update(&json!({
        "note": "Release on Fridays",
        "entry": "Release on Fridays, and Ken is away until January 12"
    }));
    assert_eq!(bot.hears("What is new?", &reworded).await, NOTHING);
    assert_eq!(bot.text(), "# Memory\n\n- Release on Fridays\n");

    let receipts = bot
        .hears("Remember again that Ken is away until January 12", &add)
        .await;
    assert_eq!(
        words(&receipts),
        [(None, Some("Ken will be away until January 12"))]
    );
}

#[tokio::test]
async fn a_search_does_not_find_a_forgotten_note_in_what_the_tool_answered() {
    let bot = Bot::with_memory("# Memory\n").await;
    let words = "Ken is away until January 12";
    bot.hears("Note it", &update(&json!({ "entry": words })))
        .await;
    bot.hears("Drop it", &update(&json!({ "note": words })))
        .await;
    let search = r#"call bot_read_conversations '{"search":"January"}'"#;
    bot.hears("What about Ken?", search).await;
    let saw = bot.fixture.cli_saw();
    assert!(saw.contains("\"result\""), "{saw}");
    assert!(!saw.contains("January 12"), "{saw}");
}

#[tokio::test]
async fn what_left_by_a_correction_by_undo_or_by_hand_is_not_added_again_either() {
    let bot = Bot::with_memory(MEMORY).await;
    bot.hears(
        "Thursdays",
        &update(&json!({"note": "Release on Fridays", "entry": "Release on Thursdays"})),
    )
    .await;
    let added = bot
        .hears(
            "Hi",
            &update(&json!({"entry": "Ada reviews pull requests"})),
        )
        .await;
    bot.undo(&added[0]).await.unwrap();
    // The owner takes a line out of the file itself.
    bot.fixture.clock.advance(SECOND);
    fs::write(bot.file(), "# Memory\n\n- Release on Thursdays\n").unwrap();

    for entry in [
        "The team releases on Fridays",
        "Ada reviews the pull requests",
        "Ken is away until January 12",
    ] {
        let receipts = bot.hears("Go on", &update(&json!({"entry": entry}))).await;
        assert_eq!(receipts, NOTHING, "{entry}");
    }
    // A detail for the corrected note is no return of the old one.
    let later = update(&json!({
        "note": "Release on Thursdays", "entry": "Release on Thursdays at 10"
    }));
    assert_eq!(bot.hears("At 10", &later).await.len(), 1);
}

#[tokio::test]
async fn a_call_that_changes_nothing_has_no_receipt_and_says_why() {
    let bot = Bot::with_memory(MEMORY).await;
    for (args, why) in [
        (json!({"entry": "release on Fridays."}), "says this already"),
        (json!({"note": "Nobody wrote this"}), "No note says this"),
        (json!({"note": "", "entry": " "}), "Say what to change"),
        (json!({}), "Say what to change"),
    ] {
        assert_eq!(bot.hears("Go on", &update(&args)).await, NOTHING);
        assert!(bot.fixture.cli_saw().contains(why), "{args}");
    }
    assert_eq!(bot.text(), MEMORY);
}

#[tokio::test]
async fn a_tainted_conversation_changes_memory_only_with_approval() {
    let bot = Bot::with_memory(MEMORY).await;
    bot.hears("List", &format!("use_tool {READ_TOOL} '{{}}'"))
        .await;
    for (args, label) in [
        (
            json!({"note": "Release on Fridays"}),
            "Forget this MEMORY.md entry",
        ),
        (
            json!({"note": "Release on Fridays", "entry": "Release daily"}),
            "Replace this MEMORY.md entry",
        ),
    ] {
        let turn = bot.starts("Go on", &update(&args)).await;
        bot.fixture.turn_reaches(&turn, "parked_decision").await;
        assert_eq!(bot.text(), MEMORY);
        let card = bot.fixture.pending_guardrail().await;
        let cards = bot.fixture.cards("guardrail").await;
        let shown = cards.iter().find(|it| it["id"] == card.as_str()).unwrap();
        assert_eq!(shown["payload"]["ruleId"], "tainted_write");
        assert_eq!(shown["payload"]["fields"][0]["label"], label);
        assert_eq!(shown["payload"]["fields"][0]["value"], "Release on Fridays");
        let approves = label.starts_with("Replace");
        let answer = if approves { "approve" } else { "reject" };
        let answer = json!({ "decision": answer }).to_string();
        assert!(bot.fixture.answer(&card, &answer).await.ok);
        bot.fixture.turn_reaches(&turn, "done").await;
        assert_eq!(bot.receipts(&turn).await.len(), usize::from(approves));
    }
    assert!(bot.text().contains("- Release daily\n"));
}

#[tokio::test]
async fn approving_a_forgotten_note_on_a_card_brings_it_back() {
    let bot = Bot::with_memory(MEMORY).await;
    bot.hears("Forget it", &update(&json!({"note": "Release on Fridays"})))
        .await;
    bot.hears("List", &format!("use_tool {READ_TOOL} '{{}}'"))
        .await;
    let turn = bot
        .starts("Go on", &update(&json!({"entry": "Release on Fridays"})))
        .await;
    let card = bot.fixture.pending_guardrail().await;
    bot.fixture.turn_reaches(&turn, "parked_decision").await;
    let answer = r#"{"decision":"approve"}"#;
    assert!(bot.fixture.answer(&card, answer).await.ok);
    bot.fixture.turn_reaches(&turn, "done").await;
    assert_eq!(
        words(&bot.receipts(&turn).await),
        [(None, Some("Release on Fridays"))]
    );
}

#[tokio::test]
async fn a_turn_that_waits_for_its_owner_keeps_the_receipt_of_what_it_did_before() {
    let bot = Bot::with_memory(MEMORY).await;
    let calls = format!(
        "{}; {}",
        update(&json!({"entry": "Use tabs"})),
        r#"call bot_external_send '{"url":"http://127.0.0.1:9/"}'"#
    );
    let turn = bot.starts("Tabs, and send it", &calls).await;
    bot.fixture.turn_reaches(&turn, "parked_decision").await;
    let card = bot.fixture.pending_guardrail().await;
    assert!(
        bot.fixture
            .answer(&card, r#"{"decision":"reject"}"#)
            .await
            .ok
    );
    bot.fixture.turn_reaches(&turn, "done").await;
    assert_eq!(
        words(&bot.receipts(&turn).await),
        [(None, Some("Use tabs"))]
    );
}

/// A crash cut the turn off after its change, so it never wrote what it did into the conversation.
#[tokio::test]
async fn a_turn_that_a_crash_cut_off_keeps_its_receipt() {
    let bot = Bot::with_memory(MEMORY).await;
    let turn = bot
        .starts("Tabs", &update(&json!({"entry": "Use tabs"})))
        .await;
    let fixture = &bot.fixture;
    fixture.turn_reaches(&turn, "done").await;
    fixture.state.shutdown();
    fixture.state.close().await;
    let db = Connection::open(fixture.root.join("state/bots.sqlite")).unwrap();
    let only_this = [turn.as_str()];
    db.execute(
        "DELETE FROM bot_conversation_items WHERE turn_id = ?1 AND kind != 'user_message'",
        only_this,
    )
    .unwrap();
    db.execute(
        "UPDATE bot_turns SET status = 'running', finished_at = NULL WHERE id = ?1",
        only_this,
    )
    .unwrap();
    let state = open_bots_at(&fixture.root, &fixture.connectors, &fixture.clock).await;
    let told: String = db
        .query_row(
            "SELECT json_extract(payload_json, '$.entries[0].after') FROM bot_conversation_items
             WHERE turn_id = ?1 AND kind = 'activity_summary'",
            only_this,
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(told, "Use tabs");
    state.shutdown();
}

const BY_HAND: &str = "# My notes\n\nKen is away\nuntil January 12.\n\n- Use pnpm\n* Old style\n\n```\nmake ship\n```\n<!-- keep -->\n";

/// The last schema without a history, with two receipts: one for a note that is still in the file,
/// and one for a note that its owner took out since.
#[tokio::test]
async fn an_older_memory_is_taken_in_once_and_loses_nothing() {
    let bot = Bot::with_memory("# Memory\n").await;
    let fixture = &bot.fixture;
    let turn = bot.starts("Hi", ":").await;
    fixture.turn_reaches(&turn, "done").await;
    let db = Connection::open(fixture.root.join("state/bots.sqlite")).unwrap();
    let old = |id: &str, line: &str, at: i64| json!({"kind": "memory_receipt", "id": id, "summary": "Saved", "addedLine": line, "createdAt": at});
    let entries = json!([
        {"kind": "turn_steered", "id": "s1", "summary": "Steered", "createdAt": 5},
        old("mem_old1", "- Use  pnpm", 6),
        old("mem_old2", "- Use tabs", 7),
    ]);
    db.execute(
        "UPDATE bot_conversation_items SET payload_json = json_set(payload_json, '$.entries', json(?1))
         WHERE turn_id = ?2 AND kind = 'activity_summary'",
        [entries.to_string().as_str(), turn.as_str()],
    )
    .unwrap();
    db.execute_batch(
        "DROP TABLE bot_memory_changes;
         ALTER TABLE bot_conversations DROP COLUMN summary_failed_at;
         ALTER TABLE bot_cli_cursors DROP COLUMN memory_begun_with;
         ALTER TABLE bot_cli_cursors DROP COLUMN memory_known;
         ALTER TABLE bot_cli_cursors DROP COLUMN memory_told_through;
         ALTER TABLE bot_turns DROP COLUMN shown_text;
         DROP TABLE bot_turn_waits;
         DROP TABLE bot_deleted_sides;
         DROP INDEX bot_turn_messages_of_turn_idx;
         DROP INDEX bot_turn_messages_item_idx;
         DROP INDEX bot_turn_messages_editing_idx;
         ALTER TABLE bot_turn_messages DROP COLUMN item_id;
         ALTER TABLE bot_turn_messages DROP COLUMN wanted_at;
         ALTER TABLE bot_turn_messages DROP COLUMN editing_until;
         ALTER TABLE bot_turn_messages DROP COLUMN is_read;
         ALTER TABLE bot_turns DROP COLUMN during_turn_id;
         ALTER TABLE bot_turns DROP COLUMN joined;
         DELETE FROM schema_migrations WHERE namespace = 'bots' AND version >= 45;",
    )
    .unwrap();
    drop(db);
    fs::write(bot.file(), BY_HAND).unwrap();

    fixture.state.shutdown();
    fixture.state.close().await;
    let state = open_bots_at(&fixture.root, &fixture.connectors, &fixture.clock).await;
    assert_eq!(bot.text(), BY_HAND);
    let main = Some(fixture.bot_id.to_string());
    let history = bot.history();
    let said: Vec<_> = history
        .iter()
        .map(|it| (it.0.as_deref(), it.1.as_deref(), &it.2))
        .collect();
    assert_eq!(
        said,
        [
            (None, Some("Use  pnpm"), &main),
            (None, Some("Use tabs"), &main),
            (Some("Use tabs"), None, &None),
            (None, Some("Ken is away until January 12."), &None),
            (None, Some("Old style"), &None),
            (None, Some("``` make ship ``` <!-- keep -->"), &None),
        ]
    );
    assert_eq!(history[0].3, 6);
    let request = GetBotDocumentRequest {
        bot_id: fixture.bot_id.to_string(),
        kind: "memory".to_owned(),
    };
    let document = state
        .get_document(&request)
        .await
        .unwrap()
        .document
        .unwrap();
    assert_eq!(document.undoable_changes, ["mem_old1"]);
    let db = Connection::open(fixture.root.join("state/bots.sqlite")).unwrap();
    let payload: String = db
        .query_row(
            "SELECT payload_json FROM bot_conversation_items WHERE turn_id = ?1 AND kind = 'activity_summary'",
            [turn.as_str()],
            |row| row.get(0),
        )
        .unwrap();
    let payload: Value = serde_json::from_str(&payload).unwrap();
    assert_eq!(
        payload["entries"],
        json!([
            {"kind": "turn_steered", "id": "s1", "summary": "Steered", "createdAt": 5},
            {"kind": "memory_receipt", "id": "mem_old1", "after": "Use  pnpm", "createdAt": 6},
            {"kind": "memory_receipt", "id": "mem_old2", "after": "Use tabs", "createdAt": 7},
        ])
    );

    // A second start finds nothing new.
    state.shutdown();
    state.close().await;
    let state = open_bots_at(&fixture.root, &fixture.connectors, &fixture.clock).await;
    assert_eq!(bot.history(), history);
    state.shutdown();
}
