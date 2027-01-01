//! The summary of a conversation, which is made beside its answers (decision 0272, ADR-0133).
//!
//! It begins behind a turn that left the context more than half full. A conversation has at most one at
//! a time, and whoever needs one waits for that one. While an answer is being written the finished
//! summary waits, so the answer keeps the context and the CLI session that it began with.
//!
//! Nothing of it is stored before the checkpoint. After a crash the next turn begins again.

use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::sync::{Arc, Mutex};

use sigo_types::id::{BotId, ConversationId, TurnId};
use sigo_types::sync::MutexExt;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use super::super::CompactionMirrorRecord;
use super::summary::Draft;
use super::{
    ProviderFailure, TurnContextError, TurnEffect, TurnEngine, TurnEvent, TurnRecord, TurnSnapshot,
    UnixMs, machine_step, wait_at_barrier,
};
use crate::turn_machine::{TurnStatus, compaction_cut, compaction_input};
use crate::turns::adapters::session::Launch;

/// How far the summary of a conversation is.
#[derive(Clone)]
pub(super) enum Stage {
    Making,
    /// An answer is being written. The summary goes in place when it ends.
    Ready(Arc<Made>),
    Ended(Outcome),
}

#[derive(Clone)]
pub(super) enum Outcome {
    InPlace(CompactionMirrorRecord),
    /// Both tries failed, and the conversation says so.
    Failed,
    /// The plan or the key of the model needs the owner first.
    Model(Box<ProviderFailure>),
    /// What it covers changed or is gone, or the Runtime ends.
    GivenUp,
}

/// A summary, and the conversation that it was made from.
pub(super) struct Made {
    from: TurnSnapshot,
    through: u32,
    draft: Draft,
}

pub(super) struct Summary {
    bot: BotId,
    conversation: ConversationId,
    /// What the owner wants it to keep in mind.
    focus: Option<String>,
    /// The turn that left the context so full.
    turn: Option<TurnRecord>,
    stop: CancellationToken,
    stage: watch::Sender<Stage>,
}

impl Summary {
    pub(super) fn stage(&self) -> Stage {
        self.stage.borrow().clone()
    }

    /// Returns once the model is done with it.
    pub(super) async fn made(&self) -> Stage {
        self.reach(|stage| !matches!(stage, Stage::Making)).await
    }

    async fn ended(&self) -> Outcome {
        match self.reach(|stage| matches!(stage, Stage::Ended(_))).await {
            Stage::Ended(outcome) => outcome,
            Stage::Making | Stage::Ready(_) => Outcome::GivenUp,
        }
    }

    async fn reach(&self, there: impl FnMut(&Stage) -> bool) -> Stage {
        let mut stage = self.stage.subscribe();
        let reached = stage.wait_for(there).await;
        reached.map_or(Stage::Ended(Outcome::GivenUp), |stage| stage.clone())
    }
}

/// The summaries that are not in place yet, at most one for each conversation.
#[derive(Default)]
pub(in crate::turns) struct Summaries(Mutex<HashMap<ConversationId, Arc<Summary>>>);

impl Summaries {
    fn of(&self, conversation: &ConversationId) -> Option<Arc<Summary>> {
        self.0.lock_unpoisoned().get(conversation).cloned()
    }

    pub(super) fn has(&self, conversation: &ConversationId) -> bool {
        self.of(conversation).is_some()
    }

    /// The one that is there already, or `new`, and whether it is new.
    fn add(&self, new: Summary) -> (Arc<Summary>, bool) {
        match self.0.lock_unpoisoned().entry(new.conversation.clone()) {
            Entry::Occupied(there) => (Arc::clone(there.get()), false),
            Entry::Vacant(free) => (Arc::clone(free.insert(Arc::new(new))), true),
        }
    }

    fn end(&self, summary: &Summary, outcome: Outcome) {
        self.0.lock_unpoisoned().remove(&summary.conversation);
        summary.stage.send_replace(Stage::Ended(outcome));
    }

