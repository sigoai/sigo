//! What one Live Preview window shows, and what it asks for next (decision 0172, SIGO-1215).
//!
//! No clock, no connection and no web view: the owner passes the time with every event and carries
//! out the [`Effect`]s. The state is worked out from what is known (is there a page, since when is
//! the computer away, what stopped it), so two states can never be true at once.

use sigo_types::id::PreviewSessionId;
use std::time::Duration;

use nsh_core::prelude::PropEnum;
use serde::{Deserialize, Serialize};

/// The words of `opening` come after this long, so a fast preview shows none.
const WORDS_AFTER: Duration = Duration::from_millis(300);
const SLOW_AFTER: Duration = Duration::from_secs(8);
const OFFLINE_AFTER: Duration = Duration::from_secs(10);
/// How often a page that could not load is tried again while its computer answers.
const RETRY_EVERY: Duration = Duration::from_secs(3);
/// A session lasts 15 minutes, so two renewals can fail before it ends.
const RENEW_EVERY: Duration = Duration::from_mins(5);
const RENEW_RETRY: Duration = Duration::from_secs(30);

/// Time since the window opened.
pub(crate) type Moment = Duration;

/// The states of the board `DeskLivePreview`, as TSX reads them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum LivePreviewState {
    #[default]
    Opening,
    Slow,
    Waking,
    Ready,
    Reconnecting,
    Offline,
    OfflineAtOpen,
    ServerStopped,
    Expired,
    Unavailable,
}

/// Why the computer gave no link.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NoLink {
    Asleep,
    /// The computer can't be reached.
    Offline,
    /// It answered with a failure that may pass.
    Failed,
    /// It does not let this device in, or its link is not one that Sigo opens.
    Refused,
    /// The proof is gone or has nothing to show.
    Gone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Renewal {
    Renewed,
    /// The computer has no such session.
    Ended,
    /// The computer's Sigo is too old to renew. The session then ends after 15 minutes, and the
    /// next page asks for a new one.
    Unsupported,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Event {
    /// The answer to [`Effect::AskForLink`] with the same number. The owner loads the link.
    Linked {
        request: u32,
    },
    NoLink {
        request: u32,
        why: NoLink,
    },
    /// The link was exchanged for a session.
    SessionStarted {
        id: PreviewSessionId,
    },
    PageShown,
    /// Sigo answered instead of the page's server, with this HTTP status.
    Answered {
        status: u16,
    },
    /// No answer came back.
    Unreachable,
    Connection {
        connected: bool,
    },
    Renewal {
        session: PreviewSessionId,
        outcome: Renewal,
    },
    /// This computer woke up.
    Woke,
    /// `Try again` or `Reopen preview`.
    TryAgain,
    Reload,
    /// The time from [`Machine::wake_at`] came.
    Tick,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Effect {
    AskForLink {
        request: u32,
        wake: bool,
    },
    /// Load the page that the person is on, or the one that failed to load.
    LoadPage,
    Reload,
    Renew {
        session: PreviewSessionId,
    },
    End {
        session: PreviewSessionId,
    },
}

/// What holds the page back until something changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stop {
    ServerStopped,
    Expired,
    Gone,
}

/// The page on screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Page {
    None,
    Shown,
    /// Another page was asked for after it and did not come.
    Behind,
}

#[derive(Debug)]
pub(crate) struct Machine {
    wake: bool,
    connected: bool,
    page: Page,
    stop: Option<Stop>,
    /// When the wait for a first page began.
    opened_at: Moment,
    away_since: Option<Moment>,
    session: Option<PreviewSessionId>,
    requests: u32,
    /// The request for a link that has no answer yet. Answers to older ones are ignored.
    awaiting: Option<u32>,
    /// A new session was refused its page, so asking once more can't help.
    asked_again: bool,
    retry_at: Option<Moment>,
    renew_at: Option<Moment>,
}

impl Machine {
    pub(crate) fn open(wake: bool, connected: bool) -> (Self, Vec<Effect>) {
        let mut machine = Self {
            wake,
            connected,
            page: Page::None,
            stop: None,
            opened_at: Moment::ZERO,
            away_since: None,
            session: None,
            requests: 0,
            awaiting: None,
            asked_again: false,
            retry_at: None,
            renew_at: None,
        };
        let ask = machine.ask();
        (machine, vec![ask])
    }

