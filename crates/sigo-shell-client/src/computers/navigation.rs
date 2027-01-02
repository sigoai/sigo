//! An opening request may only commit to the same Environment client that started it.

use super::session::Connection;
use super::{
    ComputerError, ComputerTarget, ComputersManager, ComputersSnapshot, ComputersState,
    DEFAULT_OPEN_FRAME_WAIT_MS, OpenComputerTerminalRequest, OpenComputerTerminalResult, Opening,
};
use sigo_environment_client::{EnvironmentClient, RemoteAccess, TerminalStreamPriority};
use sigo_terminal_client::{
    ControlPhase, GridSize, TerminalAddress, TerminalPane, TerminalPaneConfig, TerminalSession,
};
use sigo_types::id::{EnvironmentId, PaneId, SpaceId, TerminalId};
use std::sync::Arc;
use std::time::Duration;

struct OpenRequest<'a> {
    manager: &'a ComputersManager,
    client: EnvironmentClient,
    environment_id: EnvironmentId,
    ticket: Arc<()>,
    generation: u64,
}

impl Drop for OpenRequest<'_> {
    fn drop(&mut self) {
        let mut state = self.manager.state();
        if state
            .opening
            .as_ref()
            .is_some_and(|opening| Arc::ptr_eq(&opening.ticket, &self.ticket))
        {
            state.opening = None;
            drop(state);
            self.manager.publish_snapshot();
        }
    }
}

impl OpenRequest<'_> {
    fn current<'a>(
        &self,
        state: &'a mut ComputersState,
    ) -> Result<&'a mut super::ComputerSessionEntry, ComputerError> {
        if state
            .opening
            .as_ref()
            .is_some_and(|opening| Arc::ptr_eq(&opening.ticket, &self.ticket))
            && let Some(entry) = state.computers.get_mut(&self.environment_id)
            && entry.connection.matches(&self.client)
            && self.client.snapshot().generation == self.generation
        {
            return Ok(entry);
        }
        Err(ComputerError::Notice(
            "The Computer changed. Choose the terminal again.".into(),
        ))
    }

    async fn session(&self) -> Result<TerminalSession, ComputerError> {
        if let Some(session) = self
            .current(&mut self.manager.state())?
            .connection
            .terminals()
        {
            return Ok(session);
        }
        let created = TerminalSession::connect(&self.client).await?;
        let mut state = self.manager.state();
        let Connection::Attached { terminals, .. } = &mut self.current(&mut state)?.connection
        else {
            return Err(ComputerError::Notice(
                "The Computer disconnected. Connect it again.".into(),
            ));
        };
        Ok(terminals.get_or_insert(created).clone())
    }
}

impl ComputersState {
    pub(super) fn prune_history(&mut self) {
        let previous = self.active().cloned();
        self.history.retain(|target| {
            self.computers
                .get(&target.environment_id)
                .and_then(|entry| entry.connection.pane(&target.pane_id))
                .is_some_and(|pane| {
                    pane.address().terminal_id == target.terminal_id
                        && pane.address().core_id == target.core_id
                })
        });
        self.history_index = previous
            .and_then(|old| self.history.iter().position(|item| item == &old))
            .unwrap_or_else(|| self.history.len().saturating_sub(1));
        if self
            .opening
            .as_ref()
            .is_some_and(|opening| !self.computers.contains_key(&opening.environment_id))
        {
            self.opening = None;
        }
    }

    fn hide_active(&self) {
        if let Some(previous) = self.active()
            && let Some(entry) = self.computers.get(&previous.environment_id)
            && let Some(pane) = entry.connection.pane(&previous.pane_id)
        {
            pane.set_visible(false);
            pane.set_focused(false);
        }
    }

    fn record(&mut self, next: ComputerTarget) {
        if self.active() == Some(&next) {
            return;
        }
        self.history.truncate(self.history_index.saturating_add(1));
        self.history.push(next);
        self.history_index = self.history.len().saturating_sub(1);
    }
}

