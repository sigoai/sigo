//! Native Computer bridge. The shell client owns directory, navigation and trust state.

use crate::account::AccountController;
use crate::agent_mode::agent_mode_allowed;
pub(crate) use crate::bindings::computers::snapshot::ComputerStatus;
pub use crate::bindings::computers::snapshot::{
    ComputerEntrySnapshot, ComputerInboxEntrySnapshot, ComputerSpaceSnapshot, ComputersSnapshot,
};
use crate::runtime::ShellRuntime;
use crate::state::{PaneGridSnapshot, PaneMetricsSnapshot, ShellError};
use crate::workbench::WorkbenchManager;
use serde::Serialize;
use sigo_environment_client::{
    DesktopRelay, EnvironmentClient, EnvironmentDevicesInfo, LayoutEditOutcome, ReachableComputer,
};
use sigo_relay_initiator::sanitize_computer_label;
pub use sigo_shell_client::computers::OpenComputerTerminalRequest;
use sigo_shell_client::computers::{self as client, ComputerError};
use sigo_terminal_client::PasteResult;
use sigo_types::id::{CoreId, DeviceId, EnvironmentId, PaneId, SpaceId, TerminalId};
#[cfg(test)]
use std::collections::BTreeMap;
use std::sync::Arc;
use tokio::sync::watch;

mod place;
mod port;
mod sign_out_trust;
mod snapshot;
pub use place::{ComputerConflictSnapshot, TakePlaceResult};

/// Outcome of opening a terminal on a Computer.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenComputerTerminalResult {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub pane_id: PaneId,
    pub control_state: String,
    pub output_bytes: u64,
    pub snapshot: ComputersSnapshot,
}

fn resolve_device_label_name() -> String {
    let raw = ["SIGO_COMPUTER_NAME", "HOSTNAME"]
        .into_iter()
        .filter_map(|key| std::env::var(key).ok())
        .find(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "Sigo Desktop".to_owned());
    sanitize_computer_label(&raw)
}

impl From<ComputerError> for ShellError {
    fn from(error: ComputerError) -> Self {
        match error {
            ComputerError::InvalidIntent(message) => Self::InvalidIntent(message),
            ComputerError::Notice(message) => Self::Notice(message),
            ComputerError::Account(message) => Self::Account(message),
            ComputerError::PaneNotFound(message) => Self::PaneNotFound(message),
            ComputerError::Workbench(message) => Self::Workbench(message),
            ComputerError::Environment(error) => Self::Workbench(error.to_string()),
            ComputerError::Terminal(error) => Self::Workbench(error.to_string()),
            ComputerError::Service(error) => Self::Account(error.to_string()),
        }
    }
}

#[derive(Clone)]
pub struct ComputersManager {
    pub(crate) client: client::ComputersManager,
    snapshots: watch::Receiver<ComputersSnapshot>,
}

impl ComputersManager {
    #[must_use]
    pub fn new(
        runtime: &ShellRuntime,
        account: AccountController,
        workbench: WorkbenchManager,
    ) -> Self {
        let port = Arc::new(port::DesktopPort {
            account: account.clone(),
            workbench,
        });
        let trust = account.clone();
        let relay = Arc::new(DesktopRelay::new(
            Arc::new(account),
            resolve_device_label_name(),
        ));
        let client = client::ComputersManager::new(
            runtime.handle(),
            &runtime.shutdown_token(),
            port,
            relay,
            agent_mode_allowed(),
        );
        trust.bind_device_trust(Arc::new(sign_out_trust::DesktopTrust(
            client.sign_out_trust(),
        )));
        let mut updates = client.subscribe();
        let (publish, snapshots) = watch::channel(updates.borrow_and_update().clone().into());
        runtime.spawn_tracked(async move {
            while updates.changed().await.is_ok() {
                let _ = publish.send_replace(updates.borrow_and_update().clone().into());
            }
        });
        Self { client, snapshots }
    }

    pub fn start_background(&self, _runtime: &ShellRuntime) {
        self.client.start_background();
    }

