//! The long connection itself: opening it, keeping it alive, and confirming what comes in.
//!
//! Lark wants a confirmation within three seconds. Events are therefore dealt with beside the
//! reading and the pings, one after the other so that they keep their order.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use prost::Message as _;
use sigo_types::secret::SecretString;
use tokio::{
    net::TcpStream,
    sync::{Notify, mpsc},
    time::Instant,
};
use tokio_tungstenite::{
    Connector, MaybeTlsStream, WebSocketStream, connect_async_tls_with_config,
    tungstenite::{Message, protocol::WebSocketConfig},
};

use super::{
    Config, Failure, Session,
    frame::{Event, Fragments, Frame, LARGEST_EVENT},
    receive::Seen,
    wake::Wake,
};
#[cfg(feature = "test-support")]
use crate::test_support::Boundary;
use crate::{Connection, Context, Error, Result};

const HANDSHAKE: Duration = Duration::from_secs(15);
/// Lark answers a ping at once. After this long without anything the connection is dead, or after
/// ten pings where the server wants them often.
const SILENCE: Duration = Duration::from_secs(30);
/// The same for a connection from before the computer slept or changed its network.
const PROBE: Duration = Duration::from_secs(5);
/// How long new messages wait for the ones that were missed, which are older. Lark wants its
/// confirmation within three seconds.
const HEAD_START: Duration = Duration::from_secs(2);
const WRITE: Duration = Duration::from_secs(15);
/// Events that wait to be dealt with. One beyond them is not confirmed, so Lark sends it again.
const BACKLOG: usize = 256;

pub(crate) struct Socket {
    stream: WebSocketStream<MaybeTlsStream<TcpStream>>,
    service: i32,
    config: Config,
}

impl Session {
    /// Asks how the app is before it opens a new connection, because an app that is turned off may
    /// still get one. `last` is what the server said before, for when it is busy now.
    pub(super) async fn connect(&self, last: Config) -> Result<Socket> {
        match self.bot().await {
            Ok(bot) if bot.turned_off() => return Err(Error::TurnedOff),
            Err(Failure::Core(error))
                if error.ends_connection() || matches!(error, Error::Transport(_)) =>
            {
                return Err(error);
            }
            // Nothing that it says or leaves out here keeps the connection from being tried.
            _ => {}
        }
        self.open_socket(last).await
    }

    pub(super) async fn open_socket(&self, last: Config) -> Result<Socket> {
        let endpoint = self.api.endpoint(self.region, &self.app, &self.secret);
        let endpoint = match endpoint.await {
            Ok(endpoint) => endpoint,
            // Busy, or too many connections.
            Err(Failure::Refused(1 | 1_000_040_350)) => {
                return Err(Error::RateLimited(last.interval));
            }
            Err(Failure::Core(error)) => return Err(error),
            Err(_) => {
                // The codes here do not tell the reasons apart: one of them is an internal error
                // and also an App ID that does not exist. A new token is only given for a good
                // credential of an app that is there, and its refusal says why.
                let known = self.token(None).await?;
                self.token(Some(&known)).await?;
                return Err(Error::RateLimited(last.interval));
            }
        };
        let service = url::Url::parse(&endpoint.url)
            .ok()
            .filter(|_| self.api.trusts(&endpoint.url))
            .ok_or(Error::Unavailable)?
            .query_pairs()
            .find(|(key, _)| key == "service_id")
            .and_then(|(_, id)| id.parse().ok())
            .unwrap_or(0);
        let address = SecretString::new(endpoint.url);
        let limits = WebSocketConfig::default()
            .max_message_size(Some(LARGEST_EVENT))
            .max_frame_size(Some(LARGEST_EVENT));
        let opening = Box::pin(connect_async_tls_with_config(
            address.expose_secret(),
            Some(limits),
            true,
            Some(Connector::Rustls(std::sync::Arc::clone(&self.api.tls))),
        ));
        // The error can hold the address, so only its kind goes on.
        let (stream, _) = tokio::time::timeout(HANDSHAKE, opening)
            .await
            .map_err(|_| Error::Transport("timeout"))?
            .map_err(|_| Error::Transport("connection"))?;
        Ok(Socket {
            stream,
            service,
            config: endpoint.config.unwrap_or(last),
        })
    }
}

impl Socket {
    pub(super) fn config(&self) -> Config {
        self.config
    }

