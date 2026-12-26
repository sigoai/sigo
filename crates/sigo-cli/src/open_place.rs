//! Opens a place of the workbench for `sigo open`, `sigo space open` and the `--open` and `--web`
//! flags of the view commands (ADR-0098): in the Desktop app where it is installed, in the browser
//! where it is not or when `--web` asks for it. Links carry ids only.

use sigo_types::id::{CoreId, EnvironmentId, SpaceId, TerminalId};
use std::path::Path;

use serde::Serialize;
use sigo_service_client::ServiceOrigin;
use url::Url;

use crate::account::{has_account_credential, read_service_origin};
use crate::child_env::{Launch, launch_url};
use crate::codes::ErrorCode;
use crate::local_state::{read_active_account_link, read_environment_id_if_exists};
use crate::output::{CliError, OutputWriter};
use crate::workspace::resolve_service_web_origin;

const DESKTOP_INSTALLS_HERE: bool = cfg!(target_os = "macos");

/// JSON record of a command that opened or printed a link: `open` for Desktop, `web_open` for a browser.
#[derive(Serialize)]
struct OpenRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    url: &'a str,
}

/// What a link leads to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Place {
    /// The app itself, on a computer that Sigo has not set up.
    Home,
    Computer {
        environment_id: EnvironmentId,
    },
    Space {
        environment_id: EnvironmentId,
        core_id: CoreId,
        space_id: SpaceId,
    },
    Terminal {
        environment_id: EnvironmentId,
        core_id: CoreId,
        terminal_id: TerminalId,
    },
}

/// The `--web` and `--print` flags.
#[derive(Debug, Clone, Copy, Default)]
pub struct OpenFlags {
    pub web: bool,
    pub print: bool,
}

/// The link that was opened or printed, and the client it belongs to.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Opened {
    Desktop(String),
    Web(String),
}

impl Opened {
    pub(crate) fn report(&self, output: &mut OutputWriter<'_>) {
        let (record_type, url) = match self {
            Self::Desktop(url) => ("open", url),
            Self::Web(url) => ("web_open", url),
        };
        output.result(&OpenRecord { record_type, url }, url);
    }
}

impl Place {
    fn environment_id(&self) -> Option<&str> {
        match self {
            Self::Home => None,
            Self::Computer { environment_id }
            | Self::Space { environment_id, .. }
            | Self::Terminal { environment_id, .. } => Some(environment_id.as_str()),
        }
    }

    /// Appends the path and ids, which Desktop and Web links share.
    fn address(&self, base: &str) -> Result<Url, url::ParseError> {
        let mut url = Url::parse(base)?;
        if let (Some(environment_id), Ok(mut path)) =
            (self.environment_id(), url.path_segments_mut())
        {
            path.pop_if_empty().extend(["computers", environment_id]);
            if let Self::Terminal {
                core_id,
                terminal_id,
                ..
            } = self
            {
                path.extend(["terminals", core_id.as_str(), terminal_id.as_str()]);
            }
        }
        Ok(url)
    }

    fn desktop_url(&self) -> Result<String, url::ParseError> {
        let mut url = match self {
            Self::Home => Url::parse("sigo://open")?,
            _ => self.address("sigo://workbench")?,
        };
        if let Self::Space {
            core_id, space_id, ..
        } = self
        {
            url.query_pairs_mut()
                .append_pair("core", core_id.as_str())
                .append_pair("space", space_id.as_str());
        }
        Ok(url.into())
    }

    fn web_url(&self, web: &str, service: &ServiceOrigin) -> Result<String, url::ParseError> {
        let mut url = self.address(web)?;
        if let Self::Space {
            core_id, space_id, ..
        } = self
        {
            url.query_pairs_mut()
                .append_pair("core", &web_search_text(core_id.as_str()))
                .append_pair("space", &web_search_text(space_id.as_str()));
        }
        url.query_pairs_mut()
            .append_pair("service", service.as_str());
        Ok(url.into())
    }
}

/// The Web router reads search values as JSON where it can, so an id such as `1e5` needs quotes to stay text.
fn web_search_text(id: &str) -> String {
    if serde_json::from_str::<serde_json::Value>(id).is_ok() {
        serde_json::Value::from(id).to_string()
    } else {
        id.to_owned()
    }
}

