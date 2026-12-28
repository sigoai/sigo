use sigo_protocol::chat_apps::v1::{
    ChatAccount, ChatAccountStatus, ChatAppsService, CheckLarkSetupRequest, CheckLarkSetupResponse,
    ConnectChatAccountRequest, ConnectChatAccountResponse, GetPairingLinkRequest,
    GetPairingLinkResponse, GroupAccess as WireAccess, LarkAccount, LarkCredential,
    LarkPermissions, LarkRegion, LarkSetup, LarkVersion, LarkVersionState, ListChatAccountsRequest,
    ListChatAccountsResponse, RemoveChatAccountRequest, RemoveChatAccountResponse, TelegramAccount,
    TelegramCredential, UpdateAllowedGroupRequest, UpdateAllowedGroupResponse, UseHereRequest,
    UseHereResponse, chat_account::App, connect_chat_account_request::Credential as WireCredential,
    update_allowed_group_request::Change,
};
use sigo_rpc::{RpcAuthorizer, Trailer};
use sigo_types::{error::DomainError, id::BotId, secret::SecretString};

use crate::{
    ChatApps, Error,
    account::{Account, Problem, Profile, Region, Status},
    lark::{self, AppCredential, Setup, Stage, Version},
    platform::Credential,
    telegram::Conflict,
};

impl crate::Context {
    async fn account(&self, account: Account) -> crate::Result<ChatAccount> {
        let groups = self.allowed_groups(&account).await?;
        let setup = match (account.identity.app(), account.paired) {
            (crate::App::Lark, false) => self.setup(&account.id),
            _ => None,
        };
        let mut account = account;
        if account.identity.app() == crate::App::Lark && matches!(account.status, Status::NotPaired)
        {
            // Before the first check nobody knows, and there is usually something left.
            let stage = setup.as_ref().map_or(Some(Stage::Unfinished), Setup::stage);
            account.status = stage.map_or(Status::NotPaired, Status::LarkSetup);
        }
        let mut wire = ChatAccount::from(account);
        if let Some(App::Lark(lark)) = &mut wire.app {
            lark.setup = setup.map(LarkSetup::from);
        }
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

impl From<Status> for ChatAccountStatus {
    fn from(status: Status) -> Self {
        match status {
            Status::NotPaired => Self::NotPaired,
            Status::Connected => Self::Connected,
            Status::Connecting => Self::Connecting,
            Status::CredentialNeeded => Self::CredentialNeeded,
            Status::CredentialRejected => Self::CredentialRejected,
            Status::Problem(Problem::Telegram(Conflict::Webhook)) => Self::UsedElsewhereWebhook,
            Status::Problem(Problem::Telegram(Conflict::Polling)) => Self::UsedElsewherePolling,
            Status::Problem(Problem::Lark(lark::Problem::TurnedOff)) => Self::TurnedOff,
            Status::LarkSetup(Stage::Unfinished) => Self::SetupUnfinished,
            Status::LarkSetup(Stage::WaitingForApproval) => Self::WaitingForApproval,
        }
    }
}

impl From<Setup> for LarkSetup {
    fn from(setup: Setup) -> Self {
        let named = |state, name| LarkVersion {
            state: LarkVersionState::into(state),
            name,
            missing_events: Vec::new(),
        };
        Self {
            permissions: setup.missing_permissions.map(|missing| LarkPermissions {
                missing: missing.into_iter().map(str::to_owned).collect(),
            }),
            version: setup.version.map(|version| match version {
                Version::None => named(LarkVersionState::None, String::new()),
                Version::Waiting { name } => named(LarkVersionState::Waiting, name),
                Version::Refused { name } => named(LarkVersionState::Refused, name),
                Version::Published {
                    name,
                    missing_events,
                } => LarkVersion {
                    missing_events: missing_events.into_iter().map(str::to_owned).collect(),
                    ..named(LarkVersionState::Published, name)
                },
            }),
        }
    }
}

impl From<Account> for ChatAccount {
    fn from(account: Account) -> Self {
        let app_id = account.identity.id.as_ref().to_owned();
        Self {
            id: account.id,
            bot_id: account.bot.to_string(),
            name: account.identity.name,
            status: ChatAccountStatus::from(account.status).into(),
            groups: Vec::new(),
            app: Some(match account.identity.profile {
                Profile::Telegram { username } => App::Telegram(TelegramAccount { username }),
                Profile::Lark { region } => App::Lark(LarkAccount {
                    region: match region {
                        Region::Lark => LarkRegion::Lark,
                        Region::Feishu => LarkRegion::Feishu,
                    }
                    .into(),
                    app_id,
                    setup: None,
                }),
            }),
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

fn lark_credential(wire: LarkCredential) -> Result<AppCredential, Trailer> {
    let region = match wire.region() {
        LarkRegion::Lark => Region::Lark,
        LarkRegion::Feishu => Region::Feishu,
        LarkRegion::Unspecified => return Err(DomainError::from(Error::Missing).into()),
    };
    Ok(AppCredential {
        region,
        app: wire.app_id,
        secret: SecretString::new(wire.app_secret),
    })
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

    async fn connect_chat_account(
        &self,
        _caller: A::WorkbenchCtx,
        request: ConnectChatAccountRequest,
    ) -> Result<ConnectChatAccountResponse, Trailer> {
        let _lease = self.context.host.acquire_lease();
        let credential = match request.credential {
            Some(WireCredential::Telegram(TelegramCredential { token })) => Credential::Telegram {
                token: SecretString::new(token),
            },
            Some(WireCredential::Lark(credential)) => {
                Credential::Lark(lark_credential(credential)?)
            }
            None => return Err(DomainError::from(Error::Missing).into()),
        };
        let account = self
            .connect(bot_id(&request.bot_id)?, credential)
            .await
            .map_err(DomainError::from)?;
        Ok(ConnectChatAccountResponse {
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
            code: link.code.unwrap_or_default(),
            expires_at_ms: link.expires_at_ms,
        })
    }

    async fn check_lark_setup(
        &self,
        _caller: A::WorkbenchCtx,
        request: CheckLarkSetupRequest,
    ) -> Result<CheckLarkSetupResponse, Trailer> {
        let _lease = self.context.host.acquire_lease();
        let account = self
            .check_lark_setup(account_id(&request.account_id)?)
            .await
            .map_err(DomainError::from)?;
        Ok(CheckLarkSetupResponse {
            account: Some(
                self.context
                    .account(account)
                    .await
                    .map_err(DomainError::from)?,
            ),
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
