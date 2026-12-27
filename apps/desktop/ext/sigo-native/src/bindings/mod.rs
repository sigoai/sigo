//! NSH modules and the view models they expose.

pub(crate) mod account;
pub(crate) mod add_phone;
pub(crate) mod chat;
pub(crate) mod computer;
pub(crate) mod computers;
pub(crate) mod devices;
pub(crate) mod explainer_ready;
pub(crate) mod files;
pub(crate) mod inbox;
pub(crate) mod labels;
pub(crate) mod layout;
pub(crate) mod live_preview;
pub(crate) mod menu_probe;
pub(crate) mod models;
pub(crate) mod native_metrics;
pub(crate) mod projection;
pub(crate) mod scratch;
pub(crate) mod shell;
pub(crate) mod shortcuts;
pub(crate) mod sidebar_chrome;
mod signals;
pub(crate) mod updater;
pub(crate) mod web_surface;
pub(crate) mod window;

use crate::ShellError;
use crate::composition::{CompositionRoot, root};

/// Run controller work on the owned Tokio runtime, including cancellation errors.
async fn run<T, F>(call: impl FnOnce(std::sync::Arc<CompositionRoot>) -> F) -> Result<T, ShellError>
where
    F: Future<Output = T> + Send + 'static,
    T: Send + 'static,
{
    let active = root()?;
    active
        .runtime
        .run_tracked(call(std::sync::Arc::clone(&active)))
        .await
}