    /// Ends the work on those that `of` names. None of them is put in place after this, except one that
    /// is being stored right now.
    pub(in crate::turns) fn give_up(&self, of: impl Fn(&BotId, &ConversationId) -> bool) {
        let all: Vec<Arc<Summary>> = self.0.lock_unpoisoned().values().cloned().collect();
        for summary in all {
            if of(&summary.bot, &summary.conversation) {
                summary.stop.cancel();
                // Nobody works on it any more.
                if matches!(summary.stage(), Stage::Ready(_)) {
                    self.end(&summary, Outcome::GivenUp);
                }
            }
        }
    }
}

/// Ends a summary whose work was dropped, as at the end of the Runtime.
struct Working {
    engine: TurnEngine,
    summary: Arc<Summary>,
}

impl Drop for Working {
    fn drop(&mut self) {
        if matches!(self.summary.stage(), Stage::Making) {
            self.engine.summaries.end(&self.summary, Outcome::GivenUp);
        }
    }
}

impl TurnEngine {
    /// After a turn: puts the summary in place that waited for its end, or begins one when the context
    /// is more than half full. Nobody waits for it.
    pub(super) async fn tidy_up_after(&self, turn: &TurnRecord) {
        if self.active_turns_token.is_cancelled() {
            return;
        }
        let conversation = &turn.conversation_id;
        if let Some(summary) = self.summaries.of(conversation) {
            if let Stage::Ready(made) = summary.stage() {
                self.put_in_place(&summary, &made, None).await;
                Box::pin(self.after_checkpoint(&summary)).await;
            }
            return;
        }
        match self.room_after(turn).await {
            Ok(Some(room)) if room.wants_summary() => {
                self.sum_up(&turn.bot_id, conversation, Some(turn)).await;
            }
            Ok(_) => {}
            Err(error) => tracing::warn!(%error, "The size of a context is not known"),
        }
    }

    /// The summary that is being made of `conversation`, or a new one.
    pub(super) async fn sum_up(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        turn: Option<&TurnRecord>,
    ) -> Arc<Summary> {
        self.sum_up_with(bot, conversation, turn, None).await.0
    }

    async fn sum_up_with(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        turn: Option<&TurnRecord>,
        focus: Option<&str>,
    ) -> (Arc<Summary>, bool) {
        let (summary, is_new) = self.summaries.add(Summary {
            bot: bot.clone(),
            conversation: conversation.clone(),
            focus: focus.map(ToOwned::to_owned),
            turn: turn.cloned(),
            stop: self.active_turns_token.child_token(),
            stage: watch::channel(Stage::Making).0,
        });
        if is_new {
            let working = Working {
                engine: self.clone(),
                summary: Arc::clone(&summary),
            };
            let work = Box::pin(async move { working.engine.work_on(&working.summary).await });
            let _ = self.supervisor.spawn_task(work).await;
        }
        (summary, is_new)
    }

    /// Compacts the context of `conversation` because the owner asks for it. With `focus` a summary that
    /// is being made without it is of no use.
    pub(in crate::turns) async fn compact_now(
        &self,
        bot: &BotId,
        conversation: &ConversationId,
        focus: Option<&str>,
    ) -> Result<CompactionMirrorRecord, TurnContextError> {
        let focus = focus.filter(|focus| !focus.trim().is_empty());
        let outcome = loop {
            let (summary, is_new) = self.sum_up_with(bot, conversation, None, focus).await;
            if is_new || focus.is_none() {
                break summary.ended().await;
            }
            self.summaries.give_up(|_, one| one == conversation);
            summary.ended().await;
        };
        match outcome {
            Outcome::InPlace(record) => Ok(record),
            Outcome::Failed => Err(TurnContextError::SummaryFailed),
            Outcome::Model(failure) => Err(TurnContextError::Model(failure)),
            Outcome::GivenUp => {
                Err(std::io::Error::other("Conversation changed. Try compacting again.").into())
            }
        }
    }