/// The Service that a browser reaches the place through. This computer uses the Service it is linked
/// to, whatever `SIGO_SERVICE_ORIGIN` says; another one uses the account that listed it.
async fn service_of(
    place: &Place,
    state_dir: &Path,
    account_service: Option<&ServiceOrigin>,
    signed_in: impl AsyncFnOnce() -> bool,
) -> Result<ServiceOrigin, CliError> {
    let Some(environment_id) = place.environment_id() else {
        return read_service_origin();
    };
    let this_computer = read_environment_id_if_exists(state_dir)
        .await
        .is_some_and(|local| local.as_str() == environment_id);
    let service = if this_computer {
        read_active_account_link(state_dir)
            .await
            .and_then(|link| ServiceOrigin::parse(&link.service).ok())
    } else {
        account_service.cloned()
    };
    let Some(service) = service else {
        return Err(
            if this_computer && (account_service.is_some() || signed_in().await) {
                CliError::new(
                    ErrorCode::AccountMismatch,
                    "The browser reaches a Computer through your account, and this Computer is not linked to it.",
                    "sigo computer link",
                )
            } else {
                CliError::new(
                    ErrorCode::SignInRequired,
                    "The browser reaches a Computer through your account. Sign in first.",
                    "sigo login",
                )
            },
        );
    };
    Ok(service)
}

/// Opens or prints `place`. `account_service` is the Service of the signed-in account, if the command read one.
pub(crate) async fn open_place(
    place: &Place,
    state_dir: &Path,
    account_service: Option<&ServiceOrigin>,
    flags: OpenFlags,
) -> Result<Opened, CliError> {
    let web_url = async || {
        let service = service_of(place, state_dir, account_service, async || {
            has_account_credential(state_dir).await
        })
        .await?;
        resolve_service_web_origin(&service)
            .await
            .and_then(|web| place.web_url(&web, &service).ok())
            .ok_or_else(|| {
                CliError::new(
                    ErrorCode::Failed,
                    format!("Could not find the Web address of {}.", service.as_str()),
                    "Check the connection to that Service and its Web origin setting.",
                )
            })
    };
    let desktop_url = place
        .desktop_url()
        .map_err(|error| CliError::new(ErrorCode::Failed, error.to_string(), "sigo open --web"))?;
    open_with(
        &desktop_url,
        web_url,
        DESKTOP_INSTALLS_HERE,
        flags,
        async |args: &[&str]| launch_url(args).await,
    )
    .await
}

