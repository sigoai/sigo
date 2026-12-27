pub(crate) mod snapshot;

use crate::binding_id::JsId;
use crate::composition::root;
use crate::sidebar_chrome::Fold;
use crate::{ShellError, SidebarChromeSnapshot};
use nsh_core::prelude::{ModuleCx, Signal, module, signal, spawn};
use sigo_types::id::{BotId, CoreId, EnvironmentId};

/// The sidebar, the folded Computers and the hidden Bots, exposed to TSX via
/// `import { SigoSidebarChrome } from "sigo-native"` (SIGO-1212).
#[module]
pub struct SigoSidebarChrome;

#[module]
impl SigoSidebarChrome {
    /// Returns a read-only equality-checked accessor for what the person chose.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<SidebarChromeSnapshot> {
        let Ok(active) = root() else {
            return signal(SidebarChromeSnapshot::default());
        };
        let mut rx = active.sidebar_chrome.subscribe();
        let sig = signal(SidebarChromeSnapshot::from(&*rx.borrow_and_update()));
        drop(spawn(async move {
            while rx.changed().await.is_ok() {
                let next = SidebarChromeSnapshot::from(&*rx.borrow_and_update());
                sig.set(next);
            }
        }));
        sig
    }

    /// Hides or shows the sidebar.
    pub async fn toggle_sidebar() -> Result<(), ShellError> {
        root()?.sidebar_chrome.toggle_sidebar().await;
        Ok(())
    }

    /// Opens or folds one Computer, in place of what the sidebar would do by itself.
    pub async fn set_computer_open(
        environment_id: JsId<EnvironmentId>,
        open: bool,
    ) -> Result<(), ShellError> {
        root()?
            .sidebar_chrome
            .set_computer_fold(environment_id.as_ref(), Fold::from_open(open))
            .await;
        Ok(())
    }

    /// Opens or folds one Remote machine of a Computer.
    pub async fn set_machine_open(
        environment_id: JsId<EnvironmentId>,
        machine_id: JsId<CoreId>,
        open: bool,
    ) -> Result<(), ShellError> {
        root()?
            .sidebar_chrome
            .set_machine_fold(
                environment_id.as_ref(),
                machine_id.as_ref(),
                Fold::from_open(open),
            )
            .await;
        Ok(())
    }

    /// Lists one Computer in the sidebar, until the person goes to a Space of another.
    pub async fn show_computer(environment_id: JsId<EnvironmentId>) -> Result<(), ShellError> {
        let active = root()?;
        let environment_id = environment_id.as_ref();
        let filter = active.projection.workbench().filter_for(environment_id);
        active
            .sidebar_chrome
            .show_computer(filter, environment_id)
            .await;
        Ok(())
    }

    /// Lists every Computer in the sidebar.
    pub async fn show_all_computers() -> Result<(), ShellError> {
        root()?.sidebar_chrome.show_all_computers().await;
        Ok(())
    }

    /// Leaves a Bot out of the sidebar; its Computer does not learn of it.
    pub async fn hide_bot(bot_id: JsId<BotId>) -> Result<(), ShellError> {
        root()?.sidebar_chrome.hide_bot(bot_id.as_ref()).await;
        Ok(())
    }

    /// Lists every hidden Bot again.
    pub async fn show_hidden_bots() -> Result<(), ShellError> {
        root()?.sidebar_chrome.show_hidden_bots().await;
        Ok(())
    }
}
