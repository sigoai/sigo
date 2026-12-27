use super::{
    Arc, BotsServiceState, BotsServices, DomainError, RuntimeActivityTracker, RuntimeHostConfig,
    RuntimeLifecycle, RuntimeStatePublisher, SqliteStore, SystemClock,
};
use sigo_chat_apps::{ChatApps, Host, Telegram};
use sigo_service_client::RuntimeRelay;
use sigo_types::{
    BoxFuture,
    id::{BotId, DecisionCardId, OperationId, TurnId},
    time::Clock,
};

struct Ports {
    bots: Option<Arc<BotsServiceState>>,
    activity: RuntimeActivityTracker,
    publisher: RuntimeStatePublisher,
    relay: Arc<dyn RuntimeRelay>,
}

impl Host for Ports {
    fn bot_exists<'a>(&'a self, bot: &'a BotId) -> BoxFuture<'a, bool> {
        Box::pin(async move {
            let Some(bots) = self.bots.as_ref() else {
                return false;
            };
            bots.summaries()
                .await
                .is_ok_and(|list| list.iter().any(|b| &b.id == bot))
        })
    }

    fn acquire_lease(&self) -> Box<dyn Send + Sync> {
        Box::new(self.activity.acquire_lease())
    }

    fn send<'a>(
        &'a self,
        bot: &'a BotId,
        operation: OperationId,
        text: &'a str,
        forwarded: bool,
    ) -> BoxFuture<'a, Result<TurnId, DomainError>> {
        Box::pin(async move {
            let messages = self
                .bots
                .as_ref()
                .ok_or_else(missing_bots)?
                .turns
                .owner_messages();
            let (body, quote) = if forwarded {
                ("Forwarded message", Some(text))
            } else {
                (text, None)
            };
            messages
                .send(bot.clone(), operation, "Telegram", body, quote)
                .await
        })
    }

    fn settled_reply<'a>(
        &'a self,
        bot: &'a BotId,
        turn: &'a TurnId,
    ) -> BoxFuture<'a, Result<Option<String>, DomainError>> {
        Box::pin(async move {
            let messages = self
                .bots
                .as_ref()
                .ok_or_else(missing_bots)?
                .turns
                .owner_messages();
            messages.settled_reply(bot, turn).await
        })
    }

    fn answer<'a>(
        &'a self,
        bot: &'a BotId,
        card: &'a DecisionCardId,
        version: u32,
        text: &'a str,
    ) -> BoxFuture<'a, Result<bool, sigo_chat_apps::Error>> {
        Box::pin(async move {
            let bots = self
                .bots
                .as_ref()
                .ok_or(sigo_chat_apps::Error::Unavailable)?;
            let result = bots
                .turns
                .owner_messages()
                .answer(bot.clone(), card.clone(), version, "Telegram", text)
                .await;
            match result {
                Ok(()) => Ok(true),
                Err(error)
                    if matches!(
                        error.kind,
                        sigo_types::error::ErrorKind::FailedPrecondition
                            | sigo_types::error::ErrorKind::InvalidArgument
                    ) =>
                {
                    Ok(false)
                }
                Err(_) => Err(sigo_chat_apps::Error::Unavailable),
            }
        })
    }

    fn decision_link<'a>(
        &'a self,
        bot: &'a BotId,
        card: &'a DecisionCardId,
    ) -> BoxFuture<'a, Option<String>> {
        Box::pin(sigo_service_client::decision_link(
            self.relay.as_ref(),
            bot,
            card,
        ))
    }

    fn changed(&self) {
        self.publisher.notify();
    }
}

fn missing_bots() -> DomainError {
    DomainError::new(
        sigo_types::error::ErrorKind::Unavailable,
        "",
        "Check the Bot on this computer.",
    )
}

pub(super) async fn open(
    sqlite: SqliteStore,
    config: &RuntimeHostConfig,
    lifecycle: &RuntimeLifecycle,
    activity: RuntimeActivityTracker,
    bots: Option<&BotsServices>,
    publisher: RuntimeStatePublisher,
    relay: Arc<dyn RuntimeRelay>,
) -> Result<ChatApps, DomainError> {
    let notices = publisher.decision_notices(&lifecycle.tracker, lifecycle.runtime_token.clone());
    #[cfg(test)]
    let relay = lifecycle.relay.clone().unwrap_or(relay);
    let ports = Ports {
        bots: bots.map(|b| Arc::clone(&b.state)),
        activity,
        publisher,
        relay,
    };
    let telegram = Telegram::new().map_err(DomainError::from)?;
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    #[cfg(test)]
    let (telegram, clock) = {
        let mut telegram = telegram;
        let mut clock = clock;
        if let Some(client) = &lifecycle.telegram {
            telegram = client.clone();
        }
        if let Some(fake) = &lifecycle.clock {
            let fake = Arc::clone(fake);
            clock = fake;
        }
        (telegram, clock)
    };
    ChatApps::open(
        sqlite,
        &config.state_dir,
        config.environment_id.to_string(),
        telegram,
        clock,
        Arc::new(ports),
        sigo_chat_apps::Lifecycle {
            notices,
            accounts_changed: lifecycle.accounts_changed.subscribe(),
            tracker: lifecycle.tracker.clone(),
            stop: lifecycle.runtime_token.clone(),
        },
    )
    .await
}

pub(super) struct Migration(pub tokio::sync::watch::Sender<()>);

impl sigo_bots::MigrationPort for Migration {
    fn export(
        &self,
        conn: &rusqlite::Connection,
        bot: &BotId,
    ) -> Result<Option<serde_json::Value>, sigo_store::StoreError> {
        sigo_chat_apps::migration::export(conn, bot)?
            .map(|account| {
                serde_json::to_value(account).map_err(|_| rusqlite::Error::InvalidQuery.into())
            })
            .transpose()
    }

    fn import(
        &self,
        conn: &rusqlite::Connection,
        bot: &BotId,
        data: Option<serde_json::Value>,
    ) -> Result<(), sigo_store::StoreError> {
        let account = data
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| rusqlite::Error::InvalidQuery)?;
        sigo_chat_apps::migration::import(conn, bot, account.as_ref())
    }

    fn remove(
        &self,
        conn: &rusqlite::Connection,
        bot: &BotId,
    ) -> Result<(), sigo_store::StoreError> {
        sigo_chat_apps::migration::import(conn, bot, None)
    }

    fn committed(&self) {
        self.0.send_replace(());
    }
}