    /// Receives until the connection ends. Returns the timing the server asked for last.
    pub(super) async fn run(
        self,
        session: &Session,
        context: &Context,
        connection: &Connection,
        seen: &Seen,
        wake: &mut Wake<'_>,
    ) -> Config {
        let (events, mut waiting) = mpsc::channel::<Event>(BACKLOG);
        let (confirm, confirmations) = mpsc::channel::<Frame>(BACKLOG);
        let (caught_up, survived) = (Notify::new(), Notify::new());
        // It ends only when Lark says that the account cannot go on.
        let missed = async {
            loop {
                let read = session.read_back(context, connection, seen).await;
                caught_up.notify_one();
                if read.is_err_and(|error| error.ends_connection()) {
                    break;
                }
                survived.notified().await;
            }
        };
        let work = async {
            let _ = tokio::time::timeout(HEAD_START, caught_up.notified()).await;
            while let Some(event) = waiting.recv().await {
                let started = Instant::now();
                let outcome = session
                    .take(context, connection, seen, &event.payload)
                    .await;
                #[cfg(feature = "test-support")]
                connection.pause(Boundary::Confirming).await;
                let frame = event.frame.confirm(&outcome, started.elapsed());
                if confirm.send(frame).await.is_err() {
                    break;
                }
            }
            std::future::pending::<()>().await;
        };
        let mut config = self.config;
        tokio::select! {
            () = self.exchange(&mut config, &events, confirmations, connection, (wake, &survived)) => {}
            () = work => {}
            () = missed => {}
        }
        config
    }

    async fn exchange(
        self,
        config: &mut Config,
        events: &mpsc::Sender<Event>,
        mut confirmations: mpsc::Receiver<Frame>,
        #[cfg_attr(
            not(feature = "test-support"),
            expect(unused_variables, reason = "holds the checkpoints of a test")
        )]
        connection: &Connection,
        (wake, survived): (&mut Wake<'_>, &Notify),
    ) {
        let (mut sink, mut stream) = self.stream.split();
        let mut fragments = Fragments::default();
        let mut ping_at = Instant::now();
        let mut give_up: Option<Instant> = None;
        // Whether only the answer to a ping counts, since other messages can be from before.
        let mut probing = false;
        loop {
            let (frame, confirms) = tokio::select! {
                message = stream.next() => {
                    if !probing {
                        give_up = None;
                    }
                    match message {
                        Some(Ok(Message::Binary(bytes))) => {
                            // A frame that cannot be read is no reason to lose the connection.
                            let Ok(mut frame) = Frame::decode(bytes) else { continue };
                            if frame.is_pong() {
                                give_up = None;
                                if std::mem::take(&mut probing) {
                                    survived.notify_one();
                                }
                                let timing = frame.payload.take().unwrap_or_default();
                                if let Ok(next) = serde_json::from_slice(&timing) {
                                    *config = next;
                                    ping_at = ping_at.min(Instant::now() + config.ping);
                                }
                            }
                            if let Some(event) = fragments.take(frame, Instant::now()) {
                                let _ = events.try_send(event);
                            }
                        }
                        Some(Ok(Message::Close(_)) | Err(_)) | None => return,
                        Some(Ok(_)) => {}
                    }
                    continue;
                }
                Some(frame) = confirmations.recv() => (frame, true),
                () = tokio::time::sleep_until(ping_at) => {
                    let now = Instant::now();
                    ping_at = now + config.ping;
                    give_up.get_or_insert(now + (config.ping * 10).min(SILENCE));
                    (Frame::ping(self.service), false)
                }
                () = wake.happened() => {
                    probing = true;
                    ping_at = Instant::now();
                    let soon = ping_at + PROBE;
                    give_up = Some(give_up.map_or(soon, |at| at.min(soon)));
                    continue;
                }
                () = tokio::time::sleep_until(give_up.unwrap_or(ping_at)), if give_up.is_some() => return,
            };
            let message = Message::Binary(frame.encode_to_vec().into());
            if !matches!(
                tokio::time::timeout(WRITE, sink.send(message)).await,
                Ok(Ok(()))
            ) {
                return;
            }
            #[cfg(feature = "test-support")]
            if confirms {
                connection.pause(Boundary::Acknowledged).await;
            }
            #[cfg(not(feature = "test-support"))]
            let _ = confirms;
        }
    }
}
