use super::{ComputerController, ProcessInfoSnapshot};

impl ComputerController {
    /// Returns recorded user-facing interruption notices (used to verify zero notices during
    /// planned restarts in `DP-023`).
    #[must_use]
    pub fn interruption_notices(&self) -> Vec<String> {
        self.inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .interruption_notices
            .clone()
    }

    /// Clears recorded interruption notices before running a planned-restart test window.
    pub fn clear_interruption_notices(&self) {
        self.state_mut().interruption_notices.clear();
    }

    /// Returns process IDs for `DF-08` clean teardown verification.
    #[must_use]
    pub fn process_info(&self) -> ProcessInfoSnapshot {
        ProcessInfoSnapshot {
            app_pid: std::process::id(),
            daemon_pid: self
                .workbench
                .active_environment()
                .map(|env| env.snapshot().daemon_pid)
                .filter(|&pid| pid > 0),
        }
    }
}
