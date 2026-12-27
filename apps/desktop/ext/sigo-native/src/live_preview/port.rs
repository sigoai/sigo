//! Connects Live Preview windows to the computers, the native views and the browser.

use sigo_types::id::{EnvironmentId, PreviewSessionId, PreviewWindowId};

use sigo_environment_client::{
    EnvironmentClient, EnvironmentClientError, ErrorKind, LivePreviewOffer, LivePreviewRenewal,
    TransportTarget,
};
use sigo_types::BoxFuture;
use tokio::sync::watch;

use super::controller::{PreviewLink, PreviewPort, PreviewRequest, ViewCommand, ViewEvents};
use super::machine::{NoLink, Renewal};
use super::{PreviewEntry, PreviewHost};
use crate::computers::ComputersManager;
use crate::runtime::RuntimeSpawner;
use crate::state::{ShellIntent, ShellStore};

pub(crate) struct DesktopPreviewPort {
    pub computers: ComputersManager,
    pub spawner: RuntimeSpawner,
    pub store: ShellStore,
}

impl PreviewPort for DesktopPreviewPort {
    fn computer_name(&self, environment_id: &EnvironmentId) -> String {
        self.computers.name(environment_id).unwrap_or_default()
    }

    fn connection(&self, environment_id: &EnvironmentId) -> watch::Receiver<bool> {
        let connected = self
            .computers
            .connected_client(environment_id)
            .is_ok_and(|client| client.snapshot().connected);
        let (tx, rx) = watch::channel(connected);
        self.spawner.spawn_tracked(follow_connection(
            self.computers.clone(),
            environment_id.to_owned(),
            tx,
            self.spawner.shutdown_token(),
        ));
        rx
    }

    fn ask(
        &self,
        request: &PreviewRequest,
        wake: bool,
    ) -> BoxFuture<'static, Result<PreviewLink, NoLink>> {
        let computers = self.computers.clone();
        let request = request.clone();
        Box::pin(async move {
            let (client, _) = computers
                .resolve_environment_client(Some(&request.environment_id))
                .await
                .map_err(|_| NoLink::Offline)?;
            let offer = client
                .open_live_preview(&request.bot_id, &request.attempt_id, wake)
                .await
                .map_err(|error| why_no_link(&error))?;
            match offer {
                LivePreviewOffer::Asleep => Err(NoLink::Asleep),
                LivePreviewOffer::Gone => Err(NoLink::Gone),
                LivePreviewOffer::Ready {
                    redeem_path,
                    origin,
                    terminal,
                } => {
                    let entry = checked_entry(&client, &origin, redeem_path.expose_secret());
                    if entry.is_none() {
                        tracing::warn!("a computer sent a Live Preview link that is not valid");
                    }
                    Ok(PreviewLink {
                        entry: entry.ok_or(NoLink::Refused)?,
                        terminal,
                    })
                }
            }
        })
    }

    fn renew(
        &self,
        environment_id: &EnvironmentId,
        session: &PreviewSessionId,
    ) -> BoxFuture<'static, Renewal> {
        let client = self.computers.connected_client(environment_id);
        let session = session.to_owned();
        Box::pin(async move {
            let Ok(client) = client else {
                return Renewal::Failed;
            };
            match client.renew_live_preview(&session).await {
                Ok(LivePreviewRenewal::Renewed) => Renewal::Renewed,
                Ok(LivePreviewRenewal::Ended) => Renewal::Ended,
                Ok(LivePreviewRenewal::Unsupported) => Renewal::Unsupported,
                Err(_) => Renewal::Failed,
            }
        })
    }

    fn end(
        &self,
        environment_id: &EnvironmentId,
        session: &PreviewSessionId,
    ) -> BoxFuture<'static, ()> {
        let client = self.computers.connected_client(environment_id);
        let session = session.to_owned();
        Box::pin(async move {
            // Out of reach, the session runs out by itself.
            if let Ok(client) = client
                && let Err(error) = client.end_live_preview(&session).await
            {
                tracing::debug!(%error, "a Live Preview session was not ended");
            }
        })
    }

    fn view(&self, id: &PreviewWindowId, command: ViewCommand, events: &ViewEvents) {
        #[cfg(target_os = "macos")]
        crate::appkit::live_preview_host::run(
            id.to_owned(),
            command,
            std::sync::Arc::clone(events),
        );
        #[cfg(not(target_os = "macos"))]
        let _ = (id, command, events);
    }

    fn open_in_browser(&self, url: &str) {
        if crate::web_surface::open_outside(
            &self.store,
            ShellIntent::OpenExternal {
                url: url.to_owned(),
            },
            url,
        )
        .is_err()
        {
            tracing::warn!("a link of a Live Preview was not opened");
        }
    }
}

/// Builds the address from what this computer knows about the other one, never from its answer.
fn checked_entry(client: &EnvironmentClient, origin: &str, path: &str) -> Option<PreviewEntry> {
    match client.target() {
        TransportTarget::Local { .. } => {
            PreviewEntry::check(&format!("{origin}{path}"), &PreviewHost::ThisComputer)
        }
        TransportTarget::Relay(target) => {
            let relay = target.relay_origin.as_str();
            let environment_id = &target.environment_id;
            PreviewEntry::check(
                &format!("{relay}/v1/environments/{environment_id}{path}"),
                &PreviewHost::Relay {
                    relay_origin: target.relay_origin.clone(),
                    environment_id: environment_id.clone(),
                },
            )
        }
    }
}

fn why_no_link(error: &EnvironmentClientError) -> NoLink {
    match error {
        EnvironmentClientError::Channel(err) if err.is_access_refusal() => NoLink::Refused,
        EnvironmentClientError::Call(call) if call.domain.kind == ErrorKind::PermissionDenied => {
            NoLink::Refused
        }
        EnvironmentClientError::Call(_) => NoLink::Failed,
        EnvironmentClientError::Channel(_) | EnvironmentClientError::Closed => NoLink::Offline,
    }
}

/// Reports whether `environment_id` is connected until nobody listens. Another client can take
/// over, when the person signs in again for example, so it is looked up on every loss.
async fn follow_connection(
    computers: ComputersManager,
    environment_id: EnvironmentId,
    tx: watch::Sender<bool>,
    shutdown: tokio_util::sync::CancellationToken,
) {
    let _hold = computers.hold_while_windowless(&environment_id);
    let mut list = computers.subscribe();
    let report = |connected: bool| {
        tx.send_if_modified(|current| std::mem::replace(current, connected) != connected);
    };
    loop {
        list.borrow_and_update();
        let client = computers
            .resolve_environment_client(Some(&environment_id))
            .await;
        let mut connection = client.ok().map(|(client, _)| client.subscribe());
        loop {
            let connected = connection
                .as_mut()
                .is_some_and(|connection| connection.borrow_and_update().connected);
            report(connected);
            let changed = async {
                match &mut connection {
                    Some(connection) => connection.changed().await.is_ok(),
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                () = shutdown.cancelled() => return,
                () = tx.closed() => return,
                alive = changed => {
                    if !alive {
                        report(false);
                        connection = None;
                    }
                }
                listed = list.changed() => {
                    if listed.is_err() {
                        return;
                    }
                    list.borrow_and_update();
                    if !connected {
                        break;
                    }
                }
            }
        }
    }
}
