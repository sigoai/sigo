//! Incoming `sigo://` workbench deep-link parsing and dispatch (ADR-0087 §6, `SIGO-1063`).
//!
//! Handles URIs launched by `sigo open`, `sigo space open`, `sigo terminal view --open`,
//! `sigo agent view --open`, and `sigo computer view --open`:
//! - `sigo://open`
//! - `sigo://workbench/computers/<environment_id>`
//! - `sigo://workbench/computers/<environment_id>/spaces/<core_id>/<space_id>?tab=<tab_id>`
//! - `sigo://workbench/computers/<environment_id>/terminals/<core_id>/<terminal_id>`
//!

use serde::Serialize;
use url::Url;

use crate::computers::OpenComputerTerminalRequest;
use crate::layout::{LayoutShellIntent, LayoutTarget};
use sigo_types::id::{CoreId, EnvironmentId, SpaceId, TabId, TerminalId};
use sigo_types::page_address::{Page, parse_page_address};
use sigo_types::secret::SecretString;

/// Parsed, validated workbench navigation target from an incoming `sigo://` deep link.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WorkbenchDeepLink {
    /// Focus/reveal the Desktop workbench without changing the active Space.
    Open,
    /// Focus a Computer in the workbench.
    Computer {
        #[serde(rename = "environmentId")]
        environment_id: EnvironmentId,
    },
    /// Focus a Space on a Computer.
    Space {
        #[serde(rename = "environmentId")]
        environment_id: EnvironmentId,
        #[serde(rename = "coreId")]
        core_id: CoreId,
        #[serde(rename = "spaceId")]
        space_id: SpaceId,
        #[serde(rename = "tabId", skip_serializing_if = "Option::is_none")]
        tab_id: Option<TabId>,
    },
    /// Focus a specific Terminal pane on a Computer.
    Terminal {
        #[serde(rename = "environmentId")]
        environment_id: EnvironmentId,
        #[serde(rename = "coreId")]
        core_id: CoreId,
        #[serde(rename = "terminalId")]
        terminal_id: TerminalId,
    },
}

/// Structured outcome of dispatching a workbench deep link.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchDeepLinkOutcome {
    pub handled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<WorkbenchDeepLink>,
}

/// Decode the original path, before URL normalization can remove dot segments or control characters.
pub fn parse_workbench_deep_link(raw: &str) -> Option<WorkbenchDeepLink> {
    let (scheme, rest) = raw.trim().split_once("://")?;
    if !["sigo", "sh.sigo.desktop"]
        .iter()
        .any(|ours| scheme.eq_ignore_ascii_case(ours))
    {
        return None;
    }
    if matches!(rest, "open" | "open/" | "workbench" | "workbench/") {
        return Some(WorkbenchDeepLink::Open);
    }
    let address = parse_page_address(rest.strip_prefix("workbench")?).ok()?;
    match address.page {
        Page::Computer { environment_id } => Some(WorkbenchDeepLink::Computer {
            environment_id: environment_id.as_str().parse().ok()?,
        }),
        Page::Space {
            environment_id,
            core_id,
            space_id,
            tab,
        } => Some(WorkbenchDeepLink::Space {
            environment_id: environment_id.as_str().parse().ok()?,
            core_id: core_id.as_str().parse().ok()?,
            space_id: space_id.as_str().parse().ok()?,
            tab_id: tab.map(|id| id.parse()).transpose().ok()?,
        }),
        Page::Terminal {
            environment_id,
            core_id,
            terminal_id,
        } => Some(WorkbenchDeepLink::Terminal {
            environment_id: environment_id.as_str().parse().ok()?,
            core_id: core_id.as_str().parse().ok()?,
            terminal_id: terminal_id.as_str().parse().ok()?,
        }),
        _ => None,
    }
}

/// Longest answer of a sign-in that is passed on. A code and a state are a few hundred bytes.
const MAX_SIGN_IN_ANSWER_BYTES: usize = 8 * 1024;

