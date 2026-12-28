//! Keeps the long connection open, and opens it again.

use std::time::Duration;

use tokio::{sync::mpsc, time::Instant};

use super::{Config, Problem, Session, frame::Outcome, inbound, jitter, press, wake::Wake};
use crate::{
    Connection, Context, Error, Result,
    account::{self, ConnectionState},
    ids::MessageId,
};

/// Messages that get a reaction, because the Bot has them.
pub(super) type Seen = mpsc::UnboundedSender<MessageId>;

const FIRST_RETRY: Duration = Duration::from_secs(1);
const LONGEST_RETRY: Duration = Duration::from_secs(60);
/// A connection that lived this long was a good one, and the waits start from the beginning.
const STEADY: Duration = Duration::from_secs(10);

/// The wait before the next attempt. The server's times are for a fleet of clients, so here they
/// are the longest ones: one computer comes back sooner after a short interruption.
fn retry(attempt: u32, config: Config) -> Duration {
    if attempt == 0 {
        return jitter(config.nonce.min(FIRST_RETRY));
    }
    let longest = config.interval.min(LONGEST_RETRY);
    let wait = FIRST_RETRY
        .saturating_mul(2_u32.saturating_pow(attempt - 1))
        .min(longest);
    wait / 2 + jitter(wait / 2)
}

impl Session {
    /// Receives until the account ends or Lark refuses its App Secret.
    pub(crate) async fn receive(&self, context: &Context, connection: &Connection) -> Result<()> {
        // Unbounded: it holds ids of messages that are stored, and must not hold up their confirmation.
        let (seen, mut to_mark) = mpsc::unbounded_channel();
        let mark = async {
            while let Some(message) = to_mark.recv().await {
                self.react(&message).await;
            }
            std::future::pending().await
        };
        tokio::select! {
            result = self.stay_connected(context, connection, &seen) => result,
            result = mark => result,
        }
    }

    /// Deals with one event. This is where everything arrives that Lark sends.
    pub(super) async fn take(
        &self,
        context: &Context,
        connection: &Connection,
        seen: &Seen,
        payload: &[u8],
    ) -> Outcome {
        match inbound::read(payload) {
            Some(inbound::Event::Incoming(received)) => {
                self.outcome(context, connection, seen, *received).await
            }
            Some(inbound::Event::Group(message)) => match self.bot_id().await {
                Ok(bot) => match message.received(bot) {
                    Some(received) => self.outcome(context, connection, seen, received).await,
                    None => Outcome::Done,
                },
                // Nobody can say whether it is for the Bot, so Lark has to send it again.
                Err(_) => Outcome::Failed,
            },
            Some(inbound::Event::Press(press)) => {
                match press::answer(context, connection, &press).await {
                    Some(answer) => Outcome::Answered(answer),
                    None => Outcome::Done,
                }
            }
            None => Outcome::Done,
        }
    }

    async fn outcome(
        &self,
        context: &Context,
        connection: &Connection,
        seen: &Seen,
        received: inbound::Received,
    ) -> Outcome {
        match self.pass_on(context, connection, seen, received).await {
            Ok(()) => Outcome::Done,
            Err(_) => Outcome::Failed,
        }
    }

    /// Gives an event to the core, whichever way it came, and shows on its message that the Bot has
    /// it.
    pub(super) async fn pass_on(
        &self,
        context: &Context,
        connection: &Connection,
        seen: &Seen,
        received: inbound::Received,
    ) -> Result<()> {
        let inbound::Received {
            event,
            message,
            incoming,
        } = received;
        if context.accept(connection, event, incoming).await?
            && let Some(message) = message
        {
            // Beside the work, so that a slow Lark holds up nothing.
            let _ = seen.send(message);
        }
        Ok(())
    }

