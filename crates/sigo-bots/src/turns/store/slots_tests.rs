//! What the store promises of the three shared slots and of the turns that wait for one.

use super::side_tests::Bench;
use super::waits::{PreparedPrompt, WaitingChange};
use super::*;
use sigo_types::id::{ConversationItemId, TurnId};

impl Bench {
    /// A message of other people in a group, in the Outside conversation `group`.
    async fn hears(&self, group: &str, turn: &str) -> String {
        let id = group.parse().unwrap();
        let (title, source) = ("Group".to_owned(), "Telegram".to_owned());
        let access = crate::OutsideAccess::AnswerOnly;
        let opened = self
            .store
            .open_outside(&self.bot, &id, title, source, access, 2_000);
        opened.await.unwrap();
        self.says(group, turn, false).await
    }

    /// A message of the owner. The status of its turn.
    async fn says(&self, conversation: &str, turn: &str, opens: bool) -> String {
        let sent = self.send(self.message(conversation, turn, opens, 2_000));
        sent.await.turn.status
    }

    async fn ends(&self, turn: &str) {
        let (bot, turn) = (&self.bot, turn.parse().unwrap());
        let done = self
            .store
            .settle_turn_done(bot, &turn, "Done.", &[], 10, 2_010);
        done.await.unwrap().unwrap();
    }

    /// The turns that start now.
    async fn starts(&self) -> Vec<String> {
        let claimed = self.store.claim_waiting(&self.bot, 2_020).await.unwrap();
        claimed
            .into_iter()
            .map(|turn| turn.id.to_string())
            .collect()
    }

    /// What the list says each Side conversation waits for: the turn, and the busy turns of
    /// conversations with the owner and of Outside conversations.
    async fn waits(&self) -> Vec<(String, String, u32, u32)> {
        let listed = self.store.owner_conversations(&self.bot).await.unwrap();
        let waits = listed.into_iter().filter_map(|listed| {
            let wait = listed.waiting_turn?;
            Some((
                listed.id.to_string(),
                wait.turn_id.to_string(),
                wait.busy_owner_conversations,
                wait.busy_outside_conversations,
            ))
        });
        waits.collect()
    }

