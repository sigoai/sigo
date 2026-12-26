//! Antigravity (`agy`) presence-lock conversation resolution and version detection
//! (ADR-0086, SIGO-1033).
//!
//! Resolution inspects live open file descriptors of the terminal's foreground PID via
//! [`crate::proc_files::open_files_for_pid`] and matches
//! `<agy_home>/presence/<conversation_id>.lock`. Conversation IDs are never cached by PID because
//! `/clear` and `/resume` switch the held lock inside the same process while older brain/db fds
//! remain open.

use sigo_platform::process::{Signal, signal_process_group};
use sigo_types::id::CliSessionId;
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};
use tokio::io::AsyncReadExt as _;
use tokio::process::Command;
use tokio::runtime::Handle;
use tokio_util::sync::CancellationToken;

use crate::proc_files::open_files_for_pid;

const VERSION_PROBE_TIMEOUT: Duration = Duration::from_secs(3);

/// Resolves the Antigravity home directory (`SIGO_AGY_HOME` override or
/// `$HOME/.gemini/antigravity-cli`).
pub(crate) fn resolve_agy_home() -> PathBuf {
    if let Some(override_dir) = std::env::var_os("SIGO_AGY_HOME")
        && !override_dir.is_empty()
    {
        return PathBuf::from(override_dir);
    }
    if let Some(home) = std::env::var_os("HOME")
        && !home.is_empty()
    {
        return PathBuf::from(home).join(".gemini").join("antigravity-cli");
    }
    PathBuf::from(".gemini").join("antigravity-cli")
}

/// Returns true if `id` is a safe conversation identifier (prevents path traversal).
pub(crate) fn is_valid_conversation_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Returns `<agy_home>/brain/<conversation_id>/.system_generated/logs/transcript_full.jsonl`.
pub(crate) fn agy_transcript_path(agy_home: &Path, conversation_id: &CliSessionId) -> PathBuf {
    agy_home
        .join("brain")
        .join(conversation_id.as_str())
        .join(".system_generated")
        .join("logs")
        .join("transcript_full.jsonl")
}

/// Canonicalizes `<agy_home>/presence` so comparisons match OS-resolved paths from
/// `open_files_for_pid` (for example `/private/var/...` vs `/var/...` on macOS).
fn canonical_presence_dir(agy_home: &Path) -> PathBuf {
    let presence = agy_home.join("presence");
    if let Ok(canon) = fs::canonicalize(&presence) {
        return canon;
    }
    if let Ok(canon_home) = fs::canonicalize(agy_home) {
        return canon_home.join("presence");
    }
    presence
}

/// Inspects live open files of `pid` and returns the conversation ID of the held
/// `<agy_home>/presence/<conversation_id>.lock` file, or `Ok(None)` before the first message.
pub(crate) fn find_agy_lock_for_pid(pid: u32, agy_home: &Path) -> io::Result<Option<String>> {
    let open_files = open_files_for_pid(pid)?;
    let presence_dir = canonical_presence_dir(agy_home);
    Ok(extract_lock_conversation_id(&open_files, &presence_dir))
}

