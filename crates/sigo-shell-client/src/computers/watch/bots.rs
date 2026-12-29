//! Follows the Bots and the Local Tasks of one Computer for the sidebar, Inbox and Command palette.
//!
//! The list of Bots is a summary of the account (decision 0051), so every connected Computer has
//! this watch. [`super::ComputerWatch`] owns it and ends it with the client.

use std::time::Duration;

use crate::WorkbenchProjection;
use sigo_environment_client::EnvironmentClient;
use sigo_types::id::EnvironmentId;
use tokio::sync::Notify;

use super::{ComputerWatch, connected};

const RECONNECT_PAUSE: Duration = Duration::from_millis(500);

/// Keeps the Bots of `env` in the projection until the caller drops the future. The watcher itself
/// owns the pauses after a failure (ADR-0095); this starts it again after a lost Secure channel.
impl ComputerWatch {
    pub(super) async fn follow_bots(&self, id: &EnvironmentId, env: &EnvironmentClient) {
        let remote = Notify::new();
        let retry = if self
            .port
            .local_environment()
            .is_some_and(|local| local.same_client(env))
        {
            self.driver.bots_retry()
        } else {
            &remote
        };
        follow_bots(&self.driver.projection, id, env, retry).await;
    }
}

async fn follow_bots(
    projection: &WorkbenchProjection,
    environment_id: &EnvironmentId,
    env: &EnvironmentClient,
    retry: &Notify,
) {
    loop {
        connected(env).await;
        projection.watch_bots(environment_id, env, retry).await;
        tokio::time::sleep(RECONNECT_PAUSE).await;
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use crate::{ComputerMetadataInput, WorkbenchProjection};
    use sigo_types::id::EnvironmentId;
    use tokio::sync::Notify;

    use super::follow_bots;
    use sigo_environment_client::FakeHost;

    fn projection() -> WorkbenchProjection {
        let projection = WorkbenchProjection::new();
        projection.set_account(Some(sigo_service_client::AccountIdentity {
            service_origin: "https://api.sigo.sh".into(),
            account_id: "zoe".parse().unwrap(),
        }));
        for (id, is_self) in [("env-local", true), ("env-remote", false)] {
            projection.upsert_computer(ComputerMetadataInput {
                environment_id: EnvironmentId::from_static(id),
                name: id.to_owned(),
                is_self,
                online: true,
                ..ComputerMetadataInput::new(EnvironmentId::from_static(id))
            });
        }
        projection
    }

    async fn shows(projection: &WorkbenchProjection, expected: &[(&str, &str)]) {
        let mut slices = projection.subscribe_sidebar_bots();
        let wait = async {
            loop {
                let bots = slices.borrow_and_update_clone().bots;
                let listed: Vec<_> = bots
                    .iter()
                    .map(|bot| (bot.environment_id.as_str(), bot.name.as_str()))
                    .collect();
                if listed == expected {
                    return;
                }
                slices.changed().await.expect("projection");
            }
        };
        tokio::time::timeout(Duration::from_secs(5), wait)
            .await
            .unwrap_or_else(|_| panic!("the sidebar never showed {expected:?}"));
    }

    #[tokio::test]
    async fn bots_of_another_computer_show_and_follow_its_changes() {
        let local = FakeHost::connect("env-local").await;
        let remote = FakeHost::connect("env-remote").await;
        local.host.add_bot("Iris", "bots_updated");
        remote.host.add_bot("Nova", "bots_updated");
        let projection = projection();
        let retry = Notify::new();
        let local_id = EnvironmentId::from_static("env-local");
        let remote_id = EnvironmentId::from_static("env-remote");
        let watches = async {
            tokio::join!(
                follow_bots(&projection, &local_id, &local.client, &retry),
                follow_bots(&projection, &remote_id, &remote.client, &retry),
            )
        };
        let check = async {
            shows(
                &projection,
                &[("env-local", "Iris"), ("env-remote", "Nova")],
            )
            .await;
            // The text of a reply reads nothing again, so this Bot shows only with the next event.
            remote.host.add_bot("Quill", "part_delta");
            tokio::time::sleep(Duration::from_millis(50)).await;
            assert_eq!(projection.sidebar_bots().bots.len(), 2);
            remote.host.add_bot("PR Green", "bots_updated");
            shows(
                &projection,
                &[
                    ("env-local", "Iris"),
                    ("env-remote", "Nova"),
                    ("env-remote", "Quill"),
                    ("env-remote", "PR Green"),
                ],
            )
            .await;
        };
        tokio::select! {
            _ = watches => unreachable!("a watch runs until it is dropped"),
            () = check => {}
        }
    }
}
