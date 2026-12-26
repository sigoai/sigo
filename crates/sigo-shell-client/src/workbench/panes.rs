use super::{ActiveCatalog, Workbench, WorkbenchError};
use sigo_environment_client::{
    CreateTerminalSpec, EnvironmentClient, LayoutEditOutcome, TerminalStreamPriority,
};
use sigo_terminal_client::{
    GridSize, OptionAsAlt, TerminalAddress, TerminalFontSettings, TerminalPane, TerminalPaneConfig,
};
use sigo_types::id::{CoreId, EnvironmentId, PaneId, TerminalId};
use std::sync::Arc;

/// Terminal mounting is keyed by the selected Computer and core. An alias is never a layout ID.
pub struct MountPane {
    pub pane_id: PaneId,
    pub requested_terminal: Option<TerminalId>,
    pub grid: Option<GridSize>,
    pub visible: bool,
    pub focused: bool,
}

impl Workbench {
    pub fn apply_font(&self, font: &TerminalFontSettings) {
        if let Some(session) = self.front().streams.session() {
            session.terminals.set_font_all(font);
        }
    }

    pub fn apply_option_as_alt(&self, mode: OptionAsAlt) {
        if let Some(session) = self.front().streams.session() {
            session.terminals.set_option_as_alt_all(mode);
        }
    }

    #[must_use]
    pub fn resolve_pane_id(&self, pane_id: &PaneId) -> PaneId {
        let front = self.front();
        if front
            .streams
            .session()
            .is_some_and(|session| session.terminals.pane(pane_id).is_some())
        {
            return pane_id.clone();
        }
        let index = pane_id
            .as_str()
            .strip_prefix("pane-")
            .and_then(|rest| rest.parse::<usize>().ok());
        index
            .and_then(|index| {
                front
                    .streams
                    .session()?
                    .order
                    .iter()
                    .filter(|id| !(self.inner.is_overlay)(id))
                    .nth(index)
            })
            .cloned()
            .unwrap_or_else(|| pane_id.clone())
    }

    #[must_use]
    pub fn terminal_pane(&self, pane_id: &PaneId) -> Option<Arc<TerminalPane>> {
        let resolved = self.resolve_pane_id(pane_id);
        self.front().streams.session()?.terminals.pane(&resolved)
    }

    #[must_use]
    pub fn pane_showing(&self, address: &TerminalAddress) -> Option<Arc<TerminalPane>> {
        self.front()
            .streams
            .session()?
            .terminals
            .panes()
            .into_iter()
            .find(|pane| pane.address() == address)
    }

    pub fn require_pane(&self, pane_id: &PaneId) -> Result<Arc<TerminalPane>, WorkbenchError> {
        self.terminal_pane(pane_id)
            .ok_or_else(|| WorkbenchError::PaneNotFound(pane_id.clone()))
    }

    pub async fn mount(&self, request: MountPane) -> Result<(), WorkbenchError> {
        let env = self.front_environment()?;
        let epoch = self.connected_core().map(|handle| handle.epoch);
        self.ensure_session(&env).await?;
        let address = self
            .resolve_terminal_target(&env, request.requested_terminal.as_ref())
            .await?;
        self.mount_on(&env, epoch, address, request)
    }

    pub async fn mount_layout_pane(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        pane_id: PaneId,
        terminal_id: TerminalId,
        visible: bool,
    ) -> Result<(), WorkbenchError> {
        let handle = self
            .connected_core()
            .filter(|handle| &handle.environment_id == environment_id && &handle.core_id == core_id)
            .ok_or(WorkbenchError::TargetChanged)?;
        self.ensure_session(&handle.env).await?;
        let address = TerminalAddress {
            environment_id: environment_id.clone(),
            core_id: core_id.clone(),
            terminal_id,
        };
        self.mount_on(
            &handle.env,
            Some(handle.epoch),
            address,
            MountPane {
                pane_id,
                requested_terminal: None,
                grid: None,
                visible,
                focused: false,
            },
        )
    }

    pub(super) fn mount_fallback(
        &self,
        env: &EnvironmentClient,
        address: TerminalAddress,
    ) -> Result<(), WorkbenchError> {
        let epoch = self.connected_core().map(|handle| handle.epoch);
        self.mount_on(
            env,
            epoch,
            address,
            MountPane {
                pane_id: PaneId::from_static("pane-0"),
                requested_terminal: None,
                grid: None,
                visible: true,
                focused: true,
            },
        )
    }

