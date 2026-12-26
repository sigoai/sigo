//! Devices that can access this computer, for native Settings (`DeskDevices` board).
//!
//! The Host daemon owns device trust; this module reads it and forwards the owner's decisions over
//! the local socket. Nothing is cached, so Settings never shows a decision that did not happen.

pub use crate::bindings::devices::snapshot::{
    OwnerDevice, OwnerDeviceApproval, OwnerDevices, RevokedOwnerDevice,
};
use sigo_account_client::{ConfirmationDecision, ConfirmationPort, ConfirmationPrompt};
use sigo_environment_client::EnvironmentClient;
pub(crate) use sigo_environment_client::owner_devices::OwnerDeviceAction;
use sigo_environment_client::owner_devices::{OwnerDevicePort, OwnerPrompt};
use sigo_types::BoxFuture;

use crate::account::AccountController;
use crate::computers::ComputersManager;
use crate::state::ShellError;

async fn local_client(computers: &ComputersManager) -> Result<EnvironmentClient, ShellError> {
    let (client, _) = computers.resolve_environment_client(None).await?;
    Ok(client)
}

pub(crate) async fn list(computers: &ComputersManager) -> Result<OwnerDevices, ShellError> {
    let info = local_client(computers)
        .await?
        .list_devices()
        .await
        .map_err(|err| ShellError::Workbench(err.to_string()))?;
    Ok(sigo_environment_client::owner_devices::OwnerDevices::from(info).into())
}

pub(crate) async fn apply(
    computers: &ComputersManager,
    account: &AccountController,
    action: OwnerDeviceAction,
) -> Result<bool, ShellError> {
    action.apply(&LocalOwner { computers, account }).await
}

struct LocalOwner<'a> {
    computers: &'a ComputersManager,
    account: &'a AccountController,
}

impl OwnerDevicePort for LocalOwner<'_> {
    type Error = ShellError;

    fn confirm(&self, prompt: OwnerPrompt) -> BoxFuture<'_, Result<bool, ShellError>> {
        let prompt = match prompt {
            OwnerPrompt::Revoke(name) => revoke_prompt(&name),
            OwnerPrompt::SignOutOthers => sign_out_others_prompt(),
            OwnerPrompt::RetrySignOut => ConfirmationPrompt {
                title: "Your other apps and browsers are still signed in".to_owned(),
                message: "Sigo could not sign them out. Check your connection, then try again."
                    .to_owned(),
                confirm_label: "Try again".to_owned(),
                ..sign_out_others_prompt()
            },
        };
        Box::pin(async move {
            self.account
                .confirmation()
                .confirm(prompt)
                .await
                .map(|decision| decision == ConfirmationDecision::Confirmed)
                .map_err(|err| ShellError::Account(err.to_string()))
        })
    }

    fn decide(&self, action: OwnerDeviceAction) -> BoxFuture<'_, Result<bool, ShellError>> {
        Box::pin(async move {
            local_client(self.computers)
                .await?
                .decide_owner_device(action)
                .await
                .map_err(|err| ShellError::Workbench(err.to_string()))
        })
    }

    fn can_sign_out_others(&self) -> bool {
        self.account.can_sign_out_other_sessions()
    }

    fn sign_out_others(&self) -> BoxFuture<'_, Result<(), ShellError>> {
        Box::pin(self.account.sign_out_other_sessions())
    }
}

fn sign_out_others_prompt() -> ConfirmationPrompt {
    ConfirmationPrompt {
        action_kind: "owner_sign_out_others".to_owned(),
        title: "Sign out your other apps and browsers?".to_owned(),
        message: "The device you revoked may still be signed in to your account. This signs out every app and browser except this one. Personal access tokens keep working."
            .to_owned(),
        target: String::new(),
        confirm_label: "Sign out others".to_owned(),
        cancel_label: "Not now".to_owned(),
        destructive: true,
    }
}

fn revoke_prompt(name: &str) -> ConfirmationPrompt {
    ConfirmationPrompt {
        action_kind: "owner_revoke_device".to_owned(),
        title: format!("Revoke {name}?"),
        message: "It disconnects now and can't open this computer until you restore it from Revoked. From then on, a new device waits for your approval. The device stays signed in to your account."
            .to_owned(),
        target: name.to_owned(),
        confirm_label: "Revoke".to_owned(),
        cancel_label: "Cancel".to_owned(),
        destructive: true,
    }
}
