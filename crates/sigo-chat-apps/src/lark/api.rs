//! The HTTP API of Lark. A failure can come with HTTP 200, so the answer's own `code` decides.
//! What Lark says in words is read to tell failures apart, and never leaves this module.

use std::{sync::Arc, time::Duration};

use reqwest::{
    Method, Response, StatusCode,
    header::{CONTENT_DISPOSITION, HeaderMap},
};
use rustls::ClientConfig;
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sigo_types::attachment::MAX_ATTACHMENT_BYTES;
use sigo_types::secret::SecretString;

use super::{Config, Session};
use crate::{Error, account::Region, http, ids::PersonId, platform::DOWNLOAD_TIME};

const LARGEST_ANSWER: usize = 8 * 1024 * 1024;
/// How Lark says that a file is larger than a bot may download.
pub(super) const TOO_LARGE: i64 = 234_037;
const QUOTA_PAUSE: Duration = Duration::from_secs(3600);

/// How to reach Lark and Feishu from this computer.
#[derive(Clone)]
pub struct Lark {
    http: reqwest::Client,
    pub(super) tls: Arc<ClientConfig>,
    site: String,
    feishu_site: String,
    /// How the address of every long connection begins.
    socket: String,
    #[cfg(feature = "test-support")]
    pub(crate) checkpoints: crate::test_support::Checkpoints,
}

/// What Lark can answer besides a result.
#[derive(Debug)]
pub(super) enum Failure {
    Core(Error),
    /// The access token is no longer good. A new one can be had with the App Secret.
    StaleToken,
    /// The app does not have the permission for this call.
    NotPermitted,
    /// Lark's gateway turned the words of a message away, without a reason.
    WordsRefused,
    Refused(i64),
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
            Failure::StaleToken
            | Failure::NotPermitted
            | Failure::WordsRefused
            | Failure::Refused(_) => Self::Unavailable,
        }
    }
}

type Result<T> = std::result::Result<T, Failure>;

#[derive(Deserialize)]
struct Status {
    code: i64,
    #[serde(default)]
    msg: String,
}

#[derive(Deserialize)]
struct Data<T> {
    data: T,
}

#[derive(Deserialize)]
pub(super) struct Token {
    #[serde(rename = "tenant_access_token")]
    pub value: String,
    /// In seconds. It can be far below the usual two hours, since Lark repeats a token.
    pub expire: u64,
}

#[derive(Deserialize)]
pub(super) struct Bot {
    #[serde(default)]
    pub app_name: String,
    /// What a mention of the Bot names.
    open_id: Option<PersonId>,
    #[serde(default)]
    activate_status: i64,
}

impl Bot {
    pub(super) fn turned_off(&self) -> bool {
        self.activate_status == 1
    }
}

#[derive(Deserialize)]
pub(super) struct Endpoint {
    #[serde(rename = "URL")]
    pub url: String,
    #[serde(rename = "ClientConfig", default)]
    pub config: Option<Config>,
}

#[derive(Deserialize)]
pub(super) struct Scope {
    #[serde(rename = "scope_name")]
    pub name: String,
    pub grant_status: i64,
    /// `tenant` or `user`. Lark does not document it.
    #[serde(rename = "scope_type")]
    holder: Option<String>,
}

impl Scope {
    /// Whether the app itself has the permission.
    pub(super) fn granted(&self) -> bool {
        self.grant_status == 1 && self.holder.as_deref() != Some("user")
    }
}

#[derive(Deserialize)]
pub(super) struct Published {
    #[serde(default)]
    pub version: String,
    pub status: i64,
    #[serde(default)]
    events: Value,
    #[serde(default)]
    event_infos: Option<Vec<EventInfo>>,
}

#[derive(Deserialize)]
struct EventInfo {
    #[serde(default)]
    event_type: String,
}

impl Published {
    pub(super) fn has_event(&self, event: &str) -> bool {
        self.events
            .as_array()
            .is_some_and(|names| names.iter().any(|name| name == event))
            || self
                .event_infos
                .iter()
                .flatten()
                .any(|info| info.event_type == event)
    }
}

fn wait_time(headers: &HeaderMap) -> Duration {
    let seconds = ["x-ogw-ratelimit-reset", "retry-after"]
        .iter()
        .find_map(|name| headers.get(*name)?.to_str().ok()?.trim().parse().ok());
    Duration::from_secs(seconds.unwrap_or(1).clamp(1, 3600))
}

/// The answer to a call made with an access token.
async fn read(response: Response) -> Result<Vec<u8>> {
    let http = response.status();
    let wait = wait_time(response.headers());
    let bytes = http::body(response, LARGEST_ANSWER).await?;
    judge(http, wait, bytes)
}

