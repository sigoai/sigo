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

async fn json_response<T: serde::Serialize + Send + 'static>(
    call: impl Future<Output = Result<T, ShellError>> + Send + 'static,
) -> Result<String, ShellError> {
    let response = root()?.runtime.run_tracked(call).await??;
    serde_json::to_string(&response).map_err(|err| {
        ShellError::InvalidIntent(format!(
            "Cannot read the response. Refresh the view and try again. {err}"
        ))
    })
}

/// Run controller work on the owned Tokio runtime, including cancellation errors.
async fn run<T, F>(call: impl FnOnce(&'static CompositionRoot) -> F) -> Result<T, ShellError>
where
    F: Future<Output = T> + Send + 'static,
    T: Send + 'static,
{
    let active = root()?;
    active.runtime.run_tracked(call(active)).await
}
