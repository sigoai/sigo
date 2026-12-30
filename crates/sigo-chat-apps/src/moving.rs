//! A Bot that moves to another computer. From its export on, nothing of its chat accounts goes on
//! here: a message that is in the bundle would be answered on both computers, and one that arrives
//! after it would stay behind.

use std::{sync::Arc, time::Duration};

use sigo_types::{error::DomainError, id::BotId, sync::MutexExt};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use crate::{
    ChatApps, Connection, Context, Result,
    inbox::{OwnerMessage, Work},
};

/// How long a move may take after the export. The Bot is deleted here at its end. When it is still
/// here after this, the move failed, and its chat accounts go on.
const MOVE_TIME: Duration = Duration::from_secs(300);
const RETRY: Duration = Duration::from_secs(5);

/// The chat accounts of a Bot stand still. They go on at once when this is dropped.
pub struct Held(oneshot::Sender<()>);

impl Held {
    /// The bundle is on its way, so they wait for the end of the move.
    pub fn until_moved(self) {
        let _ = self.0.send(());
    }
}

impl ChatApps {
    /// Stops the chat accounts of a Bot, and records what the Bot has begun of their messages. What
    /// is stored and not begun goes along with the Bot.
    pub async fn hold(&self, bot: &BotId) -> std::result::Result<Held, DomainError> {
        let mut workers = self.workers.lock().await;
        let accounts = workers.iter().filter(|(_, one)| one.connection.bot == *bot);
        let accounts: Vec<_> = accounts.map(|(id, _)| id.clone()).collect();
        let (held, moves) = oneshot::channel();
        self.go_on_after(bot.clone(), moves);
        for id in accounts {
            if let Some(connection) = self.stop_worker(&mut workers, &id).await? {
                self.context.record_begun(&connection).await?;
            }
        }
        Ok(Held(held))
    }

    fn go_on_after(&self, bot: BotId, moves: oneshot::Receiver<()>) {
        // Another export of the same Bot has its own end.
        let replaced = CancellationToken::new();
        let earlier = self
            .held
            .lock_unpoisoned()
            .insert(bot.clone(), replaced.clone());
        if let Some(earlier) = earlier {
            earlier.cancel();
        }
        let this = self.clone();
        let stop = self.context.stop.clone();
        let lease = self.context.host.acquire_lease();
        self.context.tracker.spawn(async move {
            let _lease = lease;
            tokio::select! {
                biased;
                () = stop.cancelled() => {}
                () = replaced.cancelled() => {}
                () = async {
                    if moves.await.is_ok() {
                        this.wait_for_the_end(&bot).await;
                    }
                    while let Err(error) = this.go_on(&bot).await {
                        tracing::warn!(?error, "The chat accounts of a Bot do not go on yet");
                        tokio::time::sleep(RETRY).await;
                    }
                } => {}
            }
        });
    }

    /// Until the accounts are gone from here, or the move has had its time.
    async fn wait_for_the_end(&self, bot: &BotId) {
        let mut imported_or_deleted = self.context.accounts_changed.clone();
        let mut removed = self.context.moved.subscribe();
        let mut over = std::pin::pin!(tokio::time::sleep(MOVE_TIME));
        loop {
            let now = self.context.clock.now().0;
            if let Ok(accounts) = self.context.store.active(now).await
                && !accounts.iter().any(|saved| saved.bot == *bot)
            {
                return;
            }
            tokio::select! {
                () = &mut over => return,
                Ok(()) = imported_or_deleted.changed() => {}
                Ok(()) = removed.changed() => {}
            }
        }
    }

    async fn go_on(&self, bot: &BotId) -> Result<()> {
        let mut workers = self.workers.lock().await;
        for saved in self
            .context
            .store
            .active(self.context.clock.now().0)
            .await?
        {
            if saved.bot == *bot && !workers.contains_key(&saved.id) {
                let connection = self.context.connect(saved, &workers)?;
                workers.insert(connection.id.clone(), self.context.start(connection));
            }
        }
        self.held.lock_unpoisoned().remove(bot);
        Ok(())
    }
}

impl Context {
    /// Finds the turns that began without a record here. The turns do not move, so the other computer
    /// could not find them, and would begin them again.
    async fn record_begun(&self, connection: &Arc<Connection>) -> Result<()> {
        let Some(owner) = self.store.owner(connection.id.clone()).await? else {
            return Ok(());
        };
        for (event, work) in self.store.waiting(&connection.id).await? {
            match &work {
                Work::Direct(words) => {
                    self.find_direct_turn(
                        connection,
                        &owner,
                        OwnerMessage {
                            event: &event,
                            words,
                        },
                    )
                    .await?;
                }
                Work::Group { from, .. } => {
                    self.find_group_turn(connection, &event, from).await?;
                }
                _ => {}
            }
        }
        Ok(())
    }
}
