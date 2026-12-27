//! Telegram Bot API over a direct connection. A token is part of the URL, so neither
//! a transport error nor an untrusted Telegram error description may leave this module.

use crate::{Error, Result};
use reqwest::redirect::Policy;
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sigo_types::secret::SecretString;
use std::time::Duration;

#[derive(Clone)]
pub struct Telegram {
    http: reqwest::Client,
    origin: String,
}

#[derive(Deserialize)]
struct Response<T> {
    ok: bool,
    result: T,
}

#[derive(Deserialize)]
struct SentMessage {
    #[serde(rename = "message_id")]
    _message_id: i64,
}

#[derive(Deserialize)]
pub(crate) struct Identity {
    pub id: i64,
    pub first_name: String,
    pub username: String,
    is_bot: bool,
    can_read_all_group_messages: bool,
}

#[derive(Deserialize)]
pub(crate) struct Update {
    pub update_id: i64,
    pub message: Option<Value>,
}

impl Telegram {
    pub fn new() -> Result<Self> {
        let http = reqwest::Client::builder()
            .redirect(Policy::none())
            .no_proxy()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(40))
            .use_preconfigured_tls(
                rustls::ClientConfig::builder_with_provider(std::sync::Arc::new(
                    rustls::crypto::aws_lc_rs::default_provider(),
                ))
                .with_safe_default_protocol_versions()
                .map_err(|_| Error::Unavailable)?
                .with_root_certificates(rustls::RootCertStore::from_iter(
                    webpki_roots::TLS_SERVER_ROOTS.iter().cloned(),
                ))
                .with_no_client_auth(),
            )
            .build()
            .map_err(|_| Error::Unavailable)?;
        Ok(Self {
            http,
            origin: "https://api.telegram.org".to_owned(),
        })
    }

    #[cfg(feature = "test-support")]
    pub fn loopback(address: std::net::SocketAddr) -> Result<Self> {
        assert!(address.ip().is_loopback());
        let mut api = Self::new()?;
        api.origin = format!("http://{address}");
        Ok(api)
    }

    async fn call<T: DeserializeOwned>(
        &self,
        token: &SecretString,
        method: &str,
        body: Value,
    ) -> Result<T> {
        let url = format!("{}/bot{}/{method}", self.origin, token.expose_secret());
        let mut response = self
            .http
            .post(url)
            .json(&body)
            .send()
            .await
            .map_err(|_| Error::Unavailable)?;
        match response.status().as_u16() {
            200 => {}
            401 | 404 => return Err(Error::Rejected),
            _ => return Err(Error::Unavailable),
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| Error::Unavailable)? {
            if bytes.len().saturating_add(chunk.len()) > 8 * 1024 * 1024 {
                return Err(Error::Unavailable);
            }
            bytes.extend_from_slice(&chunk);
        }
        let reply: Response<T> = serde_json::from_slice(&bytes).map_err(|_| Error::Unavailable)?;
        if !reply.ok {
            return Err(Error::Unavailable);
        }
        Ok(reply.result)
    }

    pub(crate) async fn verify(&self, token: &SecretString) -> Result<Identity> {
        let (id, secret) = token
            .expose_secret()
            .split_once(':')
            .ok_or(Error::Rejected)?;
        let id = id.parse::<i64>().map_err(|_| Error::Rejected)?;
        if id <= 0
            || secret.is_empty()
            || secret.len() > 128
            || !secret
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        {
            return Err(Error::Rejected);
        }
        let bot: Identity = self.call(token, "getMe", json!({})).await?;
        if !bot.is_bot
            || bot.id != id
            || bot.first_name.trim().is_empty()
            || bot.first_name.contains(token.expose_secret())
            || bot.username.is_empty()
            || !bot
                .username
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_')
        {
            return Err(Error::Rejected);
        }
        if bot.can_read_all_group_messages {
            return Err(Error::Privacy);
        }
        Ok(bot)
    }

    pub(crate) async fn send(
        &self,
        token: &SecretString,
        message: crate::messages::Outbound<'_>,
    ) -> Result<()> {
        let _: SentMessage = self
            .call(
                token,
                "sendMessage",
                json!({"chat_id": message.recipient, "text": message.text}),
            )
            .await?;
        Ok(())
    }

    pub(crate) async fn poll(
        &self,
        token: &SecretString,
        offset: Option<i64>,
    ) -> Result<Vec<Update>> {
        let mut body = json!({"timeout": 30, "allowed_updates": ["message"]});
        if let Some(offset) = offset {
            body.as_object_mut()
                .ok_or(Error::Storage)?
                .insert("offset".to_owned(), json!(offset));
        }
        self.call(token, "getUpdates", body).await
    }
}