    /// One Routine hit that waits for a turn.
    async fn a_routine_hit(&self) {
        let path = self.store.sqlite().path().to_owned();
        let seeded = self.store.sqlite().write_async(move |conn| {
            sigo_store::rehearse_and_apply(&path, conn, &sigo_routines::schema_plan())?;
            conn.execute("INSERT INTO routine_routines (id,environment_id,bot_id,name,instructions,trigger_kind,trigger_json,created_at,updated_at)
                 VALUES ('rtn_1','env_test','bot_1','Digest','Check','schedule','{}',1000,1000)", [])?;
            conn.execute("INSERT INTO routine_hits (id,operation_id,routine_id,bot_id,turn_id,conversation_id,name,instructions,trigger_kind,trigger_summary,trigger_input,manual,scheduled_for,created_at,tainted,status)
                 VALUES ('turn_hit','turn_hit','rtn_1','bot_1','turn_hit','turn_hit','Digest','Check','schedule','Digest','',0,1000,1000,0,'waiting')", [])?;
            Ok(())
        });
        seeded.await.unwrap();
    }

    /// The hit asks for its turn, as `sigo-routines` does until it gets one.
    async fn hit_gets_a_turn(&self) -> bool {
        let mut hit = self.message("turn_hit", "turn_hit", false, 2_000);
        hit.operation_id = "turn_hit".parse().unwrap();
        hit.opens = Some(OpenedConversation::Routine(RoutineContext {
            text: "Check".into(),
            webhook_verified: None,
        }));
        let admission = self.store.insert_user_turn_and_message(hit).await.unwrap();
        !matches!(admission, UserTurnAdmission::AtCapacity)
    }
}

#[tokio::test]
async fn a_turn_of_the_owner_starts_before_the_turns_of_others_and_nothing_overtakes_its_kind() {
    let bench = Bench::new().await;
    for group in ["group_a", "group_b", "group_c"] {
        assert_eq!(
            bench.hears(group, &format!("turn_{group}")).await,
            "running"
        );
    }
    assert_eq!(bench.hears("group_d", "turn_d").await, "queued");
    assert_eq!(bench.says("side_1", "turn_1", true).await, "queued");
    assert_eq!(bench.hears("group_e", "turn_e").await, "queued");
    assert_eq!(bench.says("side_2", "turn_2", true).await, "queued");

    // A slot is free, and nothing has started yet. A message that arrives now still waits behind
    // the turns of its kind, so none of them is overtaken.
    bench.ends("turn_group_a").await;
    assert_eq!(bench.says("side_3", "turn_3", true).await, "queued");
    assert_eq!(bench.hears("group_f", "turn_f").await, "queued");

    // The turns of the owner go first, then those of the groups, each in the order it arrived.
    let mut started = bench.starts().await;
    for running in ["turn_group_b", "turn_group_c", "turn_1", "turn_2", "turn_3"] {
        bench.ends(running).await;
        started.extend(bench.starts().await);
    }
    assert_eq!(
        started,
        ["turn_1", "turn_2", "turn_3", "turn_d", "turn_e", "turn_f"]
    );
    bench.close().await;
}

#[tokio::test]
async fn a_message_of_the_owner_takes_a_free_slot_while_only_others_wait() {
    let bench = Bench::new().await;
    for group in ["group_a", "group_b", "group_c"] {
        bench.hears(group, &format!("turn_{group}")).await;
    }
    assert_eq!(bench.hears("group_d", "turn_d").await, "queued");
    bench.ends("turn_group_a").await;
    // The turn of the group has not started yet, and the owner goes before it.
    assert_eq!(bench.says("side_1", "turn_1", true).await, "running");
    assert_eq!(bench.starts().await, Vec::<String>::new());
    bench.ends("turn_group_b").await;
    assert_eq!(bench.starts().await, ["turn_d"]);
    bench.close().await;
}

#[tokio::test]
async fn the_list_says_what_a_turn_waits_for_only_while_the_slots_are_taken() {
    let bench = Bench::new().await;
    bench.says("side_1", "turn_1", true).await;
    bench.says("side_2", "turn_2", true).await;
    bench.hears("group_a", "turn_a").await;
    assert_eq!(bench.waits().await, []);
    assert_eq!(bench.says("side_3", "turn_3", true).await, "queued");
    let waits = |side: &str, turn: &str, owner, outside| {
        vec![(side.to_owned(), turn.to_owned(), owner, outside)]
    };
    assert_eq!(bench.waits().await, waits("side_3", "turn_3", 2, 1));
    // A second message joins the turn that waits, and the line still names that turn.
    assert!(
        bench
            .send(bench.message("side_3", "turn_more", false, 2_000))
            .await
            .steered
    );
    assert_eq!(bench.waits().await, waits("side_3", "turn_3", 2, 1));
    // What is kept of a conversation, such as a read snapshot, names no turn that waits.
    let bot = bench.bot.clone();
    let stored = bench
        .store
        .sqlite()
        .read_async(move |conn| owner_conversations_conn(conn, &bot));
    assert!(
        stored
            .await
            .unwrap()
            .iter()
            .all(|kept| kept.waiting_turn.is_none())
    );

    // A slot is free: the turn waits for nothing that this line could name, and then it starts.
    bench.ends("turn_a").await;
    assert_eq!(bench.waits().await, []);
    assert_eq!(bench.starts().await, ["turn_3"]);
    assert_eq!(bench.waits().await, []);
    let turn: TurnId = "turn_3".parse().unwrap();
    assert_eq!(
        bench.store.get_turn(&turn).await.unwrap().unwrap().status,
        "running"
    );
    bench.close().await;
}

#[tokio::test]
async fn a_rename_and_an_archive_still_say_what_the_turn_waits_for() {
    let bench = Bench::new().await;
    for side in 1..=4 {
        bench
            .says(&format!("side_{side}"), &format!("turn_{side}"), true)
            .await;
    }
    let (store, bot) = (&bench.store, &bench.bot);
    let waiting = "side_4".parse().unwrap();
    let OwnerChange::Done(renamed) = store.rename_side(bot, &waiting, "Later").await.unwrap()
    else {
        panic!("not renamed");
    };
    let OwnerChange::Done((archived, _)) = store.archive_side(bot, &waiting, 3_000).await.unwrap()
    else {
        panic!("not archived");
    };
    let turn = |listed: crate::records::BotConversationSummary| {
        listed.waiting_turn.map(|wait| wait.turn_id.to_string())
    };
    assert_eq!(turn(renamed).as_deref(), Some("turn_4"));
    assert_eq!(turn(archived).as_deref(), Some("turn_4"));
    bench.close().await;
}

#[tokio::test]
async fn a_routine_hit_takes_no_slot_while_a_turn_waits() {
    let bench = Bench::new().await;
    bench.a_routine_hit().await;
    for side in 1..=3 {
        bench
            .says(&format!("side_{side}"), &format!("turn_{side}"), true)
            .await;
    }
    assert_eq!(bench.says("side_4", "turn_4", true).await, "queued");
    assert!(!bench.hit_gets_a_turn().await);
    // A slot is free and the turn of the owner has not started yet: the hit is still refused.
    bench.ends("turn_1").await;
    assert!(!bench.hit_gets_a_turn().await);
    assert_eq!(bench.starts().await, ["turn_4"]);
    assert!(!bench.hit_gets_a_turn().await);
    // Nothing waits any more, so the hit gets the next free slot.
    bench.ends("turn_2").await;
    assert_eq!(bench.starts().await, Vec::<String>::new());
    assert!(bench.hit_gets_a_turn().await);
    bench.close().await;
}

impl Bench {
    /// The owner presses `Retry` on the card of a turn that failed in `side`. The status of the
    /// turn that repeats it.
    async fn retries(&self, side: &str, turn: &str) -> String {
        let input = InsertQuietTurnInput {
            item: None,
            attachments: crate::attachments::MessageAttachments::default(),
            bot_id: self.bot.clone(),
            place: QuietPlace::There(side.parse().unwrap()),
            turn_id: turn.parse().unwrap(),
            operation_id: format!("op_{turn}").parse().unwrap(),
            kind: "user".to_owned(),
            prompt_text: "Again".to_owned(),
            tainted: false,
            reply: crate::turns::TurnReply::Always,
            only_when_idle: false,
            now_ms: 2_005,
        };
        match self.store.insert_quiet_turn(input).await.unwrap() {
            QuietTurnOutcome::Inserted(turn) => turn.status,
            other => panic!("{other:?}"),
        }
    }
}

#[tokio::test]
async fn a_retry_waits_for_the_running_turn_of_its_conversation_and_holds_up_no_other() {
    let bench = Bench::new().await;
    assert_eq!(bench.says("side_1", "turn_1", true).await, "running");
    assert_eq!(bench.retries("side_1", "turn_retry").await, "queued");
    assert_eq!(bench.retries("side_1", "turn_more").await, "queued");
    // Two slots are free, and none of them is for a second turn of this conversation.
    assert_eq!(bench.starts().await, Vec::<String>::new());
    // Another conversation takes one of them at once: nothing that could start goes before it.
    assert_eq!(bench.says("side_2", "turn_2", true).await, "running");
    // The turns of the conversation start one after the other, in the order they arrived.
    bench.ends("turn_1").await;
    assert_eq!(bench.starts().await, ["turn_retry"]);
    assert_eq!(bench.starts().await, Vec::<String>::new());
    bench.ends("turn_retry").await;
    assert_eq!(bench.starts().await, ["turn_more"]);
    bench.close().await;
}

/// What waits for a slot can be changed and taken back, like what waits for anything else.
#[tokio::test]
async fn a_message_that_waits_for_a_slot_is_edited_canceled_and_taken_up_in_its_place() {
    let bench = Bench::new().await;
    for side in 1..=3 {
        bench
            .says(&format!("side_{side}"), &format!("turn_{side}"), true)
            .await;
    }
    let send = async |turn: &str, opens| {
        let sent = bench.send(bench.message("side_4", turn, opens, 2_000));
        sent.await.user_item.id
    };
    let (first, second) = (send("turn_4", true).await, send("turn_more", false).await);
    let waits = vec![("side_4".to_owned(), "turn_4".to_owned(), 3, 0)];
    let side = "side_4".parse().unwrap();
    let change = async |item: &ConversationItemId, change: WaitingChange| {
        let items = vec![item.clone()];
        let changed = bench
            .store
            .change_waiting(&bench.bot, &side, items, change, 3_000);
        changed.await.unwrap().expect("it is in time");
    };
    let prompt = |text: &str| PreparedPrompt {
        content: text.to_owned(),
        tainted: false,
        taint_source: None,
    };
    let again = |text: &str| WaitingChange::UndoCancel {
        prompt: prompt(text),
    };
    let prompts = async |turn: &TurnId| {
        let messages = bench.store.list_turn_messages(&side, turn).await.unwrap();
        let mut texts: Vec<_> = messages.into_iter().map(|one| one.content).collect();
        texts.sort_unstable();
        texts
    };

    // One of two comes back to the other, and not as a second turn that could be answered first.
    change(&first, WaitingChange::Cancel).await;
    change(&first, again("One")).await;
    assert_eq!(bench.waits().await, waits);
    let text = "Two".to_owned();
    let edit = WaitingChange::Edit {
        text: text.clone(),
        prompt: prompt(&text),
    };
    change(&second, edit).await;
    assert_eq!(prompts(&"turn_4".parse().unwrap()).await, ["One", "Two"]);

    // While its words change it does not go, and the slot is for others.
    change(&second, WaitingChange::StartEdit { until: 99_000 }).await;
    bench.ends("turn_1").await;
    assert_eq!(bench.starts().await, Vec::<String>::new());
    assert_eq!(bench.says("side_5", "turn_5", true).await, "running");
    change(&second, WaitingChange::EndEdit).await;
    assert_eq!(bench.waits().await, waits);

    // Without a message there is no turn, and one that is taken up again gets in line.
    change(&first, WaitingChange::Cancel).await;
    change(&second, WaitingChange::Cancel).await;
    assert_eq!(bench.waits().await, []);
    change(&second, again("Two")).await;
    bench.ends("turn_2").await;
    let started = bench.starts().await;
    assert_eq!(started.len(), 1);
    assert_eq!(prompts(&started[0].parse().unwrap()).await, ["Two"]);
    bench.close().await;
}