fn extract_lock_conversation_id(open_files: &[PathBuf], presence_dir: &Path) -> Option<String> {
    for path in open_files {
        let Some(parent) = path.parent() else {
            continue;
        };
        if parent != presence_dir {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Some(id) = name.strip_suffix(".lock") else {
            continue;
        };
        if is_valid_conversation_id(id) {
            return Some(id.to_owned());
        }
    }
    None
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct VersionCacheKey {
    path: PathBuf,
    modified: Option<SystemTime>,
    len: u64,
}

fn version_cache() -> &'static Mutex<HashMap<VersionCacheKey, Option<String>>> {
    static CACHE: OnceLock<Mutex<HashMap<VersionCacheKey, Option<String>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Extracts the first `major.minor.patch...` semver token from `agy --version` output.
pub(crate) fn parse_agy_version_output(raw: &str) -> Option<String> {
    let first_line = raw.lines().next()?.trim();
    if first_line.is_empty() {
        return None;
    }
    for token in first_line.split_whitespace() {
        let cleaned = token.trim_start_matches(['v', 'V']);
        let mut parts = cleaned.split('.');
        let major_ok = parts
            .next()
            .is_some_and(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
        let minor_ok = parts
            .next()
            .is_some_and(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
        let patch_ok = parts
            .next()
            .is_some_and(|p| p.bytes().next().is_some_and(|b| b.is_ascii_digit()));
        if major_ok && minor_ok && patch_ok {
            return Some(cleaned.to_owned());
        }
    }
    None
}

/// Locates the `agy` binary from `argv[0]`, `PATH`, or `$HOME/.local/bin/agy`.
pub(crate) fn resolve_agy_binary(argv: &[String]) -> Option<PathBuf> {
    if let Some(first) = argv.first()
        && !first.is_empty()
    {
        let candidate = PathBuf::from(first);
        if candidate.is_absolute() && is_agy_binary_name(&candidate) && candidate.is_file() {
            return Some(candidate);
        }
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in ["agy", "antigravity"] {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    if let Some(home) = std::env::var_os("HOME")
        && !home.is_empty()
    {
        let local_bin = PathBuf::from(home).join(".local").join("bin").join("agy");
        if local_bin.is_file() {
            return Some(local_bin);
        }
    }
    None
}

fn is_agy_binary_name(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|name| matches!(name, "agy" | "antigravity"))
}

/// Runs `<binary> --version` with `AGY_CLI_DISABLE_AUTO_UPDATE=true`, caching the parsed version
/// per `(canonical_path, mtime, size)`.
fn detect_agy_version_from_binary(binary: &Path, stops: &CancellationToken) -> Option<String> {
    let canonical = fs::canonicalize(binary).unwrap_or_else(|_| binary.to_path_buf());
    let meta = fs::metadata(&canonical).ok()?;
    let key = VersionCacheKey {
        path: canonical.clone(),
        modified: meta.modified().ok(),
        len: meta.len(),
    };

    if let Ok(cache) = version_cache().lock()
        && let Some(cached) = cache.get(&key)
    {
        return cached.clone();
    }

    let parsed = run_agy(&canonical, &["--version"], VERSION_PROBE_TIMEOUT, stops)
        .and_then(|raw| parse_agy_version_output(&raw));
    if stops.is_cancelled() {
        return None;
    }
    if let Ok(mut cache) = version_cache().lock() {
        cache.insert(key, parsed.clone());
    }
    parsed
}

/// Resolves the installed `agy` version from `argv` / `PATH`, returning `None` if `agy` is absent.
pub(crate) fn detect_agy_version(argv: &[String], stops: &CancellationToken) -> Option<String> {
    let binary = resolve_agy_binary(argv)?;
    detect_agy_version_from_binary(&binary, stops)
}

/// The synchronous adapter runs on a Conversations worker. Tokio wakes it on child exit,
/// cancellation or timeout, while draining stdout so a full pipe cannot stall the child.
pub(crate) fn run_agy(
    binary: &Path,
    args: &[&str],
    timeout: Duration,
    stops: &CancellationToken,
) -> Option<String> {
    Handle::current().block_on(async {
        if stops.is_cancelled() {
            return None;
        }
        let mut child = Command::new(binary)
            .args(args)
            .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .process_group(0)
            .kill_on_drop(true)
            .spawn()
            .ok()?;
        let group = child.id()?;
        let mut stdout = child.stdout.take()?;
        let mut bytes = Vec::new();
        let output = async {
            let (status, _) = tokio::try_join!(child.wait(), stdout.read_to_end(&mut bytes))?;
            Ok::<_, io::Error>(status)
        };
        let status = tokio::select! {
            biased;
            () = stops.cancelled() => None,
            result = tokio::time::timeout(timeout, output) => result.ok().and_then(Result::ok),
        };
        if let Some(status) = status {
            return status
                .success()
                .then(|| String::from_utf8_lossy(&bytes).into_owned());
        }
        // A descendant can still hold stdout after the direct child exits.
        let _ = signal_process_group(group, Signal::Kill);
        let _ = child.kill().await;
        None
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;
    use std::time::Instant;

    #[tokio::test]
    async fn a_probe_can_print_more_than_a_pipe_holds() {
        let output = crate::worker::run(&CancellationToken::new(), move |stops| {
            run_agy(
                Path::new("/bin/sh"),
                &["-c", "head -c 262144 /dev/zero"],
                Duration::from_secs(1),
                stops,
            )
        })
        .await
        .unwrap();
        assert_eq!(output.as_deref().map(str::len), Some(262_144));
    }

    #[test]
    fn parses_agy_version_outputs() {
        assert_eq!(
            parse_agy_version_output("1.5.32\n"),
            Some("1.5.32".to_owned())
        );
        assert_eq!(
            parse_agy_version_output("agy v1.5.32-beta.1 (commit)\n"),
            Some("1.5.32-beta.1".to_owned())
        );
        assert_eq!(
            parse_agy_version_output("1.6.0\r\n"),
            Some("1.6.0".to_owned())
        );
        assert_eq!(parse_agy_version_output("not a version"), None);
        assert_eq!(parse_agy_version_output(""), None);
    }

    #[test]
    fn validates_conversation_id_and_rejects_traversal() {
        assert!(is_valid_conversation_id(
            "c7ae62fe-1234-5678-9abc-def012345678"
        ));
        assert!(is_valid_conversation_id("conv_01"));
        assert!(!is_valid_conversation_id(""));
        assert!(!is_valid_conversation_id("../escape"));
        assert!(!is_valid_conversation_id("a/b"));
        assert!(!is_valid_conversation_id("a.b"));
    }

    #[tokio::test]
    async fn probes_binary_version_with_auto_update_disabled_and_caches() {
        let dir = std::env::temp_dir().join(format!("sigo-agy-ver-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let script = dir.join("agy");
        fs::write(
            &script,
            "#!/bin/sh\nif [ \"$AGY_CLI_DISABLE_AUTO_UPDATE\" != \"true\" ]; then exit 2; fi\necho '1.5.32'\n",
        )
        .unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();

        let binary = script.clone();
        let v1 = crate::worker::run(&CancellationToken::new(), move |stops| {
            detect_agy_version_from_binary(&binary, stops)
        })
        .await
        .unwrap();
        assert_eq!(v1.as_deref(), Some("1.5.32"));

        // Cached read still succeeds.
        let v2 = crate::worker::run(&CancellationToken::new(), move |stops| {
            detect_agy_version_from_binary(&script, stops)
        })
        .await
        .unwrap();
        assert_eq!(v2.as_deref(), Some("1.5.32"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn resolves_live_presence_lock_and_distinguishes_two_processes() {
        let dir = std::env::temp_dir().join(format!("sigo-agy-lock-{}", uuid::Uuid::new_v4()));
        let presence = dir.join("presence");
        fs::create_dir_all(&presence).unwrap();

        let lock_a = presence.join("conv-aaaa-1111.lock");
        let lock_b = presence.join("conv-bbbb-2222.lock");
        let file_a = File::create(&lock_a).unwrap();
        let file_b = File::create(&lock_b).unwrap();

        let mut child_no_lock = Command::new("/bin/sleep")
            .arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut child_a = Command::new("/bin/sleep")
            .arg("30")
            .stdin(Stdio::from(file_a))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut child_b = Command::new("/bin/sleep")
            .arg("30")
            .stdin(Stdio::from(file_b))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();

        let deadline = Instant::now() + Duration::from_secs(2);
        let mut found_a = None;
        let mut found_b = None;
        while Instant::now() < deadline {
            found_a = find_agy_lock_for_pid(child_a.id(), &dir).ok().flatten();
            found_b = find_agy_lock_for_pid(child_b.id(), &dir).ok().flatten();
            if found_a.is_some() && found_b.is_some() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let found_none = find_agy_lock_for_pid(child_no_lock.id(), &dir).unwrap();

        let _ = child_no_lock.kill();
        let _ = child_no_lock.wait();
        let _ = child_a.kill();
        let _ = child_a.wait();
        let _ = child_b.kill();
        let _ = child_b.wait();
        let _ = fs::remove_dir_all(&dir);

        assert_eq!(found_none, None);
        assert_eq!(found_a.as_deref(), Some("conv-aaaa-1111"));
        assert_eq!(found_b.as_deref(), Some("conv-bbbb-2222"));
    }
}