    async fn stay_connected(
        &self,
        context: &Context,
        connection: &Connection,
        seen: &Seen,
    ) -> Result<()> {
        let mut config = Config::default();
        let mut wake = Wake::new(&*context.clock);
        let mut attempt = 0;
        let mut opened = self.opened.lock().await.take();
        let mut state = opened
            .is_none()
            .then_some(ConnectionState::Connecting(None));
        if let Some(state) = state {
            context.set_state(connection, state).await?;
        }
        loop {
            if !context.host.bot_exists(&connection.bot).await {
                return Ok(());
            }
            context.store.current(connection).await?;
            let socket = match opened.take() {
                Some(socket) => Ok(socket),
                None => self.connect(config).await,
            };
            let (next, delay) = match socket {
                Ok(socket) => {
                    config = socket.config();
                    context
                        .set_state(connection, ConnectionState::Connected)
                        .await?;
                    // What could not be sent without a network can be sent now.
                    connection.wake.notify_one();
                    connection.stored.notify_one();
                    let since = Instant::now();
                    config = tokio::select! {
                        config = socket.run(self, context, connection, seen, &mut wake) => config,
                        () = look_once(context, connection) => config,
                    };
                    if since.elapsed() >= STEADY {
                        attempt = 0;
                    }
                    state = None;
                    (ConnectionState::Connecting(None), retry(attempt, config))
                }
                Err(Error::Rejected) => return Err(Error::Rejected),
                // Turned off or gone. It can be back at any time, and nobody says when.
                Err(Error::TurnedOff | Error::UnknownAccount) => (
                    ConnectionState::Connecting(Some(account::Problem::Lark(Problem::TurnedOff))),
                    config.interval,
                ),
                Err(Error::RateLimited(delay)) => {
                    (ConnectionState::Connecting(None), delay + jitter(delay / 4))
                }
                Err(_) => (ConnectionState::Connecting(None), retry(attempt, config)),
            };
            attempt = attempt.saturating_add(1);
            if state != Some(next) {
                context.set_state(connection, next).await?;
                state = Some(next);
            }
            tokio::select! {
                () = tokio::time::sleep(delay) => {}
                // The network is probably there again.
                () = wake.happened() => attempt = 0,
            }
        }
    }
}

/// Looks at the setup once per connection, so that the account's row names the next step without
/// anybody having the dialog open. It never ends, since the connection goes on beside it.
async fn look_once(context: &Context, connection: &Connection) {
    // Until it is known, the row says only that something is left to do.
    let _ = context.check_setup(connection).await;
    std::future::pending::<()>().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(interval: f64, nonce: f64) -> Config {
        serde_json::from_value(serde_json::json!({
            "PingInterval": 120, "ReconnectCount": -1,
            "ReconnectInterval": interval, "ReconnectNonce": nonce,
        }))
        .unwrap()
    }

    #[test]
    fn waits_grow_to_a_minute_and_never_beyond_what_the_server_said() {
        let usual = config(120.0, 25.0);
        assert!(retry(0, usual) <= Duration::from_secs(1));
        for (attempt, seconds) in [(1, 1), (2, 2), (4, 8), (7, 60), (4_000, 60)] {
            let wait = retry(attempt, usual);
            assert!(
                wait >= Duration::from_secs(seconds) / 2,
                "{attempt}: {wait:?}"
            );
            assert!(wait <= Duration::from_secs(seconds), "{attempt}: {wait:?}");
        }
        assert!(retry(9, config(5.0, 0.0)) <= Duration::from_secs(5));
        assert_eq!(retry(0, config(5.0, 0.0)), Duration::ZERO);
    }

    #[test]
    fn a_time_that_makes_no_sense_leaves_the_usual_one() {
        for wrong in [-1.0, 1e300] {
            let read = config(wrong, wrong);
            assert_eq!(read.interval, Config::default().interval);
            assert_eq!(read.nonce, Config::default().nonce);
        }
        let fast: Config = serde_json::from_str(r#"{"PingInterval":0.03}"#).unwrap();
        assert_eq!(fast.ping, Duration::from_millis(30));
        let never: Config = serde_json::from_str(r#"{"PingInterval":0}"#).unwrap();
        assert_eq!(never.ping, Config::default().ping);
    }
}