    fn mount_on(
        &self,
        env: &EnvironmentClient,
        epoch: Option<u64>,
        address: TerminalAddress,
        request: MountPane,
    ) -> Result<(), WorkbenchError> {
        let mut front = self.front();
        let current = self.connected_core();
        if current.as_ref().map(|handle| handle.epoch) != epoch
            || !self.inner.window_demand.is_open()
        {
            return Err(WorkbenchError::TargetChanged);
        }
        let session = front
            .streams
            .session_mut()
            .filter(|session| session.env.same_client(env))
            .ok_or(WorkbenchError::TargetChanged)?;
        let settings = self.interactions().settings();
        let mut config = TerminalPaneConfig::new(request.pane_id.clone(), address, request.grid);
        config.is_remote_machine = current.is_some_and(|core| {
            core.location.is_machine() && core.core_id == config.address.core_id
        });
        config.visible = request.visible;
        config.focused = request.focused;
        config.font = settings.font_settings();
        let priority = if request.focused {
            TerminalStreamPriority::Interactive
        } else {
            TerminalStreamPriority::Background
        };
        let pane = session.terminals.mount_pane(config, priority)?;
        pane.set_option_as_alt(settings.option_as_alt_mode());
        if !session.order.contains(&request.pane_id) {
            session.order.push(request.pane_id);
        }
        Ok(())
    }

    async fn resolve_terminal_target(
        &self,
        env: &EnvironmentClient,
        requested: Option<&TerminalId>,
    ) -> Result<TerminalAddress, WorkbenchError> {
        let selected = self.connected_core();
        let cached = self.front().catalog.clone().filter(|catalog| {
            !catalog.terminals.is_empty()
                && requested.is_none_or(|id| catalog.terminals.iter().any(|(tid, ..)| tid == id))
                && selected.as_ref().is_none_or(|handle| {
                    handle.environment_id == catalog.environment_id
                        && handle.core_id == catalog.core_id
                })
        });
        let catalog = if let Some(cached) = cached {
            cached
        } else {
            let fresh = env.get_catalog().await?;
            let target = match &selected {
                Some(handle) => fresh
                    .targets
                    .iter()
                    .find(|target| target.id == handle.core_id),
                None => fresh
                    .targets
                    .iter()
                    .find(|target| target.status == "ready")
                    .or_else(|| fresh.targets.first()),
            }
            .ok_or(WorkbenchError::NoCore)?;
            let catalog = ActiveCatalog::from_target(fresh.environment_id, target);
            let mut front = self.front();
            if self.connected_core().as_ref().map(|handle| handle.epoch)
                != selected.as_ref().map(|handle| handle.epoch)
                || !front
                    .streams
                    .session()
                    .is_some_and(|session| session.env.same_client(env))
            {
                return Err(WorkbenchError::TargetChanged);
            }
            front.catalog = Some(catalog.clone());
            catalog
        };
        let terminal_id = if let Some(wanted) = requested {
            catalog
                .terminals
                .iter()
                .find(|(id, name, ..)| id == wanted || name == wanted.as_str())
                .map_or_else(|| wanted.clone(), |(id, ..)| id.clone())
        } else {
            catalog.fallback().ok_or(WorkbenchError::NoTerminal)?
        };
        Ok(TerminalAddress {
            environment_id: catalog.environment_id,
            core_id: catalog.core_id,
            terminal_id,
        })
    }

    pub fn unmount_pane(&self, pane_id: &PaneId) -> Result<PaneId, WorkbenchError> {
        let resolved = self.resolve_pane_id(pane_id);
        let mut front = self.front();
        let session = front
            .streams
            .session_mut()
            .ok_or_else(|| WorkbenchError::PaneNotFound(pane_id.clone()))?;
        session.terminals.unmount_pane(&resolved)?;
        session.order.retain(|id| id != &resolved);
        Ok(resolved)
    }

