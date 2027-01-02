use super::*;

impl SimDriver {
    /// An Outside conversation and the turn that answers a message in it.
    fn seed_outside_turn(&self, conversation: &str, turn: &str) {
        self.inspect
            .execute(
                "INSERT INTO bot_conversations (id, bot_id, kind, access_level)
                 VALUES (?1, ?2, 'outside', 'read')",
                [conversation, BOT_ID],
            )
            .unwrap();
        self.inspect
            .execute(
                "INSERT INTO bot_turns (id, bot_id, conversation_id, operation_id, kind, status,
                    tainted, started_at)
                 VALUES (?1, ?2, ?3, ?4, 'user', 'running', 1, ?5)",
                rusqlite::params![turn, BOT_ID, conversation, format!("op_{turn}"), BASE_NOW],
            )
            .unwrap();
    }

    /// The turn found no free slot: it waits, as admission leaves it.
    fn waits(&self, turn: &str) {
        self.inspect
            .execute(
                "UPDATE bot_turns SET status = 'queued' WHERE id = ?1",
                [turn],
            )
            .unwrap();
    }

    pub(super) fn turns_with(&self, status: &str) -> Vec<String> {
        self.inspect
            .prepare("SELECT id FROM bot_turns WHERE status = ?1 ORDER BY rowid")
            .unwrap()
            .query_map([status], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }

    /// The turns that get the free slots now, in the order they start.
    pub(super) async fn start_waiting(&self) -> Vec<String> {
        let started = self
            .turn_store
            .claim_waiting(&self.bot_id, BASE_NOW + 3)
            .await
            .unwrap();
        started.iter().map(|turn| turn.id.to_string()).collect()
    }
}

const NONE: [&str; 0] = [];

/// Invariant 11. The three shared slots are held when the process dies, and four turns wait: two
/// of the owner and two of other people, each in a conversation of its own.
#[tokio::test]
async fn waiting_turns_keep_their_place_across_a_crash() {
    let driver = SimDriver::new().await;
    // In the order they arrived. An Outside turn waited before the first turn of the owner did.
    driver.seed_outside_turn("room_a", "turn_a");
    driver.seed_running_turn("side_b", "turn_b", true);
    driver.seed_outside_turn("room_c", "turn_c");
    driver.seed_outside_turn("room_d", "turn_d");
    driver.seed_running_turn("side_e", "turn_e", true);
    driver.seed_outside_turn("room_f", "turn_f");
    driver.seed_running_turn("side_g", "turn_g", true);
    let waiting = ["turn_d", "turn_e", "turn_f", "turn_g"];
    for turn in waiting {
        driver.waits(turn);
    }
    assert_eq!(driver.turns_with("running"), ["turn_a", "turn_b", "turn_c"]);
    // No slot is free, so nothing starts.
    assert_eq!(driver.start_waiting().await, NONE);

    let report = driver
        .turn_store
        .reconcile_on_startup(BASE_NOW + 1, "Sim Mac")
        .await
        .unwrap();
    // Recovery touches the three turns that ran, and none that waited. The Side turn asks the
    // owner to send again, and the Outside turns go back into the line (ADR-0105).
    assert_eq!(report.interrupted_turns.len(), 3);
    assert_eq!(driver.turns_with("interrupted"), ["turn_b"]);
    assert_eq!(driver.turns_with("running"), NONE);
    assert_eq!(
        driver.turns_with("queued"),
        ["turn_a", "turn_c", "turn_d", "turn_e", "turn_f", "turn_g"]
    );
    for turn in waiting {
        let asked: u32 = driver
            .inspect
            .query_row(
                "SELECT COUNT(*) FROM bot_decision_cards
                 WHERE json_extract(payload_json, '$.turnId') = ?1",
                [turn],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(asked, 0, "{turn} was not interrupted");
    }

    // The turns of the owner go first, then the turns of others as they arrived.
    assert_eq!(driver.start_waiting().await, ["turn_e", "turn_g", "turn_a"]);
    driver.assert_one_running_turn_in_each_conversation();
    assert_eq!(driver.start_waiting().await, NONE);
    // A second crash before any of them ends keeps that order: the Side turns that ran are
    // interrupted, and the Outside turns start as they arrived.
    let again = driver
        .turn_store
        .reconcile_on_startup(BASE_NOW + 2, "Sim Mac")
        .await
        .unwrap();
    assert_eq!(again.interrupted_turns.len(), 3);
    assert_eq!(
        driver.turns_with("queued"),
        ["turn_a", "turn_c", "turn_d", "turn_f"]
    );
    assert_eq!(driver.start_waiting().await, ["turn_a", "turn_c", "turn_d"]);
    assert_eq!(driver.turns_with("queued"), ["turn_f"]);
    driver.assert_one_running_turn_in_each_conversation();
    driver.assert_one_conversation_for_each_operation();
}

/// Invariant 9 across a crash. A conversation has a turn that runs and a second one behind it when
/// the process dies: a retry of the owner in a Side conversation, and a later message in an
/// Outside one, whose turn goes back into the line.
#[tokio::test]
async fn two_waiting_turns_of_one_conversation_never_start_together() {
    let driver = SimDriver::new().await;
    driver.seed_running_turn("side_a", "turn_first", true);
    driver.seed_running_turn("side_a", "turn_retry", false);
    driver.seed_outside_turn("room_b", "turn_room");
    driver
        .inspect
        .execute(
            "INSERT INTO bot_turns (id, bot_id, conversation_id, operation_id, kind, status,
                tainted, started_at)
             VALUES ('turn_later', ?1, 'room_b', 'op_turn_later', 'user', 'queued', 1, ?2)",
            rusqlite::params![BOT_ID, BASE_NOW],
        )
        .unwrap();
    driver.waits("turn_retry");
    // A slot is free, and both turns that wait have a running one before them.
    assert_eq!(driver.start_waiting().await, NONE);
    driver.assert_one_running_turn_in_each_conversation();

    driver
        .turn_store
        .reconcile_on_startup(BASE_NOW + 1, "Sim Mac")
        .await
        .unwrap();
    assert_eq!(
        driver.turns_with("queued"),
        ["turn_retry", "turn_room", "turn_later"]
    );
    assert_eq!(driver.start_waiting().await, ["turn_retry", "turn_room"]);
    driver.assert_one_running_turn_in_each_conversation();
    assert_eq!(driver.start_waiting().await, NONE);
    assert_eq!(driver.turns_with("queued"), ["turn_later"]);
}