    async fn work_on(&self, summary: &Summary) {
        let _lease = self.core.activity.acquire_lease();
        let made = tokio::select! {
            biased;
            () = summary.stop.cancelled() => Ok(None),
            made = self.make(summary) => made,
        };
        match made {
            Ok(Some(made)) => {
                self.put_in_place(summary, &Arc::new(made), None).await;
                self.after_checkpoint(summary).await;
            }
            Ok(None) => self.summaries.end(summary, Outcome::GivenUp),
            Err(error) => {
                let outcome = match error {
                    TurnContextError::SummaryFailed => Outcome::Failed,
                    TurnContextError::Model(failure) => Outcome::Model(failure),
                    error => {
                        tracing::warn!(%error, "A conversation was not summed up");
                        Outcome::GivenUp
                    }
                };
                self.summaries.end(summary, outcome);
            }
        }
    }

    /// `None` when the conversation is gone or changed meanwhile. When there is nothing to sum up, the
    /// summary ends with the checkpoint as it is.
    async fn make(&self, summary: &Summary) -> Result<Option<Made>, TurnContextError> {
        let store = &self.core.turn_store;
        let Some(from) = store.load_conversation_state(&summary.conversation).await? else {
            return Ok(None);
        };
        let budget = self.summary_budget(&summary.conversation);
        let through = compaction_cut(&from, budget / 4);
        let transcript = compaction_input(&from, through).transcript;
        if transcript.is_empty() {
            return Ok(Some(Made {
                from,
                through,
                draft: Draft::default(),
            }));
        }
        let focus = summary.focus.as_deref();
        match self.make_summary(&from, &transcript, focus).await {
            Ok(draft) => Ok(Some(Made {
                from,
                through,
                draft,
            })),
            Err(TurnContextError::SummaryFailed) => {
                let _admission = self.admission(&summary.conversation).lock_owned().await;
                let now = store.load_conversation_state(&summary.conversation).await?;
                match now.filter(|now| !summary.stop.is_cancelled() && covers(&from, now, through))
                {
                    Some(now) => {
                        self.record_summary_failure(now).await?;
                        Err(TurnContextError::SummaryFailed)
                    }
                    None => Ok(None),
                }
            }
            Err(error) => Err(error),
        }
    }

    async fn record_summary_failure(&self, state: TurnSnapshot) -> Result<(), TurnContextError> {
        let (bot, conversation) = (state.bot_id.clone(), state.conversation_id.clone());
        let now = UnixMs(self.core.now_ms());
        let (_, effects) = machine_step(state, TurnEvent::SummaryFailed, now)?;
        for effect in &effects {
            self.core.turn_store.apply_turn_effect(effect).await?;
        }
        self.emit_conversation_updated(&bot, &conversation).await;
        Ok(())
    }

    /// Replaces the older messages with the summary. During an answer only `turn`, which writes it, can
    /// do that, and only before its first step. Returns how far the summary is then.
    pub(super) async fn put_in_place(
        &self,
        summary: &Summary,
        made: &Arc<Made>,
        turn: Option<&TurnId>,
    ) -> Stage {
        let _admission = self.admission(&summary.conversation).lock_owned().await;
        if let ended @ Stage::Ended(_) = summary.stage() {
            return ended;
        }
        let outcome = match self.store_checkpoint(summary, made, turn).await {
            Ok(Some(record)) => Outcome::InPlace(record),
            Ok(None) => {
                let ready = Stage::Ready(Arc::clone(made));
                summary.stage.send_replace(ready.clone());
                return ready;
            }
            Err(error) => {
                tracing::info!(%error, "A summary was not put in place");
                Outcome::GivenUp
            }
        };
        self.summaries.end(summary, outcome.clone());
        if matches!(outcome, Outcome::InPlace(_))
            && turn.is_none()
            && let Some(last) = &summary.turn
        {
            // No message is admitted yet, so the next one finds the process.
            self.start_ahead(last).await;
        }
        Stage::Ended(outcome)
    }

