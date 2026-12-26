//! What closing a pane, a tab or a Space leads to: one question while an agent in it is busy, and
//! the end of its programs once nobody can undo it any more (decision 0184).

pub use crate::bindings::layout::snapshot::CloseQuestionVm;
use sigo_environment_client::EnvironmentClient;
use sigo_layout_client::LayoutClient;
use sigo_shell_client::{CloseKind, CloseQuestion, CloseQuestions, SliceReceiver};
use sigo_types::id::TerminalId;
use tokio::task::JoinSet;

use super::{LayoutController, LayoutShellIntent, LayoutTarget};
use crate::state::ShellError;

impl From<&CloseQuestion> for CloseQuestionVm {
    fn from(question: &CloseQuestion) -> Self {
        Self {
            seq: question.seq,
            kind: match question.kind {
                CloseKind::Pane => crate::bindings::labels::CloseTarget::Pane,
                CloseKind::Tab => crate::bindings::labels::CloseTarget::Tab,
                CloseKind::Space => crate::bindings::labels::CloseTarget::Space,
            },
            name: question.name.clone(),
            working: question.working.clone(),
            waiting: question.waiting.clone(),
        }
    }
}

impl LayoutController {
    fn close_questions(&self) -> std::sync::MutexGuard<'_, CloseQuestions> {
        self.inner
            .close_questions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(super) fn close_question(&self) -> Option<CloseQuestionVm> {
        self.close_questions().question().map(Into::into)
    }

    pub(super) fn ask_before_closing(
        &self,
        intent: LayoutShellIntent,
    ) -> Result<Option<LayoutShellIntent>, ShellError> {
        let front = self
            .active_layout()
            .map(|(at, _, client)| (at, client.snapshot()));
        let agents = self
            .inner
            .sidebar_inbox
            .get()
            .map(SliceReceiver::borrow_clone)
            .unwrap_or_default();
        self.close_questions()
            .check(
                intent,
                front.as_ref().map(|(at, view)| (at, view)),
                &agents.entries,
            )
            .map_err(|error| ShellError::Notice(error.to_string()))
    }

    /// Ends the programs of the closes that nobody can undo any more.
    pub(super) fn end_closed_programs(
        &self,
        at: LayoutTarget,
        env: EnvironmentClient,
        client: LayoutClient,
    ) {
        let Some(spawner) = self.inner.spawner.get() else {
            return;
        };
        let terminals = client.start_ending();
        if terminals.is_empty() {
            return;
        }
        let controller = self.clone();
        spawner.spawn_tracked(async move {
            let mut ending = JoinSet::new();
            for terminal_id in terminals {
                let (env, at) = (env.clone(), at.clone());
                ending.spawn(async move {
                    let ended = env
                        .end_terminal(&at.environment_id, &at.core_id, &terminal_id)
                        .await;
                    ended
                        .inspect_err(|error| tracing::warn!(%error, "A closed program did not end"))
                        .is_err()
                        .then_some(terminal_id)
                });
            }
            let failed: Vec<TerminalId> = ending.join_all().await.into_iter().flatten().collect();
            if !failed.is_empty() {
                client.ending_failed(&failed);
                controller.reconcile_and_publish().await;
            }
        });
    }
}
