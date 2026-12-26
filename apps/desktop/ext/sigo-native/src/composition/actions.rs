use crate::{
    AccountSnapshot, ComputerSnapshot, ComputersSnapshot, ShellError, WebSurfaceSnapshot,
    web_surface,
};
use sigo_shell_client::{FileLink, InboxTarget, TerminalTarget, parse_file_link};
use sigo_types::id::{CoreId, EnvironmentId, PaneId, PreviewWindowId, SpaceId};

use super::CompositionRoot;

impl CompositionRoot {
    pub(crate) async fn select_core(&self, socket: String) -> Result<ComputerSnapshot, ShellError> {
        let computer = self.computer.clone();
        let outcome = self
            .runtime
            .run_tracked(async move { computer.select_core(&socket).await })
            .await??;
        match outcome {
            sigo_environment_client::CoreSelectOutcomeInfo::Selected => {}
            sigo_environment_client::CoreSelectOutcomeInfo::Explicit => {
                return Err(ShellError::Workbench(String::from(
                    "The core socket is configured explicitly. Change that configuration to select another core.",
                )));
            }
            sigo_environment_client::CoreSelectOutcomeInfo::NotFound => {
                return Err(ShellError::Workbench(String::from(
                    "Core socket not found. Check the path and try again.",
                )));
            }
        }
        Ok(self.computer.snapshot())
    }

    pub(crate) fn focus_terminal_pane(&self, pane_id: Option<&PaneId>) {
        if self.web_surface.snapshot().presentation
            == web_surface::WebSurfacePresentation::Workbench
            && let Some(pane_id) = pane_id
        {
            self.workbench.focus_pane_if_present(pane_id);
        }
    }

    pub(crate) async fn sign_in_for_phone(&self, reopen: bool) -> Result<(), ShellError> {
        let account = self.account.clone();
        self.runtime
            .run_tracked(async move {
                if reopen {
                    account.open_browser_again().await
                } else {
                    account.begin_sign_in().await
                }
                .map(|_| ())
            })
            .await?
    }

    pub(crate) fn open_file_link(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        path: &str,
        href: &str,
    ) -> Result<Option<String>, ShellError> {
        match parse_file_link(path, href) {
            Some(FileLink::External(url)) => self.web_surface.handle_link_click(&url)?,
            Some(FileLink::File(path)) => {
                let opened = self.files.open_linked_file(environment_id, core_id, &path);
                return Ok((!opened).then_some(path));
            }
            None => {}
        }
        Ok(None)
    }

    pub(crate) async fn set_files_rail_open(&self, open: bool, space_id: Option<SpaceId>) {
        self.sidebar_chrome.set_files_rail_open(open).await;
        self.files.set_rail_open(open, space_id);
    }

    pub(crate) async fn open_terminal_from_preview(
        &self,
        id: &PreviewWindowId,
    ) -> Result<(), ShellError> {
        let Some((environment_id, terminal)) = self.live_previews.terminal(id) else {
            return Ok(());
        };
        let target = InboxTarget::Terminal(TerminalTarget {
            environment_id,
            core_id: terminal.core_id,
            terminal_id: terminal.terminal_id,
        });
        let inbox = self.inbox.clone();
        self.runtime
            .run_tracked(async move { inbox.open_target_async(&target).await })
            .await??;
        Ok(())
    }

    pub(crate) async fn open_bot_from_preview(
        &self,
        id: &PreviewWindowId,
    ) -> Result<(), ShellError> {
        let Some((environment_id, bot_id)) = self.live_previews.bot(id) else {
            return Ok(());
        };
        let inbox = self.inbox.clone();
        self.runtime
            .run_tracked(async move {
                inbox.open_bot_async(&environment_id, &bot_id).await;
            })
            .await
    }

    pub(crate) fn focus_web(&self, restore_caret: bool) -> WebSurfaceSnapshot {
        let ws = self.web_surface.clone();
        let token = ws.begin_focus_generation();
        self.runtime.spawn_tracked(async move {
            let _ = ws.focus_web_guarded(token, restore_caret).await;
        });
        self.web_surface.snapshot()
    }

    pub(crate) fn focus_pane(&self, pane_id: Option<PaneId>) -> WebSurfaceSnapshot {
        let ws = self.web_surface.clone();
        let token = ws.begin_focus_generation();
        self.runtime.spawn_tracked(async move {
            let _ = ws.focus_pane_guarded(token, pane_id).await;
        });
        self.web_surface.snapshot()
    }

    pub(crate) fn begin_sign_in(&self) -> AccountSnapshot {
        let account = self.account.clone();
        self.runtime.spawn_tracked(async move {
            if let Err(err) = account.begin_sign_in().await {
                tracing::warn!(error = %err, "Desktop sign-in initiation failed");
            }
        });
        self.account.snapshot()
    }

    pub(crate) fn open_browser_again(&self) -> AccountSnapshot {
        let account = self.account.clone();
        self.runtime.spawn_tracked(async move {
            if let Err(err) = account.open_browser_again().await {
                tracing::warn!(error = %err, "failed to reopen sign-in browser URL");
            }
        });
        self.account.snapshot()
    }

    pub(crate) fn cancel_sign_in(&self) -> AccountSnapshot {
        let account = self.account.clone();
        self.runtime.spawn_tracked(async move {
            let _ = account.cancel_sign_in().await;
        });
        self.account.snapshot()
    }

    pub(crate) fn sign_out(&self) -> AccountSnapshot {
        let account = self.account.clone();
        self.runtime.spawn_tracked(async move {
            if let Err(err) = account.sign_out("user_action").await {
                tracing::warn!(error = %err, "desktop sign-out failed");
            }
        });
        self.account.snapshot()
    }

    pub(crate) fn refresh_computers(&self) -> ComputersSnapshot {
        let computers = self.computers.clone();
        self.runtime.spawn_tracked(async move {
            if let Err(err) = computers.refresh_computers().await {
                tracing::debug!(error = %err, "computers refresh deferred");
            }
        });
        self.computers.snapshot()
    }

    pub(crate) fn retry_computer(&self, environment_id: EnvironmentId) -> ComputersSnapshot {
        let computers = self.computers.clone();
        self.runtime.spawn_tracked(async move {
            if let Err(err) = computers.retry_computer(&environment_id).await {
                tracing::debug!(error = %err, "retry computer failed");
            }
        });
        self.computers.snapshot()
    }

    pub(crate) fn confirm_remove_computer(
        &self,
        environment_id: Option<EnvironmentId>,
    ) -> ComputersSnapshot {
        let computers = self.computers.clone();
        self.runtime.spawn_tracked(async move {
            if let Err(err) = computers
                .confirm_remove_computer(environment_id.as_ref())
                .await
            {
                tracing::warn!(error = %err, "confirm remove computer failed");
            }
        });
        self.computers.snapshot()
    }
}
