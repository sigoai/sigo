//! Read the sidebar projections used by layout actions, without retaining the app.

use super::{LayoutTarget, terminal_at};
use crate::{SidebarInboxSlice, SidebarSpacesSlice, SliceReceiver, WorkbenchProjection};
use sigo_types::id::{CoreId, EnvironmentId, TerminalId};

pub struct LayoutSidebar {
    spaces: SliceReceiver<SidebarSpacesSlice>,
    inbox: SliceReceiver<SidebarInboxSlice>,
}

impl LayoutSidebar {
    pub fn new(projection: &WorkbenchProjection) -> Self {
        Self {
            spaces: projection.subscribe_sidebar_spaces(),
            inbox: projection.subscribe_sidebar_inbox(),
        }
    }

    pub fn inbox(&self) -> SidebarInboxSlice {
        self.inbox.borrow_clone()
    }

    /// The Computer that the sidebar lists while a Space of another one is in front.
    pub fn computer_shown_instead(&self) -> Option<EnvironmentId> {
        let sidebar = self.spaces.borrow_clone();
        sidebar
            .shown_environment_id
            .filter(|shown| Some(shown) != sidebar.active_environment_id.as_ref())
    }

    /// What the sidebar calls a terminal: the name it was given, else the title of its agent, else
    /// its own title.
    pub fn title_on_screen(&self, at: &LayoutTarget, terminal_id: &TerminalId) -> Option<String> {
        let sidebar = self.spaces.borrow_clone();
        let row = sidebar
            .computers
            .iter()
            .filter(|computer| computer.environment_id == at.environment_id)
            .flat_map(|computer| &computer.spaces)
            .flat_map(|space| &space.terminals)
            .find(|row| &row.terminal_id == terminal_id && row.core_id == at.core_id)?;
        if let Some(name) = &row.given_name {
            return Some(name.clone());
        }
        let agents = self.inbox().entries;
        agents
            .into_iter()
            .find(|agent| terminal_at(at, agent) == Some(terminal_id))
            .map(|agent| agent.title)
            .filter(|title| !title.is_empty())
            .or_else(|| (row.title != terminal_id.as_str()).then(|| row.title.clone()))
    }

    pub fn agents(
        &self,
        environment_id: Option<EnvironmentId>,
        core_id: &CoreId,
    ) -> impl Fn(&TerminalId) -> bool {
        let sidebar = self.spaces.borrow_clone();
        move |terminal_id: &TerminalId| {
            sidebar
                .computers
                .iter()
                .filter(|computer| Some(&computer.environment_id) == environment_id.as_ref())
                .flat_map(|computer| &computer.spaces)
                .flat_map(|space| &space.terminals)
                .any(|terminal| {
                    terminal.is_agent
                        && &terminal.terminal_id == terminal_id
                        && &terminal.core_id == core_id
                })
        }
    }
}
