use crate::bindings::computers::snapshot::ComputerConflictKind;
pub(super) use crate::bindings::computers::snapshot::TakePlaceOutcome;
pub use crate::bindings::computers::snapshot::{ComputerConflictSnapshot, TakePlaceResult};
use sigo_shell_client::{ComputerConflict, OtherSigo};

impl From<ComputerConflict> for ComputerConflictSnapshot {
    fn from(conflict: ComputerConflict) -> Self {
        Self {
            kind: match conflict.kind {
                sigo_shell_client::ComputerConflictKind::ListedTwice => {
                    ComputerConflictKind::ListedTwice
                }
                sigo_shell_client::ComputerConflictKind::NotInAccount => {
                    ComputerConflictKind::NotInAccount
                }
            },
            other_name: conflict.other_name,
            other_generation: conflict.other_generation,
            other_online: conflict.other_online,
            replaced: conflict.replaced,
            at_sign_in: conflict.at_sign_in,
        }
    }
}

impl TakePlaceResult {
    pub(super) fn new(outcome: TakePlaceOutcome) -> Self {
        Self {
            outcome,
            ..Self::default()
        }
    }

    pub(super) fn changed(other: OtherSigo) -> Self {
        Self {
            outcome: TakePlaceOutcome::Changed,
            other_name: other.name,
            other_generation: other.generation,
        }
    }
}