    /// `None` while an answer is being written.
    async fn store_checkpoint(
        &self,
        summary: &Summary,
        made: &Made,
        turn: Option<&TurnId>,
    ) -> Result<Option<CompactionMirrorRecord>, TurnContextError> {
        let conversation = &summary.conversation;
        let store = &self.core.turn_store;
        let gone = || std::io::Error::other("the conversation changed");
        let now = store.load_conversation_state(conversation).await?;
        let mut state = now
            .filter(|now| !summary.stop.is_cancelled() && covers(&made.from, now, made.through))
            .ok_or_else(gone)?;
        if compaction_input(&state, made.through).transcript.is_empty() {
            let there = store.get_conversation_mirror(conversation).await?;
            return Ok(Some(there.unwrap_or_else(|| CompactionMirrorRecord {
                bot_id: state.bot_id.clone(),
                compaction_epoch: 0,
                summary: String::new(),
                constraints: Vec::new(),
                compacted_through_seq: 0,
                tainted: state.context_tainted(),
                updated_at: self.core.now_ms(),
            })));
        }
        let answers = |one: &crate::turn_machine::TurnState| {
            matches!(
                one.progress.status,
                TurnStatus::Running | TurnStatus::Compacting
            ) && Some(&one.progress.id) != turn
        };
        if state.turns.iter().any(answers) {
            return Ok(None);
        }
        let failed_before = state.summary_failed_at.is_some();
        if let Some(turn_id) = turn {
            let required = TurnEvent::CompactionRequired {
                turn_id: turn_id.clone(),
            };
            let (next, effects) = machine_step(state, required, UnixMs(self.core.now_ms()))?;
            for effect in &effects {
                store.apply_turn_effect(effect).await?;
            }
            state = next;
        }
        let commit = TurnEvent::CompactionCommit {
            turn_id: turn.cloned(),
            candidates: made.draft.candidates(),
            summary: made.draft.summary.clone(),
            through: made.through,
        };
        let (_, effects) = machine_step(state, commit, UnixMs(self.core.now_ms()))?;

        // Deterministic SIGKILL crash-injection boundary #4: during compaction before commit!
        wait_at_barrier("during_compaction").await;

        let mut committed = None;
        for effect in &effects {
            if let TurnEffect::CommitCompactionCheckpoint { record, .. } = effect {
                committed = Some(record.clone());
            }
            store.apply_turn_effect(effect).await?;
        }
        if failed_before {
            self.emit_conversation_updated(&summary.bot, conversation)
                .await;
        }
        let record = committed.ok_or_else(|| std::io::Error::other("no checkpoint was made"))?;
        Ok(Some(CompactionMirrorRecord {
            bot_id: record.bot_id,
            compaction_epoch: record.compaction_epoch,
            summary: record.summary,
            constraints: record.constraints,
            compacted_through_seq: record.compacted_through_seq,
            tainted: record.tainted,
            updated_at: record.updated_at,
        }))
    }

    /// Starts the CLI that the conversation needs for its next turn, because the checkpoint ended the
    /// session of the one before. So that turn is no slower than any other.
    async fn start_ahead(&self, last: &TurnRecord) {
        let (bot, conversation) = (&last.bot_id, &last.conversation_id);
        let store = &self.core.turn_store;
        let Ok(Some(kind)) = store.conversation_kind(bot, conversation).await else {
            return;
        };
        // Nobody sits in front of the others.
        if !kind.owner_talks() || last.kind == "routine" {
            return;
        }
        if let Ok(target) = self.resolve_turn_target(bot, kind).await
            && let Some(launch) = Launch::of(
                &target,
                self.step_tools(kind, last, &target).await,
                true,
                &self.core.state_dir,
            )
        {
            let pictures = self.core.attachments.pictures_seen();
            let sessions = self.core.sessions_of_turn(conversation, &pictures, true);
            sessions.start_ahead(launch).await;
        }
    }

    /// A message that had no room is answered now.
    async fn after_checkpoint(&self, summary: &Summary) {
        if matches!(summary.stage(), Stage::Ended(Outcome::InPlace(_))) {
            self.answer_what_had_no_room(&summary.bot, &summary.conversation)
                .await;
        }
    }
}

/// Whether a summary of `from` through the message `through` still says what was said there. What came
/// after it changes nothing.
fn covers(from: &TurnSnapshot, now: &TurnSnapshot, through: u32) -> bool {
    now.compaction_mirror == from.compaction_mirror
        && compaction_input(now, through) == compaction_input(from, through)
}