impl ComputersManager {
    fn begin_open(&self, environment_id: &EnvironmentId) -> Result<OpenRequest<'_>, ComputerError> {
        let mut state = self.state();
        let entry = state.computers.get(environment_id).ok_or_else(|| {
            ComputerError::Workbench(format!("computer not found: {environment_id}"))
        })?;
        if !entry.origin.is_local() && entry.access != RemoteAccess::Online {
            return Err(ComputerError::Workbench(format!(
                "computer {} is not online ({})",
                entry.name,
                entry.status().label()
            )));
        }
        let client = entry.connection.client().ok_or_else(|| {
            ComputerError::Workbench(format!(
                "computer {environment_id} has no active connection"
            ))
        })?;
        let ticket = Arc::new(());
        state.opening = Some(Opening {
            environment_id: environment_id.clone(),
            ticket: Arc::clone(&ticket),
        });
        drop(state);
        self.publish_snapshot();
        Ok(OpenRequest {
            manager: self,
            generation: client.snapshot().generation,
            client,
            environment_id: environment_id.clone(),
            ticket,
        })
    }

    /// Open a terminal without replacing the previous pane before the first frame.
    pub async fn open_terminal(
        &self,
        req: OpenComputerTerminalRequest,
    ) -> Result<OpenComputerTerminalResult, ComputerError> {
        let opening = self.begin_open(&req.environment_id)?;
        let catalog = opening.client.get_catalog().await?;
        if catalog.environment_id != req.environment_id {
            return Err(ComputerError::Notice(
                "The Computer changed. Reopen the computer and choose the terminal again.".into(),
            ));
        }
        opening.current(&mut self.state())?.catalog = Some(catalog.clone());
        let target = if let Some(cid) = &req.core_id {
            catalog.targets.iter().find(|t| &t.id == cid)
        } else {
            catalog
                .targets
                .iter()
                .find(|t| t.status == "ready")
                .or_else(|| catalog.targets.first())
        }
        .ok_or_else(|| {
            ComputerError::Workbench(format!(
                "no core target available on {}",
                req.environment_id
            ))
        })?;
        let (space_id, terminal_id) =
            resolve_space_and_terminal(target, &req).ok_or_else(|| {
                ComputerError::Workbench(format!(
                    "no terminal available on computer {}",
                    req.environment_id
                ))
            })?;
        let pane_id = if let Some(pane) = req.pane_id {
            pane
        } else {
            format!("remote-{}-{terminal_id}", req.environment_id)
                .parse::<PaneId>()
                .map_err(|_| {
                    ComputerError::InvalidIntent(
                        "Reopen the computer and choose the terminal again.".into(),
                    )
                })?
        };
        let address = TerminalAddress {
            environment_id: req.environment_id.clone(),
            core_id: target.id.clone(),
            terminal_id: terminal_id.clone(),
        };
        let session = opening.session().await?;
        let pane = if let Some(existing) = session.pane(&pane_id) {
            if existing.address() != &address {
                return Err(ComputerError::InvalidIntent(
                    "That pane now shows another terminal. Choose the terminal again.".into(),
                ));
            }
            existing
        } else {
            let mut cfg = TerminalPaneConfig::new(
                pane_id.clone(),
                address,
                req.cols
                    .zip(req.rows)
                    .map(|(cols, rows)| GridSize::new(cols, rows)),
            );
            cfg.visible = false;
            cfg.focused = false;
            session.mount_pane(cfg, TerminalStreamPriority::Interactive)?
        };

        let wait_ms = req
            .wait_for_first_frame_ms
            .unwrap_or(DEFAULT_OPEN_FRAME_WAIT_MS);
        let deadline = tokio::time::Instant::now() + Duration::from_millis(wait_ms);
        if !pane.awaits_first_mount() {
            wait_for_control_state(&pane, deadline, |state| {
                !matches!(state, ControlPhase::Mounting | ControlPhase::Unmounted)
            })
            .await;
        }
        {
            let mut state = self.state();
            let entry = opening.current(&mut state)?;
            if !entry.origin.is_local() && entry.access != RemoteAccess::Online {
                return Err(ComputerError::Notice(
                    "The Computer disconnected. Connect it again.".into(),
                ));
            }
            state.hide_active();
            pane.set_visible(true);
            pane.set_focused(true);
            state.opening = None;
            state.record(ComputerTarget {
                environment_id: req.environment_id.clone(),
                core_id: target.id.clone(),
                space_id,
                pane_id: pane_id.clone(),
                terminal_id: terminal_id.clone(),
            });
        }
        let snapshot = self.publish_snapshot();
        if req.take_control {
            pane.request_take();
            if !pane.awaits_first_mount() {
                wait_for_control_state(&pane, deadline, |state| state == ControlPhase::Controlled)
                    .await;
            }
        }
        let vm = pane.view_model();
        Ok(OpenComputerTerminalResult {
            environment_id: req.environment_id,
            core_id: target.id.clone(),
            terminal_id,
            pane_id,
            control_state: vm.control_state.label().to_owned(),
            output_bytes: vm.output_bytes,
            snapshot,
        })
    }

    pub fn history_back(&self) -> Result<ComputersSnapshot, ComputerError> {
        self.navigate_history(-1)
    }

    pub fn history_forward(&self) -> Result<ComputersSnapshot, ComputerError> {
        self.navigate_history(1)
    }

    fn navigate_history(&self, delta: isize) -> Result<ComputersSnapshot, ComputerError> {
        {
            let mut state = self.state();
            let (index, pane) = state
                .history_index
                .checked_add_signed(delta)
                .and_then(|index| {
                    let target = state.history.get(index)?;
                    let pane = state
                        .computers
                        .get(&target.environment_id)?
                        .connection
                        .pane(&target.pane_id)?;
                    Some((index, pane))
                })
                .ok_or_else(|| {
                    ComputerError::InvalidIntent(
                        "no cross-computer history entry in that direction".into(),
                    )
                })?;
            state.opening = None;
            state.hide_active();
            pane.set_visible(true);
            pane.set_focused(true);
            pane.request_take();
            state.history_index = index;
        }
        Ok(self.publish_snapshot())
    }
}