/// What the account service sends after the sign-in to a connector, from
/// `sh.sigo.desktop://oauth/callback#...`. The page that started the sign-in checks the state.
pub fn connector_sign_in_answer(raw: &str) -> Option<SecretString> {
    let parsed = Url::parse(raw.trim()).ok()?;
    let expected = parsed.scheme() == "sh.sigo.desktop"
        && parsed.host_str() == Some("oauth")
        && parsed.path() == "/callback";
    parsed
        .fragment()
        .filter(|answer| expected && (1..=MAX_SIGN_IN_ANSWER_BYTES).contains(&answer.len()))
        .map(|answer| SecretString::new(answer.to_owned()))
}

/// A deep link may reveal the window, select a local target, or open a remote viewer.
pub enum Navigation {
    Reveal,
    Local(LayoutShellIntent),
    Remote(OpenComputerTerminalRequest),
}

impl WorkbenchDeepLink {
    pub fn navigation(&self, local: Option<&EnvironmentId>) -> Navigation {
        let remote = |id: &EnvironmentId| local.is_some_and(|local| local != id);
        match self {
            // The sidebar lists every Computer (Decision 0168).
            Self::Open | Self::Computer { .. } => Navigation::Reveal,
            Self::Space {
                environment_id,
                core_id,
                space_id,
                tab_id,
            } if remote(environment_id) => Navigation::Remote(remote_view(
                environment_id,
                Some(core_id.clone()),
                Some(space_id.clone()),
                tab_id.clone(),
                None,
            )),
            Self::Terminal {
                environment_id,
                core_id,
                terminal_id,
            } if remote(environment_id) => Navigation::Remote(remote_view(
                environment_id,
                Some(core_id.clone()),
                None,
                None,
                Some(terminal_id.clone()),
            )),
            Self::Space {
                environment_id,
                core_id,
                space_id,
                tab_id,
            } => Navigation::Local(LayoutShellIntent::SelectSpace {
                target: Some(LayoutTarget {
                    environment_id: environment_id.clone(),
                    core_id: core_id.clone(),
                }),
                space_id: space_id.clone(),
                tab_id: tab_id.clone(),
            }),
            Self::Terminal {
                environment_id,
                core_id,
                terminal_id,
            } => Navigation::Local(LayoutShellIntent::FocusTerminal {
                target: Some(LayoutTarget {
                    environment_id: environment_id.clone(),
                    core_id: core_id.clone(),
                }),
                terminal_id: terminal_id.clone(),
            }),
        }
    }
}

