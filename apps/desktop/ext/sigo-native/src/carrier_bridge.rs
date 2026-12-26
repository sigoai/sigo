//! Desktop adapters for computer lookup and native owner confirmation.

use sigo_account_client::{
    AccountError, ConfirmationDecision, ConfirmationPort, ConfirmationPrompt,
};
use sigo_environment_client::EnvironmentClient;
use sigo_types::{BoxFuture, id::EnvironmentId};
pub use sigo_web_surface_client::{CarrierBridge, CarrierBridgeSnapshot};
use sigo_web_surface_client::{CarrierPort, ResolveError};

use crate::account::AccountController;
use crate::computers::ComputersManager;

pub(crate) struct DesktopCarrierPort {
    pub computers: ComputersManager,
    pub account: AccountController,
}

impl CarrierPort for DesktopCarrierPort {
    fn resolve<'a>(
        &'a self,
        environment: &'a EnvironmentId,
    ) -> BoxFuture<'a, Result<(EnvironmentClient, bool), ResolveError>> {
        Box::pin(async move {
            self.computers
                .resolve_environment_client(Some(environment))
                .await
                .map_err(|error| ResolveError(Box::new(error)))
        })
    }

    fn confirm(
        &self,
        prompt: ConfirmationPrompt,
    ) -> BoxFuture<'_, Result<ConfirmationDecision, AccountError>> {
        self.account.confirmation().confirm(prompt)
    }
}
