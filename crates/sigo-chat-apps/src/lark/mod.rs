//! Lark and Feishu: a long connection for what comes in, an HTTP API for the rest, and a console
//! where the owner sets the app up.
//!
//! What only Lark has stays here: the region, the access token, the permissions and versions of an
//! app, and an administrator who can turn it off.

mod api;
mod card;
mod files;
mod frame;
mod inbound;
mod markdown;
mod message;
mod names;
mod notice;
mod press;
mod quoted;
mod read_back;
mod receive;
mod setup;
mod socket;
mod wake;

pub use api::Lark;
pub(crate) use setup::{Setup, Stage, Version};
pub(crate) use socket::Socket;

#[cfg(feature = "test-support")]
pub(crate) use frame::{Frame, Header};

use std::{
    sync::{
        OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use sigo_types::BoxFuture;

use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use serde::Deserialize;
use serde_json::json;
use sigo_types::{id::TurnId, secret::SecretString};
use tokio::{sync::Mutex, time::Instant};

use api::Failure;

use crate::{
    Error, FailureCause, Result,
    account::{Identity, Profile, Region},
    ids::{AppAccountId, PersonId},
    notices::{DecisionNotice, Question},
    platform::{CardLimits, PairingCode, PairingOffer, Part},
    working::Face,
};

/// What keeps an app from working, other than its credential.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Problem {
    /// An administrator turned the app off, or removed it.
    TurnedOff,
}

impl Problem {
    pub(crate) fn key(self) -> &'static str {
        match self {
            Self::TurnedOff => "turned_off",
        }
    }

    pub(crate) fn from_key(key: &str) -> Option<Self> {
        (key == "turned_off").then_some(Self::TurnedOff)
    }
}

/// An App ID goes into addresses, so it holds nothing that means something there.
pub(crate) fn is_app_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

pub(crate) const CARD_LIMITS: CardLimits = CardLimits {
    // Lark takes five changes a second, and a step that nobody can read is worth none of them.
    pace: Duration::from_secs(3),
    changeable_ms: 14 * 86_400_000,
    // Lark knows the key of a send for an hour.
    repeatable_ms: 55 * 60_000,
};

/// So that no answer of the server makes Sigo ask it without a pause.
const SHORTEST_INTERVAL: Duration = Duration::from_millis(100);

/// Text as it is, without a card.
pub(crate) fn plain(text: &str) -> Part {
    Part::new(json!(card::Message::Text(text.to_owned())))
}

/// An answer, in as many cards as it takes.
pub(crate) fn render(text: &str) -> Vec<Part> {
    card::Message::answer(text)
        .into_iter()
        .map(|message| Part::new(json!(message)))
        .collect()
}

/// A decision that is settled in Sigo only.
pub(crate) fn notice(notice: &DecisionNotice, link: Option<&str>) -> Part {
    Part::new(json!(card::Message::Card(notice::decision(notice, link))))
}

/// A Question, with its choices for as long as it is open.
pub(crate) fn question(question: &Question, link: Option<&str>) -> Part {
    Part::new(json!(card::Message::Card(notice::question(question, link))))
}

/// The card of a turn that is at work, or was.
pub(crate) fn working(face: &Face, turn: &TurnId) -> Part {
    Part::new(json!(card::Message::working(face, turn)))
}

/// Why a turn has no answer, and what to do about it.
pub(crate) fn failure(cause: &FailureCause, link: Option<&str>) -> Part {
    let words = match cause {
        FailureCause::NoAnswer => {
            "I could not finish this, because the model did not answer. Send your message again, or choose another model in Sigo."
        }
        FailureCause::ModelUnavailable => {
            "I could not finish this, because my model cannot be used now. Check Models in Sigo, then send your message again."
        }
        FailureCause::Interrupted => {
            "I could not finish this, because Sigo restarted while I worked. See in Sigo what was done, then send your message again."
        }
    };
    Part::new(json!(card::Message::with_link(words, link)))
}

/// Each of the million codes is as likely as any other.
fn six_digits() -> Result<String> {
    const CODES: u32 = 1_000_000;
    loop {
        let mut random = [0; 4];
        SystemRandom::new()
            .fill(&mut random)
            .map_err(|_| Error::Storage)?;
        let number = u32::from_le_bytes(random);
        if number < u32::MAX - u32::MAX % CODES {
            return Ok(format!("{:06}", number % CODES));
        }
    }
}