async fn open_with(
    desktop_url: &str,
    web_url: impl AsyncFnOnce() -> Result<String, CliError>,
    desktop_installs_here: bool,
    flags: OpenFlags,
    launch: impl AsyncFn(&[&str]) -> Launch,
) -> Result<Opened, CliError> {
    let mut desktop_missing = false;
    if desktop_installs_here && !flags.web {
        if flags.print {
            return Ok(Opened::Desktop(desktop_url.to_owned()));
        }
        // The second form finds an app that has not registered its links yet.
        for args in [&[desktop_url][..], &["-a", "Sigo", desktop_url]] {
            match launch(args).await {
                Launch::Opened => return Ok(Opened::Desktop(desktop_url.to_owned())),
                Launch::Refused => {}
                // Desktop may still be starting: opening Web too would leave the person with both.
                Launch::StillRunning => {
                    return Err(CliError::new(
                        ErrorCode::Failed,
                        "Sigo Desktop did not answer in time.",
                        "Check whether it opened. To use the browser, run the command again with --web.",
                    ));
                }
            }
        }
        desktop_missing = true;
    }
    let url = web_url().await.map_err(|err| {
        if desktop_missing {
            CliError::new(
                err.code,
                format!("Sigo Desktop is not installed. {}", err.message),
                err.next,
            )
        } else {
            err
        }
    })?;
    if !flags.print && launch(&[&url]).await == Launch::Refused {
        return Err(CliError::new(
            ErrorCode::Failed,
            "Could not start a browser.",
            format!("Open this address in your browser: {url}"),
        ));
    }
    Ok(Opened::Web(url))
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    const DESKTOP: &str = "sigo://workbench/computers/env-1";
    const WEB: &str = "https://sigo.example/computers/env-1";
    const OPEN: OpenFlags = OpenFlags {
        web: false,
        print: false,
    };

    fn space(core_id: &str, space_id: &str) -> Place {
        Place::Space {
            environment_id: "env-1".parse().unwrap(),
            core_id: core_id.parse().unwrap(),
            space_id: space_id.parse().unwrap(),
        }
    }

    fn terminal(environment_id: &str, terminal_id: &str) -> Place {
        Place::Terminal {
            environment_id: environment_id.parse().unwrap(),
            core_id: "core-1".parse().unwrap(),
            terminal_id: terminal_id.parse().unwrap(),
        }
    }

    #[tokio::test]
    async fn desktop_links() {
        let computer = Place::Computer {
            environment_id: "env/1".parse().unwrap(),
        };
        assert_eq!(Place::Home.desktop_url().unwrap(), "sigo://open");
        assert_eq!(
            computer.desktop_url().unwrap(),
            "sigo://workbench/computers/env%2F1"
        );
        assert_eq!(
            space("core-local", "space/a").desktop_url().unwrap(),
            "sigo://workbench/computers/env-1?core=core-local&space=space%2Fa"
        );
        assert_eq!(
            terminal("env-1", "t7").desktop_url().unwrap(),
            "sigo://workbench/computers/env-1/terminals/core-1/t7"
        );
    }

    #[tokio::test]
    async fn web_links_name_their_service() {
        let service = ServiceOrigin::parse("https://api.self.example").unwrap();
        let link = |place: Place| place.web_url("https://self.example", &service).unwrap();
        let named = "service=https%3A%2F%2Fapi.self.example";
        assert_eq!(link(Place::Home), format!("https://self.example/?{named}"));
        assert_eq!(
            link(space("core-local", "space a")),
            format!("https://self.example/computers/env-1?core=core-local&space=space+a&{named}")
        );
        assert_eq!(
            link(terminal("env-1", "t7")),
            format!("https://self.example/computers/env-1/terminals/core-1/t7?{named}")
        );
        // Read as JSON by the router, so these must stay text.
        assert_eq!(
            link(space("1e5", "null")),
            format!("https://self.example/computers/env-1?core=%221e5%22&space=%22null%22&{named}")
        );
    }

    /// Runs `open_with` where each launch gets the next outcome, and returns what was launched.
    async fn run(
        desktop_installs_here: bool,
        flags: OpenFlags,
        outcomes: &[Launch],
    ) -> (Result<Opened, CliError>, Vec<String>) {
        let launched = RefCell::new(Vec::new());
        let result = open_with(
            DESKTOP,
            async || Ok(WEB.to_owned()),
            desktop_installs_here,
            flags,
            async |args: &[&str]| {
                let mut launched = launched.borrow_mut();
                launched.push(args.join(" "));
                *outcomes.get(launched.len() - 1).expect("expected launch")
            },
        )
        .await;
        (result, launched.into_inner())
    }

    #[tokio::test]
    async fn prefers_desktop() {
        let (opened, launched) = run(true, OPEN, &[Launch::Opened]).await;
        assert_eq!(opened.unwrap(), Opened::Desktop(DESKTOP.to_owned()));
        assert_eq!(launched, [DESKTOP]);
    }

    #[tokio::test]
    async fn opens_the_browser_without_desktop() {
        let outcomes = [Launch::Refused, Launch::Refused, Launch::Opened];
        let (opened, launched) = run(true, OPEN, &outcomes).await;
        assert_eq!(opened.unwrap(), Opened::Web(WEB.to_owned()));
        assert_eq!(launched, [DESKTOP, &format!("-a Sigo {DESKTOP}"), WEB]);

        let (opened, launched) = run(false, OPEN, &[Launch::Opened]).await;
        assert_eq!(opened.unwrap(), Opened::Web(WEB.to_owned()));
        assert_eq!(launched, [WEB]);
    }

    #[tokio::test]
    async fn never_opens_two_clients() {
        let (opened, launched) = run(true, OPEN, &[Launch::StillRunning]).await;
        assert!(opened.unwrap_err().next.contains("--web"));
        assert_eq!(launched, [DESKTOP]);
    }

    #[tokio::test]
    async fn a_browser_that_runs_in_front_of_its_launcher_has_started() {
        let (opened, _) = run(false, OPEN, &[Launch::StillRunning]).await;
        assert_eq!(opened.unwrap(), Opened::Web(WEB.to_owned()));
    }

    #[tokio::test]
    async fn web_flag_skips_desktop() {
        let flags = OpenFlags { web: true, ..OPEN };
        let (opened, launched) = run(true, flags, &[Launch::Opened]).await;
        assert_eq!(opened.unwrap(), Opened::Web(WEB.to_owned()));
        assert_eq!(launched, [WEB]);
    }

    #[tokio::test]
    async fn print_launches_nothing() {
        const NOTHING: [&str; 0] = [];
        let print = OpenFlags {
            print: true,
            ..OPEN
        };
        let (opened, launched) = run(true, print, &[]).await;
        assert_eq!(opened.unwrap(), Opened::Desktop(DESKTOP.to_owned()));
        assert_eq!(launched, NOTHING);
        let (opened, launched) = run(false, print, &[]).await;
        assert_eq!(opened.unwrap(), Opened::Web(WEB.to_owned()));
        assert_eq!(launched, NOTHING);
        let (opened, launched) = run(true, OpenFlags { web: true, ..print }, &[]).await;
        assert_eq!(opened.unwrap(), Opened::Web(WEB.to_owned()));
        assert_eq!(launched, NOTHING);
    }

    #[tokio::test]
    async fn gives_the_address_when_no_browser_starts() {
        let (opened, _) = run(false, OPEN, &[Launch::Refused]).await;
        assert!(opened.unwrap_err().next.ends_with(WEB));
    }

    #[tokio::test]
    async fn says_that_desktop_is_missing_when_web_has_no_account() {
        let failed = open_with(
            DESKTOP,
            async || {
                Err(CliError::new(
                    ErrorCode::SignInRequired,
                    "No account.",
                    "sigo login",
                ))
            },
            true,
            OPEN,
            async |_: &[&str]| Launch::Refused,
        )
        .await
        .unwrap_err();
        assert_eq!(failed.code, ErrorCode::SignInRequired);
        assert_eq!(failed.message, "Sigo Desktop is not installed. No account.");
        assert_eq!(failed.next, "sigo login");
    }

    #[tokio::test]
    async fn this_computer_uses_the_service_it_is_linked_to() {
        let state = std::env::temp_dir().join(format!("sigo-open-{}", uuid::Uuid::new_v4()));
        let environment_id = crate::local_state::load_or_create_environment_id(&state)
            .await
            .unwrap();
        let here = terminal(environment_id.as_str(), "t7");
        let account = ServiceOrigin::parse("https://api.other.example").unwrap();
        for (account, signed_in, next) in [
            (Some(&account), true, "sigo computer link"),
            (None, true, "sigo computer link"),
            (None, false, "sigo login"),
        ] {
            let unlinked = service_of(&here, &state, account, async || signed_in)
                .await
                .unwrap_err();
            assert_eq!(unlinked.next, next);
        }

        crate::local_state::save_local_account_link(
            &state,
            "https://api.self.example",
            &sigo_types::id::AccountId::from_static("account-1"),
            None,
        )
        .await
        .unwrap();
        let service = async |place: &Place, account| {
            service_of(place, &state, account, async || false)
                .await
                .map(|service| service.as_str().to_owned())
        };
        assert_eq!(
            service(&here, None).await.unwrap(),
            "https://api.self.example"
        );
        let elsewhere = terminal("another", "t7");
        assert_eq!(
            service(&elsewhere, Some(&account)).await.unwrap(),
            "https://api.other.example"
        );
        assert!(service(&elsewhere, None).await.is_err());
        std::fs::remove_dir_all(&state).unwrap();
    }
}
