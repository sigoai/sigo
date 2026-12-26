//! Which addresses a Live Preview window may load (decision 0172, SIGO-1215).
//!
//! A preview is untrusted content behind a one-time link. The link comes from a computer, so it is
//! checked before it is loaded, and the page is then kept inside the preview paths of one origin.
//! Pure policy; the view is in `appkit::live_preview`.

pub(crate) mod controller;
use sigo_live_preview_client as machine;
pub(crate) mod port;

use sigo_service_client::ServiceOrigin;
use sigo_types::id::{EnvironmentId, PreviewSessionId};
use sigo_types::secret::SecretString;
use url::Url;

const REDEEM_PATH: &str = "/preview/redeem";
const APP_PATH: &str = "/preview/app/";

/// Set by Host daemon on every page it passes on, and removed from what the page's server sends.
/// An answer without it comes from Sigo itself.
pub(crate) const PASSED_ON_HEADER: &str = "X-Sigo-Live-Preview";
const PASSED_ON_VALUE: &str = "authenticated";

/// Where the previews of a computer are served.
#[derive(Debug, Clone)]
pub(crate) enum PreviewHost {
    /// This computer: Host daemon's own loopback listener.
    ThisComputer,
    /// Another computer: the Relay that Service discovery names.
    Relay {
        relay_origin: ServiceOrigin,
        environment_id: EnvironmentId,
    },
}

/// A checked one-time link and the pages it opens.
#[derive(Debug, Clone)]
pub(crate) struct PreviewEntry {
    url: SecretString,
    scope: PreviewScope,
}

/// The preview pages of one computer: one origin and the path below which they are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PreviewScope {
    origin: String,
    app_path: String,
}

impl PreviewEntry {
    /// Accepts `raw` only as the redeem link of `host`, with one grant and nothing else.
    pub(crate) fn check(raw: &str, host: &PreviewHost) -> Option<Self> {
        let url = Url::parse(raw).ok()?;
        let (origin_ok, base) = match host {
            PreviewHost::ThisComputer => (
                url.scheme() == "http"
                    && url.host_str() == Some("127.0.0.1")
                    && url.port().is_some_and(|port| port != 0),
                String::new(),
            ),
            PreviewHost::Relay {
                relay_origin,
                environment_id,
            } => (
                origin_of(&url) == relay_origin.as_str(),
                format!("/v1/environments/{environment_id}"),
            ),
        };
        if !origin_ok
            || has_credentials(&url)
            || url.fragment().is_some()
            || url.path() != format!("{base}{REDEEM_PATH}")
        {
            return None;
        }
        let mut query = url.query_pairs();
        let (name, grant) = query.next()?;
        if name != "grant" || grant.is_empty() || query.next().is_some() {
            return None;
        }
        Some(Self {
            scope: PreviewScope {
                origin: origin_of(&url),
                app_path: format!("{base}{APP_PATH}"),
            },
            url: SecretString::new(url.into()),
        })
    }

    pub(crate) fn url(&self) -> &SecretString {
        &self.url
    }
}

impl PreviewScope {
    /// Splits the address of a preview page into its session and the page below it.
    fn split(&self, url: &Url) -> Option<(PreviewSessionId, PreviewPage)> {
        if !self.contains(url) {
            return None;
        }
        let (session, _) = url.path()[self.app_path.len()..].split_once('/')?;
        let start = url.origin().ascii_serialization().len() + self.app_path.len() + session.len();
        Some((
            session.parse().ok()?,
            PreviewPage(url.as_str()[start..].to_owned()),
        ))
    }

    fn contains(&self, url: &Url) -> bool {
        !has_credentials(url)
            && origin_of(url) == self.origin
            && url.path().starts_with(&self.app_path)
    }
}

/// Where a person is inside a preview, whichever session shows it: `/pay?tab=1#top`.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct PreviewPage(String);

impl std::fmt::Debug for PreviewPage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // The address of somebody's page is not for a log.
        f.write_str("PreviewPage")
    }
}

fn origin_of(url: &Url) -> String {
    url.origin().ascii_serialization()
}

fn has_credentials(url: &Url) -> bool {
    !url.username().is_empty() || url.password().is_some()
}

/// The frame that a navigation loads into.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NavigationTarget {
    MainFrame,
    SubFrame,
    NewWindow,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PreviewNavigation {
    Allow,
    /// The new session starts at another page than the one the person was on. Load that one.
    LoadInstead(String),
    /// A preview page asked for a new window; it opens in this one.
    LoadHere,
    /// A person clicked a link to another site.
    OpenInBrowser,
    Block,
}