/// The bytes of a picture or a file. An error can come in their place, also with HTTP 200.
async fn read_file(response: Response) -> Result<Vec<u8>> {
    let http = response.status();
    let wait = wait_time(response.headers());
    let is_named = response.headers().contains_key(CONTENT_DISPOSITION);
    let Some(bytes) = http::body_within(response, MAX_ATTACHMENT_BYTES).await? else {
        return Err(Failure::Refused(TOO_LARGE));
    };
    let is_error = || serde_json::from_slice::<Status>(&bytes).is_ok_and(|said| said.code != 0);
    if http == StatusCode::PAYLOAD_TOO_LARGE {
        Err(Failure::Refused(TOO_LARGE))
    } else if http.is_success() && (is_named || !is_error()) {
        Ok(bytes)
    } else {
        judge(http, wait, bytes)
    }
}

/// Tells the answers apart by what Lark says in them.
fn judge(http: StatusCode, wait: Duration, bytes: Vec<u8>) -> Result<Vec<u8>> {
    let status = serde_json::from_slice::<Status>(&bytes);
    match status.as_ref().map(|status| status.code) {
        // Too often, or the same message is on its way already.
        Ok(99_991_400 | 230_020 | 230_049) => Err(Error::RateLimited(wait).into()),
        // The calls of a month are used up. Asking on uses the next ones as they come back.
        Ok(99_991_403) => Err(Error::RateLimited(QUOTA_PAUSE).into()),
        _ if http.as_u16() == 429 => Err(Error::RateLimited(wait).into()),
        _ if http.is_server_error() => Err(Error::Http(http.as_u16()).into()),
        Ok(0) if http.is_success() => Ok(bytes),
        Ok(99_991_662 | 99_991_673) => Err(Error::TurnedOff.into()),
        Ok(99_991_661 | 99_991_663 | 99_991_664 | 99_991_677) => Err(Failure::StaleToken),
        Ok(99_991_672) => Err(Failure::NotPermitted),
        Ok(code) if code != 0 => Err(Failure::Refused(code)),
        Err(_) if http.as_u16() == 403 && bytes.is_empty() => Err(Failure::WordsRefused),
        _ => Err(Error::Http(http.as_u16()).into()),
    }
}

fn parse<T: DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    serde_json::from_slice(bytes).map_err(|_| Error::Unavailable.into())
}

/// The `data` of an answer.
pub(super) fn data<T: DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    Ok(parse::<Data<T>>(bytes)?.data)
}

/// One call with an access token. [`Session::call`] makes it.
#[derive(Clone)]
pub(super) struct Call<'a> {
    method: Method,
    path: &'a str,
    query: &'a [(&'a str, &'a str)],
    body: Option<&'a Value>,
    /// Whether the answer is a file and no JSON.
    file: bool,
}

impl<'a> Call<'a> {
    pub(super) fn new(method: Method, path: &'a str) -> Self {
        Self {
            method,
            path,
            query: &[],
            body: None,
            file: false,
        }
    }

    pub(super) fn query(self, query: &'a [(&'a str, &'a str)]) -> Self {
        Self { query, ..self }
    }

    pub(super) fn body(self, body: &'a Value) -> Self {
        Self {
            body: Some(body),
            ..self
        }
    }

    pub(super) fn file(self) -> Self {
        Self { file: true, ..self }
    }
}

impl Lark {
    pub fn new() -> crate::Result<Self> {
        let tls = http::tls()?;
        Ok(Self {
            http: http::client(tls.clone(), Duration::from_secs(15))?,
            tls: Arc::new(tls),
            site: "https://open.larksuite.com".to_owned(),
            feishu_site: "https://open.feishu.cn".to_owned(),
            socket: "wss://".to_owned(),
            #[cfg(feature = "test-support")]
            checkpoints: crate::test_support::Checkpoints::default(),
        })
    }

    #[cfg(feature = "test-support")]
    pub fn loopback(address: std::net::SocketAddr) -> crate::Result<Self> {
        assert!(address.ip().is_loopback());
        let mut api = Self::new()?;
        api.site = format!("http://{address}");
        api.feishu_site.clone_from(&api.site);
        api.socket = format!("ws://{address}/");
        Ok(api)
    }

    /// Whether Lark may name this address for the long connection.
    pub(super) fn trusts(&self, url: &str) -> bool {
        url.starts_with(&self.socket)
    }

    fn url(&self, region: Region, path: &str) -> String {
        let site = match region {
            Region::Lark => &self.site,
            Region::Feishu => &self.feishu_site,
        };
        format!("{site}{path}")
    }

