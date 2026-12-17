//! Public open/configuration errors for `sigo-bots`.

use sigo_store::StoreError;
use thiserror::Error;

/// Errors emitted while assembling the Bots execution aggregate.
#[derive(Debug, Error)]
pub enum BotsOpenError {
    #[error(transparent)]
    Store(#[from] StoreError),
}
