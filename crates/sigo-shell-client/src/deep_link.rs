//! Incoming `sigo://` workbench deep-link parsing and dispatch (ADR-0087 §6, `SIGO-1063`).
//!
//! Handles URIs launched by `sigo open`, `sigo space open`, `sigo terminal view --open`,
//! `sigo agent view --open`, and `sigo computer view --open`:
//! - `sigo://open`
//! - `sigo://workbench/computers/<environment_id>`
//! - `sigo://workbench/computers/<environment_id>?core=<core_id>&space=<space_id>`
//! - `sigo://workbench/computers/<environment_id>/terminals/<core_id>/<terminal_id>`
//!

use serde::Serialize;
use url::Url;

use crate::computers::OpenComputerTerminalRequest;
use crate::layout::{LayoutShellIntent, LayoutTarget};
use sigo_types::id::{CoreId, EnvironmentId, SpaceId, TerminalId};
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
        core_id: Option<CoreId>,
        #[serde(rename = "spaceId")]
        space_id: SpaceId,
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

fn decode_segment(raw: &str) -> Option<String> {
    if raw.is_empty() {
        return None;
    }
    let decoded = decode_percent(raw)?;
    if decoded.trim().is_empty() || decoded.chars().any(char::is_control) {
        return None;
    }
    Some(decoded)
}

fn decode_percent(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut rest = bytes;
    while let Some((&byte, tail)) = rest.split_first() {
        if byte == b'%' {
            let &[hi, lo, ref after @ ..] = tail else {
                return None;
            };
            out.push((hex_nibble(hi)? << 4) | hex_nibble(lo)?);
            rest = after;
        } else {
            out.push(byte);
            rest = tail;
        }
    }
    String::from_utf8(out).ok()
}

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Parses an incoming `sigo://` (or `sh.sigo.desktop://`) workbench navigation URI.
///
/// Returns `None` for non-workbench URIs (such as OAuth callbacks, invite links, or external URLs)
/// or malformed inputs.
pub fn parse_workbench_deep_link(raw: &str) -> Option<WorkbenchDeepLink> {
    let parsed = Url::parse(raw.trim()).ok()?;
    if !matches!(parsed.scheme(), "sigo" | "sh.sigo.desktop") {
        return None;
    }

    let host = parsed.host_str().unwrap_or_default();
    let segments: Vec<&str> = parsed
        .path_segments()
        .map(|iter| iter.filter(|seg| !seg.is_empty()).collect())
        .unwrap_or_default();

    if host == "open" && segments.is_empty() {
        return Some(WorkbenchDeepLink::Open);
    }

    if host != "workbench" {
        return None;
    }

    if segments.is_empty() {
        return Some(WorkbenchDeepLink::Open);
    }

    match segments.as_slice() {
        ["computers", env_raw] => {
            let environment_id = decode_segment(env_raw)?.parse().ok()?;
            let mut core_id: Option<CoreId> = None;
            let mut space_id: Option<SpaceId> = None;
            for (k, v) in parsed.query_pairs() {
                if v.trim().is_empty() || v.chars().any(char::is_control) {
                    continue;
                }
                match k.as_ref() {
                    "core" => core_id = Some(v.parse().ok()?),
                    "space" => space_id = Some(v.parse().ok()?),
                    _ => {}
                }
            }
            if let Some(space_id) = space_id {
                Some(WorkbenchDeepLink::Space {
                    environment_id,
                    core_id,
                    space_id,
                })
            } else {
                Some(WorkbenchDeepLink::Computer { environment_id })
            }
        }
        ["computers", env_raw, "terminals", core_raw, term_raw] => {
            let environment_id = decode_segment(env_raw)?.parse().ok()?;
            let core_id = decode_segment(core_raw)?.parse().ok()?;
            let terminal_id = decode_segment(term_raw)?.parse().ok()?;
            Some(WorkbenchDeepLink::Terminal {
                environment_id,
                core_id,
                terminal_id,
            })
        }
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
            } if remote(environment_id) => Navigation::Remote(remote_view(
                environment_id,
                core_id.clone(),
                Some(space_id.clone()),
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
                Some(terminal_id.clone()),
            )),
            Self::Space {
                environment_id,
                core_id,
                space_id,
            } => Navigation::Local(LayoutShellIntent::SelectSpace {
                target: core_id.clone().map(|core_id| LayoutTarget {
                    environment_id: environment_id.clone(),
                    core_id,
                }),
                space_id: space_id.clone(),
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
    terminal_id: Option<TerminalId>,
) -> OpenComputerTerminalRequest {
    OpenComputerTerminalRequest {
        environment_id: environment_id.clone(),
        core_id,
        space_id,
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
            parse_workbench_deep_link("sigo://workbench/computers/env-1"),
            Some(WorkbenchDeepLink::Computer {
                environment_id: EnvironmentId::from_static("env-1"),
            })
        );
        assert_eq!(
            parse_workbench_deep_link(
                "sigo://workbench/computers/env-1?core=core-local&space=space%2Fa"
            ),
            Some(WorkbenchDeepLink::Space {
                environment_id: EnvironmentId::from_static("env-1"),
                core_id: Some(CoreId::from_static("core-local")),
                space_id: SpaceId::from_static("space/a"),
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