    pub(crate) fn state(&self, now: Moment) -> LivePreviewState {
        match self.stop {
            Some(Stop::Gone) => return LivePreviewState::Unavailable,
            Some(Stop::Expired) => return LivePreviewState::Expired,
            Some(Stop::ServerStopped) if self.away_since.is_none() => {
                return LivePreviewState::ServerStopped;
            }
            Some(Stop::ServerStopped) => return LivePreviewState::OfflineAtOpen,
            None => {}
        }
        match (self.page != Page::None, self.away_since) {
            (true, None) => LivePreviewState::Ready,
            (true, Some(since)) if now < since + OFFLINE_AFTER => LivePreviewState::Reconnecting,
            (true, Some(_)) => LivePreviewState::Offline,
            (false, Some(_)) => LivePreviewState::OfflineAtOpen,
            (false, None) if now >= self.opened_at + SLOW_AFTER => LivePreviewState::Slow,
            (false, None) if self.wake => LivePreviewState::Waking,
            (false, None) => LivePreviewState::Opening,
        }
    }

    /// Whether a wait has lasted long enough to be put in words.
    pub(crate) fn has_words(&self, now: Moment) -> bool {
        self.state(now) != LivePreviewState::Opening || now >= self.opened_at + WORDS_AFTER
    }

    pub(crate) fn session(&self) -> Option<&PreviewSessionId> {
        self.session.as_ref()
    }

    /// Whether the answer to `request` still counts.
    pub(crate) fn expects(&self, request: u32) -> bool {
        self.awaiting == Some(request)
    }

    /// When to send [`Event::Tick`]: the next moment at which the state or a request changes.
    pub(crate) fn wake_at(&self, now: Moment) -> Option<Moment> {
        let waits = self.stop.is_none() && self.away_since.is_none() && self.page == Page::None;
        [
            waits.then_some(self.opened_at + WORDS_AFTER),
            waits.then_some(self.opened_at + SLOW_AFTER),
            self.away_since.map(|since| since + OFFLINE_AFTER),
        ]
        .into_iter()
        .flatten()
        .filter(|at| *at > now)
        // These two are cleared when they are used, so one that is due is still to be done.
        .chain(self.retry_at)
        .chain(self.renew_at)
        .min()
    }

    pub(crate) fn on(&mut self, event: Event, now: Moment) -> Vec<Effect> {
        match event {
            Event::Linked { request } => {
                if self.expects(request) {
                    self.awaiting = None;
                }
                Vec::new()
            }
            Event::NoLink { request, why } if self.expects(request) => {
                self.awaiting = None;
                self.no_link(why, now)
            }
            Event::SessionStarted { id } => {
                self.renew_at = Some(now + RENEW_EVERY);
                let old = self.session.replace(id);
                old.filter(|old| Some(old) != self.session.as_ref())
                    .map(|session| Effect::End { session })
                    .into_iter()
                    .collect()
            }
            Event::PageShown => {
                self.page = Page::Shown;
                self.stop = None;
                self.away_since = None;
                self.asked_again = false;
                self.retry_at = None;
                Vec::new()
            }
            Event::Answered { status } => self.answered(status, now),
            Event::Unreachable => {
                self.lose(now);
                Vec::new()
            }
            Event::Connection { connected } => self.connection(connected, now),
            Event::Renewal { session, outcome } if self.session.as_ref() == Some(&session) => {
                self.renewal(outcome, now)
            }
            Event::NoLink { .. } | Event::Renewal { .. } => Vec::new(),
            Event::Woke => self.renew_now().into_iter().collect(),
            Event::Reload if self.stop.is_none() && self.page != Page::None => {
                vec![if self.page == Page::Behind {
                    Effect::LoadPage
                } else {
                    Effect::Reload
                }]
            }
            Event::TryAgain | Event::Reload => self.try_again(now),
            Event::Tick => self.tick(now),
        }
    }

    fn no_link(&mut self, why: NoLink, now: Moment) -> Vec<Effect> {
        match why {
            // It fell asleep after its card was drawn. The person asked for it, so it is woken.
            NoLink::Asleep if !self.wake => {
                self.wake = true;
                return vec![self.ask()];
            }
            NoLink::Offline => self.lose(now),
            NoLink::Asleep | NoLink::Failed => self.retry_at = Some(now + RETRY_EVERY),
            NoLink::Refused => self.halt(Stop::Expired),
            NoLink::Gone => self.halt(Stop::Gone),
        }
        Vec::new()
    }

