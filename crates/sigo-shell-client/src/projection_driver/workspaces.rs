//! Reads the Workspaces of the signed-in account until the Service has answered.

use super::{AccountSession, ProjectionDriver};
use crate::{SidebarWorkspaceItemSlice, page_routes::workspace_route};
use sigo_environment_client::{BackoffConfig, jitter_seed};
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_types::{BoxFuture, page_address::parse_page_address, secret::SecretString};
use std::error::Error;
use std::time::Duration;
use tokio::sync::watch;

/// After a restart of the computer the app is often up before the network is.
const RETRY: BackoffConfig = BackoffConfig {
    initial_ms: 500,
    max_ms: 30_000,
    max_jitter_percent: 20,
};

pub type SessionError = Box<dyn Error + Send + Sync>;

/// Where the session of the signed-in account comes from.
pub trait SessionSource: Send + Sync {
    fn session(&self) -> BoxFuture<'_, Result<(ServiceOrigin, SecretString), SessionError>>;
}

impl ProjectionDriver {
    /// Opens a session at each sign-in and reads the Workspaces with it, and again when a page
    /// shows one that is not listed. A new sign-in or a sign-out ends the tries of the one before.
    pub(super) async fn follow_workspaces(
        &self,
        source: &dyn SessionSource,
        signed_in: &mut watch::Receiver<bool>,
        sessions: &watch::Sender<Option<AccountSession>>,
    ) {
        loop {
            let active = *signed_in.borrow_and_update();
            let read = async {
                if !active {
                    return std::future::pending().await;
                }
                loop {
                    self.read_workspaces_until_answered(source, sessions).await;
                    self.retries.workspaces.notified().await;
                }
            };
            tokio::select! {
                // An answer for an account that just left must not be listed.
                biased;
                changed = signed_in.changed() => if changed.is_err() { break },
                () = read => {}
            }
        }
    }

    /// Reads the list again when the page belongs to a Workspace that is not in it: one that was
    /// made, joined or given another address since.
    pub(super) fn list_workspace_of(&self, route: &str) {
        let address_of = |route: &str| {
            let page = parse_page_address(route).ok()?.page;
            page.workspace_address().map(str::to_ascii_lowercase)
        };
        let Some(address) = address_of(route) else {
            return;
        };
        // Without a list the first read is still on its way.
        let bots = self.projection.subscribe_sidebar_bots().borrow_clone();
        let is_missing = bots.workspaces.is_some_and(|listed| {
            !listed
                .iter()
                .any(|it| address_of(&it.route).as_ref() == Some(&address))
        });
        if is_missing {
            self.retries.workspaces.notify_one();
        }
    }

    async fn read_workspaces_until_answered(
        &self,
        source: &dyn SessionSource,
        sessions: &watch::Sender<Option<AccountSession>>,
    ) {
        let mut attempt = 1_u32;
        while let Err(error) = self.read_workspaces(source, sessions).await {
            // Offline for hours is normal, so only the first failure is a warning.
            if attempt == 1 {
                tracing::warn!(%error, "could not read the Workspaces of the account, trying again");
            } else {
                tracing::debug!(%error, attempt, "could not read the Workspaces of the account");
            }
            let delay = RETRY.delay_ms(attempt, jitter_seed());
            tokio::time::sleep(Duration::from_millis(delay)).await;
            attempt = attempt.saturating_add(1);
        }
    }

