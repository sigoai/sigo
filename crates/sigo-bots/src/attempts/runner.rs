//! Carries out effects in the background: at start, after every applied input, and again later
//! for the ones that could not happen yet.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use sigo_types::id::TaskId;
use tokio::task::JoinSet;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use super::{AttemptExecutor, Attempts};
use crate::config::ActivityPort;

const FIRST_RETRY: Duration = Duration::from_secs(1);
const LAST_RETRY: Duration = Duration::from_secs(30);

struct Retry {
    at: Instant,
    delay: Duration,
}

pub(crate) struct EffectRunner {
    pub(crate) attempts: Attempts,
    pub(crate) executor: Arc<dyn AttemptExecutor>,
    pub(crate) activity: Arc<dyn ActivityPort>,
}

impl EffectRunner {
    /// Runs until `stop`. An effect that is under way then stays stored and is handed out again.
    pub(crate) async fn run(self, stop: CancellationToken) {
        tokio::select! {
            biased;
            () = stop.cancelled() => {}
            () = self.carry_out_all() => {}
        }
    }

    async fn carry_out_all(&self) {
        // Before the first look, so that no change falls between them.
        let mut news = self.attempts.watch_changes();
        let mut jobs: JoinSet<(TaskId, bool)> = JoinSet::new();
        let mut running: HashSet<TaskId> = HashSet::new();
        // Tasks that changed while their effects were being carried out.
        let mut changed: HashSet<TaskId> = HashSet::new();
        let mut retries: HashMap<TaskId, Retry> = HashMap::new();
        let mut due = self.tasks_with_effects().await;
        loop {
            for task in due.drain(..) {
                if running.insert(task.clone()) {
                    jobs.spawn(self.carry_out(task));
                } else {
                    changed.insert(task);
                }
            }
            let next_retry = retries.values().map(|retry| retry.at).min();
            tokio::select! {
                biased;
                Some(job) = jobs.join_next(), if !jobs.is_empty() => {
                    let Ok((task, finished)) = job else {
                        // A job that panicked does not say whose it was. Start over.
                        jobs.abort_all();
                        while jobs.join_next().await.is_some() {}
                        running.clear();
                        tokio::time::sleep(FIRST_RETRY).await;
                        due = self.tasks_with_effects().await;
                        continue;
                    };
                    running.remove(&task);
                    let again = changed.remove(&task);
                    if finished {
                        retries.remove(&task);
                    } else {
                        let delay = retries
                            .get(&task)
                            .map_or(FIRST_RETRY, |retry| (retry.delay * 2).min(LAST_RETRY));
                        retries.insert(task.clone(), Retry { at: Instant::now() + delay, delay });
                    }
                    if again {
                        due.push(task);
                    }
                }
                Ok(()) = news.changed() => due = self.tasks_with_effects().await,
                () = tokio::time::sleep_until(next_retry.unwrap_or_else(Instant::now)),
                    if next_retry.is_some() =>
                {
                    let now = Instant::now();
                    for (task, retry) in &mut retries {
                        if retry.at <= now {
                            due.push(task.clone());
                            // Its job sets the next time.
                            retry.at = now + LAST_RETRY;
                        }
                    }
                }
            }
        }
    }

    async fn tasks_with_effects(&self) -> Vec<TaskId> {
        loop {
            let attempts = self.attempts.clone();
            match tokio::task::spawn_blocking(move || attempts.tasks_with_effects()).await {
                Ok(Ok(tasks)) => return tasks,
                Ok(Err(error)) => tracing::error!(%error, "Attempt effects cannot be read"),
                Err(error) => tracing::error!(%error, "Attempt effects cannot be read"),
            }
            tokio::time::sleep(LAST_RETRY).await;
        }
    }

    /// Says whether nothing is left to carry out for `task`.
    fn carry_out(&self, task: TaskId) -> impl Future<Output = (TaskId, bool)> + Send + 'static {
        let (attempts, executor) = (self.attempts.clone(), Arc::clone(&self.executor));
        let lease = self.activity.acquire_lease();
        async move {
            let _lease = lease;
            let finished = match attempts.carry_out(&task, &*executor).await {
                Ok(left) => left == 0,
                Err(error) => {
                    tracing::error!(%task, %error, "Attempt effects stopped");
                    false
                }
            };
            (task, finished)
        }
    }
}