    fn answered(&mut self, status: u16, now: Moment) -> Vec<Effect> {
        match status {
            // No session, or a link that ran out on the way.
            401 | 403 => {
                self.page_did_not_come();
                return self.replace_session();
            }
            404 | 410 => self.halt(Stop::Gone),
            502 => {
                self.stop = Some(Stop::ServerStopped);
                self.away_since = None;
                self.page_did_not_come();
                self.retry_at = Some(now + RETRY_EVERY);
            }
            // 503: the relay can't reach the computer. Any other answer says as little about it.
            _ => self.lose(now),
        }
        Vec::new()
    }

    fn connection(&mut self, connected: bool, now: Moment) -> Vec<Effect> {
        self.connected = connected;
        if !connected {
            // The page may still work, and nothing is asked for until the computer is back.
            self.away_since.get_or_insert(now);
            self.retry_at = None;
            return Vec::new();
        }
        if self.away_since.is_none() || matches!(self.stop, Some(Stop::Expired | Stop::Gone)) {
            return Vec::new();
        }
        if self.page == Page::Shown {
            self.away_since = None;
            return self.renew_now().into_iter().collect();
        }
        if self.page == Page::None {
            self.away_since = None;
            self.opened_at = now;
        }
        self.load_again()
    }

    fn renewal(&mut self, outcome: Renewal, now: Moment) -> Vec<Effect> {
        self.renew_at = match outcome {
            Renewal::Renewed => Some(now + RENEW_EVERY),
            Renewal::Failed => Some(now + RENEW_RETRY),
            Renewal::Unsupported => None,
            Renewal::Ended => return self.replace_session(),
        };
        Vec::new()
    }

    fn try_again(&mut self, now: Moment) -> Vec<Effect> {
        match self.stop {
            Some(Stop::Gone) => return Vec::new(),
            Some(Stop::ServerStopped) if self.away_since.is_none() => return self.load_again(),
            _ => {}
        }
        self.stop = None;
        self.page = Page::None;
        self.away_since = None;
        self.asked_again = false;
        self.opened_at = now;
        vec![self.ask()]
    }

    fn tick(&mut self, now: Moment) -> Vec<Effect> {
        let mut effects = Vec::new();
        if self.retry_at.take_if(|at| *at <= now).is_some() {
            effects.extend(self.load_again());
        }
        if self.renew_at.is_some_and(|at| at <= now) {
            effects.extend(self.renew_now());
        }
        effects
    }

    /// Takes the way to a page that is still open: the session it has, or a new link.
    fn load_again(&mut self) -> Vec<Effect> {
        self.retry_at = None;
        if self.session.is_some() {
            vec![Effect::LoadPage]
        } else if self.awaiting.is_some() {
            Vec::new()
        } else {
            vec![self.ask()]
        }
    }

    /// Opens a new session at the same page. A second refusal in a row is final.
    fn replace_session(&mut self) -> Vec<Effect> {
        self.renew_at = None;
        if self.awaiting.is_some() {
            return Vec::new();
        }
        if self.asked_again {
            self.halt(Stop::Expired);
            return Vec::new();
        }
        self.asked_again = true;
        self.session = None;
        vec![self.ask()]
    }

    fn renew_now(&mut self) -> Option<Effect> {
        // `None` also stands for a computer that can't renew.
        self.renew_at.take()?;
        Some(Effect::Renew {
            session: self.session.clone()?,
        })
    }

    fn page_did_not_come(&mut self) {
        if self.page == Page::Shown {
            self.page = Page::Behind;
        }
    }

    fn lose(&mut self, now: Moment) {
        self.page_did_not_come();
        self.away_since.get_or_insert(now);
        self.retry_at = self.connected.then_some(now + RETRY_EVERY);
    }

    fn halt(&mut self, stop: Stop) {
        self.stop = Some(stop);
        self.away_since = None;
        self.retry_at = None;
        self.renew_at = None;
    }

    fn ask(&mut self) -> Effect {
        self.requests += 1;
        self.awaiting = Some(self.requests);
        self.retry_at = None;
        Effect::AskForLink {
            request: self.requests,
            wake: self.wake,
        }
    }
}

#[cfg(test)]
#[path = "machine_tests.rs"]
mod tests;
