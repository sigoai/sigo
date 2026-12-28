use sigo_protocol::chat_apps::v1::{
    ChatAccount, ChatAccountStatus, ChatAppsService, GetPairingLinkRequest, GetPairingLinkResponse,
    GroupAccess as WireAccess, ListChatAccountsRequest, ListChatAccountsResponse,
    RemoveChatAccountRequest, RemoveChatAccountResponse, SubmitTelegramTokenRequest,
    SubmitTelegramTokenResponse, UpdateAllowedGroupRequest, UpdateAllowedGroupResponse,
    UseHereRequest, UseHereResponse, update_allowed_group_request::Change,
};
use sigo_rpc::{RpcAuthorizer, Trailer};
use sigo_types::{error::DomainError, id::BotId, secret::SecretString};

use crate::{ChatApps, Error, Status};

impl crate::Context {
    async fn account(&self, account: crate::Account) -> crate::Result<ChatAccount> {
        let groups = self.allowed_groups(&account).await?;
        let mut wire = ChatAccount::from(account);
        wire.groups = groups
            .into_iter()
            .map(|group| sigo_protocol::chat_apps::v1::AllowedGroup {
                id: group.id,
                name: group.name,
                access: match group.access {
                    crate::GroupAccess::AnswerOnly => WireAccess::AnswerOnly,
                    crate::GroupAccess::Read => WireAccess::Read,
                }
                .into(),
                change_model: group.change_model,
            })
            .collect();
        Ok(wire)
    }
}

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
            groups: Vec::new(),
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
        let mut result = Vec::new();
        for account in accounts {
            result.push(
                self.context
                    .account(account)
                    .await
                    .map_err(DomainError::from)?,
            );
        }
        Ok(ListChatAccountsResponse { accounts: result })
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
            account: Some(
                self.context
                    .account(account)
                    .await
                    .map_err(DomainError::from)?,
            ),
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

    async fn update_allowed_group(
        &self,
        _caller: A::WorkbenchCtx,
        request: UpdateAllowedGroupRequest,
    ) -> Result<UpdateAllowedGroupResponse, Trailer> {
        let _lease = self.context.host.acquire_lease();
        let access = match request.change {
            Some(Change::Access(value)) if value == WireAccess::AnswerOnly as i32 => {
                Some(crate::GroupAccess::AnswerOnly)
            }
            Some(Change::Access(value)) if value == WireAccess::Read as i32 => {
                Some(crate::GroupAccess::Read)
            }
            Some(Change::Remove(true)) => None,
            _ => return Err(DomainError::from(Error::Missing).into()),
        };
        self.context
            .update_group(
                account_id(&request.account_id)?.to_string(),
                account_id(&request.group_id)?.to_string(),
                access,
            )
            .await
            .map_err(DomainError::from)?;
        Ok(UpdateAllowedGroupResponse {})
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
