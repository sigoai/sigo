use sigo_protocol::chat_apps::v1::{
    ChatAccount, ChatAccountStatus, ChatAppsService, GetPairingLinkRequest, GetPairingLinkResponse,
    ListChatAccountsRequest, ListChatAccountsResponse, RemoveChatAccountRequest,
    RemoveChatAccountResponse, SubmitTelegramTokenRequest, SubmitTelegramTokenResponse,
    UseHereRequest, UseHereResponse,
};
use sigo_rpc::{RpcAuthorizer, Trailer};
use sigo_types::{error::DomainError, id::BotId, secret::SecretString};

use crate::{ChatApps, Error, Status};

impl From<crate::Account> for ChatAccount {
    fn from(account: crate::Account) -> Self {
        Self {
            id: account.id,
            bot_id: account.bot.to_string(),
            name: account.name,
            username: account.username,
            status: match account.status {
                Status::NotPaired => ChatAccountStatus::NotPaired,
                Status::Connected => ChatAccountStatus::Connected,
                Status::Connecting => ChatAccountStatus::Connecting,
                Status::TokenNeeded => ChatAccountStatus::TokenNeeded,
                Status::TokenRejected => ChatAccountStatus::TokenRejected,
                Status::UsedElsewhereWebhook => ChatAccountStatus::UsedElsewhereWebhook,
                Status::UsedElsewherePolling => ChatAccountStatus::UsedElsewherePolling,
            }
            .into(),
            app: "telegram".into(),
        }
    }
}

fn bot_id(raw: &str) -> Result<BotId, Trailer> {
    raw.parse()
        .map_err(|_| DomainError::from(Error::Missing).into())
}

fn account_id(raw: &str) -> Result<uuid::Uuid, Trailer> {
    raw.parse()
        .map_err(|_| DomainError::from(Error::Missing).into())
}

impl<A: RpcAuthorizer> ChatAppsService<A> for ChatApps {
    async fn list_chat_accounts(
        &self,
        _caller: A::WorkbenchCtx,
        request: ListChatAccountsRequest,
    ) -> Result<ListChatAccountsResponse, Trailer> {
        let _lease = self.context.host.acquire_lease();
        let accounts = self
            .context
            .store
            .list(bot_id(&request.bot_id)?)
            .await
            .map_err(DomainError::from)?;
        Ok(ListChatAccountsResponse {
            accounts: accounts.into_iter().map(Into::into).collect(),
        })
    }

    async fn submit_telegram_token(
        &self,
        _caller: A::WorkbenchCtx,
        request: SubmitTelegramTokenRequest,
    ) -> Result<SubmitTelegramTokenResponse, Trailer> {
        let _lease = self.context.host.acquire_lease();
        let account = self
            .submit(bot_id(&request.bot_id)?, SecretString::new(request.token))
            .await
            .map_err(DomainError::from)?;
        Ok(SubmitTelegramTokenResponse {
            account: Some(account.into()),
        })
    }

    async fn get_pairing_link(
        &self,
        _caller: A::WorkbenchCtx,
        request: GetPairingLinkRequest,
    ) -> Result<GetPairingLinkResponse, Trailer> {
        let _lease = self.context.host.acquire_lease();
        let link = self
            .link(account_id(&request.account_id)?)
            .await
            .map_err(DomainError::from)?;
        Ok(GetPairingLinkResponse {
            url: link.url,
            expires_at_ms: link.expires_at_ms,
        })
    }

    async fn use_here(
        &self,
        _caller: A::WorkbenchCtx,
        request: UseHereRequest,
    ) -> Result<UseHereResponse, Trailer> {
        let _lease = self.context.host.acquire_lease();
        self.use_here(account_id(&request.account_id)?)
            .await
            .map_err(DomainError::from)?;
        Ok(UseHereResponse {})
    }

    async fn remove_chat_account(
        &self,
        _caller: A::WorkbenchCtx,
        request: RemoveChatAccountRequest,
    ) -> Result<RemoveChatAccountResponse, Trailer> {
        let _lease = self.context.host.acquire_lease();
        self.remove(account_id(&request.account_id)?)
            .await
            .map_err(DomainError::from)?;
        Ok(RemoveChatAccountResponse {})
    }
}
