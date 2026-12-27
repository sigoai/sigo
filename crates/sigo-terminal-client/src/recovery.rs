//! Brings the streams of a terminal session back (ADR-0093, ADR-0095).
//!
//! One task per session decides, and it only waits for events: a new connection generation, the end
//! of a stream, and a request. A healthy session therefore costs nothing. All of them lead to the
//! same recovery, so events that arrive together replace the streams once. When the streams fail on
//! a channel that stays, the pauses grow; a generation that ended takes its attempt with it.

use std::sync::{Arc, Weak};
use std::time::Duration;

use sigo_environment_client::{
    BackoffConfig, ChannelError, EnvironmentClient, EnvironmentClientError, TerminalStreamPriority,
    jitter_seed,
};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use tracing::Instrument;

use crate::session::{SessionInner, streams_span};
use crate::types::TerminalClientError;

/// Streams that lived this long worked, so their end starts the pauses anew.
const WORKED: Duration = Duration::from_secs(5);

type Answer = Result<(), Arc<TerminalClientError>>;

// Callers wait for queue space. Cap the in-flight batch as well so a slow
// reattach cannot accumulate an unbounded list of replies.
pub(crate) const REQUEST_CAPACITY: usize = 32;

/// Somebody wants working streams now.
pub(crate) struct Request {
    /// Replaces the streams also when they work.
    pub(crate) even_if_open: bool,
    pub(crate) answer: oneshot::Sender<Answer>,
}

/// What a session tells its recovery task.
pub(crate) struct Signals {
    pub(crate) requests: mpsc::Receiver<Request>,
    /// Whether anybody wants the streams.
    pub(crate) wanted: watch::Receiver<bool>,
    /// The session ended.
    pub(crate) stop: CancellationToken,
}

/// Runs until the session ends, or until the connection client is shut down.
pub(crate) async fn follow(session: Weak<SessionInner>, env: EnvironmentClient, signals: Signals) {
    let Signals {
        mut requests,
        mut wanted,
        stop,
    } = signals;
    let mut generations = env.subscribe_generation();
    // The generation that carries the streams. A new session has just opened them.
    let mut attached = *generations.borrow_and_update();
    // Since when they work. `None` after an attempt failed.
    let mut working_since = Some(Instant::now());
    let mut pace = Pace::default();
    let mut paced_for = attached;
    let mut waiting: Vec<Request> = Vec::new();

    while !stop.is_cancelled() {
        let current = *generations.borrow_and_update();
        if current != paced_for {
            paced_for = current;
            pace = Pace::default();
        }
        collect_requests(&mut requests, &mut waiting);
        if !waiting.is_empty() {
            pace = Pace::default();
        }
        let Some(inner) = session.upgrade() else {
            return;
        };
        let lane_ended = inner.lane_ended();
        let missing = current != attached
            || lane_ended
            || waiting.iter().any(|request| request.even_if_open)
            || (!waiting.is_empty() && inner.pane_waits_for_host());
        let due = *wanted.borrow_and_update() && current.is_some() && !pace.gave_up && missing;
        if due && pace.not_before.is_none_or(|at| at <= Instant::now()) {
            if working_since.is_some_and(|since| since.elapsed() >= WORKED) {
                pace = Pace::default();
            }
            let result = tokio::select! {
                biased;
                () = stop.cancelled() => return,
                // Whatever this attempt still brings belongs to a generation that ended.
                _ = generations.changed() => continue,
                Ok(_) = wanted.wait_for(|wanted| !*wanted) => continue,
                result = attach(&inner, &env) => result,
            };
            pace.count_attempt();
            // Requests that came in during the attempt got what they asked for.
            collect_requests(&mut requests, &mut waiting);
            match result {
                Ok(()) => {
                    attached = current;
                    working_since = Some(Instant::now());
                    answer(&mut waiting, &Ok(()));
                }
                Err(TerminalClientError::Environment(EnvironmentClientError::Closed)) => return,
                Err(err) => {
                    working_since = None;
                    tracing::debug!(error = %err, "terminal streams did not come back");
                    pace.gave_up = matches!(err, TerminalClientError::RecordsRevision { .. });
                    answer(&mut waiting, &Err(Arc::new(err)));
                }
            }
            continue;
        }

        let pause = pace.not_before.filter(|_| due);
        if !due {
            let settled = if current.is_some() {
                Ok(())
            } else {
                Err(Arc::new(TerminalClientError::Environment(
                    ChannelError::NotConnected.into(),
                )))
            };
            answer(&mut waiting, &settled);
        }
        let lane_end = inner.lane_end();
        drop(inner);
        tokio::select! {
            () = stop.cancelled() => {}
            _ = generations.changed() => {}
            _ = wanted.changed() => {}
            Some(request) = requests.recv(), if waiting.len() < REQUEST_CAPACITY => waiting.push(request),
            () = lane_end, if !lane_ended => {}
            () = sleep_until(pause), if pause.is_some() => {}
        }
    }
}

/// How fast attempts on one generation may follow each other.
#[derive(Default)]
struct Pace {
    attempts: u32,
    not_before: Option<Instant>,
    /// Trying again on this generation cannot help.
    gave_up: bool,
}

impl Pace {
    fn count_attempt(&mut self) {
        self.attempts = self.attempts.saturating_add(1);
        let pause = BackoffConfig::default().delay_ms(self.attempts, jitter_seed());
        self.not_before = Some(Instant::now() + Duration::from_millis(pause));
    }
}

async fn attach(
    session: &SessionInner,
    env: &EnvironmentClient,
) -> Result<(), TerminalClientError> {
    let interactive = env
        .open_terminal_records_stream(TerminalStreamPriority::Interactive)
        .await?;
    let background = env
        .open_terminal_records_stream(TerminalStreamPriority::Background)
        .await?;
    session
        .replace_streams(interactive, Some(background))
        .instrument(streams_span(env))
        .await
}

fn collect_requests(requests: &mut mpsc::Receiver<Request>, waiting: &mut Vec<Request>) {
    while waiting.len() < REQUEST_CAPACITY {
        let Ok(request) = requests.try_recv() else {
            break;
        };
        waiting.push(request);
    }
}

fn answer(waiting: &mut Vec<Request>, answer: &Answer) {
    for request in waiting.drain(..) {
        // Whoever asked may have stopped waiting.
        let _ = request.answer.send(answer.clone());
    }
}

async fn sleep_until(at: Option<Instant>) {
    match at {
        Some(at) => tokio::time::sleep_until(at).await,
        None => std::future::pending().await,
    }
}
