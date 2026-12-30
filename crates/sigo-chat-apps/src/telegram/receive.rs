//! Long polling. An offset confirms every earlier update, so it is sent only after they are
//! stored.

use std::time::Duration;

use super::{
    Conflict, Failure, Session,
    album::{Albums, Arrived, NEXT_LOOK},
    inbound,
};
use crate::{
    Connection, Context, Error, Result,
    account::{ConnectionState, Problem},
    backoff::Backoff,
    ids::EventId,
};

const FIRST_RETRY: Duration = Duration::from_secs(1);
const LONGEST_RETRY: Duration = Duration::from_secs(60);

struct Polled {
    /// The first update that the next poll asks for.
    offset: Option<i64>,
    pause: Duration,
}

fn waits_for(conflict: Conflict) -> ConnectionState {
    ConnectionState::Connecting(Some(Problem::Telegram(conflict)))
}

impl Session {
    pub(crate) async fn receive(&self, context: &Context, connection: &Connection) -> Result<()> {
        let mut offset = None;
        let mut new_topic = None;
        let mut albums = Albums::default();
        let mut state = ConnectionState::Connecting(None);
        let mut retry = Backoff::new(FIRST_RETRY, LONGEST_RETRY);
        context.set_state(connection, state).await?;
        loop {
            if context.is_gone(&connection.bot).await {
                return Ok(());
            }
            let polled = self
                .poll_once(context, connection, offset, &mut albums, &mut new_topic)
                .await;
            let (next, delay) = match polled {
                Ok(polled) => {
                    offset = polled.offset;
                    retry.reset();
                    (ConnectionState::Connected, polled.pause)
                }
                Err(Failure::Conflict) => {
                    match self.api.has_webhook(&self.token).await.map_err(Error::from) {
                        Ok(true) => {
                            let stopped = Problem::Telegram(Conflict::Webhook);
                            return context
                                .set_state(connection, ConnectionState::Stopped(stopped))
                                .await;
                        }
                        Ok(false) => (waits_for(Conflict::Polling), retry.wait()),
                        Err(error) => (
                            ConnectionState::Connecting(None),
                            wait(&error, retry.wait())?,
                        ),
                    }
                }
                Err(failure) => (
                    ConnectionState::Connecting(None),
                    wait(&failure.into(), retry.wait())?,
                ),
            };
            if state != next {
                context.set_state(connection, next).await?;
                state = next;
            }
            if !delay.is_zero() {
                tokio::time::sleep(delay).await;
            }
        }
    }

    async fn poll_once(
        &self,
        context: &Context,
        connection: &Connection,
        offset: Option<i64>,
        albums: &mut Albums,
        new_topic: &mut Option<inbound::NewTopic>,
    ) -> std::result::Result<Polled, Failure> {
        context.store.current(connection).await?;
        let updates = self.api.poll(&self.token, offset).await?;
        // Only this batch's last update determines the next acknowledgement. A week
        // without updates can reset Telegram's sequence, so no high-water mark is stored.
        let next = updates.last().and_then(|u| u.id.checked_add(1));
        let batch = albums.join(updates);
        for arrived in batch.arrived {
            context.store.current(connection).await?;
            self.take(context, connection, arrived, new_topic).await?;
        }
        Ok(match batch.held {
            Some(held) => Polled {
                offset: Some(held),
                pause: NEXT_LOOK,
            },
            None => Polled {
                offset: next,
                pause: Duration::ZERO,
            },
        })
    }

    async fn take(
        &self,
        context: &Context,
        connection: &Connection,
        arrived: Arrived,
        new_topic: &mut Option<inbound::NewTopic>,
    ) -> Result<()> {
        let event = EventId::new(arrived.update.id.to_string());
        match inbound::read(arrived, self.bot, &self.username, new_topic) {
            Some(inbound::Update::Upgrade { from, to }) => {
                context.readdress_group(connection, &from, &to).await
            }
            Some(inbound::Update::Incoming(incoming)) => {
                context.accept(connection, event, *incoming).await?;
                Ok(())
            }
            None => Ok(()),
        }
    }
}

/// Only a refused token ends the connection. Everything else passes.
fn wait(error: &Error, retry: Duration) -> Result<Duration> {
    match error {
        Error::Rejected => Err(Error::Rejected),
        Error::RateLimited(delay) => Ok(*delay),
        _ => Ok(retry),
    }
}
