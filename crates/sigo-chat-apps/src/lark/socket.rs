//! The long connection itself: opening it, keeping it alive, and confirming what comes in.
//!
//! Lark wants a confirmation within three seconds. Events are therefore dealt with beside the
//! reading and the pings, one after the other so that they keep their order.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use prost::Message as _;
use sigo_types::secret::SecretString;
use tokio::{net::TcpStream, sync::mpsc, time::Instant};
use tokio_tungstenite::{
    Connector, MaybeTlsStream, WebSocketStream, connect_async_tls_with_config,
    tungstenite::{Message, protocol::WebSocketConfig},
};

use super::{
    Config, Failure, Session,
    frame::{Event, Fragments, Frame, LARGEST_EVENT},
};
#[cfg(feature = "test-support")]
use crate::test_support::Boundary;
use crate::{Connection, Error, Result};

const HANDSHAKE: Duration = Duration::from_secs(15);
/// Lark answers a ping at once. After this long without anything the connection is dead, or after
/// ten pings where the server wants them often.
const SILENCE: Duration = Duration::from_secs(30);
const WRITE: Duration = Duration::from_secs(15);
/// Events that wait to be dealt with. One beyond them is not confirmed, so Lark sends it again.
const BACKLOG: usize = 256;

pub(crate) struct Socket {
    stream: WebSocketStream<MaybeTlsStream<TcpStream>>,
    service: i32,
    config: Config,
}

impl Session {
    /// Opens a new connection. `last` is what the server said before, for when it is busy now.
    pub(super) async fn connect(&self, last: Config) -> Result<Socket> {
        let endpoint = self.api.endpoint(self.region, &self.app, &self.secret);
        let endpoint = match endpoint.await {
            Ok(endpoint) => endpoint,
            // Busy, or an internal error, which is also the answer for an App ID that does not
            // exist. Neither says anything about the credential. The third is too many connections.
            Err(Failure::Refused(1 | 1_000_040_343 | 1_000_040_350)) => {
                return Err(Error::RateLimited(last.interval));
            }
            Err(Failure::Core(error)) => return Err(error),
            Err(_) => {
                // A new token is only given for a good credential, and its refusal says why.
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
    pub(super) async fn run(self, connection: &Connection) -> Config {
        let (events, mut waiting) = mpsc::channel::<Event>(BACKLOG);
        let (confirm, confirmations) = mpsc::channel::<Frame>(BACKLOG);
        let work = async {
            while let Some(event) = waiting.recv().await {
                let started = Instant::now();
                // Nobody can pair yet, so nothing that comes in is for the Bot. With SIGO-1414 the
                // core stores the payload here, and a failure to store it is confirmed as one.
                let handled = true;
                drop(event.payload);
                #[cfg(feature = "test-support")]
                connection.pause(Boundary::Confirming).await;
                let frame = event.frame.confirm(handled, started.elapsed());
                if confirm.send(frame).await.is_err() {
                    break;
                }
            }
            std::future::pending::<()>().await;
        };
        let mut config = self.config;
        tokio::select! {
            () = self.exchange(&mut config, &events, confirmations, connection) => {}
            () = work => {}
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
    ) {
        let (mut sink, mut stream) = self.stream.split();
        let mut fragments = Fragments::default();
        let mut ping_at = Instant::now();
        let mut unanswered: Option<Instant> = None;
        loop {
            let give_up = unanswered.unwrap_or_else(Instant::now) + (config.ping * 10).min(SILENCE);
            let (frame, confirms) = tokio::select! {
                message = stream.next() => {
                    unanswered = None;
                    match message {
                        Some(Ok(Message::Binary(bytes))) => {
                            // A frame that cannot be read is no reason to lose the connection.
                            let Ok(mut frame) = Frame::decode(bytes) else { continue };
                            if frame.is_pong() {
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
                    unanswered.get_or_insert(now);
                    (Frame::ping(self.service), false)
                }
                () = tokio::time::sleep_until(give_up), if unanswered.is_some() => return,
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