    pub fn focus_pane(&self, pane_id: &PaneId) -> Result<(), WorkbenchError> {
        let resolved = self.resolve_pane_id(pane_id);
        let front = self.front();
        let session = front
            .streams
            .session()
            .filter(|session| session.terminals.pane(&resolved).is_some())
            .ok_or_else(|| WorkbenchError::PaneNotFound(pane_id.clone()))?;
        for pane in session.terminals.panes() {
            let focused = pane.pane_id() == &resolved;
            pane.set_focused(focused);
            if focused {
                self.interactions()
                    .sync_pane_security(true, pane.is_password_input());
            }
        }
        Ok(())
    }

    pub fn unmount_fallback_panes_for_terminal(&self, terminal_id: &TerminalId) {
        let mut front = self.front();
        let Some(session) = front.streams.session_mut() else {
            return;
        };
        let to_remove: Vec<PaneId> = session
            .terminals
            .panes()
            .into_iter()
            .filter(|pane| {
                pane.pane_id().as_str().starts_with("pane-")
                    && &pane.view_model().terminal_id == terminal_id
            })
            .map(|pane| pane.pane_id().clone())
            .collect();
        for id in to_remove {
            if session.terminals.unmount_pane(&id).is_ok() {
                session.order.retain(|pane| pane != &id);
            }
        }
    }

    pub fn leave_terminal_view(&self) {
        let mut front = self.front();
        if let Some(session) = front.streams.session_mut() {
            session.terminals.release_all_mounts();
            session.order.clear();
        }
    }

    pub fn set_all_pane_input_gated(&self, gated: bool) {
        if !self.front_is_elsewhere()
            && let Some(session) = self.front().streams.session()
        {
            session.terminals.set_all_input_gated(gated);
        }
    }

    #[must_use]
    pub fn active_viewers_label(&self) -> Option<String> {
        self.front()
            .streams
            .session()?
            .terminals
            .active_viewers_label()
    }

    pub fn attend_pane(&self, pane_id: &PaneId) {
        if let Some(pane) = self.terminal_pane(pane_id) {
            pane.request_take();
        }
    }

    pub fn take_input_refusal(&self, visible: &[PaneId]) -> bool {
        visible.iter().any(|id| {
            self.terminal_pane(id)
                .is_some_and(|pane| pane.take_input_refusal())
        })
    }

    pub async fn create_local_terminal(
        &self,
        command: Option<String>,
        name: Option<String>,
    ) -> Result<(), WorkbenchError> {
        let env = self.require_env()?;
        let catalog = env.get_catalog().await?;
        let target = catalog
            .targets
            .iter()
            .find(|target| target.status == "ready")
            .or_else(|| catalog.targets.first())
            .ok_or(WorkbenchError::NoCreationTarget)?;
        let tab_space_id = target.spaces.first().map(|space| space.id.clone());
        let layout = env.read_layout(&target.id).await?;
        let spec = CreateTerminalSpec {
            intent_id: uuid::Uuid::new_v4()
                .to_string()
                .parse()
                .map_err(|_| WorkbenchError::InvalidCreation)?,
            space_name: tab_space_id.is_none().then(|| String::from("Local")),
            folder: None,
            tab_space_id,
            worktree: None,
            command,
            name,
        };
        match env
            .create_terminal(&target.id, layout.version, spec)
            .await?
        {
            LayoutEditOutcome::Settled { .. } => {
                let updated = env.get_catalog().await?;
                if let Some(newest) = updated
                    .targets
                    .iter()
                    .find(|core| core.id == target.id)
                    .and_then(|core| core.terminals.last())
                {
                    let pane_idx = self
                        .front()
                        .streams
                        .session()
                        .map_or(0, |session| session.order.len());
                    let pane_id: PaneId = format!("pane-{pane_idx}")
                        .parse()
                        .map_err(|_| WorkbenchError::InvalidPane)?;
                    self.mount(MountPane {
                        pane_id: pane_id.clone(),
                        requested_terminal: Some(newest.terminal_id.clone()),
                        grid: None,
                        visible: true,
                        focused: true,
                    })
                    .await?;
                    self.attend_pane(&pane_id);
                }
                Ok(())
            }
            LayoutEditOutcome::Conflict { current_version } => {
                Err(WorkbenchError::Conflict(current_version))
            }
            LayoutEditOutcome::Rejected { code } => Err(WorkbenchError::Rejected(code)),
        }
    }
}