    #[must_use]
    pub fn snapshot(&self) -> ComputersSnapshot {
        self.client.snapshot().into()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<ComputersSnapshot> {
        self.snapshots.clone()
    }

    pub(crate) fn hold_while_windowless(
        &self,
        environment_id: &EnvironmentId,
    ) -> client::ComputerHold {
        self.client.hold_while_windowless(environment_id)
    }

    pub async fn open_terminal(
        &self,
        req: OpenComputerTerminalRequest,
    ) -> Result<OpenComputerTerminalResult, ShellError> {
        let result = self.client.open_terminal(req).await?;
        Ok(OpenComputerTerminalResult {
            environment_id: result.environment_id,
            core_id: result.core_id,
            terminal_id: result.terminal_id,
            pane_id: result.pane_id,
            control_state: result.control_state,
            output_bytes: result.output_bytes,
            snapshot: result.snapshot.into(),
        })
    }

    pub async fn take_account_place(&self, replaces: &str) -> TakePlaceResult {
        self.client.take_account_place(replaces).await.into()
    }

    pub fn cancel_remove_computer(&self) -> ComputersSnapshot {
        self.client.cancel_remove_computer().into()
    }

    #[cfg(test)]
    pub(crate) fn add_remote_for_test(
        &self,
        environment_id: &EnvironmentId,
        status: ComputerStatus,
        client: Option<EnvironmentClient>,
    ) {
        let mapped = match status {
            ComputerStatus::Online => client::ComputerStatus::Online,
            ComputerStatus::Offline => client::ComputerStatus::Offline,
            ComputerStatus::Connecting => client::ComputerStatus::Connecting,
            ComputerStatus::PendingApproval => client::ComputerStatus::PendingApproval,
            ComputerStatus::Refused => client::ComputerStatus::Refused,
            ComputerStatus::UpdateApp => client::ComputerStatus::UpdateApp,
            ComputerStatus::UpdateComputer => client::ComputerStatus::UpdateComputer,
        };
        self.client
            .add_remote_for_test(environment_id, mapped, client);
    }
    /// Reads visible `sigo-vt` grid text from a mounted Computer pane.
    pub fn pane_grid_text(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
    ) -> Result<PaneGridSnapshot, ShellError> {
        let pane = self.client.pane(environment_id, pane_id)?;
        let grid = pane
            .grid_text()
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        Ok(PaneGridSnapshot {
            pane_id: grid.pane_id,
            cols: grid.cols,
            rows: grid.rows,
            lines: grid.lines,
            text: grid.text,
        })
    }

    /// Reads live stream & control-lease metrics from a mounted Computer pane.
    pub fn pane_metrics(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
    ) -> Result<PaneMetricsSnapshot, ShellError> {
        let pane = self.client.pane(environment_id, pane_id)?;
        let vm = pane.view_model();
        Ok(PaneMetricsSnapshot {
            pane_id: vm.pane_id,
            terminal_id: vm.terminal_id.into(),
            cols: vm.cols,
            rows: vm.rows,
            visible: vm.drawn,
            focused: vm.focused,
            control_state: vm.control_state.label().to_owned(),
            last_take: crate::state::last_take_label(&pane),
            render_count: 0,
            render_thread_alive: false,
            last_present_us: 0,
            mount_count: 0,
            render_thread_spawn_count: 0,
            output_bytes: vm.output_bytes,
            input_bytes: vm.input_bytes,
        })
    }

    pub async fn pause_window_work(&self) {
        self.client.pause_window_work().await;
    }

    pub async fn resume_window_work(&self) {
        self.client.resume_window_work().await;
    }

    pub async fn shutdown_async(&self) {
        self.client.shutdown_async().await;
    }

    pub async fn link_local_daemon_if_available(&self) -> Result<bool, ShellError> {
        Ok(self.client.link_local_daemon_if_available().await?)
    }

    pub async fn refresh_computers(&self) -> Result<ComputersSnapshot, ShellError> {
        Ok(self.client.refresh_computers().await?.into())
    }

    pub async fn retry_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<ComputersSnapshot, ShellError> {
        Ok(self.client.retry_computer(environment_id).await?.into())
    }

    pub async fn poll_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<ComputersSnapshot, ShellError> {
        Ok(self.client.poll_computer(environment_id).await?.into())
    }

    pub fn history_back(&self) -> Result<ComputersSnapshot, ShellError> {
        Ok(self.client.history_back()?.into())
    }

    pub fn history_forward(&self) -> Result<ComputersSnapshot, ShellError> {
        Ok(self.client.history_forward()?.into())
    }

    pub fn send_pane_input(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
        text: &str,
    ) -> Result<usize, ShellError> {
        Ok(self.client.send_pane_input(environment_id, pane_id, text)?)
    }

    pub fn send_pane_key(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
        code: &str,
        text: Option<&str>,
        mods: Option<u16>,
    ) -> Result<usize, ShellError> {
        Ok(self
            .client
            .send_pane_key(environment_id, pane_id, code, text, mods)?)
    }

    pub async fn paste_pane_image(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
        mime_type: &str,
        data_base64: &str,
        bracketed: bool,
    ) -> Result<String, ShellError> {
        let outcome = self
            .client
            .paste_pane_image(environment_id, pane_id, mime_type, data_base64, bracketed)
            .await?;
        let label = match outcome {
            PasteResult::Done => "done",
            PasteResult::Rejected => "rejected",
            PasteResult::Unsupported => "unsupported",
            PasteResult::Invalid => "invalid",
            PasteResult::Failed => "failed",
            PasteResult::PathInvalid => "path_invalid",
        };
        Ok(label.to_owned())
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "Preserve the typed Desktop automation entry point"
    )]
    pub async fn create_terminal_on_computer(
        &self,
        environment_id: &EnvironmentId,
        core_id: Option<CoreId>,
        space_id: Option<SpaceId>,
        space_name: Option<String>,
        folder: Option<String>,
        worktree: Option<String>,
        command: Option<String>,
        name: Option<String>,
    ) -> Result<serde_json::Value, ShellError> {
        let (core, outcome) = self
            .client
            .create_terminal_on_computer(
                environment_id,
                core_id,
                client::NewTerminal {
                    space_id,
                    space_name,
                    folder,
                    worktree,
                    command,
                    name,
                },
            )
            .await?;
        Ok(edit_response(outcome, Some(core)))
    }

