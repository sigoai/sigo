use super::labels::ApprovalState;
use super::run;
use nsh_core::prelude::{PropEnum, module};
pub(crate) mod lending;
pub(crate) mod snapshot;

use crate::binding_id::JsId;
use crate::composition::root;
use crate::{
    HandoffStateVm, InboxJumpResultVm, InboxTargetVm, ShellError, TerminalTargetVm,
    operation_approvals,
};
use lending::{LendOutcome, LendableVm};
use nsh_core::prelude::ModuleCx;
use sigo_types::id::{ApprovalRequestId, BotId, DeviceId, EnvironmentId, OperationId};
use snapshot::{InFrontVm, NextNameVm, NextStopVm};

#[derive(PropEnum)]
pub enum InboxMark {
    Read,
    Unread,
    Snooze,
    Unsnooze,
    Mute,
    Unmute,
    Pin,
    Unpin,
}

#[derive(PropEnum)]
pub enum ApprovalDecision {
    Approve,
    Decline,
}

/// Dedicated Inbox and agent-attention bridge exposed to TSX via `import { SigoInbox } from "sigo-native"`.
///
/// Only actions: the window reads the items of every Computer from `SigoProjection.sidebarInbox()`
/// (SIGO-1104).
#[module]
pub struct SigoInbox;

#[module]
impl SigoInbox {
    /// Opens the next thing that waits, each where it is answered, round and round (decision 0227).
    pub async fn open_next(front: InFrontVm) -> Result<NextStopVm, ShellError> {
        run(|active| async move { active.inbox.open_next(front.into()).await }).await?
    }

    /// What `open_next` would open, for `Next: <name>`.
    pub fn next_waiting(front: InFrontVm) -> Result<Option<NextNameVm>, ShellError> {
        Ok(root()?.inbox.next_waiting(&front.into()))
    }

    /// Approves one device using the code and expiry shown in the Inbox.
    pub async fn approve_device(
        environment_id: JsId<EnvironmentId>,
        device_id: JsId<DeviceId>,
        code: String,
        expires_at_ms: i64,
    ) -> Result<bool, ShellError> {
        run(|active| async move {
            active
                .inbox
                .approve_device(
                    environment_id.into_inner(),
                    device_id.into_inner(),
                    code,
                    expires_at_ms,
                )
                .await
        })
        .await?
    }

    /// Decides an operation approval on the Computer that asked, and returns the state its Host
    /// reports. Fails without sending anything when that Computer is not connected.
    pub async fn decide_operation_approval(
        environment_id: JsId<EnvironmentId>,
        request_id: JsId<ApprovalRequestId>,
        decision: ApprovalDecision,
    ) -> Result<ApprovalState, ShellError> {
        run(|active| async move {
            operation_approvals::decide(
                &active.computers,
                environment_id.as_ref(),
                request_id.as_ref(),
                decision.js_name(),
            )
            .await
            .map(Into::into)
        })
        .await?
    }

    /// Opens an Inbox item: a terminal's pane (or Terminal Peek if unplaced), a Bot's page, or the card of a Local Task.
    pub async fn open_entry(target: InboxTargetVm) -> Result<InboxJumpResultVm, ShellError> {
        run(|active| async move { active.inbox.open_target_async(&target.into()).await }).await?
    }

    /// Ends the program of a terminal, wherever it runs, and takes its entry out of the list.
    pub async fn end_terminal(target: TerminalTargetVm) -> Result<(), ShellError> {
        run(|active| async move { active.inbox.end_terminal_async(&target.into()).await }).await?
    }

    /// Says whether a terminal can be lent, and to which Bots. It changes nothing.
    pub async fn check_lendable(target: TerminalTargetVm) -> Result<LendableVm, ShellError> {
        run(|active| async move { active.inbox.check_lendable(&target.into()).await }).await?
    }

    /// Lends a terminal. The same operation lends once, so it can be sent again after `unconfirmed`.
    pub async fn lend_terminal(
        target: TerminalTargetVm,
        bot_id: JsId<BotId>,
        operation_id: JsId<OperationId>,
    ) -> Result<LendOutcome, ShellError> {
        run(|active| async move {
            active
                .inbox
                .lend_terminal(&target.into(), bot_id.as_ref(), operation_id.as_ref())
                .await
        })
        .await
    }

    /// Takes a Lent terminal back. Rejects with what to do when the Computer did not confirm it.
    pub async fn take_back_terminal(
        target: TerminalTargetVm,
        operation_id: JsId<OperationId>,
    ) -> Result<(), ShellError> {
        run(|active| async move {
            active
                .inbox
                .take_back_terminal(&target.into(), operation_id.as_ref())
                .await
        })
        .await?
    }

    /// Deletes a Bot with what it runs, and closes its page.
    pub async fn delete_bot(
        environment_id: JsId<EnvironmentId>,
        bot_id: JsId<BotId>,
    ) -> Result<(), ShellError> {
        run(|active| async move {
            active
                .inbox
                .delete_bot_async(environment_id.as_ref(), bot_id.as_ref())
                .await
        })
        .await?
    }

    /// Applies an Environment-side mark to a terminal's entry (`read`, `unread`, `snooze`, `unsnooze`, `mute`,
    /// `unmute`, `pin`, `unpin`).
    pub async fn mark_terminal(
        target: TerminalTargetVm,
        action: InboxMark,
    ) -> Result<(), ShellError> {
        run(|active| async move {
            active
                .inbox
                .mark_terminal_async(&target.into(), action.js_name())
                .await
        })
        .await?
    }

    /// Returns the current Desktop handoff controller snapshot (`DP-051`).
    pub fn handoff_state(_cx: &mut ModuleCx) -> Result<HandoffStateVm, ShellError> {
        Ok(root()?.handoff.snapshot())
    }
}
