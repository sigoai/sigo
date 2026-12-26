use super::{AccountLinkError, AccountLinkLogin, AccountLinker, ActiveComputer, LinkedAccountInfo};
use sigo_protocol::environment::v1::{GetAccountLinkStatusResponse, LinkAccountResponse};

impl From<ActiveComputer> for sigo_protocol::environment::v1::ActiveComputer {
    fn from(value: ActiveComputer) -> Self {
        Self {
            id: value.id.into_inner(),
            name: value.name,
            generation: value.generation,
        }
    }
}

impl From<LinkedAccountInfo> for sigo_protocol::environment::v1::LinkedAccountInfo {
    fn from(value: LinkedAccountInfo) -> Self {
        Self {
            service: value.service,
            account_id: value.account_id.into_inner(),
            account_name: value.account_name,
        }
    }
}

impl From<AccountLinkLogin> for sigo_protocol::environment::v1::AccountLinkLogin {
    fn from(value: AccountLinkLogin) -> Self {
        Self {
            state: value.state,
            service: value.service,
            user_code: value.user_code,
            verification_uri: value.verification_uri,
            expires_at_ms: value.expires_at_ms,
            quota: value.quota,
            reason: value.reason,
            computer: value.computer.map(Into::into),
        }
    }
}

impl AccountLinker {
    pub async fn status(&self) -> GetAccountLinkStatusResponse {
        let value = self.current_status().await;
        GetAccountLinkStatusResponse {
            linked: value.linked.map(Into::into),
            login: value.login.map(Into::into),
        }
    }

    pub async fn link(
        &self,
        service: &str,
        bearer: Option<&str>,
        replaces: Option<&str>,
    ) -> Result<LinkAccountResponse, AccountLinkError> {
        let value = self.register(service, bearer, replaces).await?;
        Ok(LinkAccountResponse {
            linked: value.linked.map(Into::into),
            login: value.login.map(Into::into),
        })
    }
}
