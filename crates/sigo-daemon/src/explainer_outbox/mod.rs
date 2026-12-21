//! Durable explicit Explainer publications scoped to a linked Computer and Account.

mod rpc;
pub(crate) mod store;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use sigo_explainer_capture::{CaptureError, capture_public};
use sigo_service_client::explainers::ExplainerPublication;
use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_store::StoreError;
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::{Mutex, Notify, watch};
use tokio_util::task::TaskTracker;
use uuid::Uuid;

use self::store::{Entry, Outbox, Pending, Publication, Scope, Stage, SubmitOutcome};
use crate::daemon::ReplicaCredentialReader;
use crate::relay_link::read_environment_snapshot;

pub(crate) use self::rpc::ExplainerPublicationRpc;

const RETRY_MS: i64 = 30_000;
const DRAIN_INTERVAL: Duration = Duration::from_secs(5);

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

#[derive(Clone)]
pub(crate) struct ExplainerOutbox(Arc<Inner>);

struct Inner {
    state_dir: PathBuf,
    store: Outbox,
    credential: Option<ReplicaCredentialReader>,
    wake: Notify,
    sending: Mutex<()>,
    tasks: TaskTracker,
}

impl ExplainerOutbox {
    pub(crate) fn start(
        state_dir: &Path,
        credential: Option<ReplicaCredentialReader>,
        shutdown: watch::Receiver<bool>,
    ) -> Result<Self, StoreError> {
        let outbox = Self(Arc::new(Inner {
            state_dir: state_dir.to_owned(),
            store: Outbox::open(state_dir)?,
            credential,
            wake: Notify::new(),
            sending: Mutex::new(()),
            tasks: TaskTracker::new(),
        }));
        outbox.0.tasks.spawn(outbox.clone().run(shutdown));
        Ok(outbox)
    }

    /// Stops the outbox loop and explicitly closes its SQLite writer thread.
    pub(crate) async fn shutdown(&self) {
        self.0.tasks.close();
        let _ = tokio::time::timeout(Duration::from_secs(2), self.0.tasks.wait()).await;
        self.0.store.close();
    }

    pub(crate) fn scope(&self) -> Option<Scope> {
        read_environment_snapshot(&self.0.state_dir)
            .ok()
            .flatten()
            .filter(|link| link.unlinked_at.is_none())
            .map(|link| Scope {
                service: link.service_origin,
                account: link.account_id,
                environment: link.environment_id,
            })
    }

    fn pending(&self, scope: &Scope) -> Result<Option<Pending>, StoreError> {
        self.0.store.pending(scope)
    }

    fn decide(&self, scope: &Scope, id: &str, approve: bool) -> Result<bool, StoreError> {
        if self.scope().as_ref() != Some(scope) {
            return Ok(false);
        }
        let changed = self.0.store.decide(scope, id, approve)?;
        self.0.wake.notify_one();
        Ok(changed)
    }

    async fn submit(
        &self,
        scope: &Scope,
        input: Publication,
        bound_publish_id: Option<String>,
    ) -> Result<(String, PublicationStatus), QueueError> {
        let id = bound_publish_id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let saved = self.0.store.submit(scope, &id, &input)?;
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
        id: &str,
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
        if self.scope().as_ref() != Some(scope) {
            return Ok(waiting);
        }
        let entry = Entry {
            id: id.to_owned(),
            input,
            stage: Stage::Raw,
        };
        let entry = match self.capture_entry(scope, entry).await {
            Ok(Some(entry)) => entry,
            Ok(None) => return Ok(waiting),
            Err(error) => {
                self.0.store.remove(scope, id)?;
                return Err(error);
            }
        };
        if self
            .0
            .store
            .next(scope, SystemClock.now().0)?
            .is_some_and(|head| head.id == id)
        {
            return self.deliver(scope, entry).await;
        }
        Ok(waiting)
    }

