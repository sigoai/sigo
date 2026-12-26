use sigo_access::{EnvironmentLink, EnvironmentPort};
use sigo_types::{BoxFuture, id::EnvironmentId};
use std::path::PathBuf;

/// Local reads for Environment identity, Account link, and relay public-key reads.
pub struct AccessEnvironment {
    state_dir: PathBuf,
}

impl AccessEnvironment {
    pub fn new(state_dir: impl Into<PathBuf>) -> Self {
        Self {
            state_dir: state_dir.into(),
        }
    }
}

impl EnvironmentPort for AccessEnvironment {
    fn environment_id(&self) -> BoxFuture<'_, EnvironmentId> {
        Box::pin(sigo_terminal_streams::resolve_local_environment_id(
            &self.state_dir,
        ))
    }

    fn environment_name(&self) -> BoxFuture<'_, String> {
        Box::pin(async move {
            sigo_environment_store::EnvironmentStore::new(&self.state_dir)
                .computer_name()
                .await
        })
    }

    fn active_link(&self) -> BoxFuture<'_, Option<EnvironmentLink>> {
        Box::pin(async move {
            let snapshot = sigo_environment_store::EnvironmentStore::new(&self.state_dir)
                .read_link_snapshot()
                .await
                .ok()
                .flatten()?;
            if snapshot.ended.is_some() {
                return None;
            }
            Some(EnvironmentLink {
                environment_id: snapshot.environment_id,
                service_origin: snapshot.service_origin,
                account_id: snapshot.account_id,
            })
        })
    }

    fn environment_public_key_b64u(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move {
            sigo_environment_store::EnvironmentStore::new(&self.state_dir)
                .read_environment_public_key_b64u()
                .await
                .ok()
                .flatten()
        })
    }
}
