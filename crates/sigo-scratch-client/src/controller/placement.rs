use super::{
    Completion, FilesRootTarget, OpenAsPaneOutcome, Owner, PaneId, Placement, PlacementFailure,
    Reply, ScratchCore, TerminalId,
};

impl Owner {
    pub(super) fn open_as_pane(&mut self, reply: Reply<OpenAsPaneOutcome>) {
        let Some((token, terminal, pane, target)) =
            self.update_core(ScratchCore::begin_open_as_pane).0
        else {
            let _ = reply.send(Ok(OpenAsPaneOutcome::failure(
                None,
                None,
                None,
                String::from("Scratch is not ready to open as a pane."),
            )));
            return;
        };
        let placement = match self.placement_for_target(&target) {
            Ok(placement) => placement,
            Err(message) => {
                self.update_core(|core| core.settle_open_as_pane_failure(token, message.clone()));
                let _ = reply.send(Ok(OpenAsPaneOutcome::failure(
                    Some(&target.space_id),
                    target.tab_id.as_ref(),
                    Some(&terminal),
                    message,
                )));
                return;
            }
        };
        let title = if target.name_hint.is_empty() {
            String::from("Scratch")
        } else {
            target.name_hint
        };
        let split = self.port.split(&placement, terminal.clone(), title);
        self.pending.spawn(async move {
            Completion::Placed {
                token,
                terminal,
                pane,
                placement,
                result: split.await,
                reply,
            }
        });
    }

    pub(super) fn finish_placement(
        &mut self,
        token: u64,
        terminal: TerminalId,
        pane: &PaneId,
        placement: Placement,
        result: Result<PaneId, PlacementFailure>,
        reply: Reply<OpenAsPaneOutcome>,
    ) {
        let new_pane = match result {
            Ok(new_pane) => new_pane,
            Err(failure) => {
                let message = failure.message();
                self.update_core(|core| core.settle_open_as_pane_failure(token, message.clone()));
                let _ = reply.send(Ok(OpenAsPaneOutcome::failure(
                    Some(&placement.space_id),
                    Some(&placement.tab_id),
                    Some(&terminal),
                    message,
                )));
                return;
            }
        };
        let applied = self
            .update_core(|core| core.settle_open_as_pane_success(token, &terminal, pane))
            .0;
        if !applied {
            self.update_core(|core| core.open_as_pane_success_after_stale(&terminal, pane));
        }
        if self
            .port
            .terminal(pane)
            .is_some_and(|mounted| mounted.view_model().terminal_id == terminal)
        {
            self.port.unmount(pane);
            self.port.sync();
        }
        if !applied {
            let _ = reply.send(Ok(OpenAsPaneOutcome::failure(
                Some(&placement.space_id),
                Some(&placement.tab_id),
                Some(&terminal),
                String::from("The Scratch request changed before placement finished."),
            )));
            return;
        }
        let outcome = OpenAsPaneOutcome {
            ok: true,
            space_id: Some(placement.space_id.clone()),
            tab_id: Some(placement.tab_id.clone()),
            pane_id: Some(new_pane.clone()),
            terminal_id: Some(terminal),
            error: String::new(),
            recovery_action: String::new(),
        };
        let reveal = self
            .port
            .reveal(placement, new_pane, token, self.placement_token.subscribe());
        self.pending.spawn(async move {
            reveal.await;
            let _ = reply.send(Ok(outcome));
            Completion::Finished
        });
    }

    fn placement_for_target(&self, target: &FilesRootTarget) -> Result<Placement, String> {
        let scene = self.port.scene().ok_or_else(|| {
            String::from("The Workbench layout is not ready. Reconnect and try again.")
        })?;
        let space_id = target.space_id.clone();
        let space = scene.model.space(&space_id).ok_or_else(|| {
            String::from("Open the target Space in the Workbench, then try Open as pane again.")
        })?;
        let tab = space
            .tabs
            .iter()
            .find(|t| Some(&t.id) == scene.active_tab_id.as_ref())
            .or_else(|| {
                space
                    .tabs
                    .iter()
                    .find(|t| Some(&t.id) == target.tab_id.as_ref())
            })
            .or_else(|| space.tabs.first())
            .ok_or_else(|| {
                String::from(
                    "The target Space has no Tab to split. Create a terminal or Tab first.",
                )
            })?;
        let panes = tab.panes();
        let pane_id = panes
            .iter()
            .find(|p| Some(&p.id) == scene.focused_pane_id.as_ref())
            .or_else(|| {
                panes
                    .iter()
                    .find(|p| Some(&p.id) == target.origin_pane_id.as_ref())
            })
            .or_else(|| panes.first())
            .map(|p| p.id.clone())
            .ok_or_else(|| {
                String::from("The target Tab has no pane to split. Create a terminal first.")
            })?;
        Ok(Placement {
            space_id,
            tab_id: tab.id.clone(),
            pane_id,
        })
    }
}

impl PlacementFailure {
    fn message(&self) -> String {
        String::from(match self {
            Self::TargetChanged => {
                "The layout changed before Scratch could be placed. Select an open pane and try Open as pane again."
            }
            Self::Unconfirmed => {
                "The split could not be confirmed. Reconnect, check the layout, and try Open as pane again."
            }
            Self::Rejected => {
                "Could not open Scratch as a pane. Select an open pane in the target Space and try again."
            }
            Self::PaneMissing => {
                "The split was created, but the new pane could not be located. Check the layout and try again."
            }
        })
    }
}
