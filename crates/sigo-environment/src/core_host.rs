use sigo_terminal_streams::{CoreHostPort, PowerSignal};
use sigo_workbench::EnvironmentProjectionHub;
use std::path::PathBuf;
use tokio::sync::watch;

use crate::CoreManager;

pub struct CoreHost {
    pub core_manager: CoreManager,
    pub environment_projection: EnvironmentProjectionHub,
}

impl CoreHostPort for CoreHost {
    fn resolved_sockets(&self) -> Vec<PathBuf> {
        self.core_manager.resolved_sockets()
    }

    fn is_suspended(&self) -> bool {
        self.core_manager.is_suspended()
    }

    fn subscribe_power(&self) -> watch::Receiver<PowerSignal> {
        self.core_manager.subscribe_power()
    }

    fn log_connected(&self, sockets: &[PathBuf]) {
        self.core_manager.log().record_connected(sockets);
    }

    fn log_unreachable(
        &self,
        sockets: &[PathBuf],
        stage: &'static str,
        code: &str,
        elapsed_ms: Option<u32>,
    ) {
        self.core_manager
            .log()
            .record_unreachable(sockets, stage, code, elapsed_ms);
    }

    fn notify_core_lost(&self, stage: &str, code: &str) {
        self.environment_projection.notify_core_lost(stage, code);
    }
}