/// Decides every navigation of one preview view, which has one session.
#[derive(Debug)]
pub(crate) struct NavigationGuard {
    scope: PreviewScope,
    /// The link that Sigo itself loads. It passes once.
    entry: Option<SecretString>,
    /// The page to go on with, taken by the first page of the session.
    resume: Option<PreviewPage>,
    session: Option<PreviewSessionId>,
    /// The page that was asked for last and is not shown yet.
    wanted: Option<String>,
}

impl NavigationGuard {
    pub(crate) fn new(entry: &PreviewEntry, resume: Option<PreviewPage>) -> Self {
        Self {
            scope: entry.scope.clone(),
            entry: Some(entry.url.clone()),
            resume,
            session: None,
            wanted: None,
        }
    }

    /// The session that the one-time link opened, once a page of it was asked for.
    pub(crate) fn session(&self) -> Option<&PreviewSessionId> {
        self.session.as_ref()
    }

    /// The page that was asked for last is on screen.
    pub(crate) fn shown(&mut self) {
        self.wanted = None;
    }

    /// The address to load again: the page that did not come, or else `current`.
    pub(crate) fn address(&self, current: Option<String>) -> Option<String> {
        self.wanted.clone().or(current)
    }

    /// The page to go on with in the next session.
    pub(crate) fn page(&self, current: Option<String>) -> Option<PreviewPage> {
        let Some(address) = self.address(current) else {
            return self.resume.clone();
        };
        let (_, page) = self.scope.split(&Url::parse(&address).ok()?)?;
        Some(page)
    }

    pub(crate) fn decide(
        &mut self,
        raw: &str,
        target: NavigationTarget,
        person_clicked: bool,
    ) -> PreviewNavigation {
        let Ok(url) = Url::parse(raw) else {
            return PreviewNavigation::Block;
        };
        if target == NavigationTarget::SubFrame {
            return if matches!(url.scheme(), "http" | "https" | "about" | "blob" | "data") {
                PreviewNavigation::Allow
            } else {
                PreviewNavigation::Block
            };
        }
        if target == NavigationTarget::MainFrame
            && self
                .entry
                .take_if(|entry| entry.expose_secret() == url.as_str())
                .is_some()
        {
            return PreviewNavigation::Allow;
        }
        if self.scope.contains(&url) {
            if target == NavigationTarget::NewWindow {
                return PreviewNavigation::LoadHere;
            }
            if self.session.is_none()
                && let Some((session, first)) = self.scope.split(&url)
            {
                let resume = self.resume.take().filter(|page| *page != first);
                let instead = resume.map(|page| {
                    format!(
                        "{}{}{session}{}",
                        self.scope.origin, self.scope.app_path, page.0
                    )
                });
                self.session = Some(session);
                if let Some(instead) = instead {
                    self.wanted = Some(instead.clone());
                    return PreviewNavigation::LoadInstead(instead);
                }
            }
            self.wanted = Some(url.into());
            return PreviewNavigation::Allow;
        }
        if person_clicked
            && matches!(url.scheme(), "http" | "https")
            && !has_credentials(&url)
            && origin_of(&url) != self.scope.origin
        {
            return PreviewNavigation::OpenInBrowser;
        }
        PreviewNavigation::Block
    }
}

