//! Login-shell host runtime discovery for coding agent CLIs (`claude`, `codex`, `agy`/`antigravity`)
//! matching `contexts/model-access/src/infrastructure/host-runtime-discovery.ts` and
//! `apps/host-daemon/src/host-login-shell.ts`.

use std::collections::HashMap;
use std::process::Stdio;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use sigo_protocol::model_access::v1::DetectedCliAgent;
use tokio::process::Command;

use super::catalog::{CODING_PLAN_SETUPS, brain_adapter_for_cli_kind};

const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(30);
const BASE_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";
const PROBE_MARKER: &str = "sigo-host-runtime:";
const PASSED_VARIABLES: &[&str] = &[
    "HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE",
];

/// Wraps `command` in the user's login shell so profiles set `PATH` identically to new terminals,
/// keeping original stdin/stdout/stderr open on file descriptors 3, 4, and 5 (`targetLoginArgv`).
pub fn target_login_argv(command: &str) -> Vec<String> {
    vec![
        "/bin/sh".to_owned(),
        "-c".to_owned(),
        r#"exec 3<&0 4>&1 5>&2; exec "${SHELL:-/bin/sh}" -l -c "$1" </dev/null >/dev/null 2>&1"#
            .to_owned(),
        "sigo-agent".to_owned(),
        command.to_owned(),
    ]
}

/// Builds the clean login-shell environment (no inherited daemon PATH so user profiles populate PATH).
pub fn login_shell_environment() -> HashMap<String, String> {
    let mut env = HashMap::new();
    env.insert("PATH".to_owned(), BASE_PATH.to_owned());
    for &var in PASSED_VARIABLES {
        if let Ok(val) = std::env::var(var)
            && !val.is_empty()
        {
            env.insert(var.to_owned(), val);
        }
    }
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|s| s.starts_with('/'))
        .unwrap_or_else(|| "/bin/sh".to_owned());
    env.insert("SHELL".to_owned(), shell);
    env
}

fn build_discovery_command() -> String {
    let mut lines = vec![
        "export AGY_CLI_DISABLE_AUTO_UPDATE=true".to_owned(),
        "probe() {".to_owned(),
        "  id=$1; status_args=$2; shift 2; p=".to_owned(),
        r#"  for b in "$@"; do"#.to_owned(),
        r#"    c=$(command -v "$b" 2>/dev/null) || continue"#.to_owned(),
        "    case $c in /*) p=$c; break;; esac".to_owned(),
        "  done".to_owned(),
        "  v=; s=not_found".to_owned(),
        r#"  if [ -n "$p" ]; then"#.to_owned(),
        r#"    v=$("$p" --version </dev/null 2>/dev/null | head -n 1 | tr -d "\t\r")"#.to_owned(),
        r#"    if [ -z "$status_args" ] || "$p" $status_args </dev/null >/dev/null 2>&1; then s=ready; else s=sign_in_required; fi"#.to_owned(),
        "  fi".to_owned(),
        format!(r#"  printf "{PROBE_MARKER}%s\t%s\t%s\t%s\n" "$id" "$p" "$s" "$v" >&4"#),
        "}".to_owned(),
    ];
    for setup in CODING_PLAN_SETUPS {
        lines.push(format!(
            "probe {} \"{}\" {}",
            setup.id,
            setup.login_status_args,
            setup.binaries.join(" ")
        ));
    }
    lines.push("probe opencode \"\" opencode".to_owned());
    format!("exec /bin/sh -c '{}'", lines.join("\n"))
}

struct ProbeLine {
    executable_path: String,
    status: String,
    version: String,
}

fn parse_probe_lines(output: &str) -> HashMap<String, ProbeLine> {
    let mut map = HashMap::new();
    for line in output.lines() {
        let line = line.trim_end_matches('\r');
        let Some(rest) = line.strip_prefix(PROBE_MARKER) else {
            continue;
        };
        let mut parts = rest.split('\t');
        let id = parts.next().unwrap_or("");
        let path = parts.next().unwrap_or("");
        let raw_status = parts.next().unwrap_or("");
        let version = parts.next().unwrap_or("");
        if id.is_empty()
            || !matches!(raw_status, "ready" | "sign_in_required")
            || !path.starts_with('/')
        {
            continue;
        }
        let executable_path: String = path.chars().take(4096).collect();
        let version: String = version.trim().chars().take(120).collect();
        map.insert(
            id.to_owned(),
            ProbeLine {
                executable_path,
                status: raw_status.to_owned(),
                version,
            },
        );
    }
    map
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

/// Runs the login-shell probe for all coding agent CLIs. Returns `None` if the login shell fails
/// or times out so callers preserve their previously persisted discovery snapshot.
pub async fn probe_host_runtimes() -> Option<Vec<DetectedCliAgent>> {
    let argv = target_login_argv(&build_discovery_command());
    let mut cmd = Command::new(&argv[0]);
    cmd.args(&argv[1..])
        .env_clear()
        .envs(login_shell_environment())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    let output = tokio::time::timeout(DISCOVERY_TIMEOUT, cmd.output())
        .await
        .ok()?
        .ok()?;
    if output.stdout.is_empty() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let found = parse_probe_lines(&stdout);
    let updated_at = now_unix_ms();

    let agents = CODING_PLAN_SETUPS
        .iter()
        .map(|setup| {
            let line = found.get(setup.id);
            let binary = line
                .and_then(|entry| {
                    setup
                        .binaries
                        .iter()
                        .copied()
                        .find(|name| entry.executable_path.ends_with(&format!("/{name}")))
                })
                .unwrap_or(setup.binaries[0]);
            DetectedCliAgent {
                id: setup.id.to_owned(),
                binary: binary.to_owned(),
                display_name: setup.display_name.to_owned(),
                detected: line.is_some(),
                status: line
                    .map(|entry| entry.status.clone())
                    .unwrap_or_else(|| "not_found".to_owned()),
                executable_path: line
                    .map(|entry| entry.executable_path.clone())
                    .unwrap_or_default(),
                version: line.map(|entry| entry.version.clone()).unwrap_or_default(),
                brain_adapter_kind: brain_adapter_for_cli_kind(setup.id).to_owned(),
                coding_run_command: binary.to_owned(),
                updated_at,
            }
        })
        .collect();

    Some(agents)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_probe_output_lines_and_ignores_not_found() {
        let sample = concat!(
            "noise from profile\n",
            "sigo-host-runtime:claude-code\t\tnot_found\t\n",
            "sigo-host-runtime:codex\t/tmp/bin/codex\tready\tcodex 0.99.0\n",
            "sigo-host-runtime:antigravity\t/tmp/bin/agy\tsign_in_required\tagy 1.2.3\n",
        );
        let parsed = parse_probe_lines(sample);
        assert!(!parsed.contains_key("claude-code"));
        assert_eq!(parsed["codex"].status, "ready");
        assert_eq!(parsed["codex"].executable_path, "/tmp/bin/codex");
        assert_eq!(parsed["codex"].version, "codex 0.99.0");
        assert_eq!(parsed["antigravity"].status, "sign_in_required");
    }
}
