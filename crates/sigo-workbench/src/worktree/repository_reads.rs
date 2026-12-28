//! Git metadata of Space folders, read in the background and shared by every layout request.
//!
//! Git can take seconds on a busy computer, and the layout must not wait for it: a request gets
//! what is known within `ANSWER_BUDGET`, and `LayoutService/WatchLayout` sends the rest later. A
//! read belongs to this service and not to its request, so a request that ends early loses nothing.

use super::repo::compute_repository_projection_json;
use super::{Duration, HashMap, HashSet, Value, space_places, watch};
use sigo_types::sync::MutexExt;
use std::sync::{Arc, Mutex as StdMutex};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

/// The longest that a layout answer waits for Git.
const ANSWER_BUDGET: Duration = Duration::from_millis(500);

/// Folders read at the same time.
const MAX_CONCURRENT_READS: usize = 4;

/// Per-Space repository metadata (ADR-0009, SIGO-198) as far as it is known.
pub(crate) struct RepositoryProjection {
    pub(crate) repositories_json: HashMap<String, String>,
    /// Spaces whose folder is unknown or was never read.
    pub(crate) pending: Vec<String>,
    /// `false` while a read runs that can still change this projection.
    pub(crate) settled: bool,
}

impl RepositoryProjection {
    /// Remote machines have no repository metadata.
    pub(crate) fn none() -> Self {
        Self {
            repositories_json: HashMap::new(),
            pending: Vec::new(),
            settled: true,
        }
    }
}

/// What the last finished read of a folder found.
#[derive(Default)]
enum FolderContent {
    #[default]
    NeverRead,
    NoRepository,
    Repository(String),
}

/// One folder. A read is running exactly while `finished < requested`.
#[derive(Default)]
struct FolderState {
    requested: u64,
    finished: u64,
    content: FolderContent,
}

type Folder = Arc<watch::Sender<FolderState>>;

#[derive(Clone)]
pub(crate) struct RepositoryReads {
    /// Aborted with the last handle, so a Git that hangs never holds up a shutdown.
    tasks: Arc<StdMutex<JoinSet<()>>>,
    permits: Arc<Semaphore>,
    folders: Arc<StdMutex<HashMap<String, Folder>>>,
}

impl Default for RepositoryReads {
    fn default() -> Self {
        Self {
            tasks: Arc::default(),
            permits: Arc::new(Semaphore::new(MAX_CONCURRENT_READS)),
            folders: Arc::default(),
        }
    }
}

impl RepositoryReads {
    /// Reads the folder of every Space again and returns what is known within `ANSWER_BUDGET`.
    pub(crate) async fn refresh(
        &self,
        doc: Option<&Value>,
        terminal_cwds: &HashMap<String, String>,
    ) -> RepositoryProjection {
        let places: HashSet<String> = space_places(doc, terminal_cwds).into_values().collect();
        let reads: Vec<_> = places
            .into_iter()
            .map(|place| self.request(place))
            .collect();
        let all_read = async {
            for (mut state, request) in reads {
                let _ = state.wait_for(|state| state.finished >= request).await;
            }
        };
        let _ = tokio::time::timeout(ANSWER_BUDGET, all_read).await;
        self.known(doc, terminal_cwds)
    }

    /// Returns what is known now, without starting a read.
    pub(crate) fn known(
        &self,
        doc: Option<&Value>,
        terminal_cwds: &HashMap<String, String>,
    ) -> RepositoryProjection {
        let mut projection = RepositoryProjection::none();
        let Some(spaces) = doc.and_then(|d| d.get("spaces")).and_then(Value::as_array) else {
            return projection;
        };
        let places = space_places(doc, terminal_cwds);
        let folders = self.folders.lock_unpoisoned();
        for space in spaces {
            let Some(space_id) = space.get("id").and_then(Value::as_str) else {
                continue;
            };
            let Some(folder) = places.get(space_id).and_then(|place| folders.get(place)) else {
                projection.pending.push(space_id.to_owned());
                continue;
            };
            let state = folder.borrow();
            projection.settled &= state.finished == state.requested;
            match &state.content {
                FolderContent::NeverRead => projection.pending.push(space_id.to_owned()),
                FolderContent::Repository(json) => {
                    projection
                        .repositories_json
                        .insert(space_id.to_owned(), json.clone());
                }
                FolderContent::NoRepository => {}
            }
        }
        projection
    }

    /// Asks for a read that starts after this call. Requests made while one runs share the next.
    fn request(&self, place: String) -> (watch::Receiver<FolderState>, u64) {
        let folder = Arc::clone(
            self.folders
                .lock_unpoisoned()
                .entry(place.clone())
                .or_default(),
        );
        let mut request = 0;
        let mut is_idle = false;
        folder.send_modify(|state| {
            is_idle = state.finished == state.requested;
            state.requested += 1;
            request = state.requested;
        });
        let receiver = folder.subscribe();
        if is_idle {
            let permits = Arc::clone(&self.permits);
            let mut tasks = self.tasks.lock_unpoisoned();
            while tasks.try_join_next().is_some() {}
            tasks.spawn(read_until_current(place, folder, permits));
        }
        (receiver, request)
    }
}

async fn read_until_current(place: String, folder: Folder, permits: Arc<Semaphore>) {
    loop {
        let Ok(_permit) = permits.acquire().await else {
            return;
        };
        let request = folder.borrow().requested;
        let content = compute_repository_projection_json(&place)
            .await
            .map_or(FolderContent::NoRepository, FolderContent::Repository);
        let mut is_current = false;
        folder.send_modify(|state| {
            state.finished = request;
            state.content = content;
            is_current = state.requested == request;
        });
        if is_current {
            return;
        }
    }
}
