use super::*;

impl SimDriver {
    pub(super) fn compaction_epoch(&self) -> Option<u32> {
        let mirror = self.oracle.compaction_mirror.as_ref();
        mirror.map(|mirror| mirror.compaction_epoch)
    }

    /// Invariant 12. As the engine does it: a summary waits while an answer is being written, and is
    /// dropped when another checkpoint came first.
    pub(super) async fn put_summary_in_place(&mut self, crash_pick: Option<u8>) -> StepOutcome {
        let Some((epoch, through)) = self.summary else {
            return StepOutcome::Skipped;
        };
        let answers = [TurnStatus::Running, TurnStatus::Compacting];
        if self.latest_turn_with_status(&answers).is_some() {
            return StepOutcome::Skipped;
        }
        self.summary = None;
        let covered = self.oracle.compaction_mirror.as_ref();
        let covered = covered.map_or(0, |mirror| mirror.compacted_through_seq);
        if epoch != self.compaction_epoch() || through == covered {
            return StepOutcome::Skipped;
        }
        for item in self.oracle.items.iter().filter(|item| item.seq <= through) {
            let turn = item.turn_id.as_ref().and_then(|id| self.oracle.turn(id));
            assert!(
                turn.is_none_or(|turn| turn.progress.status.is_terminal()),
                "a summary covers a turn that has not ended"
            );
        }
        let event = TurnEvent::CompactionCommit {
            turn_id: None,
            candidates: Vec::new(),
            summary: "Summary behind a turn".to_owned(),
            through,
        };
        let outcome = self.execute_event(event, crash_pick).await;
        if outcome == StepOutcome::Applied {
            let mirror = self.oracle.compaction_mirror.as_ref().unwrap();
            assert_eq!(mirror.compacted_through_seq, through);
        }
        outcome
    }

    async fn does(&mut self, op: SimOp) {
        assert_eq!(self.run_op(op, None).await, StepOutcome::Applied, "{op:?}");
    }

    async fn answers_a_message(&mut self) {
        self.does(SimOp::SendMessage { tainted: false }).await;
        self.does(SimOp::ModelCompleted).await;
    }
}

/// Every point of a summary behind a turn at which the Runtime can end.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Point {
    Making,
    /// A message came, and its answer is being written.
    MakingBesideAnAnswer,
    ReadyBesideAnAnswer,
    BeforeTheCheckpoint,
    AfterTheCheckpoint,
}

#[tokio::test]
async fn a_summary_behind_a_turn_survives_a_crash_or_leaves_no_trace() {
    for point in [
        Point::Making,
        Point::MakingBesideAnAnswer,
        Point::ReadyBesideAnAnswer,
        Point::BeforeTheCheckpoint,
        Point::AfterTheCheckpoint,
    ] {
        let mut driver = SimDriver::new().await;
        // Each has an image, so the cut is before the last one.
        for _ in 0..3 {
            driver.answers_a_message().await;
        }
        driver.does(SimOp::SummaryBegins).await;
        let (_, through) = driver.summary.unwrap();
        assert!(through > 0);
        if point != Point::Making {
            driver.does(SimOp::SendMessage { tainted: false }).await;
        }
        if point == Point::ReadyBesideAnAnswer {
            let waits = driver.run_op(SimOp::SummaryGoesInPlace, None).await;
            assert_eq!(waits, StepOutcome::Skipped);
            assert!(driver.summary.is_some());
        }
        if matches!(
            point,
            Point::BeforeTheCheckpoint | Point::AfterTheCheckpoint
        ) {
            driver.does(SimOp::ModelCompleted).await;
        }
        let items = driver.oracle.items.clone();
        match point {
            Point::BeforeTheCheckpoint => {
                let crashed = driver.run_op(SimOp::SummaryGoesInPlace, Some(0)).await;
                assert_eq!(crashed, StepOutcome::Crashed);
            }
            Point::AfterTheCheckpoint => {
                let crashed = driver.run_op(SimOp::SummaryGoesInPlace, Some(1)).await;
                assert_eq!(crashed, StepOutcome::Crashed);
            }
            _ => driver.crash_and_reconcile().await,
        }

        let in_place = point == Point::AfterTheCheckpoint;
        assert_eq!(
            driver.compaction_epoch(),
            in_place.then_some(1),
            "{point:?}"
        );
        assert_eq!(driver.oracle.summary_failed_at, None, "{point:?}");
        assert_eq!(driver.oracle.items[..items.len()], items, "{point:?}");

        // The next turn begins again where nothing was stored.
        driver.answers_a_message().await;
        driver.does(SimOp::SummaryBegins).await;
        driver.does(SimOp::SummaryGoesInPlace).await;
        let next = if in_place { 2 } else { 1 };
        assert_eq!(driver.compaction_epoch(), Some(next), "{point:?}");
    }
}

/// The owner starts fresh while the summary is made.
#[tokio::test]
async fn a_summary_of_an_earlier_context_is_dropped() {
    let mut driver = SimDriver::new().await;
    for _ in 0..3 {
        driver.answers_a_message().await;
    }
    driver.does(SimOp::SummaryBegins).await;
    driver.does(SimOp::StartCleanContext).await;
    let dropped = driver.run_op(SimOp::SummaryGoesInPlace, None).await;
    assert_eq!(dropped, StepOutcome::Skipped);
    let mirror = driver.oracle.compaction_mirror.as_ref().unwrap();
    assert_eq!((mirror.compaction_epoch, mirror.summary.as_str()), (1, ""));
}