fn remote_view(
    environment_id: &EnvironmentId,
    core_id: Option<CoreId>,
    space_id: Option<SpaceId>,
    tab_id: Option<TabId>,
    terminal_id: Option<TerminalId>,
) -> OpenComputerTerminalRequest {
    OpenComputerTerminalRequest {
        environment_id: environment_id.clone(),
        core_id,
        space_id,
        tab_id,
        terminal_id,
        pane_id: None,
        cols: None,
        rows: None,
        take_control: false,
        wait_for_first_frame_ms: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_open_computer_space_and_terminal_deep_links() {
        assert_eq!(
            parse_workbench_deep_link("sigo://open"),
            Some(WorkbenchDeepLink::Open)
        );
        assert_eq!(
            parse_workbench_deep_link("sigo://workbench"),
            Some(WorkbenchDeepLink::Open)
        );
        assert_eq!(
            parse_workbench_deep_link("SIGO://open"),
            Some(WorkbenchDeepLink::Open)
        );
        assert_eq!(
            parse_workbench_deep_link("sigo://workbench/computers/env-1"),
            Some(WorkbenchDeepLink::Computer {
                environment_id: EnvironmentId::from_static("env-1"),
            })
        );
        assert_eq!(
            parse_workbench_deep_link(
                "sigo://workbench/computers/env-1/spaces/core-local/space%2Fa"
            ),
            Some(WorkbenchDeepLink::Space {
                environment_id: EnvironmentId::from_static("env-1"),
                core_id: CoreId::from_static("core-local"),
                space_id: SpaceId::from_static("space/a"),
                tab_id: None,
            })
        );
        assert_eq!(
            parse_workbench_deep_link("sigo://workbench/computers/env%2F1/terminals/core-1/t7"),
            Some(WorkbenchDeepLink::Terminal {
                environment_id: EnvironmentId::from_static("env/1"),
                core_id: CoreId::from_static("core-1"),
                terminal_id: TerminalId::from_static("t7"),
            })
        );
    }

    #[test]
    fn links_name_one_space_and_keep_opaque_tab_ids() {
        let target = parse_workbench_deep_link(
            "sh.sigo.desktop://workbench/computers/env-1/spaces/c%252F/space%2Fa?tab=1e5",
        )
        .unwrap();
        let Navigation::Local(LayoutShellIntent::SelectSpace { tab_id, .. }) =
            target.navigation(None)
        else {
            panic!("expected a local Space");
        };
        assert_eq!(tab_id, Some(TabId::from_static("1e5")));
        let json = serde_json::to_value(target).unwrap();
        assert_eq!(json["coreId"], "c%2F");
        assert_eq!(json["spaceId"], "space/a");
        assert_eq!(json["tabId"], "1e5");
        for other in [
            "sigo://workbench/computers/env-1?core=c&space=s",
            "sigo://workbench/computers/env-1/spaces/c/s?tab=t&tab=u",
            "sigo://workbench/computers/env-1/spaces/c/../s",
            "sigo://workbench/computers/env-1/spaces/c/%FF",
            "sigo://workbench/computers/env-1/terminals/c/t?tab=other",
            "sigo://user@workbench/computers/env-1",
        ] {
            assert_eq!(parse_workbench_deep_link(other), None, "{other}");
        }
    }

    #[test]
    fn ignores_auth_invite_and_non_sigo_uris() {
        assert_eq!(
            parse_workbench_deep_link("sh.sigo.desktop:/auth/callback?code=abc&state=xyz"),
            None
        );
        assert_eq!(
            parse_workbench_deep_link("sigo://auth/callback?code=1"),
            None
        );
        assert_eq!(parse_workbench_deep_link("sigo://join/invite-token"), None);
        assert_eq!(
            parse_workbench_deep_link("https://sigo.sh/computers/env-1"),
            None
        );
        assert_eq!(parse_workbench_deep_link("javascript:alert(1)"), None);
        assert_eq!(
            parse_workbench_deep_link("sigo://workbench/computers/%0A"),
            None
        );
        assert_eq!(
            parse_workbench_deep_link("sigo://workbench/computers/env-1/terminals/c1/"),
            None
        );
    }

    #[test]
    fn only_the_callback_of_a_connector_sign_in_carries_an_answer() {
        let answer = |raw: &str| {
            connector_sign_in_answer(raw).map(|answer| answer.expose_secret().to_owned())
        };
        assert_eq!(
            answer("sh.sigo.desktop://oauth/callback#code=c-1&state=s-1.aBc").as_deref(),
            Some("code=c-1&state=s-1.aBc")
        );
        for other in [
            "sh.sigo.desktop://oauth/callback",
            "sh.sigo.desktop://oauth/other#code=c",
            "sh.sigo.desktop:/auth/callback#token=retired-fixture",
            "sigo://oauth/callback#code=c",
            "https://oauth/callback#code=c",
        ] {
            assert_eq!(answer(other), None, "{other}");
        }
    }

    #[test]
    fn a_remote_space_opens_the_named_tab_without_taking_control() {
        let target =
            parse_workbench_deep_link("sigo://workbench/computers/env-2/spaces/c1/s1?tab=t2")
                .unwrap();
        let local = EnvironmentId::from_static("env-1");
        let Navigation::Remote(request) = target.navigation(Some(&local)) else {
            panic!("expected a remote Computer");
        };
        assert_eq!(request.tab_id, Some(TabId::from_static("t2")));
        assert!(!request.take_control);
    }

    #[test]
    fn remote_terminal_navigation_never_takes_control() {
        let target =
            parse_workbench_deep_link("sigo://workbench/computers/env-2/terminals/core-1/t7")
                .unwrap();
        let local = EnvironmentId::from_static("env-1");
        let Navigation::Remote(request) = target.navigation(Some(&local)) else {
            panic!("expected a remote Computer");
        };
        assert_eq!(request.environment_id.as_str(), "env-2");
        assert_eq!(request.terminal_id.unwrap().as_str(), "t7");
        assert!(!request.take_control);
        assert!(matches!(
            target.navigation(None),
            Navigation::Local(LayoutShellIntent::FocusTerminal { .. })
        ));
    }
}
