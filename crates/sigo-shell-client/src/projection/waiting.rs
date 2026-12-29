//! What waits for the person, from what each part of the account last said.

use std::collections::BTreeMap;

use sigo_environment_client::{
    BotCardAskInfo, BotSummaryInfo, BotWorkInfo, LocalTaskDecisionsInfo, LocalTaskInboxEntryInfo,
    LocalTaskWaitKind, OperationApprovalStateKind,
};
use sigo_service_client::{AccountIdentity, WorkspaceInbox};
use sigo_types::id::{BotAskId, BotId, DeviceId, EnvironmentId};

use super::bots::shows_bots;
use super::{ComputerRecord, ProjectionState, WorkbenchProjection, ensure_computer_record};
use crate::computers::{ComputerError, ComputersManager};
use crate::features::Feature;
use crate::inbox::shown_agent_state;
use crate::slices::TerminalTarget;
use crate::waiting::{
    AnsweredDevice, AnsweringComputer, AskingTask, BotAsk, DEVICE_REQUEST_LIFETIME_MS,
    DeviceAnswer, DeviceDecision, DeviceRequest, InFront, WaitingCursor, WaitingSlice,
    WaitingSubject, WaitingThing, next_waiting,
};

/// What one Bot asks and works on, read from its Computer. The Bots stream only says that it does.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BotAsks {
    pub tasks: Vec<LocalTaskDecisionsInfo>,
    pub cards: Vec<BotCardAskInfo>,
    pub work: Option<BotWorkInfo>,
}

/// `needs_you_count` also counts what is asked in Lent terminals, so it only says where to look: a
/// Bot asks something itself when it has more than its Tasks explain.
pub(crate) fn asks_itself(bot: &BotSummaryInfo, tasks: &[LocalTaskDecisionsInfo]) -> bool {
    let explained: usize = tasks.iter().map(|task| task.open).sum();
    usize::try_from(bot.needs_you_count).is_ok_and(|asked| asked > explained)
}

pub(super) fn project_waiting(state: &ProjectionState) -> WaitingSlice {
    let mut things = Vec::new();
    let mut answering = Vec::new();
    let mut answered_devices = Vec::new();
    for (environment_id, record) in &state.computers {
        // Nobody can say whether the old questions of a Computer that does not answer still wait.
        if !record.meta.online {
            continue;
        }
        let inbox = !record.problems.contains_key(&Feature::Inbox);
        answering.push(AnsweringComputer {
            environment_id: environment_id.clone(),
            inbox,
        });
        answered_devices.extend(record.answered_devices.iter().map(|(device_id, approved)| {
            AnsweredDevice {
                environment_id: environment_id.clone(),
                device_id: device_id.clone(),
                approved: *approved,
            }
        }));
        if inbox {
            agents_and_operations(environment_id, record, &mut things);
        }
        things.extend(
            record
                .device_requests
                .iter()
                .map(|request| device(environment_id, &record.meta.name, request)),
        );
        let asks = asks_of_bots(state, environment_id, record);
        things.extend(asks.into_iter().map(|ask| ask.thing));
    }
    if state.account.is_some() {
        workspace_things(&state.workspace_inbox, &mut things);
    }
    let last = state
        .waiting_cursor
        .as_ref()
        .map(|cursor| cursor.key.clone());
    WaitingSlice {
        answering,
        answered_devices,
        ..WaitingSlice::new(things, last)
    }
}

fn agents_and_operations(
    environment_id: &EnvironmentId,
    record: &ComputerRecord,
    things: &mut Vec<WaitingThing>,
) {
    for entry in record.inbox_entries.values() {
        // Mute is about pushes only, so a muted agent counts.
        if entry.mark.snoozed_until.is_some()
            || !matches!(shown_agent_state(entry), Some("Needs you" | "Error"))
        {
            continue;
        }
        things.push(WaitingThing::new(
            ms(entry.since.or(entry.created_at).unwrap_or(0)),
            &entry.title,
            &entry.agent,
            WaitingSubject::Agent(TerminalTarget {
                environment_id: environment_id.clone(),
                core_id: entry.core_id.clone(),
                terminal_id: entry.terminal_id.clone(),
            }),
        ));
    }
    for approval in &record.inbox.approvals {
        if approval.state != OperationApprovalStateKind::Pending {
            continue;
        }
        let place = approval.core_id.clone().zip(approval.terminal_id.clone());
        let asker = place
            .as_ref()
            .and_then(|place| record.inbox_entries.get(place));
        things.push(WaitingThing::new(
            ms(approval.created_at),
            asker.map_or("", |entry| &entry.title),
            &approval.agent,
            WaitingSubject::Operation {
                environment_id: environment_id.clone(),
                request_id: approval.id.clone(),
                terminal: place.map(|(core_id, terminal_id)| TerminalTarget {
                    environment_id: environment_id.clone(),
                    core_id,
                    terminal_id,
                }),
            },
        ));
    }
}