/// Whether a main-frame answer is a page of the preview's own server, whatever its status. Any
/// other answer is Sigo's JSON and is never shown.
pub(crate) fn is_preview_page(passed_on_header: Option<&str>) -> bool {
    passed_on_header == Some(PASSED_ON_VALUE)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ENVIRONMENT: &str = "11111111-1111-4111-8111-111111111111";
    const LOCAL: &str = "http://127.0.0.1:4321/preview/redeem?grant=tok_secret_once";

    fn relay() -> PreviewHost {
        PreviewHost::Relay {
            relay_origin: ServiceOrigin::parse("https://relay.example.test").unwrap(),
            environment_id: ENVIRONMENT.parse().unwrap(),
        }
    }

    fn accepts(host: &PreviewHost, url: &str) -> bool {
        PreviewEntry::check(url, host).is_some()
    }

    #[test]
    fn accepts_the_redeem_link_of_each_host() {
        assert!(accepts(&PreviewHost::ThisComputer, LOCAL));
        assert!(accepts(
            &relay(),
            "https://relay.example.test/v1/environments/11111111-1111-4111-8111-111111111111/preview/redeem?grant=tok"
        ));
    }

    #[test]
    fn rejects_every_other_local_link() {
        for url in [
            "https://127.0.0.1:4321/preview/redeem?grant=tok",
            "http://127.0.0.1/preview/redeem?grant=tok",
            "http://127.0.0.1:0/preview/redeem?grant=tok",
            "http://localhost:4321/preview/redeem?grant=tok",
            "http://[::1]:4321/preview/redeem?grant=tok",
            "http://192.168.1.4:4321/preview/redeem?grant=tok",
            "http://127.0.0.1.evil.test:4321/preview/redeem?grant=tok",
            "http://127.0.0.1:4321@evil.test/preview/redeem?grant=tok",
            "http://user:pass@127.0.0.1:4321/preview/redeem?grant=tok",
            "http://127.0.0.1:4321/preview/app/abc/?grant=tok",
            "http://127.0.0.1:4321/preview/redeem/?grant=tok",
            "http://127.0.0.1:4321/preview/redeem/../../api?grant=tok",
            "http://127.0.0.1:4321/preview/redeem",
            "http://127.0.0.1:4321/preview/redeem?grant=",
            "http://127.0.0.1:4321/preview/redeem?grant=tok&next=x",
            "http://127.0.0.1:4321/preview/redeem?next=x",
            "http://127.0.0.1:4321/preview/redeem?grant=tok#x",
            "file:///preview/redeem?grant=tok",
            "javascript:alert(1)",
            "/preview/redeem?grant=tok",
            "",
        ] {
            assert!(!accepts(&PreviewHost::ThisComputer, url), "{url}");
        }
    }

    #[test]
    fn rejects_every_other_relay_link() {
        for url in [
            // Another computer than the one that was asked.
            "https://relay.example.test/v1/environments/22222222-2222-4222-8222-222222222222/preview/redeem?grant=tok",
            // Not the Relay from Service discovery.
            "https://relay.evil.test/v1/environments/11111111-1111-4111-8111-111111111111/preview/redeem?grant=tok",
            "https://api.example.test/v1/environments/11111111-1111-4111-8111-111111111111/preview/redeem?grant=tok",
            "https://relay.example.test:8443/v1/environments/11111111-1111-4111-8111-111111111111/preview/redeem?grant=tok",
            "http://relay.example.test/v1/environments/11111111-1111-4111-8111-111111111111/preview/redeem?grant=tok",
            "https://relay.example.test/preview/redeem?grant=tok",
            "https://relay.example.test/v1/environments/11111111-1111-4111-8111-111111111111/tunnel/x?grant=tok",
            // A remote computer cannot point this one at its own loopback listener.
            LOCAL,
        ] {
            assert!(!accepts(&relay(), url), "{url}");
        }
        assert!(!accepts(
            &PreviewHost::ThisComputer,
            "https://relay.example.test/v1/environments/11111111-1111-4111-8111-111111111111/preview/redeem?grant=tok"
        ));
    }

    #[test]
    fn an_environment_id_cannot_change_the_path() {
        let host = PreviewHost::Relay {
            relay_origin: ServiceOrigin::parse("https://relay.example.test").unwrap(),
            environment_id: "../..".parse().unwrap(),
        };
        assert!(!accepts(
            &host,
            "https://relay.example.test/v1/environments/../../preview/redeem?grant=tok"
        ));
    }

    #[test]
    fn the_grant_is_not_in_debug_output() {
        let entry = PreviewEntry::check(LOCAL, &PreviewHost::ThisComputer).unwrap();
        let guard = NavigationGuard::new(&entry, None);
        assert!(!format!("{entry:?}{guard:?}").contains("tok_secret_once"));
    }

    fn guard() -> NavigationGuard {
        NavigationGuard::new(
            &PreviewEntry::check(LOCAL, &PreviewHost::ThisComputer).unwrap(),
            None,
        )
    }

    #[test]
    fn the_page_stays_inside_the_preview_paths() {
        use NavigationTarget::{MainFrame, NewWindow};
        let mut guard = guard();
        let page = "http://127.0.0.1:4321/preview/app/abc/pay?tab=1#top";
        assert_eq!(
            guard.decide(page, MainFrame, false),
            PreviewNavigation::Allow
        );
        assert_eq!(
            guard.decide(page, NewWindow, false),
            PreviewNavigation::LoadHere
        );
        for url in [
            "http://127.0.0.1:4321/",
            "http://127.0.0.1:4321/preview/application",
            "http://127.0.0.1:4321/preview/app/../../api/local/session",
            "http://127.0.0.1:4321/preview/app/%2e%2e/%2e%2e/api",
            "http://user@127.0.0.1:4321/preview/app/abc/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,x",
            "blob:http://127.0.0.1:4321/x",
            "about:blank",
            "sigo-app://web/",
            "sigo://bots",
            "mailto:a@example.test",
            "not a url",
        ] {
            for target in [MainFrame, NewWindow] {
                // A click does not help: these are not another web site.
                assert_eq!(
                    guard.decide(url, target, true),
                    PreviewNavigation::Block,
                    "{url}"
                );
            }
        }
    }

    #[test]
    fn a_relay_preview_stays_with_its_own_computer() {
        let entry = PreviewEntry::check(
            "https://relay.example.test/v1/environments/11111111-1111-4111-8111-111111111111/preview/redeem?grant=tok",
            &relay(),
        )
        .unwrap();
        let mut guard = NavigationGuard::new(&entry, None);
        let mut decide = |url| guard.decide(url, NavigationTarget::MainFrame, true);
        assert_eq!(
            decide(
                "https://relay.example.test/v1/environments/11111111-1111-4111-8111-111111111111/preview/app/abc/"
            ),
            PreviewNavigation::Allow
        );
        assert_eq!(
            decide(
                "https://relay.example.test/v1/environments/22222222-2222-4222-8222-222222222222/preview/app/abc/"
            ),
            PreviewNavigation::Block
        );
    }

    #[test]
    fn only_a_click_opens_another_site_in_the_browser() {
        use NavigationTarget::{MainFrame, NewWindow, SubFrame};
        let mut guard = guard();
        for target in [MainFrame, NewWindow] {
            for url in ["https://example.test/docs", "http://127.0.0.1:3000/"] {
                assert_eq!(
                    guard.decide(url, target, true),
                    PreviewNavigation::OpenInBrowser
                );
                assert_eq!(guard.decide(url, target, false), PreviewNavigation::Block);
            }
        }
        assert_eq!(
            guard.decide("https://pay.example.test/frame", SubFrame, true),
            PreviewNavigation::Allow
        );
        assert_eq!(
            guard.decide("file:///etc/passwd", SubFrame, true),
            PreviewNavigation::Block
        );
    }

    #[test]
    fn the_one_time_link_loads_once_and_only_in_the_main_frame() {
        let mut guard = guard();
        assert_eq!(
            guard.decide(LOCAL, NavigationTarget::NewWindow, true),
            PreviewNavigation::Block
        );
        assert_eq!(
            guard.decide(LOCAL, NavigationTarget::MainFrame, false),
            PreviewNavigation::Allow
        );
        assert_eq!(
            guard.decide(LOCAL, NavigationTarget::MainFrame, true),
            PreviewNavigation::Block
        );
    }

    #[test]
    fn a_new_session_goes_on_with_the_page_of_the_last_one() {
        use NavigationTarget::MainFrame;
        let page = |session: &str, rest: &str| {
            Some(format!("http://127.0.0.1:4321/preview/app/{session}{rest}"))
        };
        let mut old = guard();
        assert_eq!(old.session(), None);
        old.decide(&page("old", "/").unwrap(), MainFrame, false);
        assert_eq!(old.session().map(PreviewSessionId::as_str), Some("old"));
        old.shown();
        let resume = old.page(page("old", "/pay?tab=1#top"));
        assert!(resume.is_some());

        let entry = PreviewEntry::check(LOCAL, &PreviewHost::ThisComputer).unwrap();
        let mut new = NavigationGuard::new(&entry, resume.clone());
        // Nothing is shown yet, so another failure keeps the same page.
        assert_eq!(new.page(None), resume);
        assert_eq!(
            new.decide(&page("new", "/").unwrap(), MainFrame, false),
            PreviewNavigation::LoadInstead(page("new", "/pay?tab=1#top").unwrap())
        );
        assert_eq!(new.session().map(PreviewSessionId::as_str), Some("new"));
        assert_eq!(
            new.decide(&page("new", "/pay?tab=1#top").unwrap(), MainFrame, false),
            PreviewNavigation::Allow
        );
        // Only the first page is replaced.
        assert_eq!(
            new.decide(&page("new", "/").unwrap(), MainFrame, false),
            PreviewNavigation::Allow
        );
    }

    #[test]
    fn a_page_that_did_not_come_is_the_one_to_load_again() {
        let next = "http://127.0.0.1:4321/preview/app/abc/next";
        let current = Some("http://127.0.0.1:4321/preview/app/abc/pay".to_owned());
        let mut guard = guard();
        guard.decide(next, NavigationTarget::MainFrame, true);
        assert_eq!(guard.address(current.clone()).as_deref(), Some(next));
        guard.shown();
        assert_eq!(guard.address(current.clone()), current);
        // An address outside the preview is never carried into a session.
        assert_eq!(
            guard.page(Some("https://other.example.test/x".into())),
            None
        );
    }

    #[test]
    fn only_pages_that_host_daemon_passed_on_are_shown() {
        assert!(is_preview_page(Some("authenticated")));
        assert!(!is_preview_page(Some("")));
        assert!(!is_preview_page(None));
    }
}