/// How the server wants its connection kept. All three are in seconds, with fractions.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(from = "Timing")]
pub(crate) struct Config {
    ping: Duration,
    /// The longest wait between two attempts, and the wait after the server said it is busy.
    interval: Duration,
    /// The longest wait before the first attempt.
    nonce: Duration,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase", default)]
struct Timing {
    ping_interval: f64,
    reconnect_interval: f64,
    reconnect_nonce: f64,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            ping_interval: 120.0,
            reconnect_interval: 120.0,
            reconnect_nonce: 25.0,
        }
    }
}

impl Default for Config {
    fn default() -> Self {
        Self::from(Timing::default())
    }
}

impl From<Timing> for Config {
    fn from(timing: Timing) -> Self {
        let usual = Timing::default();
        let seconds = |value: f64, least: f64, usual: f64| {
            let sound = (least..=3600.0).contains(&value);
            Duration::from_secs_f64(if sound { value } else { usual })
        };
        Self {
            ping: seconds(timing.ping_interval, 0.01, usual.ping_interval),
            interval: seconds(timing.reconnect_interval, 0.0, usual.reconnect_interval)
                .max(SHORTEST_INTERVAL),
            nonce: seconds(timing.reconnect_nonce, 0.0, usual.reconnect_nonce),
        }
    }
}

/// A random share of `longest`, so that many computers do not come back at once.
fn jitter(longest: Duration) -> Duration {
    let mut random = [0; 2];
    if SystemRandom::new().fill(&mut random).is_err() {
        return longest;
    }
    longest.mul_f64(f64::from(u16::from_le_bytes(random)) / f64::from(u16::MAX))
}

/// What the owner enters for an app.
pub(crate) struct AppCredential {
    pub region: Region,
    pub app: String,
    pub secret: SecretString,
}

/// An app that Lark let in, connected already: the console saves its long connection only while a
/// client is there.
pub(crate) struct Opened {
    pub identity: Identity,
    pub secret: SecretString,
    pub socket: Socket,
}

impl Lark {
    /// Asks for an access token first, because only that answer tells a wrong credential apart
    /// from a server that is busy.
    pub(crate) async fn open(&self, credential: AppCredential) -> Result<Opened> {
        let AppCredential {
            region,
            app,
            secret,
        } = credential;
        if !is_app_id(&app) {
            return Err(Error::Rejected);
        }
        let session = Session::new(self.clone(), region, &AppAccountId::new(&app), secret);
        session.token(None).await?;
        let name = session.name().await?;
        let socket = session.open_socket(Config::default()).await?;
        Ok(Opened {
            identity: Identity {
                id: AppAccountId::new(&app),
                // Lark may not tell the name before the app is published. A later check asks again.
                name: name.unwrap_or(app),
                profile: Profile::Lark { region },
            },
            secret: session.secret,
            socket,
        })
    }
}

struct SavedToken {
    value: SecretString,
    until: Instant,
}

/// What the last check found, and when Lark may be asked again.
struct Checked {
    setup: Setup,
    again: Instant,
}

/// The least time between two checks, however many clients ask.
const CHECK_PAUSE: Duration = Duration::from_secs(4);

/// The client with the App Secret of one app.
pub(crate) struct Session {
    api: Lark,
    region: Region,
    app: String,
    secret: SecretString,
    token: Mutex<Option<SavedToken>>,
    /// The connection that proved the credential, until it is taken into use.
    opened: Mutex<Option<Socket>>,
    named: AtomicBool,
    /// The Bot as groups know it.
    bot_id: OnceLock<PersonId>,
    names: Mutex<names::Names>,
    checked: Mutex<Option<Checked>>,
}

impl Session {
    pub(crate) fn new(api: Lark, region: Region, app: &AppAccountId, secret: SecretString) -> Self {
        Self {
            api,
            region,
            app: app.as_ref().to_owned(),
            secret,
            token: Mutex::new(None),
            opened: Mutex::new(None),
            named: AtomicBool::new(false),
            bot_id: OnceLock::new(),
            names: Mutex::default(),
            checked: Mutex::new(None),
        }
    }

