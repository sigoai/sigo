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
    #[cfg(feature = "test-support")]
    pub(crate) checkpoints: crate::test_support::Checkpoints,
}

#[derive(Deserialize)]
struct Response<T> {
    ok: bool,
    result: T,
}

#[derive(Deserialize)]
struct Refusal {
    ok: bool,
    error_code: u16,
    parameters: Option<Parameters>,
    description: Option<String>,
}

#[derive(Deserialize)]
struct Parameters {
    retry_after: Option<u32>,
    migrate_to_chat_id: Option<i64>,
}

#[derive(Deserialize)]
struct SentMessage {
    message_id: i64,
}

#[derive(Deserialize)]
pub(crate) struct Identity {
    pub id: i64,
    pub first_name: String,
    pub username: String,
    is_bot: bool,
}

#[derive(Deserialize)]
pub(crate) struct Update {
    #[serde(rename = "update_id")]
    pub id: i64,
    pub message: Option<Value>,
    pub my_chat_member: Option<Value>,
}

fn transport(error: &reqwest::Error) -> Error {
    // Never retain the request URL or the response body.
    let cause = if error.is_timeout() {
        "timeout"
    } else if error.is_connect() {
        "connection"
    } else if error.is_body() {
        "body"
    } else {
        "request"
    };
    Error::Transport(cause)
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
            .map_err(|error| transport(&error))?;
        Ok(Self {
            http,
            origin: "https://api.telegram.org".to_owned(),
            #[cfg(feature = "test-support")]
            checkpoints: crate::test_support::Checkpoints::default(),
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
            .map_err(|error| transport(&error))?;
        let status = response.status().as_u16();
        match status {
            200 | 400 | 429 => {}
            401 | 404 => return Err(Error::Rejected),
            409 => return Err(Error::Conflict),
            _ => return Err(Error::Http(status)),
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|error| transport(&error))? {
            if bytes.len().saturating_add(chunk.len()) > 8 * 1024 * 1024 {
                return Err(Error::Unavailable);
            }
            bytes.extend_from_slice(&chunk);
        }
        if status == 400 || status == 429 {
            let error: Refusal = serde_json::from_slice(&bytes).map_err(|_| Error::Unavailable)?;
            if !error.ok
                && error.error_code == 400
                && error.description.as_deref()
                    == Some("Bad Request: message to be replied not found")
            {
                return Err(Error::MissingReply);
            }
            if !error.ok
                && error.error_code == status
                && let Some(parameters) = error.parameters
            {
                if status == 400
                    && let Some(id) = parameters.migrate_to_chat_id.filter(|id| *id < 0)
                {
                    return Err(Error::Migrated(id));
                }
                if status == 429
                    && let Some(seconds) = parameters.retry_after
                {
                    return Err(Error::RateLimited(Duration::from_secs(seconds.into())));
                }
            }
            return Err(Error::Http(status));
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
        Ok(bot)
    }

    pub(crate) async fn has_webhook(&self, token: &SecretString) -> Result<bool> {
        #[derive(Deserialize)]
        struct WebhookInfo {
            url: String,
        }
        let info: WebhookInfo = self.call(token, "getWebhookInfo", json!({})).await?;
        Ok(!info.url.is_empty())
    }

    pub(crate) async fn delete_webhook(&self, token: &SecretString) -> Result<()> {
        let deleted: bool = self
            .call(
                token,
                "deleteWebhook",
                json!({"drop_pending_updates": false}),
            )
            .await?;
        if !deleted {
            return Err(Error::Unavailable);
        }
        Ok(())
    }

    pub(crate) async fn typing(&self, token: &SecretString, recipient: i64) -> Result<()> {
        let _: bool = self
            .call(
                token,
                "sendChatAction",
                json!({"chat_id": recipient, "action": "typing"}),
            )
            .await?;
        Ok(())
    }

    pub(crate) async fn send(
        &self,
        token: &SecretString,
        message: crate::messages::Outbound<'_>,
    ) -> Result<i64> {
        let mut body = json!({"chat_id": message.recipient, "text": message.text});
        if let Some(message_id) = message.reply {
            body.as_object_mut().ok_or(Error::Storage)?.insert(
                "reply_parameters".to_owned(),
                json!({"message_id":message_id}),
            );
        }
        if let Some(topic) = message.topic {
            body.as_object_mut()
                .ok_or(Error::Storage)?
                .insert("message_thread_id".to_owned(), json!(topic));
        }
        if !message.entities.is_empty() {
            body.as_object_mut()
                .ok_or(Error::Storage)?
                .insert("entities".to_owned(), json!(message.entities));
        }
        let sent: SentMessage = self.call(token, "sendMessage", body).await?;
        Ok(sent.message_id)
    }

    pub(crate) async fn poll(
        &self,
        token: &SecretString,
        offset: Option<i64>,
    ) -> Result<Vec<Update>> {
        let mut body = json!({"timeout": 30, "allowed_updates": ["message", "my_chat_member"]});
        if let Some(offset) = offset {
            body.as_object_mut()
                .ok_or(Error::Storage)?
                .insert("offset".to_owned(), json!(offset));
        }
        let updates: Vec<Value> = self.call(token, "getUpdates", body).await?;
        Ok(updates
            .into_iter()
            .filter_map(|raw| serde_json::from_value::<Update>(raw).ok())
            .filter(|update| update.id > 0 && update.id < i64::MAX)
            .collect())
    }
}
