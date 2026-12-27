use super::run;
pub(crate) mod requests;
mod results;
pub(crate) mod snapshot;

use super::signals::latest;
use crate::binding_id::JsId;
use crate::composition::root;
use crate::{AccountSnapshot, ShellError, account};
use nsh_core::prelude::{ModuleCx, Signal, module};
use results::{
    AccountDeletionVm, CloudUsageSummaryVm, CreatedPersonalAccessTokenVm, DeviceCodeDecisionVm,
    PersonalAccessTokenSummaryVm, RevokedPersonalAccessTokenVm,
};
use sigo_account_client::SensitiveActionResult;
use sigo_types::id::PersonalAccessTokenId;

/// Native desktop account bridge exposed to TSX via `import { SigoAccount } from "sigo-native"`.
///
/// Exposes only acyclic, secret-free snapshots and typed intent dispatchers (never bearer tokens
/// or Account JWTs).
#[module]
pub struct SigoAccount;

#[module]
impl SigoAccount {
    /// Returns a read-only reactive signal of the desktop account view-model snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<AccountSnapshot> {
        latest(
            |active| active.account.subscribe(),
            AccountSnapshot::default(),
        )
    }

    /// Starts system-browser sign-in on the selected Service.
    pub fn sign_in(_cx: &mut ModuleCx) -> Result<AccountSnapshot, ShellError> {
        Ok(root()?.begin_sign_in())
    }

    /// Reopens the exact pending system-browser sign-in URL.
    pub fn open_browser_again(_cx: &mut ModuleCx) -> Result<AccountSnapshot, ShellError> {
        Ok(root()?.open_browser_again())
    }

    /// Cancels an in-progress browser sign-in and returns to signed-out state.
    pub fn cancel_sign_in(_cx: &mut ModuleCx) -> Result<AccountSnapshot, ShellError> {
        Ok(root()?.cancel_sign_in())
    }

    /// Signs out, wipes Keychain credentials, and notifies listeners.
    pub fn sign_out(_cx: &mut ModuleCx) -> Result<AccountSnapshot, ShellError> {
        Ok(root()?.sign_out())
    }

    /// Clears the notice about computers the last sign-out could not reach.
    pub fn dismiss_unreached_computers(_cx: &mut ModuleCx) -> Result<(), ShellError> {
        let active = root()?;
        let account = active.account.clone();
        active.runtime.spawn_tracked(async move {
            let _ = account.dismiss_unreached_computers().await;
        });
        Ok(())
    }

    /// Resolves the active native sensitive-action confirmation dialog.
    pub fn resolve_confirmation(
        id: u64,
        confirmed: bool,
        _cx: &mut ModuleCx,
    ) -> Result<AccountSnapshot, ShellError> {
        let active = root()?;
        let _ = active.account.resolve_confirmation(Some(id), confirmed)?;
        Ok(active.account.snapshot())
    }

    /// Probes and switches to a self-hosted Service origin live without restart (`DP-047`).
    pub async fn switch_service_origin(address: String) -> Result<AccountSnapshot, ShellError> {
        run(|active| async move { active.account.switch_service_origin(&address).await }).await?
    }

    /// Deletes `service-origin.json` and restores the official Service origin live (`DP-047`).
    pub async fn restore_official_server() -> Result<AccountSnapshot, ShellError> {
        run(|active| async move { active.account.use_official_service().await }).await?
    }

    /// Clears any inline self-host server validation alert (`DP-047`).
    pub fn clear_service_switch_error(_cx: &mut ModuleCx) -> Result<AccountSnapshot, ShellError> {
        root()?.account.clear_service_switch_error()
    }

    /// Approves or declines a pending device pairing code via native confirmation (DP-048).
    pub async fn approve_device_code(
        user_code: String,
        approve: bool,
    ) -> Result<DeviceCodeDecisionVm, ShellError> {
        let result = sensitive_action(account::SensitiveActionRequest::ApproveDeviceCode {
            user_code,
            approve,
        })
        .await?;
        let SensitiveActionResult::DeviceCodeDecided {
            user_code,
            approved,
        } = result
        else {
            return Err(unexpected_result());
        };
        Ok(DeviceCodeDecisionVm {
            user_code,
            approved,
        })
    }

    /// Initiates native-confirmed account deletion using Keychain credentials (SIGO-1119).
    pub async fn delete_account() -> Result<AccountDeletionVm, ShellError> {
        let result = sensitive_action(account::SensitiveActionRequest::DeleteAccount).await?;
        let SensitiveActionResult::AccountDeletion(outcome) = result else {
            return Err(unexpected_result());
        };
        Ok(outcome.into())
    }

    /// Fetches the zero-wake Cloud computer usage summary.
    pub async fn fetch_cloud_usage() -> Result<CloudUsageSummaryVm, ShellError> {
        let usage = run(|active| async move { active.account.fetch_cloud_usage().await }).await??;
        Ok(usage.into())
    }

    /// Lists personal access token metadata for the signed-in account.
    pub async fn list_personal_access_tokens()
    -> Result<Vec<PersonalAccessTokenSummaryVm>, ShellError> {
        let tokens =
            run(|active| async move { active.account.list_personal_access_tokens().await })
                .await??;
        Ok(tokens.into_iter().map(Into::into).collect())
    }

    /// Returns the plaintext token once, without storing it in a snapshot or log.
    pub async fn create_personal_access_token(
        name: String,
        expires_in_days: i32,
    ) -> Result<CreatedPersonalAccessTokenVm, ShellError> {
        let result = sensitive_action(account::SensitiveActionRequest::CreatePersonalAccessToken {
            name,
            expires_in_days: u32::try_from(expires_in_days).ok().filter(|days| *days > 0),
        })
        .await?;
        let SensitiveActionResult::CreatedPersonalAccessToken(token) = result else {
            return Err(unexpected_result());
        };
        Ok(token.into())
    }

    /// Revokes an active personal access token or deletes an expired one (SIGO-1120).
    pub async fn revoke_personal_access_token(
        id: JsId<PersonalAccessTokenId>,
    ) -> Result<RevokedPersonalAccessTokenVm, ShellError> {
        run(|active| async move {
            active
                .account
                .revoke_personal_access_token(id.as_ref())
                .await
        })
        .await??;
        Ok(RevokedPersonalAccessTokenVm { revoked: true })
    }
}

async fn sensitive_action(
    request: account::SensitiveActionRequest,
) -> Result<SensitiveActionResult, ShellError> {
    run(|active| async move { active.account.execute_sensitive_action(request).await }).await?
}

fn unexpected_result() -> ShellError {
    ShellError::Workbench(
        "Unexpected account response. Refresh Account settings and try again.".into(),
    )
}
