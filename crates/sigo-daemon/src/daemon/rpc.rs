use super::RunningDaemon;
use sigo_protocol::environment::v1::CoreDiagnostics;

pub(super) fn supported_protocol_versions() -> &'static [u32] {
    sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS
}

impl RunningDaemon {
    /// Probes `herdr-core` on demand.
    pub async fn probe_core(&self) -> CoreDiagnostics {
        self.streams.core_manager().diagnostics().await
    }

    /// Current Relay health snapshot (host status).
    pub fn relay_health(&self) -> sigo_protocol::environment::v1::RelayHealthState {
        sigo_environment::relay_health(self.relay_state.get())
    }
}
