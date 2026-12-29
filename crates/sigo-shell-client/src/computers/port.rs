//! Account and local workbench effects used by the Computer directory.

use super::ComputerError;
use sigo_environment_client::{EnvironmentClient, WindowDemand};
use sigo_service_client::{AccountIdentity, ReportedEnvironmentOrigin, ServiceOrigin};
use sigo_types::{BoxFuture, id::AccountId, secret::SecretString};
use tokio::sync::watch;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccountState {
    SignedIn,
    SignedOut,
    Pending,
}

#[derive(Clone, PartialEq, Eq)]
pub struct AccountView {
    pub phase: AccountState,
    pub service_origin: String,
    pub account_id: Option<AccountId>,
}

impl AccountView {
    /// `None` while nobody is signed in.
    #[must_use]
    pub fn identity(&self) -> Option<AccountIdentity> {
        let account_id = self.account_id.clone()?;
        (self.phase == AccountState::SignedIn).then(|| AccountIdentity {
            service_origin: self.service_origin.clone(),
            account_id,
        })
    }
}

pub trait AccountChanges: Send {
    fn current(&mut self) -> AccountView;
    fn changed(&mut self) -> BoxFuture<'_, bool>;
}

pub trait ComputerPort: Send + Sync {
    fn account(&self) -> AccountView;
    fn service_origin(&self) -> ServiceOrigin;
    fn account_changes(&self) -> Box<dyn AccountChanges>;
    fn session_bearer(&self) -> BoxFuture<'_, Result<SecretString, ComputerError>>;
    fn local_environment(&self) -> Option<EnvironmentClient>;
    fn ensure_local_environment(&self) -> BoxFuture<'_, Result<EnvironmentClient, ComputerError>>;
    fn subscribe_environment(&self) -> watch::Receiver<Option<EnvironmentClient>>;
    fn subscribe_superseded(&self) -> watch::Receiver<bool>;
    fn window_demand(&self) -> WindowDemand;
    fn reported_origin<'a>(
        &'a self,
        service: &'a ServiceOrigin,
        account: &'a AccountId,
    ) -> BoxFuture<'a, Option<ReportedEnvironmentOrigin>>;
}
