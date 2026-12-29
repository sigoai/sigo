//! NSH adapters for the Computer directory and its Relay identity.

use crate::account::{AccountController, AccountSnapshot, AccountStatus};
use crate::state::ShellError;
use crate::workbench::WorkbenchManager;
use sigo_environment_client::{ChannelError, EnvironmentClient, RelayAccountPort, WindowDemand};
use sigo_service_client::{ReportedEnvironmentOrigin, ServiceOrigin};
use sigo_shell_client::computers::{
    AccountChanges, AccountState, AccountView, ComputerError, ComputerPort,
};
use sigo_types::{BoxFuture, id::AccountId, secret::SecretString};
use tokio::sync::watch;

pub(super) struct DesktopPort {
    pub account: AccountController,
    pub workbench: WorkbenchManager,
}

pub(crate) fn account_view(state: &AccountSnapshot) -> AccountView {
    AccountView {
        phase: match state.phase {
            AccountStatus::SignedIn => AccountState::SignedIn,
            AccountStatus::SignedOut => AccountState::SignedOut,
            AccountStatus::SigningIn | AccountStatus::Failed => AccountState::Pending,
        },
        service_origin: state.service_origin.clone(),
        account_id: state.account_id.clone().into_option(),
    }
}

pub(crate) struct AccountUpdates(pub watch::Receiver<AccountSnapshot>);

impl AccountChanges for AccountUpdates {
    fn current(&mut self) -> AccountView {
        account_view(&self.0.borrow_and_update())
    }

    fn changed(&mut self) -> BoxFuture<'_, bool> {
        Box::pin(async move { self.0.changed().await.is_ok() })
    }
}

impl ComputerPort for DesktopPort {
    fn account(&self) -> AccountView {
        account_view(&self.account.snapshot())
    }

    fn service_origin(&self) -> ServiceOrigin {
        self.account.service_origin()
    }

    fn account_changes(&self) -> Box<dyn AccountChanges> {
        Box::new(AccountUpdates(self.account.subscribe()))
    }

    fn session_bearer(&self) -> BoxFuture<'_, Result<SecretString, ComputerError>> {
        Box::pin(async move {
            self.account
                .session_bearer()
                .await
                .map_err(|err| ComputerError::Account(err.to_string()))
        })
    }

    fn local_environment(&self) -> Option<EnvironmentClient> {
        self.workbench.local_environment()
    }

    fn ensure_local_environment(&self) -> BoxFuture<'_, Result<EnvironmentClient, ComputerError>> {
        Box::pin(async move {
            self.workbench
                .ensure_local_environment()
                .await
                .map_err(|err| ComputerError::Workbench(err.to_string()))
        })
    }

    fn subscribe_environment(&self) -> watch::Receiver<Option<EnvironmentClient>> {
        self.workbench.subscribe_environment()
    }

    fn subscribe_superseded(&self) -> watch::Receiver<bool> {
        self.workbench.subscribe_superseded()
    }

    fn window_demand(&self) -> WindowDemand {
        self.workbench.window_demand()
    }

    fn reported_origin<'a>(
        &'a self,
        service: &'a ServiceOrigin,
        account: &'a AccountId,
    ) -> BoxFuture<'a, Option<ReportedEnvironmentOrigin>> {
        Box::pin(async move {
            sigo_daemon_client::LocalHost::reported_environment_origin(
                &self.workbench.state_dir(),
                service,
                account,
            )
            .await
        })
    }
}

impl RelayAccountPort for AccountController {
    fn service_origin(&self) -> ServiceOrigin {
        self.service_origin()
    }

    fn account_jwt_secret(
        &self,
        force_refresh: bool,
    ) -> BoxFuture<'_, Result<SecretString, ChannelError>> {
        Box::pin(async move {
            self.account_jwt_secret(force_refresh)
                .await
                .map_err(|err| match err {
                    ShellError::Unauthenticated(_) => ChannelError::SignInRequired,
                    other => ChannelError::Unreachable(other.to_string()),
                })
        })
    }

    fn session_bearer(&self) -> BoxFuture<'_, Result<SecretString, ChannelError>> {
        Box::pin(async move {
            self.session_bearer()
                .await
                .map_err(|_| ChannelError::SignInRequired)
        })
    }

    fn get_secret(&self, name: &str) -> Option<SecretString> {
        self.keychain().get_secret(name).ok().flatten()
    }

    fn set_secret(&self, name: &str, value: &str) -> Result<(), ChannelError> {
        self.keychain()
            .set_secret(name, value)
            .map_err(|err| ChannelError::Unreachable(err.to_string()))
    }

    fn delete_secret(&self, name: &str) {
        let _ = self.keychain().delete_secret(name);
    }
}
