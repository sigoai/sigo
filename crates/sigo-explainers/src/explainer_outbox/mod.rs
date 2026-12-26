//! Durable explicit Explainer publications scoped to a linked Computer and Account.

use sigo_types::id::{ExplainerConsentId, ExplainerPublishId};
use tokio_util::sync::CancellationToken;
mod rpc;
pub(crate) mod store;

#[cfg(test)]
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use sigo_access::SessionCaller;
use sigo_environment_store::EnvironmentStore;
use sigo_explainer_capture::{CaptureError, capture_public};
use sigo_service_client::ExplainerPublication;
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_store::StoreError;
use sigo_types::id::{AccountId, CoreId, ExplainerId, TerminalId};
use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, SystemClock};
#[cfg(test)]
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use tokio::sync::{Mutex, Notify, watch};
use tokio_util::task::TaskTracker;
use uuid::Uuid;

use self::store::{Entry, Outbox, Pending, Publication, Scope, Stage, SubmitOutcome};
use sigo_access::{RelayDeviceContext, SessionAttachment};

pub(crate) use self::rpc::ExplainerPublicationRpc;

const RETRY_MS: i64 = 30_000;

#[derive(Debug, thiserror::Error)]
enum QueueError {
    #[error("Could not save the publication on this Computer.")]
    Store(#[from] StoreError),
    #[error("The Explainer publication queue on this Computer is full.")]
    Full,
    #[error("{0}")]
    Capture(#[from] CaptureError),
    #[error("Sigo rejected the publication. Check its Explainer ID, title and source note.")]
    Rejected,
}

enum PublicationStatus {
    WaitingForOwner,
    Queued,
    Published(ExplainerPublication),
}

pub struct PublicationCredential {
    pub account_id: AccountId,
    pub bearer: SecretString,
}

pub type CredentialReader = Arc<
    dyn Fn(&str) -> sigo_types::BoxFuture<'static, Option<PublicationCredential>> + Send + Sync,
>;

#[derive(Clone, Debug, PartialEq)]
pub struct EnvironmentExplainerReady {
    pub explainer_id: ExplainerId,
    pub version: u32,
    pub title: String,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub published_at_ms: i64,
    pub has_thumbnail: Option<bool>,
}

/// Tells currently open Environment streams about a publication that reached Sigo.
pub(crate) type AnnounceReady = Arc<dyn Fn(EnvironmentExplainerReady) + Send + Sync>;

#[derive(Clone)]
pub struct ExplainerOutbox(Arc<Inner>);

struct Inner {
    environment: EnvironmentStore,
    store: Outbox,
    credential: Option<CredentialReader>,
    announce: AnnounceReady,
    wake: Notify,
    link_changes: watch::Receiver<u64>,
    sending: Mutex<()>,
    tasks: TaskTracker,
    #[cfg(test)]
    wakeups: AtomicU64,
}

impl ExplainerOutbox {
    pub async fn start(
        environment: EnvironmentStore,
        credential: Option<CredentialReader>,
        shutdown: CancellationToken,
        link_changes: watch::Receiver<u64>,
        announce: AnnounceReady,
    ) -> Result<Self, StoreError> {
        let outbox = Self(Arc::new(Inner {
            store: Outbox::open(environment.state_dir()).await?,
            environment,
            credential,
            announce,
            wake: Notify::new(),
            link_changes,
            sending: Mutex::new(()),
            tasks: TaskTracker::new(),
            #[cfg(test)]
            wakeups: AtomicU64::new(0),
        }));
        outbox.0.tasks.spawn(outbox.clone().run(shutdown));
        Ok(outbox)
    }

    /// Stops the outbox loop and explicitly closes its SQLite writer thread.
    pub async fn shutdown(&self) {
        self.0.tasks.close();
        let _ = tokio::time::timeout(Duration::from_secs(2), self.0.tasks.wait()).await;
        self.0.store.close().await;
    }

    /// Bind a Relay session to the publication scope that was active when it connected.
    pub async fn attach_session(&self, device: &RelayDeviceContext) {
        device.set_session_attachment(self.scope().await.map(SessionAttachment::new));
    }

    async fn scope(&self) -> Option<Scope> {
        linked_scope(&self.0.environment).await
    }

    async fn pending(&self, scope: &Scope) -> Result<Option<Pending>, StoreError> {
        self.0.store.pending(scope).await
    }

    async fn decide(
        &self,
        scope: &Scope,
        id: &ExplainerConsentId,
        approve: bool,
    ) -> Result<bool, StoreError> {
        if self.scope().await.as_ref() != Some(scope) {
            return Ok(false);
        }
        let changed = self.0.store.decide(scope, id, approve).await?;
        self.0.wake.notify_one();
        Ok(changed)
    }

    async fn submit(
        &self,
        scope: &Scope,
        input: Publication,
        bound_publish_id: Option<ExplainerPublishId>,
    ) -> Result<(ExplainerPublishId, PublicationStatus), QueueError> {
        let id = match bound_publish_id {
            Some(id) => id,
            None => Uuid::new_v4()
                .to_string()
                .parse()
                .map_err(|err| StoreError::Io(std::io::Error::other(err)))?,
        };
        let saved = self.0.store.submit(scope, &id, &input).await?;
        if saved == SubmitOutcome::Full {
            return Err(QueueError::Full);
        }
        if saved == SubmitOutcome::AlreadyQueued {
            self.0.wake.notify_one();
            return Ok((id, PublicationStatus::Queued));
        }
        let result = self.try_submit_now(scope, &id, input, saved).await;
        self.0.wake.notify_one();
        result.map(|status| (id, status))
    }

    async fn try_submit_now(
        &self,
        scope: &Scope,
        id: &ExplainerPublishId,
        input: Publication,
        saved: SubmitOutcome,
    ) -> Result<PublicationStatus, QueueError> {
        let waiting = if saved == SubmitOutcome::WaitingForOwner {
            PublicationStatus::WaitingForOwner
        } else {
            PublicationStatus::Queued
        };
        let Ok(_guard) = self.0.sending.try_lock() else {
            return Ok(waiting);
        };
        if self.scope().await.as_ref() != Some(scope) {
            return Ok(waiting);
        }
        let entry = Entry {
            id: id.clone(),
            input,
            stage: Stage::Raw,
        };
        let entry = match self.capture_entry(scope, entry).await {
            Ok(Some(entry)) => entry,
            Ok(None) => return Ok(waiting),
            Err(error) => {
                self.0.store.remove(scope, id).await?;
                return Err(error);
            }
        };
        if self
            .0
            .store
            .next(scope, SystemClock.now().0)
            .await?
            .is_some_and(|head| &head.id == id)
        {
            return self.deliver(scope, entry).await;
        }
        Ok(waiting)
    }

    async fn run(self, shutdown: CancellationToken) {
        let mut link_changes = self.0.link_changes.clone();
        // Mark the initial link state as seen so only subsequent link changes wake the loop.
        let _ = link_changes.borrow_and_update();
        while !shutdown.is_cancelled() {
            #[cfg(test)]
            self.0.wakeups.fetch_add(1, AtomicOrdering::Relaxed);
            let scope = self.scope().await;
            let mut next_due_ms = None;
            if let Some(scope) = scope {
                loop {
                    match self.drain_one(&scope).await {
                        Ok(true) => continue,
                        Ok(false) => {}
                        Err(error) => {
                            tracing::debug!(error = %error, "explainer outbox drain deferred");
                        }
                    }
                    break;
                }
                next_due_ms = self.0.store.next_due_ms(&scope).await.ok().flatten();
            }
            let wait = wait_duration(next_due_ms, SystemClock.now().0);
            let wait_future = async {
                match wait {
                    Some(duration) => {
                        tokio::time::sleep_until(tokio::time::Instant::now() + duration).await;
                    }
                    None => std::future::pending::<()>().await,
                }
            };
            tokio::select! {
                biased;
                () = shutdown.cancelled() => break,
                _ = link_changes.changed() => {}
                () = self.0.wake.notified() => {}
                () = wait_future => {}
            }
        }
    }

    async fn drain_one(&self, scope: &Scope) -> Result<bool, QueueError> {
        let _guard = self.0.sending.lock().await;
        let Some(entry) = self.0.store.next(scope, SystemClock.now().0).await? else {
            return Ok(false);
        };
        let id = entry.id.clone();
        let entry = match self.capture_entry(scope, entry).await {
            Ok(Some(entry)) => entry,
            Ok(None) => return Ok(false),
            Err(_) => {
                // Keep an unpublishable explicit intent on this Computer for diagnosis.
                self.0.store.fail(scope, &id).await?;
                return Ok(true);
            }
        };
        match self.deliver(scope, entry).await {
            Ok(PublicationStatus::Published(_)) | Err(QueueError::Rejected) => Ok(true),
            Ok(_) => Ok(false),
            Err(error) => Err(error),
        }
    }

    async fn capture_entry(
        &self,
        scope: &Scope,
        mut entry: Entry,
    ) -> Result<Option<Entry>, QueueError> {
        if entry.stage == Stage::Raw {
            let html = entry.input.html;
            let result = capture_public(&html).await;
            match result {
                Ok(html) => {
                    if !self.0.store.seal(scope, &entry.id, &html).await? {
                        return Ok(None);
                    }
                    entry.input.html = html;
                }
                Err(CaptureError::Offline { .. }) => {
                    self.defer(scope, &entry.id).await?;
                    return Ok(None);
                }
                Err(error) => return Err(error.into()),
            }
        }
        Ok(Some(entry))
    }

    async fn deliver(&self, scope: &Scope, entry: Entry) -> Result<PublicationStatus, QueueError> {
        let credential = self
            .0
            .credential
            .as_ref()
            .map(|reader| reader(&scope.service));
        let credential = match credential {
            Some(read) => read.await,
            None => None,
        }
        .filter(|credential| credential.account_id == scope.account);
        let origin = ServiceOrigin::parse(&scope.service).ok();
        let client = origin
            .and_then(|origin| ServiceClient::with_timeout(origin, Duration::from_secs(35)).ok());
        let (Some(credential), Some(client)) = (credential, client) else {
            self.defer(scope, &entry.id).await?;
            return Ok(PublicationStatus::Queued);
        };
        if self.scope().await.as_ref() != Some(scope) {
            self.defer(scope, &entry.id).await?;
            return Ok(PublicationStatus::Queued);
        }
        let input = entry.input.as_request(&entry.id);
        match client
            .publish_explainer(credential.bearer.expose_secret(), &input)
            .await
        {
            Ok(receipt) => {
                if crate::explainer_follow_ups::record_publication(
                    &self.0.environment,
                    &scope.service,
                    &scope.account,
                    &input,
                    &receipt,
                    entry.input.pane_created_at,
                )
                .await
                .is_err()
                {
                    self.defer(scope, &entry.id).await?;
                    return Ok(PublicationStatus::Queued);
                }
                self.0.store.complete(scope, &entry.id, &receipt).await?;
                // Only after the entry has left the queue, so a retry cannot announce it twice.
                if let Some(ready) = ready_event(&entry.input, &receipt, SystemClock.now().0) {
                    (self.0.announce)(ready);
                }
                Ok(PublicationStatus::Published(receipt))
            }
            Err(ServiceError::Status {
                code: Some(code), ..
            }) if code == "STORAGE_LIMIT_REACHED" => {
                self.defer(scope, &entry.id).await?;
                Ok(PublicationStatus::Queued)
            }
            Err(ServiceError::Status { status, .. })
                if (400..500).contains(&status) && !matches!(status, 403 | 408 | 429) =>
            {
                self.0.store.fail(scope, &entry.id).await?;
                Err(QueueError::Rejected)
            }
            Err(ServiceError::NotFound) => {
                self.0.store.fail(scope, &entry.id).await?;
                Err(QueueError::Rejected)
            }
            Err(_) => {
                self.defer(scope, &entry.id).await?;
                Ok(PublicationStatus::Queued)
            }
        }
    }

    async fn defer(&self, scope: &Scope, id: &ExplainerPublishId) -> Result<(), StoreError> {
        self.0
            .store
            .defer(scope, id, SystemClock.now().0.saturating_add(RETRY_MS))
            .await
    }
}

async fn linked_scope(environment: &EnvironmentStore) -> Option<Scope> {
    environment
        .read_link_snapshot()
        .await
        .ok()
        .flatten()
        .filter(|link| link.ended.is_none())
        .map(|link| Scope {
            service: link.service_origin,
            account: link.account_id,
            environment: link.environment_id,
        })
}

/// Whether `caller` may see what the linked Account publishes. A Relay session that began under
/// another Account may not, even while it stays open.
pub async fn sees_publications(environment: &EnvironmentStore, caller: &SessionCaller) -> bool {
    let Some(relay) = caller.relay_context() else {
        return true;
    };
    let scope = relay.session_attachment::<Scope>();
    scope.is_some() && scope == linked_scope(environment).await
}

/// The ready event of a delivered publication, or `None` when no terminal published it.
fn ready_event(
    input: &Publication,
    receipt: &ExplainerPublication,
    published_at_ms: i64,
) -> Option<EnvironmentExplainerReady> {
    let terminal = input.origin.as_ref()?.terminal.as_ref()?;
    Some(EnvironmentExplainerReady {
        explainer_id: receipt.id.clone(),
        version: receipt.version,
        title: input.title.clone(),
        core_id: terminal.core_id.clone(),
        terminal_id: terminal.address.clone(),
        published_at_ms,
        has_thumbnail: receipt.thumbnail.map(|held| held != 0),
    })
}

/// Converts the earliest queued retry deadline into a bounded wake delay.
///
/// `None` means there is no approved queued work (or the Computer is unlinked), so the
/// outbox parks on explicit wake notifications with no timer.
fn wait_duration(next_due_ms: Option<i64>, now_ms: i64) -> Option<Duration> {
    let due_ms = next_due_ms?;
    let remaining_ms = due_ms.saturating_sub(now_ms).max(10);
    Some(Duration::from_millis(
        u64::try_from(remaining_ms).unwrap_or(10),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!("{label}-{}", Uuid::new_v4()))
    }

    #[test]
    fn wait_duration_returns_none_without_work_and_clamps_past_deadlines() {
        assert_eq!(wait_duration(None, 100), None);
        assert_eq!(
            wait_duration(Some(250), 100),
            Some(Duration::from_millis(150))
        );
        assert_eq!(
            wait_duration(Some(50), 100),
            Some(Duration::from_millis(10))
        );
    }

    #[tokio::test(start_paused = true)]
    async fn unlinked_outbox_parks_with_zero_periodic_wakeups() {
        let dir = temp_dir("sigo-outbox-park");
        sigo_store::ensure_private_dir(&dir).unwrap();
        let stop_tx = CancellationToken::new();
        let stop_rx = stop_tx.clone();
        let (_link_tx, link_rx) = watch::channel(0u64);
        let outbox = ExplainerOutbox::start(
            EnvironmentStore::new(&dir),
            None,
            stop_rx,
            link_rx,
            Arc::new(|_| {}),
        )
        .await
        .unwrap();
        // Let the runner perform its single startup pass and park.
        tokio::time::sleep(Duration::from_millis(1)).await;
        let startup_wakeups = outbox.0.wakeups.load(AtomicOrdering::Relaxed);
        assert_eq!(startup_wakeups, 1);

        tokio::time::advance(Duration::from_secs(3600)).await;
        tokio::time::sleep(Duration::from_millis(1)).await;
        assert_eq!(
            outbox.0.wakeups.load(AtomicOrdering::Relaxed),
            startup_wakeups,
            "unlinked outbox must not poll while idle"
        );

        stop_tx.cancel();
        outbox.shutdown().await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A service that answers publications with `statuses` in order, then with 503.
    async fn service(statuses: &'static [&'static str]) -> String {
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let mut statuses = statuses.iter();
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut request = Vec::new();
                let mut chunk = [0u8; 4096];
                while !String::from_utf8_lossy(&request).contains("\"publishId\"")
                    || !request.ends_with(b"}")
                {
                    match socket.read(&mut chunk).await {
                        Ok(0) | Err(_) => break,
                        Ok(read) => request.extend_from_slice(&chunk[..read]),
                    }
                }
                let status = statuses.next().copied().unwrap_or("503 Unavailable");
                let body = if status.starts_with("201") {
                    r#"{"id":"0b9f6c1e-3f0a-4a53-9d3c-6a4b2f1d7e10","version":2,"thumbnail":1}"#
                } else {
                    r#"{"code":"UNAVAILABLE"}"#
                };
                let answer = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = socket.write_all(answer.as_bytes()).await;
            }
        });
        origin
    }

    struct Fixture {
        dir: PathBuf,
        outbox: ExplainerOutbox,
        ready: Arc<std::sync::Mutex<Vec<EnvironmentExplainerReady>>>,
        stop: CancellationToken,
        _link: watch::Sender<u64>,
    }

    impl Fixture {
        async fn new(statuses: &'static [&'static str]) -> Self {
            let origin = service(statuses).await;
            let dir = temp_dir("sigo-outbox-ready");
            sigo_store::ensure_private_dir(&dir).unwrap();
            let environment = EnvironmentStore::new(&dir);
            environment.load_or_create_environment_id().await.unwrap();
            environment
                .save_account_link_at(&origin, &"account-1".parse().unwrap(), 1, None, None)
                .await
                .unwrap();
            let credential: CredentialReader = Arc::new(|_| {
                Box::pin(async {
                    Some(PublicationCredential {
                        bearer: "token".to_owned().into(),
                        account_id: "account-1".parse().unwrap(),
                    })
                })
            });
            let ready = Arc::new(std::sync::Mutex::new(Vec::new()));
            let announced = Arc::clone(&ready);
            let stop = CancellationToken::new();
            let stop_rx = stop.clone();
            let (link, link_rx) = watch::channel(0u64);
            let outbox = ExplainerOutbox::start(
                environment,
                Some(credential),
                stop_rx,
                link_rx,
                Arc::new(move |event| announced.lock().unwrap().push(event)),
            )
            .await
            .unwrap();
            Self {
                dir,
                outbox,
                ready,
                stop,
                _link: link,
            }
        }

        async fn publish(&self, terminal: Option<(&str, &str)>) -> PublicationStatus {
            let scope = self.outbox.scope().await.unwrap();
            let input = Publication {
                title: "Retry policy".into(),
                html: "<p>Three attempts</p>".into(),
                source_note: "Fixture.".into(),
                origin: Some(sigo_service_client::ExplainerOrigin {
                    terminal: terminal.map(|(core, address)| {
                        sigo_service_client::ExplainerTerminal {
                            core_id: core.parse().unwrap(),
                            address: address.parse().unwrap(),
                        }
                    }),
                    ..Default::default()
                }),
                ..Default::default()
            };
            self.outbox.submit(&scope, input, None).await.unwrap().1
        }

        async fn consent(&self) {
            let scope = self.outbox.scope().await.unwrap();
            let request = self.outbox.pending(&scope).await.unwrap().unwrap();
            assert!(self.outbox.decide(&scope, &request.id, true).await.unwrap());
        }

        fn ready(&self) -> Vec<EnvironmentExplainerReady> {
            self.ready.lock().unwrap().clone()
        }

        async fn stop(self) {
            self.stop.cancel();
            self.outbox.shutdown().await;
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    #[tokio::test]
    async fn a_delivered_publication_is_announced_once_with_its_terminal() {
        let fixture = Fixture::new(&["201 Created"]).await;
        assert!(matches!(
            fixture.publish(Some(("core-1", "term-7"))).await,
            PublicationStatus::WaitingForOwner
        ));
        assert!(fixture.ready().is_empty(), "nothing reached Sigo yet");

        fixture.consent().await;
        tokio::time::timeout(Duration::from_secs(20), async {
            while fixture.ready().is_empty() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        // A second pass of the queue finds nothing left to announce.
        fixture.outbox.0.wake.notify_one();
        tokio::time::sleep(Duration::from_millis(100)).await;

        let ready = fixture.ready();
        assert_eq!(ready.len(), 1);
        assert_eq!(
            ready[0].explainer_id.as_str(),
            "0b9f6c1e-3f0a-4a53-9d3c-6a4b2f1d7e10"
        );
        assert_eq!(ready[0].version, 2);
        assert_eq!(ready[0].title, "Retry policy");
        assert_eq!(ready[0].core_id.as_str(), "core-1");
        assert_eq!(ready[0].terminal_id.as_str(), "term-7");
        assert_eq!(ready[0].has_thumbnail, Some(true));
        assert!(ready[0].published_at_ms > 0);
        fixture.stop().await;
    }

    #[tokio::test]
    async fn queued_rejected_and_terminal_less_publications_are_not_announced() {
        let fixture = Fixture::new(&["201 Created", "400 Bad Request", "503 Unavailable"]).await;
        let _ = fixture.publish(None).await;
        fixture.consent().await;
        let scope = fixture.outbox.scope().await.unwrap();
        // The first publication, from no terminal, reaches Sigo.
        tokio::time::timeout(Duration::from_secs(20), async {
            while fixture
                .outbox
                .0
                .store
                .next_due_ms(&scope)
                .await
                .unwrap()
                .is_some()
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        let input = |title: &str| Publication {
            title: title.into(),
            html: "<p>Page</p>".into(),
            source_note: "Fixture.".into(),
            origin: Some(sigo_service_client::ExplainerOrigin {
                terminal: Some(sigo_service_client::ExplainerTerminal {
                    core_id: "core-1".parse().unwrap(),
                    address: "term-7".parse().unwrap(),
                }),
                ..Default::default()
            }),
            ..Default::default()
        };
        // Another pass may hold the queue; then the publication is delivered by that pass.
        let rejected = fixture.outbox.submit(&scope, input("Rejected"), None).await;
        assert!(!matches!(
            rejected,
            Ok((_, PublicationStatus::Published(_)))
        ));
        tokio::time::timeout(Duration::from_secs(20), async {
            while fixture
                .outbox
                .0
                .store
                .next_due_ms(&scope)
                .await
                .unwrap()
                .is_some()
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        let queued = fixture
            .outbox
            .submit(&scope, input("Queued"), None)
            .await
            .unwrap();
        assert!(matches!(queued.1, PublicationStatus::Queued));
        assert_eq!(fixture.ready(), []);
        fixture.stop().await;
    }
}
