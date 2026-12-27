use super::{ComputerController, ProcessInfoSnapshot};

impl ComputerController {
    /// Returns recorded user-facing interruption notices (used to verify zero notices during
    /// planned restarts in `DP-023`).
    #[must_use]
    pub fn interruption_notices(&self) -> Vec<String> {
        self.supervisor.snapshot().notices
    }

    /// Clears recorded user-facing interruption notices before a planned-restart test.
    pub async fn clear_interruption_notices(&self) {
        self.supervisor.clear_notices().await;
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
