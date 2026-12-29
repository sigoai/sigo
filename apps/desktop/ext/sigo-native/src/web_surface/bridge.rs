use super::{
    AccountStatus, LayoutShellIntent, PreviewRequest, RuntimeSpawner, ShellError,
    WebSurfaceController, WebSurfacePresentation, deliver_b64,
};
use sigo_account_client::{
    AccountIdentity, BridgeOutgoing, BridgePaletteSearchResultItem, BridgePreferences,
    WorkspaceInbox,
};
use sigo_types::{BoxFuture, id::TerminalId};
use sigo_web_surface_client::{BridgeError, BridgePort, Preview};

impl WebSurfaceController {
    pub fn handle_incoming_bridge_frame_b64(
        &self,
        spawner: &RuntimeSpawner,
        generation: u64,
        frame_b64: String,
    ) {
        let incoming = match self.bridge.receive(generation, frame_b64) {
            Ok(Some(incoming)) => incoming,
            Ok(None) => return,
            Err(error) => {
                tracing::warn!(%error, "invalid Web bridge frame");
                return;
            }
        };
        let controller = self.clone();
        spawner.spawn_tracked(async move {
            if let Err(error) = controller.bridge.dispatch(&controller, incoming).await {
                tracing::warn!(%error, "failed to dispatch Web bridge frame");
            }
        });
    }

    pub async fn dispatch_incoming_bridge_b64(
        &self,
        frame_b64: &str,
    ) -> Result<Option<String>, ShellError> {
        self.bridge
            .dispatch_frame(self, frame_b64.to_owned())
            .await
            .map_err(|error| ShellError::InvalidIntent(error.to_string()))
    }
}

impl BridgePort for WebSurfaceController {
    fn account_request<'a>(&'a self, frame: &'a str) -> BoxFuture<'a, Result<String, BridgeError>> {
        Box::pin(async move {
            self.account
                .dispatch_bridge_frame_b64(frame)
                .await
                .map_err(|error| BridgeError::Account(error.to_string()))
        })
    }

    fn account_jwt(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move {
            if self.account.snapshot().phase == AccountStatus::SignedIn {
                self.account.account_jwt_push_frame_b64(false).await.ok()
            } else {
                None
            }
        })
    }

    fn open_preview(&self, preview: Preview) {
        self.open_live_preview(PreviewRequest {
            environment_id: preview.environment_id,
            bot_id: preview.bot_id,
            attempt_id: preview.attempt_id,
            title: preview.title,
            wake: preview.wake,
            bot: String::new(),
        });
    }

    fn open_terminal(&self, terminal_id: TerminalId, peek: bool) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            let intent = if peek {
                LayoutShellIntent::OpenPeek {
                    terminal_id,
                    title: None,
                    parent_terminal_id: None,
                    parent_title: None,
                    status: None,
                    initial_cols: None,
                    initial_rows: None,
                    helpers: None,
                }
            } else {
                LayoutShellIntent::FocusTerminal {
                    target: None,
                    terminal_id,
                }
            };
            let _ = crate::dispatch_desktop_layout_intent(&self.layout, self, intent).await;
            if self.snapshot().presentation == WebSurfacePresentation::Workbench {
                let _ = self.focus_pane(None).await;
            }
        })
    }

    fn focus_reported_page(&self) -> BoxFuture<'_, ()> {
        Box::pin(WebSurfaceController::focus_reported_page(self))
    }

    fn update_preferences(&self, preferences: BridgePreferences) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            self.set_appearance(
                Some(preferences.theme),
                Some(preferences.density),
                preferences.reduced_motion,
            )
            .await;
        })
    }

    fn save_shortcuts(&self, preferences: String) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            self.save_web_shortcuts(&preferences).await;
        })
    }

    fn shortcuts(&self) -> BridgeOutgoing {
        shortcut_payload(&self.shortcuts.snapshot().into())
    }

    fn sync_visibility(&self) {
        #[cfg(target_os = "macos")]
        crate::appkit::webview::sync_active_visibility();
    }

    fn explainers_available(&self, account: Option<&AccountIdentity>, available: bool) {
        self.projection.set_explainers_available(account, available);
    }

    fn workspace_inbox(&self, account: &AccountIdentity, inbox: WorkspaceInbox) {
        self.projection.report_workspace_inbox(account, inbox);
    }

    fn unsynced_changes(&self, changes: u32, sync_stopped: bool) -> BoxFuture<'_, ()> {
        Box::pin(self.updater.page_unsynced(changes, sync_stopped))
    }

    fn request_update(&self) -> BoxFuture<'_, ()> {
        Box::pin(self.updater.page_requests_update())
    }

    fn palette_results(
        &self,
        account: Option<&AccountIdentity>,
        items: Vec<BridgePaletteSearchResultItem>,
    ) {
        self.projection.set_web_palette_results(
            account,
            items
                .into_iter()
                .map(|item| sigo_shell_client::PaletteWebResultItem {
                    kind: item.kind.as_str().to_owned(),
                    id: item.id,
                    title: item.title,
                    subtitle: item.subtitle,
                    route: item.route,
                    workspace_id: item.workspace_id,
                    workspace_name: item.workspace_name,
                    unread: item.unread,
                })
                .collect(),
        );
    }

    fn deliver(&self, frame: String) {
        deliver_b64(frame);
    }
}

pub(super) fn shortcut_payload(snapshot: &crate::ShortcutsSnapshot) -> BridgeOutgoing {
    let global_keystrokes = snapshot
        .registered_bindings
        .iter()
        .filter(|binding| binding.when == crate::shortcuts::ShortcutWhen::Always)
        .map(|binding| binding.keystroke.clone())
        .collect();
    BridgeOutgoing::SyncShortcuts {
        request_id: None,
        preferences_json: crate::shortcuts::serialize_preferences(&snapshot.preferences)
            .unwrap_or_default(),
        global_keystrokes,
    }
}
