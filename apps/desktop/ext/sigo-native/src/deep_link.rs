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

use crate::computers::{ComputersManager, OpenComputerTerminalRequest};
use crate::layout::{LayoutController, LayoutShellIntent, LayoutTarget};
use crate::state::ShellError;
use crate::web_surface::WebSurfaceController;
use sigo_types::id::{CoreId, EnvironmentId, SpaceId, TerminalId};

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

/// Applies a parsed `sigo://` workbench deep link to the native Desktop shell.
pub async fn handle_workbench_deep_link(
    raw: &str,
    layout: &LayoutController,
    computers: &ComputersManager,
    web_surface: &WebSurfaceController,
) -> Result<WorkbenchDeepLinkOutcome, ShellError> {
    let Some(target) = parse_workbench_deep_link(raw) else {
        return Ok(WorkbenchDeepLinkOutcome {
            handled: false,
            target: None,
        });
    };

    // Bring the native workbench forward whenever a workbench deep link arrives.
    let _ = web_surface.hide();

    let local_env_id = computers
        .snapshot()
        .computers
        .into_iter()
        .find(|entry| entry.is_self)
        .map(|entry| entry.environment_id.into_inner());

    match &target {
        // The sidebar lists every computer, so the window alone is the target (Decision 0168).
        WorkbenchDeepLink::Open | WorkbenchDeepLink::Computer { .. } => {}
        WorkbenchDeepLink::Space {
            environment_id,
            core_id,
            space_id,
        } => {
            let is_local = local_env_id.is_none() || local_env_id.as_ref() == Some(environment_id);
            if is_local {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::SelectSpace {
                        target: core_id.clone().map(|core_id| LayoutTarget {
                            environment_id: environment_id.clone(),
                            core_id,
                        }),
                        space_id: space_id.clone(),
                    })
                    .await;
            } else {
                let _ = computers
                    .open_terminal(OpenComputerTerminalRequest {
                        environment_id: environment_id.clone(),
                        core_id: core_id.clone(),
                        space_id: Some(space_id.clone()),
                        terminal_id: None,
                        pane_id: None,
                        cols: None,
                        rows: None,
                        take_control: false,
                        wait_for_first_frame_ms: None,
                    })
                    .await;
            }
        }
        WorkbenchDeepLink::Terminal {
            environment_id,
            core_id,
            terminal_id,
        } => {
            let is_local = local_env_id.is_none() || local_env_id.as_ref() == Some(environment_id);
            if is_local {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::FocusTerminal {
                        target: Some(LayoutTarget {
                            environment_id: environment_id.clone(),
                            core_id: core_id.clone(),
                        }),
                        terminal_id: terminal_id.clone(),
                    })
                    .await;
            } else {
                let _ = computers
                    .open_terminal(OpenComputerTerminalRequest {
                        environment_id: environment_id.clone(),
                        core_id: Some(core_id.clone()),
                        space_id: None,
                        terminal_id: Some(terminal_id.clone()),
                        pane_id: None,
                        cols: None,
                        rows: None,
                        take_control: false,
                        wait_for_first_frame_ms: None,
                    })
                    .await;
            }
        }
    }

    Ok(WorkbenchDeepLinkOutcome {
        handled: true,
        target: Some(target),
    })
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
    fn production_deep_link_dispatch_routes_workbench_and_ignores_unknown_urls() {
        let runtime = crate::runtime::ShellRuntime::new().expect("runtime");
        let store = crate::state::ShellStore::new();
        let workbench = crate::workbench::WorkbenchManager::new(store.clone());
        let layout = LayoutController::new(workbench.clone());
        let account = crate::account::AccountController::from_env_with_override(
            &runtime,
            store.clone(),
            None,
        )
        .expect("account");
        let computers = ComputersManager::new(&runtime, account.clone(), workbench);
        let shortcuts = crate::shortcuts::ShortcutsController::from_env(&runtime);
        let web_surface = WebSurfaceController::from_env(
            store,
            layout.clone(),
            account,
            computers.clone(),
            shortcuts,
        );

        let _ = web_surface.open_tab(
            Some(sigo_types::id::TabId::from_static("tab-1")),
            "/workspaces",
            None,
        );
        assert_eq!(
            web_surface.snapshot().presentation,
            crate::web_surface::WebSurfacePresentation::Page
        );

        let open_outcome = runtime
            .handle()
            .block_on(handle_workbench_deep_link(
                "sigo://open",
                &layout,
                &computers,
                &web_surface,
            ))
            .expect("dispatch sigo://open");
        assert!(open_outcome.handled);
        assert_eq!(open_outcome.target, Some(WorkbenchDeepLink::Open));
        assert_eq!(
            web_surface.snapshot().presentation,
            crate::web_surface::WebSurfacePresentation::Workbench
        );

        let unknown_outcome = runtime
            .handle()
            .block_on(handle_workbench_deep_link(
                "sh.sigo.desktop:/auth/callback#token=retired-fixture",
                &layout,
                &computers,
                &web_surface,
            ))
            .expect("ignore retired sign-in callback");
        assert!(!unknown_outcome.handled);
        assert_eq!(unknown_outcome.target, None);

        runtime.request_shutdown();
    }
}
