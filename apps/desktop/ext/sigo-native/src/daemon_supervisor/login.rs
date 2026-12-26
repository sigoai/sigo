use super::{
    ComputerController, ComputerSnapshot, LoginItemSnapshot, LoginItemStore, ShellError,
    ShellRuntime, mpsc,
};

impl ComputerController {
    pub(super) async fn change_login_item<T: Send + 'static>(
        &self,
        change: impl FnOnce(&LoginItemStore) -> T + Send + 'static,
    ) -> Result<T, ShellError> {
        let login = self.login_item.clone();
        let snapshot = self
            .login_worker
            .run(move || change(&login))
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let _ = self.refresh_projection();
        Ok(snapshot)
    }

    /// Updates login-item preference from an explicit Settings toggle (DP-020).
    pub async fn set_login_item_manual(
        &self,
        enabled: bool,
    ) -> Result<ComputerSnapshot, ShellError> {
        self.change_login_item(move |login| login.set_manual(enabled))
            .await?;
        Ok(self.snapshot())
    }

    /// Updates login-item preference from a raw JSON payload (DP-020 strict validation).
    pub async fn set_login_item_json(
        &self,
        raw: &serde_json::Value,
    ) -> Result<LoginItemSnapshot, ShellError> {
        let raw = raw.clone();
        self.change_login_item(move |login| login.set_manual_json(&raw))
            .await?
            .map_err(|message| ShellError::InvalidIntent(message.to_owned()))
    }

    /// Reads the login item at launch and each time the app becomes active, because the user can
    /// change it in System Settings meanwhile. The old login item is removed on its own thread: it
    /// may wait for the user to answer macOS.
    pub(super) fn spawn_login_item_observer(&self, runtime: &ShellRuntime) {
        let controller = self.clone();
        runtime.spawn_tracked(async move {
            let login = controller.login_item.clone();
            if let Err(err) = controller
                .legacy_worker
                .run(move || login.remove_legacy_item())
                .await
            {
                tracing::warn!(%err, "could not migrate the login item");
            }
            let _ = controller.refresh_projection();
        });
        let controller = self.clone();
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            // Unbounded: AppKit sends one signal per application activation, plus the initial read.
            let (tx, mut rx) = mpsc::unbounded_channel();
            #[cfg(target_os = "macos")]
            crate::appkit::login_item::observe_activation(tx.clone());
            let _ = tx.send(());
            drop(tx);
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    active = rx.recv() => if active.is_none() {
                        break;
                    },
                }
                if let Err(err) = controller.change_login_item(LoginItemStore::refresh).await {
                    tracing::warn!(%err, "could not refresh the login item");
                }
            }
        });
    }
}