    async fn run(self, mut shutdown: watch::Receiver<bool>) {
        while !*shutdown.borrow() {
            let scope = self.scope();
            if let Some(scope) = scope {
                tokio::select! {
                    result = self.drain_one(&scope) => {
                        if matches!(result, Ok(true)) {
                            continue;
                        }
                    }
                    _ = shutdown.changed() => break,
                }
            }
            tokio::select! {
                () = self.0.wake.notified() => {},
                () = tokio::time::sleep(DRAIN_INTERVAL) => {},
                _ = shutdown.changed() => break,
            }
        }
    }

    async fn drain_one(&self, scope: &Scope) -> Result<bool, QueueError> {
        let _guard = self.0.sending.lock().await;
        let Some(entry) = self.0.store.next(scope, SystemClock.now().0)? else {
            return Ok(false);
        };
        let id = entry.id.clone();
        let entry = match self.capture_entry(scope, entry).await {
            Ok(Some(entry)) => entry,
            Ok(None) => return Ok(false),
            Err(_) => {
                // Keep an unpublishable explicit intent on this Computer for diagnosis.
                self.0.store.fail(scope, &id)?;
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
            let handle = tokio::runtime::Handle::current();
            let html = entry.input.html;
            let result =
                tokio::task::spawn_blocking(move || handle.block_on(capture_public(&html)))
                    .await
                    .map_err(|_| QueueError::Rejected)?;
            match result {
                Ok(html) => {
                    if !self.0.store.seal(scope, &entry.id, &html)? {
                        return Ok(None);
                    }
                    entry.input.html = html;
                }
                Err(CaptureError::Offline { .. }) => {
                    self.defer(scope, &entry.id)?;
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
            .and_then(|reader| reader(&scope.service))
            .filter(|credential| credential.account_id == scope.account);
        let origin = ServiceOrigin::parse(&scope.service).ok();
        let client = origin
            .and_then(|origin| ServiceClient::with_timeout(origin, Duration::from_secs(35)).ok());
        let (Some(credential), Some(client)) = (credential, client) else {
            self.defer(scope, &entry.id)?;
            return Ok(PublicationStatus::Queued);
        };
        if self.scope().as_ref() != Some(scope) {
            return Ok(PublicationStatus::Queued);
        }
        let input = entry.input.as_request(&entry.id);
        match client
            .publish_explainer(credential.bearer.expose_secret(), &input)
            .await
        {
            Ok(receipt) => {
                if crate::explainer_follow_ups::record_publication(
                    &self.0.state_dir,
                    &scope.service,
                    &scope.account,
                    &input,
                    &receipt,
                    entry.input.pane_created_at,
                )
                .is_err()
                {
                    self.defer(scope, &entry.id)?;
                    return Ok(PublicationStatus::Queued);
                }
                self.0.store.complete(scope, &entry.id, &receipt)?;
                Ok(PublicationStatus::Published(receipt))
            }
            Err(ServiceError::Status {
                code: Some(code), ..
            }) if code == "STORAGE_LIMIT_REACHED" => {
                self.defer(scope, &entry.id)?;
                Ok(PublicationStatus::Queued)
            }
            Err(ServiceError::Status { status, .. })
                if (400..500).contains(&status) && !matches!(status, 403 | 408 | 429) =>
            {
                self.0.store.fail(scope, &entry.id)?;
                Err(QueueError::Rejected)
            }
            Err(ServiceError::NotFound) => {
                self.0.store.fail(scope, &entry.id)?;
                Err(QueueError::Rejected)
            }
            Err(_) => {
                self.defer(scope, &entry.id)?;
                Ok(PublicationStatus::Queued)
            }
        }
    }

    fn defer(&self, scope: &Scope, id: &str) -> Result<(), StoreError> {
        self.0
            .store
            .defer(scope, id, SystemClock.now().0.saturating_add(RETRY_MS))
    }
}
