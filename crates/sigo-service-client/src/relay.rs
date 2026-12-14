//! Relay v2 host registration WebSocket client (`sigo-v2` challenge-proof handshake).

use futures_util::{SinkExt, StreamExt};
use http::HeaderValue;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async_tls_with_config};

use crate::error::{ServiceError, ServiceResult};
use crate::origin::ServiceOrigin;
use crate::signing::{EnvironmentSigner, host_daemon_challenge_message};
use crate::ws_tls_connector;

pub const RELAY_PROTOCOL_V2: &str = "sigo-v2";
pub const RELAY_CHALLENGE: &str = "challenge ";
pub const RELAY_STANDBY_CHALLENGE: &str = "standby-challenge ";
pub const RELAY_PROOF: &str = "proof ";
pub const RELAY_READY: &str = "ready";
pub const RELAY_STANDBY_READY: &str = "standby-ready";
pub const RELAY_STANDBY_COMMIT: &str = "standby-commit";
pub const RELAY_LATENCY: &str = "latency ";
pub const MAX_RELAY_LATENCY_MS: u64 = 60_000;

/// Active host connection registered on the Relay origin (`sigo-v2`).
pub struct RelayHostConnection {
    stream: WebSocketStream<MaybeTlsStream<TcpStream>>,
    standby: bool,
}

impl RelayHostConnection {
    /// Connects to `ws(s)://<relay_origin>/v2/environments/<id>/host?key=<pub>` and
    /// completes the signed `challenge` -> `proof` -> `ready` (or standby) handshake.
    pub async fn connect(
        relay_origin: &ServiceOrigin,
        environment_id: &str,
        signer: &EnvironmentSigner,
        standby: bool,
    ) -> ServiceResult<Self> {
        let mut path = format!(
            "/v2/environments/{environment_id}/host?key={}",
            signer.public_key_b64u()
        );
        if standby {
            path.push_str("&standby=1");
        }
        let url = relay_origin.ws_url(&path)?;
        let mut request = url
            .as_str()
            .into_client_request()
            .map_err(|err| ServiceError::WebSocket(err.to_string()))?;
        request.headers_mut().insert(
            "Sec-WebSocket-Protocol",
            HeaderValue::from_static(RELAY_PROTOCOL_V2),
        );

        let (mut stream, response) =
            connect_async_tls_with_config(request, None, false, Some(ws_tls_connector()))
                .await
                .map_err(|err| ServiceError::WebSocket(err.to_string()))?;

        let negotiated = response
            .headers()
            .get("sec-websocket-protocol")
            .and_then(|v| v.to_str().ok());
        if negotiated != Some(RELAY_PROTOCOL_V2) {
            return Err(ServiceError::Protocol(format!(
                "relay did not negotiate {RELAY_PROTOCOL_V2} subprotocol"
            )));
        }

        let challenge_text = read_text_frame(&mut stream).await?;
        let expected_prefix = if standby {
            RELAY_STANDBY_CHALLENGE
        } else {
            RELAY_CHALLENGE
        };
        let nonce = challenge_text
            .strip_prefix(expected_prefix)
            .ok_or_else(|| {
                ServiceError::Protocol(format!(
                    "unexpected relay challenge frame: {challenge_text}"
                ))
            })?;

        let message = host_daemon_challenge_message(environment_id, nonce, standby);
        let signature = signer.sign_b64u(message.as_bytes())?;
        stream
            .send(Message::Text(format!("{RELAY_PROOF}{signature}").into()))
            .await
            .map_err(|err| ServiceError::WebSocket(err.to_string()))?;

        let ready_text = read_text_frame(&mut stream).await?;
        let expected_ready = if standby {
            RELAY_STANDBY_READY
        } else {
            RELAY_READY
        };
        if ready_text != expected_ready {
            return Err(ServiceError::Protocol(format!(
                "expected relay '{expected_ready}', got '{ready_text}'"
            )));
        }

        Ok(Self { stream, standby })
    }

    pub fn is_standby(&self) -> bool {
        self.standby
    }

    /// Reports host-to-Relay round-trip latency (`latency <ms>`).
    pub async fn send_latency(&mut self, latency_ms: u64) -> ServiceResult<()> {
        if latency_ms > MAX_RELAY_LATENCY_MS {
            return Err(ServiceError::Protocol(
                "latency exceeds MAX_RELAY_LATENCY_MS".to_owned(),
            ));
        }
        self.stream
            .send(Message::Text(format!("{RELAY_LATENCY}{latency_ms}").into()))
            .await
            .map_err(|err| ServiceError::WebSocket(err.to_string()))
    }

    /// Promotes a standby host registration to active (`standby-commit` -> `ready`).
    pub async fn commit_standby(&mut self) -> ServiceResult<()> {
        if !self.standby {
            return Ok(());
        }
        self.stream
            .send(Message::Text(RELAY_STANDBY_COMMIT.into()))
            .await
            .map_err(|err| ServiceError::WebSocket(err.to_string()))?;
        let reply = read_text_frame(&mut self.stream).await?;
        if reply != RELAY_READY {
            return Err(ServiceError::Protocol(format!(
                "expected '{RELAY_READY}' after standby-commit, got '{reply}'"
            )));
        }
        self.standby = false;
        Ok(())
    }

    pub async fn next_frame(&mut self) -> ServiceResult<Option<Message>> {
        match self.stream.next().await {
            Some(Ok(msg)) => Ok(Some(msg)),
            Some(Err(err)) => Err(ServiceError::WebSocket(err.to_string())),
            None => Ok(None),
        }
    }

    pub async fn close(mut self) -> ServiceResult<()> {
        self.stream
            .close(None)
            .await
            .map_err(|err| ServiceError::WebSocket(err.to_string()))
    }
}

async fn read_text_frame(
    stream: &mut WebSocketStream<MaybeTlsStream<TcpStream>>,
) -> ServiceResult<String> {
    while let Some(frame) = stream.next().await {
        match frame.map_err(|err| ServiceError::WebSocket(err.to_string()))? {
            Message::Text(text) => return Ok(text.to_string()),
            Message::Ping(payload) => {
                stream
                    .send(Message::Pong(payload))
                    .await
                    .map_err(|err| ServiceError::WebSocket(err.to_string()))?;
            }
            Message::Pong(_) => {}
            Message::Close(close) => {
                return Err(ServiceError::Protocol(format!(
                    "relay closed connection during handshake: {close:?}"
                )));
            }
            Message::Binary(_) => {
                return Err(ServiceError::Protocol(
                    "unexpected binary frame during relay handshake".to_owned(),
                ));
            }
            Message::Frame(_) => {}
        }
    }
    Err(ServiceError::Protocol(
        "relay closed connection before completing handshake".to_owned(),
    ))
}