    pub(crate) async fn adopt(&self, socket: Socket) {
        *self.opened.lock().await = Some(socket);
    }

    /// An access token, other than `stale`.
    fn token<'a>(&'a self, stale: Option<&'a SecretString>) -> BoxFuture<'a, Result<SecretString>> {
        Box::pin(async move {
            let mut saved = self.token.lock().await;
            if let Some(token) = &*saved
                && token.until > Instant::now()
                && stale.is_none_or(|stale| stale.expose_secret() != token.value.expose_secret())
            {
                return Ok(token.value.clone());
            }
            let token = self.api.token(self.region, &self.app, &self.secret).await?;
            let life = Duration::from_secs(token.expire.min(7200));
            let value = SecretString::new(token.value);
            *saved = Some(SavedToken {
                value: value.clone(),
                until: Instant::now()
                    + life.saturating_sub((life / 5).min(Duration::from_secs(300))),
            });
            Ok(value)
        })
    }

    /// The link opens the direct chat with the Bot, where the code has to be typed: Lark has no
    /// link that writes it there.
    pub(crate) fn pairing_offer(&self) -> Result<PairingOffer> {
        let site = match self.region {
            Region::Lark => "https://applink.larksuite.com",
            Region::Feishu => "https://applink.feishu.cn",
        };
        Ok(PairingOffer {
            code: PairingCode::Typed(six_digits()?),
            url: format!("{site}/client/bot/open?appId={}", self.app),
        })
    }

    /// The name of the app, if Lark tells it.
    async fn name(&self) -> Result<Option<String>> {
        let bot = match self.bot().await {
            Ok(bot) if bot.turned_off() => return Err(Error::TurnedOff),
            Ok(bot) => bot,
            Err(Failure::Core(error)) => return Err(error),
            Err(_) => return Ok(None),
        };
        let name = bot.app_name.trim();
        if name.is_empty() || name.contains(self.secret.expose_secret()) {
            return Ok(None);
        }
        self.named.store(true, Ordering::Relaxed);
        Ok(Some(name.chars().take(100).collect()))
    }

    /// The app's name, if it was not known yet.
    pub(crate) async fn learn_name(&self) -> Option<String> {
        if self.named.load(Ordering::Relaxed) {
            return None;
        }
        self.name().await.ok().flatten()
    }

    /// Reads how far the setup has come. What cannot be read now stays as it was read before.
    pub(crate) async fn check(&self) -> Setup {
        let mut checked = self.checked.lock().await;
        if let Some(last) = &*checked
            && last.again > Instant::now()
        {
            return last.setup.clone();
        }
        let mut setup = checked.take().map(|last| last.setup).unwrap_or_default();
        let (scopes, versions) = tokio::join!(self.scopes(), self.versions());
        let mut pause = CHECK_PAUSE;
        for error in [scopes.as_ref().err(), versions.as_ref().err()] {
            if let Some(Failure::Core(Error::RateLimited(wait))) = error {
                pause = pause.max(*wait);
            }
        }
        match scopes {
            Ok(scopes) => setup.missing_permissions = Some(setup::missing_permissions(&scopes)),
            // Not installed for this organization, which is so until a version is published.
            Err(Failure::Refused(212_100)) => {
                setup.missing_permissions = Some(setup::missing_permissions(&[]));
            }
            Err(Failure::NotPermitted | Failure::Refused(_)) => setup.missing_permissions = None,
            Err(Failure::Core(_) | Failure::StaleToken | Failure::WordsRefused) => {}
        }
        match versions {
            Ok(versions) => setup.version = Some(setup::version(&versions)),
            Err(Failure::NotPermitted | Failure::Refused(_)) => setup.version = None,
            Err(Failure::Core(_) | Failure::StaleToken | Failure::WordsRefused) => {}
        }
        *checked = Some(Checked {
            setup: setup.clone(),
            again: Instant::now() + pause,
        });
        setup
    }

    #[cfg(feature = "test-support")]
    pub(crate) fn checkpoints(&self) -> &crate::test_support::Checkpoints {
        &self.api.checkpoints
    }
}
