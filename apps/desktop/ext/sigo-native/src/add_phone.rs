//! Desktop ports for the Environment client's Add phone actor.

use crate::bindings::account::snapshot::AccountStatus;
use crate::{AccountController, WorkbenchManager, runtime::RuntimeSpawner};
use sigo_environment_client::add_phone::{self, PairingAccount, PairingPort};
use sigo_service_client::ServiceOrigin;
use sigo_types::{BoxFuture, id::AccountId, secret::SecretString};
use std::{path::PathBuf, sync::Arc};

pub(crate) use crate::bindings::add_phone::snapshot::PhonePairingSnapshot;

struct DesktopPairing {
    account: AccountController,
    workbench: WorkbenchManager,
}

impl PairingPort for DesktopPairing {
    fn account(&self) -> Option<PairingAccount> {
        let account = self.account.snapshot();
        if account.phase != AccountStatus::SignedIn {
            return None;
        }
        Some(PairingAccount {
            id: account.account_id.into_inner()?,
            origin: ServiceOrigin::parse(&account.service_origin).ok()?,
            provider: account.provider,
        })
    }

    fn state_dir(&self) -> PathBuf {
        self.workbench.state_dir()
    }

    fn session_bearer(&self) -> BoxFuture<'_, Option<SecretString>> {
        Box::pin(async move { self.account.session_bearer().await.ok() })
    }

    fn confirm(&self, id: AccountId, origin: ServiceOrigin) -> BoxFuture<'_, bool> {
        Box::pin(async move { self.account.confirm_phone_pairing(&id, &origin).await })
    }
}

pub(crate) fn start(
    account: AccountController,
    workbench: WorkbenchManager,
    runtime: &RuntimeSpawner,
) -> add_phone::PhonePairing {
    let port = Arc::new(DesktopPairing { account, workbench });
    let (controller, actor) = add_phone::PhonePairing::new(port, runtime.shutdown_token());
    runtime.spawn_tracked(actor);
    controller
}