    /// The access token for an app, which only a good App ID and App Secret give.
    pub(super) async fn token(
        &self,
        region: Region,
        app: &str,
        secret: &SecretString,
    ) -> crate::Result<Token> {
        let response = self
            .http
            .post(self.url(region, "/open-apis/auth/v3/tenant_access_token/internal"))
            .json(&json!({"app_id": app, "app_secret": secret.expose_secret()}))
            .send()
            .await
            .map_err(|error| http::transport(&error))?;
        let http = response.status();
        let wait = wait_time(response.headers());
        let bytes = http::body(response, LARGEST_ANSWER).await?;
        if http.as_u16() == 429 {
            return Err(Error::RateLimited(wait));
        }
        let status: Status =
            serde_json::from_slice(&bytes).map_err(|_| Error::Http(http.as_u16()))?;
        match status.code {
            0 => serde_json::from_slice(&bytes).map_err(|_| Error::Unavailable),
            99_991_400 => Err(Error::RateLimited(wait)),
            99_991_662 | 99_991_673 => Err(Error::TurnedOff),
            // One code for a wrong App Secret, an unknown App ID and, by the documentation, an app
            // that is not in use. Only the words tell them apart, and only words that name the App
            // Secret mean that a new one would help.
            10_014 => {
                let said = status.msg.to_ascii_lowercase();
                Err(if said.contains("app secret invalid") {
                    Error::Rejected
                } else if said.contains("app id not exists") {
                    Error::UnknownAccount
                } else {
                    Error::TurnedOff
                })
            }
            // Documented as a wrong form of the credential, and as a wrong App Secret.
            10_003 | 10_015 => Err(Error::Rejected),
            _ => Err(Error::Unavailable),
        }
    }

    /// Where the next long connection goes. Each address is good for one connection, and is a
    /// secret.
    pub(super) async fn endpoint(
        &self,
        region: Region,
        app: &str,
        secret: &SecretString,
    ) -> Result<Endpoint> {
        let response = self
            .http
            .post(self.url(region, "/callback/ws/endpoint"))
            // As Lark's own SDKs send it.
            .header("locale", "zh")
            .json(&json!({"AppID": app, "AppSecret": secret.expose_secret()}))
            .send()
            .await
            .map_err(|error| http::transport(&error))?;
        data(&read(response).await?)
    }

    async fn call(&self, region: Region, token: &SecretString, call: Call<'_>) -> Result<Vec<u8>> {
        let mut request = self
            .http
            .request(call.method, self.url(region, call.path))
            .query(call.query)
            .bearer_auth(token.expose_secret());
        if let Some(body) = call.body {
            request = request.json(body);
        }
        if call.file {
            request = request.timeout(DOWNLOAD_TIME);
        }
        let response = request
            .send()
            .await
            .map_err(|error| http::transport(&error))?;
        if call.file {
            read_file(response).await
        } else {
            read(response).await
        }
    }
}

impl Session {
    /// Calls the API, and once more with a new token if Lark no longer takes this one.
    pub(super) async fn call(&self, call: Call<'_>) -> Result<Vec<u8>> {
        let token = self.token(None).await?;
        match self.api.call(self.region, &token, call.clone()).await {
            Err(Failure::StaleToken) => {
                let token = self.token(Some(&token)).await?;
                self.api.call(self.region, &token, call).await
            }
            result => result,
        }
    }

    pub(super) async fn get(&self, path: &str, query: &[(&str, &str)]) -> Result<Vec<u8>> {
        self.call(Call::new(Method::GET, path).query(query)).await
    }

    /// Needs no permission.
    pub(super) async fn bot(&self) -> Result<Bot> {
        #[derive(Deserialize)]
        struct Info {
            bot: Bot,
        }
        let bytes = self.get("/open-apis/bot/v3/info", &[]).await?;
        let bot = parse::<Info>(&bytes)?.bot;
        if let Some(id) = &bot.open_id {
            // It never changes for an app, so the first answer stays.
            let _ = self.bot_id.set(id.clone());
        }
        Ok(bot)
    }

    /// Who the Bot is in a group. It is asked for when no connection has learned it yet.
    pub(super) async fn bot_id(&self) -> crate::Result<&PersonId> {
        if self.bot_id.get().is_none() {
            self.bot().await?;
        }
        self.bot_id.get().ok_or(Error::Unavailable)
    }

    /// Needs no permission.
    pub(super) async fn scopes(&self) -> Result<Vec<Scope>> {
        #[derive(Deserialize)]
        struct Scopes {
            #[serde(default)]
            scopes: Vec<Scope>,
        }
        let bytes = self.get("/open-apis/application/v6/scopes", &[]).await?;
        Ok(data::<Scopes>(&bytes)?.scopes)
    }

    /// The latest versions, newest first. Needs a permission that Sigo does not ask for.
    pub(super) async fn versions(&self) -> Result<Vec<Published>> {
        #[derive(Deserialize)]
        struct Versions {
            items: Option<Vec<Value>>,
        }
        let path = format!(
            "/open-apis/application/v6/applications/{}/app_versions",
            self.app
        );
        let query = [("lang", "en_us"), ("page_size", "20")];
        let bytes = self.get(&path, &query).await?;
        let items = data::<Versions>(&bytes)?.items;
        Ok(items
            .unwrap_or_default()
            .into_iter()
            .filter_map(|item| serde_json::from_value(item).ok())
            .collect())
    }
}
