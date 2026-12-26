pub(crate) mod snapshot;

use super::signals::latest;
use crate::binding_id::JsId;
use crate::composition::root;
use crate::{ExplainerReadySnapshot, ShellError};
use nsh_core::prelude::{ModuleCx, Signal, module};
use sigo_types::id::PaneId;

/// The cards for Explainers that a terminal just published, exposed to TSX via
/// `import { SigoExplainerReady } from "sigo-native"` (SIGO-1217).
#[module]
pub struct SigoExplainerReady;

#[module]
#[expect(clippy::needless_pass_by_value, reason = "NSH by value")]
impl SigoExplainerReady {
    /// Returns a read-only equality-checked accessor for the cards on the mounted panes.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<ExplainerReadySnapshot> {
        latest(
            |active| active.explainer_ready.subscribe(),
            ExplainerReadySnapshot::default(),
        )
    }

    /// Opens the Explainer of the card on a pane in the Peek.
    pub fn open(pane_id: JsId<PaneId>) -> Result<(), ShellError> {
        root()?.explainer_ready.open(pane_id.as_ref());
        Ok(())
    }

    /// Takes the card off a pane. The Explainer stays on Home.
    pub fn dismiss(pane_id: JsId<PaneId>) -> Result<(), ShellError> {
        root()?.explainer_ready.dismiss(pane_id.as_ref());
        Ok(())
    }
}
