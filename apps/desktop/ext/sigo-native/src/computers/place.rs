use crate::bindings::computers::snapshot::ComputerConflictKind;
pub(super) use crate::bindings::computers::snapshot::TakePlaceOutcome;
pub use crate::bindings::computers::snapshot::{ComputerConflictSnapshot, TakePlaceResult};
use sigo_shell_client::ComputerConflict;
use sigo_shell_client::computers as client;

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

impl From<client::TakePlaceResult> for TakePlaceResult {
    fn from(value: client::TakePlaceResult) -> Self {
        Self {
            outcome: match value.outcome {
                client::TakePlaceOutcome::Done => TakePlaceOutcome::Done,
                client::TakePlaceOutcome::Failed => TakePlaceOutcome::Failed,
                client::TakePlaceOutcome::Changed => TakePlaceOutcome::Changed,
                client::TakePlaceOutcome::Full => TakePlaceOutcome::Full,
            },
            other_name: value.other_name,
            other_generation: value.other_generation,
        }
    }
}
