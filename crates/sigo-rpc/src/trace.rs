//! Correlation IDs and the tracing span that every served call runs in (ADR-0081 section 5).

use std::future::Future;
use std::hash::{BuildHasher, RandomState};

use tracing::Instrument;

use crate::wire::{StatusCode, Trailer};

/// `trace_id` comes from the peer, so a span records only its first bytes.
const MAX_LOGGED_TRACE_ID_BYTES: usize = 64;

tokio::task_local! {
    static CURRENT_TRACE_ID: String;
}

/// Generates a compact correlation ID: 16 hex digits, the format the TypeScript client uses. It is
/// not a secret and carries no meaning.
pub fn new_trace_id() -> String {
    format!("{:016x}", RandomState::new().hash_one(()))
}

/// Trace ID of the RPC handler that is running on this task. It does not cross `tokio::spawn`.
pub fn current_trace_id() -> Option<String> {
    CURRENT_TRACE_ID.try_with(Clone::clone).ok()
}

/// Picks the ID for an outgoing call: the caller's choice, else the ID of the handler making the
/// call, else a new one.
pub(crate) fn outgoing_trace_id(requested: String) -> String {
    if requested.is_empty() {
        current_trace_id().unwrap_or_else(new_trace_id)
    } else {
        requested
    }
}

/// Runs `call` in the `rpc` span and makes `trace_id` the default for the calls it makes.
///
/// The router applies this to every handler. Use it directly only for a stream that bypasses the
/// router. `caller_kind` names the kind of peer, never an identity.
pub async fn in_rpc_span<F: Future>(
    method: &str,
    stream_id: u32,
    trace_id: &str,
    caller_kind: &'static str,
    call: F,
) -> F::Output {
    let logged_end = trace_id.floor_char_boundary(MAX_LOGGED_TRACE_ID_BYTES);
    let span = tracing::info_span!(
        "rpc",
        method,
        stream_id,
        trace_id = &trace_id[..logged_end],
        caller_kind
    );
    CURRENT_TRACE_ID
        .scope(trace_id.to_owned(), call)
        .instrument(span)
        .await
}

/// Runs work that must not stop halfway, such as a change that spans several systems.
///
/// The router drops a handler when its deadline expires. `work` runs on its own task instead, so it
/// finishes after the caller has already received `DEADLINE_EXCEEDED`. It keeps the span and the
/// trace ID of the call.
pub async fn run_to_completion<T, F>(work: F) -> Result<T, Trailer>
where
    T: Send + 'static,
    F: Future<Output = Result<T, Trailer>> + Send + 'static,
{
    let trace_id = current_trace_id().unwrap_or_default();
    let tracker = tokio_util::task::TaskTracker::new();
    let task = tracker.spawn(CURRENT_TRACE_ID.scope(trace_id, work).in_current_span());
    task.await
        .unwrap_or_else(|err| Err(Trailer::error(StatusCode::Internal, "", err.to_string())))
}
