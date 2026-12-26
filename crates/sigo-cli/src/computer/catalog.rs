use crate::completion::{CachedComputer, CompletionScope, save_completion_computers};
use sigo_service_client::environments::AccountEnvironment;
use sigo_types::id::{EnvironmentId, IdError};
use sigo_types::time::{Clock, SystemClock};
use std::path::Path;

use super::{CatalogEntry, ComputerView, format_optional_timestamp, format_timestamp_value};

pub(super) fn convert_environment(
    env: AccountEnvironment,
    local_id: Option<&EnvironmentId>,
) -> Result<CatalogEntry, IdError> {
    let local = local_id.is_some_and(|id| id.as_str() == env.id);
    let development = env.is_development();
    Ok(CatalogEntry {
        generation: env.generation,
        computer: ComputerView {
            id: env.id.parse()?,
            name: env.name,
            local,
            online: env.online,
            latency_ms: env.latency_ms,
            linked_at: format_timestamp_value(&env.linked_at),
            last_seen_at: format_optional_timestamp(env.last_seen_at.as_ref()),
            development,
        },
    })
}
pub(super) fn write_catalog_completion_cache(
    state_dir: &Path,
    scope: Option<&CompletionScope>,
    entries: &[CatalogEntry],
) {
    let Some(scope) = scope else {
        return;
    };
    let cached: Vec<CachedComputer> = entries
        .iter()
        .map(|entry| CachedComputer {
            id: entry.computer.id.clone(),
            name: entry.computer.name.clone(),
            generation: entry.generation.clone(),
            local: entry.computer.local,
        })
        .collect();
    save_completion_computers(
        state_dir,
        scope,
        &cached,
        u64::try_from(SystemClock.now().0).unwrap_or(0),
    );
}
