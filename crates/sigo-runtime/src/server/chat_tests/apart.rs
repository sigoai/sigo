//! What fails in one place holds up nothing anywhere else, and is made up for later.

use super::{
    follow_ups::Brain,
    lark_decisions::{Chats, choice, how_far, until},
    lark_direct::{OWNER, press},
    lark_groups::{MEI, NOT_ALLOWED, TEAM, Team, mei},
    *,
};
use sigo_chat_apps::test_support::FakeLark;

const TOO_LONG: &str = "This message is too long. Send it in shorter parts.";

/// Until Lark was asked this often to take a message of a group.
async fn tried_in_a_group(lark: &FakeLark, count: usize) {
    until("Lark was never asked", async || {
        let calls = lark.calls().await;
        let replies = calls.iter().filter(|call| {
            let path = call["path"].as_str().unwrap();
            path.ends_with("/reply")
        });
        replies.count() >= count
    })
    .await;
}

#[tokio::test]
async fn a_direct_chat_that_takes_nothing_holds_up_no_group() {
    let team = Team::open(Brain::obedient().await).await;
    let app = team.paired.lark();
    // The owner blocked the Bot there.
    app.close_chat("oc_ou_owner", Some(230_053)).await;
    let merge = json!({"title": "Merge", "detail": "Merge to main?"});
    let attempts = app.sends_attempted_at().await.len();
    notices::open(&team.paired.runtime, &team.paired.bot, "guardrail", merge).await;
    until("the owner was never told", async || {
        app.sends_attempted_at().await.len() > attempts
    })
    .await;
    app.say_in_group(mei("om_1", "@Ada hello")).await;
    let sent = team.heard(1).await;
    assert_eq!(sent[0].chat, TEAM);
    assert_eq!(sent[0].words(), "Hello from Ada.");
    // The decision still waits, and is told once the chat takes messages again.
    app.close_chat("oc_ou_owner", None).await;
    let sent = team.heard(2).await;
    assert_eq!(sent[1].words(), "Merge to main?");
    team.end().await;
}

#[tokio::test]
async fn a_card_that_lark_does_not_change_holds_up_no_other_and_is_given_up() {
    let chats = Chats::new().await;
    let (runtime, bot) = chats.paired().await;
    let app = &chats.lark;
    for _ in 0..3 {
        notices::open(&runtime, &bot, "question", how_far()).await;
    }
    let mut cards = Vec::new();
    for index in 1..=3 {
        cards.push(chats.notice(index).await.id);
    }
    // Lark does not like the words of the first answer, and never changes the second card.
    app.dislike("The last 30 days").await;
    let path = |card: &str| format!("/open-apis/im/v1/messages/{card}");
    let refused = json!({"code": 230_099, "msg": "Failed to create card content"});
    for _ in 0..100 {
        app.fail_next(&path(&cards[1]), 400, refused.clone()).await;
    }
    press(app, OWNER, &cards[0], choice(1)).await;
    press(app, OWNER, &cards[1], choice(0)).await;
    press(app, OWNER, &cards[2], choice(0)).await;
    chats
        .wait_until_it_says(3, "You answered: Only Friday")
        .await;
    chats
        .wait_until_it_says(1, "This question is no longer open.")
        .await;
    until("the second card was never given up", async || {
        let db = rusqlite::Connection::open(runtime.dir.join("bots.sqlite")).unwrap();
        db.busy_timeout(PATIENCE).unwrap();
        db.query_row(
            "SELECT NOT EXISTS (SELECT 1 FROM chatapp_decision_notices WHERE waits = 1)",
            [],
            |row| row.get(0),
        )
        .unwrap()
    })
    .await;
    let tried = async || {
        let calls = app.calls().await;
        let tried = calls.iter().filter(|call| call["path"] == path(&cards[1]));
        tried.count()
    };
    let before = tried().await;
    assert!(before < 10, "{before}");
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(tried().await, before);
    chats.end(runtime).await;
}

