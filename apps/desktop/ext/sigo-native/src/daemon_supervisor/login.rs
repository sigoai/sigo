use super::{
    ComputerController, ComputerSnapshot, LoginItemSnapshot, ShellError, ShellRuntime, mpsc,
};

impl ComputerController {
    /// Updates login-item preference from an explicit Settings toggle (DP-020).
    pub async fn set_login_item_manual(
        &self,
        enabled: bool,
    ) -> Result<ComputerSnapshot, ShellError> {
        self.login_item
            .set_manual(enabled)
            .await
            .map_err(|error| ShellError::Workbench(error.to_string()))?;
        self.supervisor.project().await;
        Ok(self.snapshot())
    }

    /// Updates login-item preference from a raw JSON payload (DP-020 strict validation).
    pub async fn set_login_item_json(
        &self,
        raw: &serde_json::Value,
    ) -> Result<LoginItemSnapshot, ShellError> {
        let enabled = raw.as_bool().ok_or_else(|| {
            ShellError::InvalidIntent(crate::login_item::INVALID_LOGIN_ITEM_ERROR.to_owned())
        })?;
        self.set_login_item_manual(enabled).await?;
        Ok(self.login_item.snapshot())
    }

    /// Reads the login item at launch and each time the app becomes active, because the user can
    /// change it in System Settings meanwhile. The old login item is removed on its own thread: it
    /// may wait for the user to answer macOS.
    pub(super) fn spawn_login_item_observer(&self, runtime: &ShellRuntime) {
        let controller = self.clone();
        runtime.spawn_tracked(async move {
            if let Err(err) = controller.login_item.remove_legacy_item().await {
                tracing::warn!(%err, "could not migrate the login item");
            }
            controller.supervisor.project().await;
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
                if let Err(err) = controller.login_item.refresh().await {
                    tracing::warn!(%err, "could not refresh the login item");
                }
                controller.supervisor.project().await;
            }
        });
    }
}