    async fn read_workspaces(
        &self,
        source: &dyn SessionSource,
        sessions: &watch::Sender<Option<AccountSession>>,
    ) -> Result<(), SessionError> {
        let (origin, bearer) = source.session().await?;
        let client = ServiceClient::new(origin)?;
        sessions.send_replace(Some((client.clone(), bearer.clone())));

        let mut entries: Vec<_> = client
            .list_workspaces(bearer.expose_secret())
            .await?
            .into_iter()
            .map(|workspace| SidebarWorkspaceItemSlice {
                route: workspace_route(workspace.address.as_deref()),
                workspace_id: workspace.id,
                name: workspace.name,
                shared: workspace.member_count > 1,
            })
            .collect();
        // A paused Member can still open the verification page, even when this is the only
        // Workspace on the Account. So without this answer an empty list is not yet known to be
        // empty.
        let paused = match client.paused_workspaces(bearer.expose_secret()).await {
            Ok(paused) => paused,
            Err(error) => {
                if !entries.is_empty() {
                    self.projection.set_workspaces(Some(entries));
                }
                return Err(error.into());
            }
        };
        for item in paused {
            if !entries.iter().any(|entry| entry.workspace_id == item.id) {
                entries.push(SidebarWorkspaceItemSlice {
                    route: workspace_route(item.address.as_deref()),
                    workspace_id: item.id,
                    name: item.name,
                    shared: true,
                });
            }
        }
        self.projection.set_workspaces(Some(entries));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::WorkbenchProjection;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    const PAYMENTS: &str = r##"[{"id":"ws-1","name":"Payments","key":"PAY","color":"#336699",
        "version":1,"role":"owner","memberCount":1,"membersCanInvite":true,"canInvite":true,
        "createdAt":0,"updatedAt":0}]"##;
    const LIMIT: Duration = Duration::from_secs(20);

    /// Fails the first `failures` times, like a session that cannot be read yet.
    struct Sessions {
        origin: ServiceOrigin,
        failures: usize,
        asked: AtomicUsize,
    }

    impl SessionSource for Sessions {
        fn session(&self) -> BoxFuture<'_, Result<(ServiceOrigin, SecretString), SessionError>> {
            let asked = self.asked.fetch_add(1, Ordering::Relaxed);
            Box::pin(async move {
                if asked < self.failures {
                    return Err("no session yet".into());
                }
                Ok((self.origin.clone(), SecretString::new("session".into())))
            })
        }
    }

    /// Answers the list of Workspaces with each `(status, body)` in turn, then with the last one.
    /// The account has no paused Workspaces.
    async fn service(answers: Vec<(u16, String)>) -> ServiceOrigin {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let mut next = 0;
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = vec![0u8; 4096];
                // The client may open a connection that it then does not need.
                let Ok(read @ 1..) = socket.read(&mut request).await else {
                    continue;
                };
                let (status, body) = if request[..read].starts_with(b"GET /v1/workspaces ") {
                    let answer = answers[next.min(answers.len() - 1)].clone();
                    next += 1;
                    answer
                } else {
                    (404, String::new())
                };
                let head = format!(
                    "HTTP/1.1 {status} Answer\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = socket.write_all(head.as_bytes()).await;
                let _ = socket.write_all(body.as_bytes()).await;
            }
        });
        ServiceOrigin::parse(&origin).unwrap()
    }

    /// Signs in and returns the names that are listed once the Service answered.
    async fn names_after_sign_in(failures: usize, answers: Vec<(u16, String)>) -> Vec<String> {
        let projection = WorkbenchProjection::new();
        projection.set_shell_flags("connected", true, false);
        let mut bots = projection.subscribe_sidebar_bots();
        assert_eq!(bots.borrow_and_update_clone().workspaces, None);
        let source = Arc::new(Sessions {
            origin: service(answers).await,
            failures,
            asked: AtomicUsize::new(0),
        });
        let (_signed_in, mut account) = watch::channel(true);
        let (sessions, _session) = watch::channel(None);
        let driver = ProjectionDriver::new(projection);
        let actor = tokio::spawn(async move {
            driver
                .follow_workspaces(source.as_ref(), &mut account, &sessions)
                .await;
        });
        let listed = tokio::time::timeout(LIMIT, async {
            loop {
                if let Some(listed) = bots.borrow_and_update_clone().workspaces {
                    return listed;
                }
                bots.changed().await.unwrap();
            }
        })
        .await
        .expect("the Workspaces are read in the end");
        actor.abort();
        listed.into_iter().map(|workspace| workspace.name).collect()
    }

    fn payments() -> (u16, String) {
        (200, PAYMENTS.into())
    }

    #[tokio::test]
    async fn a_service_that_fails_first_is_asked_again() {
        let names = names_after_sign_in(0, vec![(503, String::new()), payments()]).await;
        assert_eq!(names, ["Payments"]);
    }

    #[tokio::test]
    async fn a_session_that_cannot_be_read_first_is_read_again() {
        assert_eq!(names_after_sign_in(1, vec![payments()]).await, ["Payments"]);
    }

    #[tokio::test]
    async fn an_account_without_workspaces_is_known_to_have_none() {
        let names = names_after_sign_in(0, vec![(200, "[]".into())]).await;
        assert_eq!(names, Vec::<String>::new());
    }

    #[tokio::test]
    async fn a_page_of_a_workspace_that_is_not_listed_reads_the_list_again() {
        let at = |address: &str| {
            let list = PAYMENTS.replace("\"key\"", &format!("\"address\":\"{address}\",\"key\""));
            (200, list)
        };
        let projection = WorkbenchProjection::new();
        projection.set_shell_flags("connected", true, false);
        let mut bots = projection.subscribe_sidebar_bots();
        let source = Sessions {
            origin: service(vec![at("payments"), at("billing")]).await,
            failures: 0,
            asked: AtomicUsize::new(0),
        };
        let (_signed_in, mut account) = watch::channel(true);
        let (sessions, _session) = watch::channel(None);
        let driver = ProjectionDriver::new(projection);
        let listed = async {
            let mut next = async |route: &str| {
                let is_listed = |slice: crate::SidebarBotsSlice| {
                    slice
                        .workspaces
                        .is_some_and(|all| all.iter().any(|it| it.route == route))
                };
                while !is_listed(bots.borrow_and_update_clone()) {
                    bots.changed().await.unwrap();
                }
            };
            next("/payments/tasks").await;
            // Known pages and pages of no Workspace ask nothing.
            driver.list_workspace_of("/Payments/projects");
            driver.list_workspace_of("/computers/env-1/bots/iris");
            tokio::time::sleep(Duration::from_millis(50)).await;
            assert_eq!(source.asked.load(Ordering::Relaxed), 1);
            driver.list_workspace_of("/billing/tasks/PAY-1");
            next("/billing/tasks").await;
        };
        tokio::select! {
            () = driver.follow_workspaces(&source, &mut account, &sessions) => {}
            result = tokio::time::timeout(LIMIT, listed) => result.expect("the list is read again"),
        }
    }
}
