//! Telegram Bot API over a direct connection. A token is part of the URL, so neither
//! a transport error nor an untrusted Telegram error description may leave this module.

use super::format::Entity;
use crate::{Error, http};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sigo_types::attachment::MAX_ATTACHMENT_BYTES;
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

/// What the Bot API can answer besides a result. Only the first concerns the core.
#[derive(Debug)]
pub(super) enum Failure {
    Core(Error),
    /// Another program receives the messages, by polling or by a webhook.
    Conflict,
    /// The group became a supergroup with this id.
    Upgraded(i64),
    MissingReply,
    /// It lets a bot download 20 MB.
    TooLarge,
    Refused(u16),
}

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        Self::Core(error)
    }
}

impl From<Failure> for Error {
    fn from(failure: Failure) -> Self {
        match failure {
            Failure::Core(error) => error,
            Failure::Refused(status) => Self::Http(status),
            Failure::Conflict
            | Failure::Upgraded(_)
            | Failure::MissingReply
            | Failure::TooLarge => Self::Unavailable,
        }
    }
}

type Result<T> = std::result::Result<T, Failure>;

#[derive(Clone, Copy)]
pub(super) struct Message<'a> {
    pub chat: i64,
    pub topic: Option<i64>,
    pub reply: Option<i64>,
    pub text: &'a str,
    pub entities: &'a [Entity],
}

#[derive(Deserialize)]
pub(super) struct Me {
    pub id: i64,
    pub first_name: String,
    pub username: String,
    is_bot: bool,
}

#[derive(Deserialize)]
pub(super) struct Update {
    #[serde(rename = "update_id")]
    pub id: i64,
    pub message: Option<Value>,
    pub my_chat_member: Option<Value>,
}

impl Telegram {
    pub fn new() -> crate::Result<Self> {
        let http = http::client(http::tls()?, Duration::from_secs(40))?;
        Ok(Self {
            http,
            origin: "https://api.telegram.org".to_owned(),
            #[cfg(feature = "test-support")]
            checkpoints: crate::test_support::Checkpoints::default(),
        })
    }

    #[cfg(feature = "test-support")]
    pub fn loopback(address: std::net::SocketAddr) -> crate::Result<Self> {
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
        let response = self
            .http
            .post(url)
            .json(&body)
            .send()
            .await
            .map_err(|error| http::transport(&error))?;
        let status = response.status().as_u16();
        match status {
            200 | 400 | 429 => {}
            401 | 404 => return Err(Error::Rejected.into()),
            403 => return Err(Failure::Refused(status)),
            409 => return Err(Failure::Conflict),
            _ => return Err(Error::Http(status).into()),
        }
        let bytes = http::body(response, 8 * 1024 * 1024).await?;
        if status == 400 || status == 429 {
            let error: Refusal = serde_json::from_slice(&bytes).map_err(|_| Error::Unavailable)?;
            if !error.ok && error.error_code == 400 {
                match error.description.as_deref() {
                    Some("Bad Request: message to be replied not found") => {
                        return Err(Failure::MissingReply);
                    }
                    Some("Bad Request: file is too big") => return Err(Failure::TooLarge),
                    _ => {}
                }
            }
            if !error.ok
                && error.error_code == status
                && let Some(parameters) = error.parameters
            {
                if status == 400
                    && let Some(id) = parameters.migrate_to_chat_id.filter(|id| *id < 0)
                {
                    return Err(Failure::Upgraded(id));
                }
                if status == 429
                    && let Some(seconds) = parameters.retry_after
                {
                    return Err(Error::RateLimited(Duration::from_secs(seconds.into())).into());
                }
            }
            return Err(if status == 400 {
                Failure::Refused(status)
            } else {
                Error::Http(status).into()
            });
        }
        let reply: Response<T> = serde_json::from_slice(&bytes).map_err(|_| Error::Unavailable)?;
        if !reply.ok {
            return Err(Error::Unavailable.into());
        }
        Ok(reply.result)
    }

    pub(super) async fn get_me(&self, token: &SecretString) -> Result<Me> {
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
            return Err(Error::Rejected.into());
        }
        let bot: Me = self.call(token, "getMe", json!({})).await?;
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
            return Err(Error::Rejected.into());
        }
        Ok(bot)
    }

    pub(super) async fn has_webhook(&self, token: &SecretString) -> Result<bool> {
        #[derive(Deserialize)]
        struct WebhookInfo {
            url: String,
        }
        let info: WebhookInfo = self.call(token, "getWebhookInfo", json!({})).await?;
        Ok(!info.url.is_empty())
    }

    pub(super) async fn delete_webhook(&self, token: &SecretString) -> Result<()> {
        let deleted: bool = self
            .call(
                token,
                "deleteWebhook",
                json!({"drop_pending_updates": false}),
            )
            .await?;
        if !deleted {
            return Err(Error::Unavailable.into());
        }
        Ok(())
    }

    pub(super) async fn typing(
        &self,
        token: &SecretString,
        chat: i64,
        topic: Option<i64>,
    ) -> Result<()> {
        let mut body = json!({"chat_id": chat, "action": "typing"});
        if let Some(topic) = topic {
            body.as_object_mut()
                .ok_or(Error::Storage)?
                .insert("message_thread_id".to_owned(), json!(topic));
        }
        let _: bool = self.call(token, "sendChatAction", body).await?;
        Ok(())
    }

    pub(super) async fn send(&self, token: &SecretString, message: Message<'_>) -> Result<i64> {
        let mut body = json!({"chat_id": message.chat, "text": message.text});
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

    /// Where the bytes of a file are for the next hour.
    pub(super) async fn file_path(&self, token: &SecretString, id: &str) -> Result<String> {
        #[derive(Deserialize)]
        struct File {
            file_path: String,
        }
        let file: File = self.call(token, "getFile", json!({"file_id": id})).await?;
        Ok(file.file_path)
    }

    /// `None` when it is larger than a Bot takes. The address holds the token.
    pub(super) async fn file(
        &self,
        token: &SecretString,
        path: &str,
    ) -> crate::Result<Option<Vec<u8>>> {
        let url = format!("{}/file/bot{}/{path}", self.origin, token.expose_secret());
        let sent = self.http.get(url).send().await;
        let response = sent.map_err(|error| http::transport(&error))?;
        match response.status().as_u16() {
            200 => http::body_within(response, MAX_ATTACHMENT_BYTES).await,
            // Also a path that is no longer good, which says nothing about the token.
            status => Err(Error::Http(status)),
        }
    }

    pub(super) async fn poll(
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