#[tokio::test]
async fn why_there_is_no_answer_is_said_once_the_group_can_be_reached() {
    let team = Team::paired(Brain::obedient().await).await;
    let app = team.paired.lark();
    app.join(TEAM, "Payments team", MEI).await;
    app.break_group(TEAM, true).await;
    app.say_in_group(mei("om_1", "@Ada hello")).await;
    tried_in_a_group(app, 1).await;
    // It survives a restart, and a second mention does not say it twice.
    app.say_in_group(mei("om_2", "@Ada hello?")).await;
    app.wait_until_confirmed().await;
    let team = team.restart().await;
    let app = team.paired.lark();
    app.break_group(TEAM, false).await;
    // The owner is asked in the direct chat meanwhile.
    let told = async || {
        let sent = app.sent().await.into_iter();
        sent.filter(|sent| sent.chat == TEAM).collect::<Vec<_>>()
    };
    until("the group never got a word", async || {
        !told().await.is_empty()
    })
    .await;
    team.quiet().await;
    let told = told().await;
    assert_eq!(told.len(), 1);
    assert_eq!(told[0].words(), NOT_ALLOWED);
    assert_eq!(told[0].answers.as_deref(), Some("om_1"));
    team.end().await;
}

#[tokio::test]
async fn a_message_that_is_too_long_is_told_after_a_limit_and_holds_up_no_other() {
    let team = Team::open(Brain::obedient().await).await;
    let app = team.paired.lark();
    let long = format!("@Ada {}", "a".repeat(32_001));
    app.break_group(TEAM, true).await;
    app.say_in_group(mei("om_1", &long)).await;
    tried_in_a_group(app, 1).await;
    app.break_group(TEAM, false).await;
    app.limit_next("/open-apis/im/v1/messages/om_1/reply", 1)
        .await;
    app.say_in_group(mei("om_2", "@Ada hello")).await;
    let sent = team.heard(2).await;
    let mut words: Vec<_> = sent.iter().map(|sent| sent.words()).collect();
    words.sort_unstable();
    assert_eq!(words, ["Hello from Ada.", TOO_LONG]);
    team.end().await;
}

#[tokio::test]
async fn an_answer_goes_out_as_soon_as_telegram_can_be_reached_again() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, brain_task) = brain(None).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    let (bot, _, _) = pair(&runtime, &telegram).await;
    telegram.fail_sends(true).await;
    telegram.push(message(701, 9, "Hello")).await;
    // Until the pause after a failure has grown to eight seconds.
    until("the answer was never tried", async || {
        telegram.attempts().await.len() >= 5
    })
    .await;
    telegram.set_conflict(Conflict::Polling).await;
    wait_status(&runtime, &bot, ChatAccountStatus::UsedElsewherePolling).await;
    telegram.fail_sends(false).await;
    telegram.set_conflict(Conflict::None).await;
    wait_status(&runtime, &bot, ChatAccountStatus::Connected).await;
    let connected = tokio::time::Instant::now();
    wait_for_replies(&telegram, 1).await;
    assert!(connected.elapsed() < Duration::from_secs(2));
    runtime.stop().await;
    brain_task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn an_account_outlives_a_database_that_cannot_be_read_for_a_while() {
    let telegram = FakeTelegram::start().await;
    let dir = std::env::temp_dir().join(format!("sigo-chat-{}", Uuid::new_v4()));
    let clock = Arc::new(FakeClock::new(UnixMs(1_800_000_000_000)));
    let (model, brain_task) = brain(None).await;
    let runtime = Runtime::start(dir.clone(), &telegram, clock, Some(model));
    pair(&runtime, &telegram).await;
    let rename = |from: &str, to: &str| {
        let db = rusqlite::Connection::open(dir.join("bots.sqlite")).unwrap();
        db.busy_timeout(PATIENCE).unwrap();
        db.execute_batch(&format!("ALTER TABLE {from} RENAME TO {to}"))
            .unwrap();
    };
    rename("bot_bots", "bot_gone");
    tokio::time::sleep(Duration::from_secs(2)).await;
    rename("bot_gone", "bot_bots");
    telegram.push(message(701, 9, "Hello")).await;
    wait_for_replies(&telegram, 1).await;
    assert_eq!(
        telegram.sent().await,
        [json!({"chat_id": 9, "text": "Hello from Ada."})]
    );
    runtime.stop().await;
    brain_task.abort();
    std::fs::remove_dir_all(dir).unwrap();
}
