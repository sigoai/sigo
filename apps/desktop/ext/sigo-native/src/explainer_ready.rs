//! Native pane, account and Web effects for the shell client's ready cards.

use crate::account::AccountController;
pub use crate::bindings::explainer_ready::snapshot::{
    ExplainerReadyCardVm, ExplainerReadySnapshot,
};
use crate::runtime::RuntimeSpawner;
use crate::state::ShellStore;
use crate::web_surface::WebSurfaceController;
use crate::workbench::WorkbenchManager;
use sigo_environment_client::ReadyExplainer;
use sigo_service_client::ServiceClient;
use sigo_shell_client::explainer_ready::{self as client, PaneFeed};
use sigo_types::id::{EnvironmentId, PaneId};
use tokio::sync::watch;
use uuid::Uuid;

#[derive(Clone)]
pub struct ExplainerReadyController(client::ExplainerReadyController);

impl ExplainerReadyController {
    #[must_use]
    pub fn new(
        store: &ShellStore,
        spawner: &RuntimeSpawner,
        workbench: WorkbenchManager,
        account: &AccountController,
        web_surface: WebSurfaceController,
    ) -> Self {
        let (controller, owner) = client::ExplainerReadyController::start(
            store.subscribe_panes(),
            account.subscribe(),
            |snapshot| snapshot.account_id.as_ref().cloned(),
            spawner.shutdown_token(),
            Box::new(move |address| {
                let pane = workbench.pane_showing(address)?;
                Some(PaneFeed {
                    pane_id: pane.pane_id().to_owned(),
                    typed: pane.subscribe_typed(),
                    cursor_line: workbench
                        .render_metrics(pane.pane_id())
                        .subscribe_cursor_line(),
                })
            }),
            Box::new(move |route, title| {
                let _ = web_surface.open_explainer_peek(route, Some(title.to_owned()));
            }),
            {
                let account = account.clone();
                Box::new(move |id, version| Box::pin(read_thumbnail(account.clone(), id, version)))
            },
        );
        spawner.spawn_tracked(owner);
        Self(controller)
    }

    pub fn subscribe(&self) -> watch::Receiver<client::ExplainerReadySnapshot> {
        self.0.subscribe()
    }

    pub fn observe(&self, environment_id: &EnvironmentId, ready: ReadyExplainer) {
        self.0.observe(environment_id, ready);
    }

    pub fn open(&self, pane_id: &PaneId) -> bool {
        self.0.open(pane_id)
    }

    pub fn dismiss(&self, pane_id: &PaneId) {
        self.0.dismiss(pane_id);
    }
}

async fn read_thumbnail(
    account: AccountController,
    explainer_id: Uuid,
    version: u32,
) -> Option<String> {
    let client = ServiceClient::new(account.service_origin()).ok()?;
    let bearer = account.session_bearer().await.ok()?;
    match client
        .explainer_thumbnail(bearer.expose_secret(), explainer_id, version)
        .await
    {
        Ok(png) => Some(png),
        Err(error) => {
            tracing::debug!(%error, "the ready card shows no picture");
            None
        }
    }
}
