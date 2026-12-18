//! Construction-time configuration for the Access authority.

use std::path::PathBuf;
use std::sync::Arc;

use sigo_types::time::{Clock, SystemClock};

/// Immutable dependencies and state location for `sigo-access`.
#[derive(Clone)]
pub struct Config {
    pub state_dir: PathBuf,
    pub clock: Arc<dyn Clock>,
}

impl Config {
    pub fn new(state_dir: impl Into<PathBuf>) -> Self {
        Self {
            state_dir: state_dir.into(),
            clock: Arc::new(SystemClock),
        }
    }

    #[must_use]
    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }
}