/// Waits until the pane's control state satisfies `reached`, or until `deadline`.
async fn wait_for_control_state(
    pane: &TerminalPane,
    deadline: tokio::time::Instant,
    reached: impl Fn(ControlPhase) -> bool,
) {
    let mut view = pane.subscribe_view_model();
    let settled = view.wait_for(|model| reached(model.control_state));
    let _ = tokio::time::timeout_at(deadline, settled).await;
}

fn resolve_space_and_terminal(
    target: &sigo_environment_client::CatalogTargetInfo,
    request: &OpenComputerTerminalRequest,
) -> Option<(Option<SpaceId>, TerminalId)> {
    let requested_space = request.space_id.as_ref();
    if let Some(tid) = request.terminal_id.as_ref() {
        let space_id = target
            .spaces
            .iter()
            .find(|s| {
                s.tabs
                    .iter()
                    .any(|tab| tab.panes.iter().any(|p| &p.terminal_id == tid))
            })
            .map(|s| s.id.clone())
            .or_else(|| requested_space.cloned());
        return Some((space_id, tid.to_owned()));
    }
    if let Some(sid) = requested_space {
        let space = target.spaces.iter().find(|s| &s.id == sid)?;
        // A link can outlive its tab. The Space is still there.
        let tab = request
            .tab_id
            .as_ref()
            .and_then(|id| space.tabs.iter().find(|t| &t.id == id))
            .or_else(|| space.tabs.first())?;
        return Some((
            Some(space.id.clone()),
            tab.panes.first()?.terminal_id.clone(),
        ));
    }
    if let Some(space) = target.spaces.first()
        && let Some(tid) = space
            .tabs
            .first()
            .and_then(|tab| tab.panes.first())
            .map(|p| p.terminal_id.clone())
    {
        return Some((Some(space.id.clone()), tid));
    }
    target
        .terminals
        .iter()
        .find(|t| t.state == "live")
        .or_else(|| target.terminals.first())
        .map(|t| (None, t.terminal_id.clone()))
}

#[cfg(test)]
mod tests {
    use super::{OpenComputerTerminalRequest, resolve_space_and_terminal};
    use crate::deep_link::{Navigation, parse_workbench_deep_link};
    use sigo_environment_client::{
        CatalogPaneInfo, CatalogSpaceInfo, CatalogTabInfo, CatalogTargetInfo,
    };

    fn request(link: &str) -> OpenComputerTerminalRequest {
        let local = "here".parse().unwrap();
        let Navigation::Remote(request) = parse_workbench_deep_link(link)
            .unwrap()
            .navigation(Some(&local))
        else {
            panic!()
        };
        request
    }

    #[test]
    fn a_remote_space_opens_when_the_tab_of_the_link_was_closed() {
        let target = CatalogTargetInfo {
            id: "core".parse().unwrap(),
            name: String::new(),
            socket_path: String::new(),
            status: "ready".into(),
            terminals: vec![],
            spaces: vec![CatalogSpaceInfo {
                id: "sp-2".parse().unwrap(),
                name: "Space".into(),
                checkout_directory: String::new(),
                tabs: vec![CatalogTabInfo {
                    id: "tb-2".parse().unwrap(),
                    name: "Main".into(),
                    panes: vec![CatalogPaneInfo {
                        id: "p".parse().unwrap(),
                        name: String::new(),
                        terminal_id: "t2".parse().unwrap(),
                    }],
                }],
            }],
        };
        let link = "sigo://workbench/computers/other/spaces/core/sp-2";
        for query in ["", "?tab=tb-2", "?tab=closed"] {
            let request = request(&format!("{link}{query}"));
            let (space, terminal) = resolve_space_and_terminal(&target, &request).unwrap();
            assert_eq!(space.unwrap().as_str(), "sp-2");
            assert_eq!(terminal.as_str(), "t2");
        }
    }
}
