//! Desktop app deep-link URI construction and platform launch for workbench CLI commands
//! (`sigo open`, `sigo space open`, `sigo terminal view --open`, `sigo agent view --open`,
//! `sigo computer view --open`; ADR-0087 §1 & §6).

#[cfg(target_os = "macos")]
use std::process::{Command, Stdio};
#[cfg(target_os = "macos")]
use std::time::{Duration, Instant};

use serde::Serialize;
use url::form_urlencoded;

use crate::codes::ErrorCode;
use crate::output::CliError;

#[cfg(target_os = "macos")]
const DESKTOP_LAUNCH_TIMEOUT: Duration = Duration::from_secs(5);
const DESKTOP_SCHEME: &str = "sigo";

/// Shared JSON record emitted when a CLI workbench command launches or prints a Desktop deep link.
#[derive(Serialize)]
pub(crate) struct DesktopOpenRecord<'a> {
    #[serde(rename = "type")]
    pub(crate) record_type: &'static str,
    pub(crate) url: &'a str,
}

/// Percent-encodes one URI path segment using RFC 3986 unreserved characters.
pub(crate) fn encode_uri_segment(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    for byte in segment.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Builds the `sigo://` URI for `sigo open`.
pub fn desktop_open_uri(environment_id: Option<&str>) -> String {
    match environment_id.filter(|id| !id.trim().is_empty()) {
        Some(id) => desktop_computer_uri(id),
        None => format!("{DESKTOP_SCHEME}://open"),
    }
}

/// Builds the `sigo://` URI focusing a Computer in Sigo Desktop.
pub fn desktop_computer_uri(environment_id: &str) -> String {
    format!(
        "{DESKTOP_SCHEME}://workbench/computers/{}",
        encode_uri_segment(environment_id)
    )
}

/// Builds the `sigo://` URI focusing a Space on a Computer in Sigo Desktop.
pub fn desktop_space_uri(environment_id: &str, core_id: &str, space_id: &str) -> String {
    let query = form_urlencoded::Serializer::new(String::new())
        .append_pair("core", core_id)
        .append_pair("space", space_id)
        .finish();
    format!(
        "{DESKTOP_SCHEME}://workbench/computers/{}?{query}",
        encode_uri_segment(environment_id)
    )
}

/// Builds the `sigo://` URI focusing a Terminal pane on a Computer in Sigo Desktop.
pub fn desktop_terminal_uri(environment_id: &str, core_id: &str, terminal_id: &str) -> String {
    format!(
        "{DESKTOP_SCHEME}://workbench/computers/{}/terminals/{}/{}",
        encode_uri_segment(environment_id),
        encode_uri_segment(core_id),
        encode_uri_segment(terminal_id),
    )
}

/// Validates whether the host OS supports launching Sigo Desktop (ADR-0087 §1).
///
/// Returns `None` on macOS, or an explicit user-facing error on Linux and other unsupported OSes.
pub fn desktop_launch_error_for_os(os: &str) -> Option<CliError> {
    match os {
        "macos" => None,
        "linux" => Some(CliError::new(
            ErrorCode::Failed,
            "The Linux Desktop app has been retired. The Host daemon and sigo CLI remain supported on Linux.",
            "Access this Computer from the Sigo Desktop app on macOS or the Sigo Mobile app.",
        )),
        _ => Some(CliError::new(
            ErrorCode::Failed,
            "Sigo Desktop is supported on macOS (Apple Silicon) only.",
            "Access this Computer from the Sigo Desktop app on macOS or the Sigo Mobile app.",
        )),
    }
}

/// Launches the Sigo Desktop app targeting `uri` on macOS, or returns a clear platform error on Linux.
pub fn launch_desktop_uri(uri: &str) -> Result<(), CliError> {
    if let Some(err) = desktop_launch_error_for_os(std::env::consts::OS) {
        return Err(err);
    }

    #[cfg(target_os = "macos")]
    {
        if run_open_command(&[uri]) || run_open_command(&["-a", "Sigo", uri]) {
            return Ok(());
        }
        Err(CliError::new(
            ErrorCode::Failed,
            "Could not launch the Sigo Desktop app.",
            format!("Install Sigo Desktop or open: {uri}"),
        ))
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = uri;
        Err(CliError::new(
            ErrorCode::Failed,
            "Sigo Desktop is supported on macOS (Apple Silicon) only.",
            "Access this Computer from the Sigo Desktop app on macOS or the Sigo Mobile app.",
        ))
    }
}

#[cfg(target_os = "macos")]
fn run_open_command(args: &[&str]) -> bool {
    let Ok(mut child) = Command::new("open")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };
    let deadline = Instant::now() + DESKTOP_LAUNCH_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return false;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => return false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_canonical_sigo_workbench_uris() {
        assert_eq!(desktop_open_uri(None), "sigo://open");
        assert_eq!(desktop_open_uri(Some("")), "sigo://open");
        assert_eq!(
            desktop_open_uri(Some("env-1")),
            "sigo://workbench/computers/env-1"
        );
        assert_eq!(
            desktop_computer_uri("env/1"),
            "sigo://workbench/computers/env%2F1"
        );
        assert_eq!(
            desktop_space_uri("env-1", "core-local", "space/a"),
            "sigo://workbench/computers/env-1?core=core-local&space=space%2Fa"
        );
        assert_eq!(
            desktop_terminal_uri("env-1", "core-1", "t7"),
            "sigo://workbench/computers/env-1/terminals/core-1/t7"
        );
    }

    #[test]
    fn allows_macos_and_reports_retired_desktop_on_linux() {
        assert!(desktop_launch_error_for_os("macos").is_none());

        let linux = desktop_launch_error_for_os("linux").expect("linux must return an error");
        assert_eq!(linux.code, ErrorCode::Failed);
        assert!(linux.message.contains("Linux Desktop app has been retired"));
        assert!(linux.message.contains("Host daemon"));
        assert!(linux.next.contains("macOS"));
        assert!(linux.next.contains("Mobile"));

        let windows = desktop_launch_error_for_os("windows").expect("windows must return an error");
        assert_eq!(windows.code, ErrorCode::Failed);
        assert!(windows.message.contains("macOS"));
    }
}