fn device(
    environment_id: &EnvironmentId,
    computer_name: &str,
    request: &DeviceRequest,
) -> WaitingThing {
    let name = if request.name.is_empty() {
        "New device"
    } else {
        &request.name
    };
    WaitingThing::new(
        request.expires_at_ms - DEVICE_REQUEST_LIFETIME_MS,
        name,
        "",
        WaitingSubject::Device {
            environment_id: environment_id.clone(),
            computer_name: computer_name.to_owned(),
            request: request.clone(),
        },
    )
}

/// One thing that a Bot asks, with its words.
pub(super) struct SaidAsk {
    pub(super) thing: WaitingThing,
    pub(super) text: String,
}

/// Everything that the Bots of a Computer ask now. The list and the counts both come from here.
pub(super) fn asks_of_bots(
    state: &ProjectionState,
    environment_id: &EnvironmentId,
    record: &ComputerRecord,
) -> Vec<SaidAsk> {
    let mut asked = Vec::new();
    if !record.meta.online
        || !shows_bots(state, record)
        || record.problems.contains_key(&Feature::Bots)
    {
        return asked;
    }
    for entry in &record.local_tasks {
        let read = entry
            .bot_id
            .as_ref()
            .and_then(|bot| record.bot_asks.get(bot))
            .and_then(|asks| asks.tasks.iter().find(|task| task.task_id == entry.task_id));
        task_asks(environment_id, entry, read, &mut asked);
    }
    for bot in &record.bots {
        let Some(asks) = record.bot_asks.get(&bot.id) else {
            continue;
        };
        if !asks_itself(bot, &asks.tasks) {
            continue;
        }
        asked.extend(asks.cards.iter().map(|card| {
            let subject = WaitingSubject::BotAsk(BotAsk {
                environment_id: environment_id.clone(),
                bot_id: Some(bot.id.clone()),
                ask_id: card.id.parse().ok(),
                task: None,
            });
            SaidAsk {
                thing: WaitingThing::new(card.since, &bot.name, "", subject),
                text: card.text.clone(),
            }
        }));
    }
    asked
}

fn task_line(waits_for: LocalTaskWaitKind, title: &str) -> String {
    match waits_for {
        LocalTaskWaitKind::Review => format!("Review: {title}"),
        LocalTaskWaitKind::Failure => format!("Failed: {title}"),
        _ => title.to_owned(),
    }
}

/// The entry of the Inbox names the first thing of a Task only and is there at once. `read` tells
/// them apart.
fn task_asks(
    environment_id: &EnvironmentId,
    entry: &LocalTaskInboxEntryInfo,
    read: Option<&LocalTaskDecisionsInfo>,
    asked: &mut Vec<SaidAsk>,
) {
    let mut ask = |waits_for, ask_id, since, text: &str| {
        let subject = WaitingSubject::BotAsk(BotAsk {
            environment_id: environment_id.clone(),
            bot_id: entry.bot_id.clone(),
            ask_id,
            task: Some(AskingTask {
                id: entry.task_id.clone(),
                waits_for,
            }),
        });
        asked.push(SaidAsk {
            thing: WaitingThing::new(since, &entry.title, "", subject),
            text: if text.is_empty() {
                task_line(waits_for, &entry.title)
            } else {
                text.to_owned()
            },
        });
    };
    // What an agent asks in a Lent terminal is on the row of that terminal.
    let mut own = read
        .into_iter()
        .flat_map(|task| &task.decisions)
        .filter(|decision| !decision.lent)
        .peekable();
    if own.peek().is_none() {
        let id = (entry.waits_for == LocalTaskWaitKind::KeptWorktree)
            .then(|| BotAskId::from_static("worktree"));
        ask(entry.waits_for, id, entry.since, "");
        return;
    }
    for decision in own {
        ask(
            decision.kind,
            decision.id.parse().ok(),
            decision.since,
            &decision.text,
        );
    }
}

fn workspace_things(inbox: &WorkspaceInbox, things: &mut Vec<WaitingThing>) {
    things.extend(inbox.items.iter().map(|item| {
        WaitingThing::new(
            item.created_at,
            &item.workspace.name,
            "",
            WaitingSubject::WorkspaceRequest {
                workspace_id: item.workspace.id.clone(),
                request_id: item.id.clone(),
            },
        )
    }));
    things.extend(inbox.mentions.iter().map(|mention| {
        WaitingThing::new(
            mention.since,
            &mention.task_title,
            "",
            WaitingSubject::Mention {
                workspace_id: mention.workspace.id.clone(),
                task_key: mention.task_key.clone(),
                comment_id: mention.comment_id.clone(),
            },
        )
    }));
}

fn ms(time: u64) -> i64 {
    i64::try_from(time).unwrap_or(i64::MAX)
}