    pub async fn rename_space_on_computer(
        &self,
        environment_id: &EnvironmentId,
        core_id: Option<CoreId>,
        space_id: &SpaceId,
        name: &str,
    ) -> Result<serde_json::Value, ShellError> {
        let outcome = self
            .client
            .rename_space_on_computer(environment_id, core_id, space_id, name)
            .await?;
        Ok(edit_response(outcome, None))
    }

    pub fn request_remove_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<ComputersSnapshot, ShellError> {
        Ok(self.client.request_remove_computer(environment_id)?.into())
    }

    pub async fn confirm_remove_computer(
        &self,
        environment_id: Option<&EnvironmentId>,
    ) -> Result<ComputersSnapshot, ShellError> {
        Ok(self
            .client
            .confirm_remove_computer(environment_id)
            .await?
            .into())
    }

    pub async fn list_devices(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<EnvironmentDevicesInfo, ShellError> {
        Ok(self.client.list_devices(environment_id).await?)
    }

    pub async fn approve_device(
        &self,
        environment_id: &EnvironmentId,
        device_id: &DeviceId,
        expected_code: Option<&str>,
        expected_expires_at_ms: Option<i64>,
    ) -> Result<bool, ShellError> {
        Ok(self
            .client
            .approve_device(
                environment_id,
                device_id,
                expected_code,
                expected_expires_at_ms,
            )
            .await?)
    }

    pub async fn deny_device(
        &self,
        environment_id: &EnvironmentId,
        device_id: &DeviceId,
    ) -> Result<bool, ShellError> {
        Ok(self.client.deny_device(environment_id, device_id).await?)
    }

    pub(crate) async fn reachable_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<ReachableComputer, ShellError> {
        Ok(self.client.reachable_computer(environment_id).await?)
    }

    #[cfg(test)]
    pub(crate) fn remote_clients(&self) -> BTreeMap<EnvironmentId, EnvironmentClient> {
        self.client.remote_clients()
    }

    pub async fn resolve_environment_client(
        &self,
        environment_id: Option<&EnvironmentId>,
    ) -> Result<(EnvironmentClient, bool), ShellError> {
        Ok(self
            .client
            .resolve_environment_client(environment_id)
            .await?)
    }

    pub(crate) fn is_this_computer(&self, environment_id: &EnvironmentId) -> bool {
        self.client.is_this_computer(environment_id)
    }

    pub(crate) fn name(&self, environment_id: &EnvironmentId) -> Option<String> {
        self.client.name(environment_id)
    }

    pub fn connected_client(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<EnvironmentClient, ShellError> {
        Ok(self.client.connected_client(environment_id)?)
    }
}

/// Automation uses the same CAS result for both operations. Only creation returns a target.
fn edit_response(outcome: LayoutEditOutcome, core: Option<CoreId>) -> serde_json::Value {
    use serde_json::json;
    let mut response = match outcome {
        LayoutEditOutcome::Settled {
            version,
            created_tab_id,
            created_pane_id,
            focused_pane_id,
        } => {
            if core.is_some() {
                json!({
                    "outcome": "settled", "version": version, "createdTabId": created_tab_id,
                    "createdPaneId": created_pane_id, "focusedPaneId": focused_pane_id
                })
            } else {
                json!({ "outcome": "settled", "version": version })
            }
        }
        LayoutEditOutcome::Conflict { current_version } => {
            json!({"outcome": "conflict", "currentVersion": current_version})
        }
        LayoutEditOutcome::Rejected { code } => json!({"outcome": "rejected", "code": code}),
    };
    if let (Some(id), Some(fields)) = (core, response.as_object_mut()) {
        fields.insert("coreId".into(), json!(id));
    }
    response
}

#[cfg(test)]
mod tests {

    use super::*;
    use crate::state::ShellStore;
    use sigo_environment_client::FakeHost;

    #[test]
    fn invalid_open_terminal_ids_are_rejected_before_routing() {
        let request = serde_json::json!({"environmentId":"env-local", "terminalId":"t1"});
        let valid: OpenComputerTerminalRequest = serde_json::from_value(request.clone()).unwrap();
        assert!(valid.pane_id.is_none());
        assert!(valid.core_id.is_none());
        for (key, invalid) in [
            ("environmentId", "bad computer"),
            ("coreId", ""),
            ("paneId", "pane\n2"),
            ("spaceId", ""),
            ("terminalId", "bad\u{0000}terminal"),
        ] {
            let mut input = request.clone();
            input[key] = serde_json::Value::String(invalid.to_owned());
            assert!(
                serde_json::from_value::<OpenComputerTerminalRequest>(input).is_err(),
                "{key}"
            );
        }
    }

    #[test]
    fn a_computer_in_use_beside_the_workbench_stays_connected_without_its_window() {
        let runtime = ShellRuntime::new().expect("runtime");
        let store = ShellStore::new();
        let workbench = WorkbenchManager::new(store.clone());
        workbench.allow_local_connection(false);
        let account =
            AccountController::from_env_with_override(&runtime, store, None).expect("account");
        let computers = ComputersManager::new(&runtime, account, workbench);
        let connected = |id: &str| {
            computers
                .remote_clients()
                .contains_key(&id.parse::<EnvironmentId>().unwrap())
        };
        runtime.handle().block_on(async {
            for id in ["used", "unused"] {
                computers.add_remote_for_test(
                    &id.parse().unwrap(),
                    ComputerStatus::Online,
                    Some(FakeHost::connect("env-fake").await.client),
                );
            }
            let first = computers.hold_while_windowless(&EnvironmentId::from_static("used"));
            let second = computers.hold_while_windowless(&EnvironmentId::from_static("used"));

            computers.pause_window_work().await;
            assert!(connected("used"));
            assert!(!connected("unused"));

            // The last use ends the connection, because the workbench is still closed.
            drop(first);
            assert!(connected("used"));
            drop(second);
            assert!(!connected("used"));
        });
    }

    #[test]
    fn signing_out_releases_a_computer_that_a_window_beside_the_workbench_uses() {
        let runtime = ShellRuntime::new().expect("runtime");
        let store = ShellStore::new();
        let workbench = WorkbenchManager::new(store.clone());
        workbench.allow_local_connection(false);
        let account =
            AccountController::from_env_with_override(&runtime, store, None).expect("account");
        let computers = ComputersManager::new(&runtime, account, workbench);
        runtime.handle().block_on(async {
            computers.add_remote_for_test(
                &EnvironmentId::from_static("used"),
                ComputerStatus::Online,
                Some(FakeHost::connect("env-fake").await.client),
            );
            let _hold = computers.hold_while_windowless(&EnvironmentId::from_static("used"));
            computers.client.sign_out_trust().forget_device().await;
            assert!(computers.remote_clients().is_empty());
        });
    }
}
