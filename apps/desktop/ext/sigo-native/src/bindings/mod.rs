//! NSH modules and the view models they expose.

pub(crate) mod account;
pub(crate) mod add_phone;
pub(crate) mod chat;
pub(crate) mod computer;
pub(crate) mod computers;
pub(crate) mod connectors;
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
use sigo_environment_client::{EnvironmentClient, EnvironmentClientError};
use sigo_types::id::EnvironmentId;

/// Run controller work on the owned Tokio runtime, including cancellation errors.
async fn run<T, F>(call: impl FnOnce(std::sync::Arc<CompositionRoot>) -> F) -> Result<T, ShellError>
where
    F: Future<Output = T> + Send + 'static,
    T: Send + 'static,
{
    let active = root()?;
    let task = call(std::sync::Arc::clone(&active));
    active.runtime.run_tracked(task).await
}

fn environment_of(value: &str) -> Result<Option<EnvironmentId>, ShellError> {
    match value.trim() {
        "" | "local" => Ok(None),
        value => value.parse().map(Some).map_err(|_| {
            ShellError::InvalidIntent(
                "Invalid computer. Open Settings > Devices and try again.".to_owned(),
            )
        }),
    }
}

/// Calls the Host daemon of `computer`, which is an Environment ID, or `local` for this computer.
async fn environment_call<T, V, F>(
    computer: &str,
    call: impl FnOnce(EnvironmentClient) -> F + Send + 'static,
) -> Result<V, ShellError>
where
    T: Send + 'static,
    V: From<T>,
    F: Future<Output = Result<T, EnvironmentClientError>> + Send + 'static,
{
    let environment = environment_of(computer)?;
    let response = run(|active| async move {
        let (client, _) = active
            .computers
            .resolve_environment_client(environment.as_ref())
            .await?;
        call(client)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))
    })
    .await??;
    Ok(response.into())
}