impl WorkbenchProjection {
    /// Replaces what the Bots of a Computer ask, by Bot. A Bot that is not in it was not read.
    pub fn set_bot_asks(&self, environment_id: &EnvironmentId, asks: BTreeMap<BotId, BotAsks>) {
        self.change_record(environment_id, |record| {
            let changed = record.bot_asks != asks;
            record.bot_asks = asks;
            changed
        });
    }

    /// The Bots of a Computer that ask something or work, by the last word of its stream.
    pub(crate) fn busy_bots(&self, environment_id: &EnvironmentId) -> Vec<BotSummaryInfo> {
        let state = self.lock_state();
        let Some(record) = state.computers.get(environment_id) else {
            return Vec::new();
        };
        let has_task = |bot: &BotSummaryInfo| {
            record
                .local_tasks
                .iter()
                .any(|task| task.bot_id.as_ref() == Some(&bot.id))
        };
        record
            .bots
            .iter()
            .filter(|bot| bot.needs_you_count > 0 || bot.in_progress_count > 0 || has_task(bot))
            .cloned()
            .collect()
    }

    /// Replaces the new devices that wait to be let in to a Computer.
    pub fn set_device_requests(&self, environment_id: &EnvironmentId, answer: DeviceAnswer) {
        self.change_record(environment_id, |record| {
            record.answer_device_requests(answer)
        });
    }

    /// Answers a new device on the Computer that it wants to open, whose Host decides whether this
    /// one may. Once that Computer has the answer, the device waits no longer.
    pub async fn decide_device_request(
        &self,
        computers: &ComputersManager,
        environment_id: &EnvironmentId,
        device_id: &DeviceId,
        decision: DeviceDecision,
    ) -> Result<bool, ComputerError> {
        let done = match decision {
            DeviceDecision::Approve {
                code,
                expires_at_ms,
            } => {
                computers
                    .approve_device(environment_id, device_id, Some(&code), Some(expires_at_ms))
                    .await?
            }
            DeviceDecision::Deny => computers.deny_device(environment_id, device_id).await?,
        };
        self.forget_device_request(environment_id, device_id);
        Ok(done)
    }

    /// Takes a new device out that was just let in or refused, before its Computer is asked again.
    fn forget_device_request(&self, environment_id: &EnvironmentId, device_id: &DeviceId) {
        self.change_record(environment_id, |record| {
            let before = record.device_requests.len();
            record
                .device_requests
                .retain(|request| request.device_id != *device_id);
            record.device_requests.len() != before
        });
    }

    fn change_record(
        &self,
        environment_id: &EnvironmentId,
        change: impl FnOnce(&mut ComputerRecord) -> bool,
    ) {
        let changed = {
            let mut state = self.lock_state();
            change(ensure_computer_record(
                &mut state,
                environment_id,
                environment_id.as_str(),
            ))
        };
        if changed {
            self.recompute_all();
        }
    }

    /// What waits in the Workspaces of `account`, all of it. A late answer cannot reach the next
    /// account. Returns whether it was taken.
    pub fn set_workspace_inbox(&self, account: &AccountIdentity, inbox: WorkspaceInbox) -> bool {
        {
            let mut state = self.lock_state();
            if state.account.as_ref() != Some(account) {
                return false;
            }
            if state.workspace_inbox == inbox {
                return true;
            }
            state.workspace_inbox = inbox;
        }
        self.recompute_all();
        true
    }

    /// The same from the Web surface, which knows the open Workspace before the Service sums it up.
    pub fn report_workspace_inbox(&self, account: &AccountIdentity, inbox: WorkspaceInbox) {
        if self.set_workspace_inbox(account, inbox) {
            self.inner.workspaces_reported.notify_one();
            self.workspaces_changed();
        }
    }

    /// The list of Workspaces may be another one now, such as after New Workspace.
    pub fn workspaces_changed(&self) {
        self.inner.workspaces_changed.notify_one();
    }

    /// Resolves once the list of Workspaces may be another one.
    pub(crate) async fn workspaces_may_differ(&self) {
        self.inner.workspaces_changed.notified().await;
    }

    /// Resolves once the Web surface reported.
    pub(crate) async fn workspaces_reported(&self) {
        self.inner.workspaces_reported.notified().await;
    }

    /// What `Next that needs you` opens now.
    #[must_use]
    pub fn next_waiting(&self, front: &InFront) -> Option<WaitingThing> {
        let state = self.lock_state();
        let waiting = project_waiting(&state);
        next_waiting(&waiting.things, state.waiting_cursor.as_ref(), front).cloned()
    }

    /// Like [`Self::next_waiting`], and the next round goes on after it.
    #[must_use]
    pub fn take_next_waiting(&self, front: InFront) -> Option<WaitingThing> {
        let next = {
            let mut state = self.lock_state();
            let waiting = project_waiting(&state);
            let next = next_waiting(&waiting.things, state.waiting_cursor.as_ref(), &front)?;
            state.waiting_cursor = Some(WaitingCursor::new(next, front));
            next.clone()
        };
        self.recompute_all();
        Some(next)
    }
}
