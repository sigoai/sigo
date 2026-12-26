//! Terminal output path resolution on local host and remote `hc machine` targets (ADR-0038, SIGO-429).

use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use herdr_client::session::CoreSession;
use sigo_protocol::files::v1::{FilesTerminalPathTarget, FilesTerminalPathTargetKind};
use tokio::sync::watch;

use crate::error::FilesError;

// Constant POSIX shell script with zero user-input interpolation (matches `terminal-path-resolver.ts`):
// $1 = stripped path (or home-relative tail when $3 = "1")
// $2 = optional lowercase hostname to match (exact FQDN match, or dotless short host matching `${actual%%.*}`)
// $3 = "1" to expand $HOME
// $4 = optional literal path candidate (checked before $1 so literal `:digits` filenames win)
const REMOTE_RESOLVE_SH: &str = concat!(
    "p=\"$1\"; h=\"$2\"; lit=\"$4\"; ",
    "if [ \"$3\" = \"1\" ]; then ",
    "  [ -n \"$HOME\" ] || exit 2; ",
    "  p=\"$HOME/$p\"; ",
    "  if [ -n \"$lit\" ]; then lit=\"$HOME/$lit\"; fi; ",
    "fi; ",
    "if [ -n \"$h\" ]; then ",
    "  actual=$(hostname 2>/dev/null | tr \"[:upper:]\" \"[:lower:]\"); ",
    "  if [ \"$actual\" != \"$h\" ]; then ",
    "    case \"$h\" in ",
    "      *.*) exit 3 ;; ",
    "      *) [ \"${actual%%.*}\" = \"$h\" ] || exit 3 ;; ",
    "    esac; ",
    "  fi; ",
    "fi; ",
    "matched=\"0\"; ",
    "if [ -n \"$lit\" ] && [ -f \"$lit\" ]; then p=\"$lit\"; matched=\"1\"; ",
    "elif [ ! -f \"$p\" ]; then exit 2; fi; ",
    "if command -v realpath >/dev/null 2>&1; then out=$(realpath \"$p\") || exit 2; ",
    "elif command -v python3 >/dev/null 2>&1 && out=$(python3 -c \"import os,sys; print(os.path.realpath(sys.argv[1]))\" \"$p\" 2>/dev/null) && [ -n \"$out\" ]; then :; ",
    "else ",
    "  dir=$(CDPATH= cd -P -- \"$(dirname -- \"$p\")\" 2>/dev/null && pwd -P) || exit 2; ",
    "  if [ \"$dir\" = \"/\" ]; then out=\"/$(basename -- \"$p\")\"; else out=\"$dir/$(basename -- \"$p\")\"; fi; ",
    "fi; ",
    "printf \"%s\\t%s\\n\" \"$matched\" \"$out\""
);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ResolvedTerminalFile {
    pub path: String,
    pub matched_literal: bool,
}

#[derive(Debug, Clone)]
struct ParsedCandidate {
    path: String,
    expected_host: String,
    expand_home: bool,
}

fn has_control_chars(value: &str) -> bool {
    value.chars().any(char::is_control)
}

fn normalize_expected_host(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if !lower.is_empty() && lower != "localhost" {
        lower
    } else {
        String::new()
    }
}

fn percent_decode_utf8(raw: &str) -> Option<String> {
    let mut rest = raw.as_bytes();
    let mut out = Vec::with_capacity(rest.len());
    while let Some((&byte, tail)) = rest.split_first() {
        if byte == b'%' {
            // A truncated escape (`%` or `%4` at the end) is not a valid URI.
            let [hi, lo, tail @ ..] = tail else {
                return None;
            };
            let hi = char::from(*hi).to_digit(16)?;
            let lo = char::from(*lo).to_digit(16)?;
            out.push(u8::try_from((hi << 4) | lo).ok()?);
            rest = tail;
        } else {
            out.push(byte);
            rest = tail;
        }
    }
    String::from_utf8(out).ok()
}

fn decode_file_uri_path(raw_path: &str) -> Option<String> {
    if raw_path.contains('?') || raw_path.contains('#') {
        return None;
    }
    let decoded = percent_decode_utf8(raw_path)?;
    if !decoded.starts_with('/') || has_control_chars(&decoded) {
        return None;
    }
    Some(decoded)
}

fn parse_file_uri(value: &str) -> Option<(&str, &str)> {
    let lower_prefix = value.get(..7)?;
    if !lower_prefix.eq_ignore_ascii_case("file://") {
        return None;
    }
    let rest = &value[7..];
    let slash = rest.find('/')?;
    let host = &rest[..slash];
    let path = &rest[slash..];
    if path.starts_with("//") {
        return None;
    }
    Some((host, path))
}

fn parse_dir_uri(value: &str) -> Option<(&'static str, &str, &str)> {
    let (scheme, rest) = if value
        .get(..7)
        .is_some_and(|p| p.eq_ignore_ascii_case("file://"))
    {
        ("file", &value[7..])
    } else if value
        .get(..18)
        .is_some_and(|p| p.eq_ignore_ascii_case("kitty-shell-cwd://"))
    {
        ("kitty-shell-cwd", &value[18..])
    } else {
        return None;
    };
    let slash = rest.find('/')?;
    let host = &rest[..slash];
    let path = &rest[slash..];
    if path.starts_with("//") {
        return None;
    }
    Some((scheme, host, path))
}

fn local_home_dir() -> Option<String> {
    std::env::var("HOME").ok().filter(|h| !h.is_empty())
}

fn local_hostname() -> String {
    #[cfg(unix)]
    if let Ok(name) = sigo_platform::host::hostname() {
        return name.trim().to_ascii_lowercase();
    }
    String::new()
}

fn local_host_matches(expected_host: &str) -> bool {
    if expected_host.is_empty() {
        return true;
    }
    let actual = local_hostname();
    if actual == expected_host {
        return true;
    }
    !expected_host.contains('.') && actual.split('.').next() == Some(expected_host)
}

fn build_candidate(
    target: &FilesTerminalPathTarget,
    local: bool,
    value: &str,
) -> Option<ParsedCandidate> {
    if value.is_empty() || has_control_chars(value) {
        return None;
    }
    let kind = FilesTerminalPathTargetKind::try_from(target.kind).ok()?;
    match kind {
        FilesTerminalPathTargetKind::Path => {
            if value.starts_with('/') {
                return Some(ParsedCandidate {
                    path: value.to_owned(),
                    expected_host: String::new(),
                    expand_home: false,
                });
            }
            if let Some(tail) = value.strip_prefix("~/") {
                if tail.is_empty() {
                    return None;
                }
                if local {
                    let home = local_home_dir()?;
                    return Some(ParsedCandidate {
                        path: format!("{home}/{tail}"),
                        expected_host: String::new(),
                        expand_home: false,
                    });
                }
                return Some(ParsedCandidate {
                    path: tail.to_owned(),
                    expected_host: String::new(),
                    expand_home: true,
                });
            }
            None
        }
        FilesTerminalPathTargetKind::FileUri => {
            let (raw_host, raw_path) = parse_file_uri(value)?;
            let decoded = decode_file_uri_path(raw_path)?;
            Some(ParsedCandidate {
                path: decoded,
                expected_host: normalize_expected_host(raw_host),
                expand_home: false,
            })
        }
        FilesTerminalPathTargetKind::Relative => {
            if value.starts_with('/') || value.starts_with("~/") {
                return None;
            }
            if target.directory_uri.is_empty() || target.directory_uri.len() > 1000 {
                return None;
            }
            let (scheme, raw_host, raw_path) = parse_dir_uri(&target.directory_uri)?;
            if has_control_chars(raw_path) {
                return None;
            }
            let directory = if scheme == "file" {
                decode_file_uri_path(raw_path)?
            } else {
                raw_path.to_owned()
            };
            Some(ParsedCandidate {
                path: format!("{directory}/{value}"),
                expected_host: normalize_expected_host(raw_host),
                expand_home: false,
            })
        }
        FilesTerminalPathTargetKind::Unspecified => None,
    }
}

fn literal_value_for(target: &FilesTerminalPathTarget) -> Option<&str> {
    if target.kind == FilesTerminalPathTargetKind::FileUri as i32 {
        return None;
    }
    if target.raw_value.is_empty() || target.raw_value == target.value {
        return None;
    }
    Some(&target.raw_value)
}

fn resolve_local_candidate_sync(candidate: Option<ParsedCandidate>) -> Option<String> {
    let candidate = candidate?;
    if has_control_chars(&candidate.path) || !local_host_matches(&candidate.expected_host) {
        return None;
    }
    let resolved = fs::canonicalize(PathBuf::from(&candidate.path)).ok()?;
    let meta = fs::metadata(&resolved).ok()?;
    if meta.is_file() {
        resolved.to_str().map(str::to_owned)
    } else {
        None
    }
}

/// Resolves an existing regular file on the local computer for a local terminal target.
pub(crate) async fn resolve_local_terminal_path(
    scans: &crate::scans::Scans,
    target: &FilesTerminalPathTarget,
    cancel: &watch::Receiver<bool>,
) -> Result<Option<ResolvedTerminalFile>, FilesError> {
    if *cancel.borrow() {
        return Err(FilesError::cancelled());
    }
    let literal_candidate =
        literal_value_for(target).and_then(|lit| build_candidate(target, true, lit));
    let primary_candidate = build_candidate(target, true, &target.value);

    let resolved = scans
        .run(move || {
            if let Some(path) = resolve_local_candidate_sync(literal_candidate) {
                return Some(ResolvedTerminalFile {
                    path,
                    matched_literal: true,
                });
            }
            resolve_local_candidate_sync(primary_candidate).map(|path| ResolvedTerminalFile {
                path,
                matched_literal: false,
            })
        })
        .await
        .ok_or_else(|| FilesError::internal_error("Failed to resolve terminal path."))?;

    if *cancel.borrow() {
        return Err(FilesError::cancelled());
    }
    Ok(resolved)
}

/// Resolves an existing regular file strictly on a connected remote `hc machine` via `machine_exec`.
pub(crate) async fn resolve_remote_terminal_path(
    session: &CoreSession,
    machine_name: &str,
    cwd: &str,
    target: &FilesTerminalPathTarget,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> Result<Option<ResolvedTerminalFile>, FilesError> {
    if *cancel.borrow() {
        return Err(FilesError::cancelled());
    }
    let Some(candidate) = build_candidate(target, false, &target.value) else {
        return Ok(None);
    };
    let literal_candidate =
        literal_value_for(target).and_then(|lit| build_candidate(target, false, lit));

    let argv = vec![
        "/bin/sh".to_owned(),
        "-c".to_owned(),
        REMOTE_RESOLVE_SH.to_owned(),
        "sigo-resolve".to_owned(),
        candidate.path,
        candidate.expected_host,
        if candidate.expand_home {
            "1".to_owned()
        } else {
            "0".to_owned()
        },
        literal_candidate.map(|c| c.path).unwrap_or_default(),
    ];
    let timeout_secs = u32::try_from(timeout.as_secs().max(1)).unwrap_or(u32::MAX);

    let exec_res = tokio::select! {
        res = session.machine_exec(
            &argv,
            Some(cwd),
            Some(machine_name),
            Some(timeout_secs),
            Some(timeout.saturating_add(Duration::from_secs(2))),
        ) => res,
        _ = cancel.wait_for(|&c| c) => return Err(FilesError::cancelled()),
    };

    let res = match exec_res {
        Ok(r) => r,
        Err(herdr_client::error::CoreError::Rpc(rpc))
            if matches!(
                rpc.kind,
                herdr_client::types::CoreErrorKind::NotFound
                    | herdr_client::types::CoreErrorKind::Unavailable
            ) =>
        {
            return Err(FilesError::unavailable("Remote machine is disconnected."));
        }
        Err(_) => return Ok(None),
    };

    if res.timed_out {
        return Err(FilesError::timeout("Remote path resolution timed out."));
    }
    if res.code != Some(0) || res.truncated {
        return Ok(None);
    }
    let decoded = BASE64_STD.decode(&res.stdout).unwrap_or_default();
    let raw = String::from_utf8_lossy(&decoded);
    let trimmed = raw.trim_end_matches(['\r', '\n']);
    let Some((flag, path)) = trimmed.split_once('\t') else {
        return Ok(None);
    };
    if (flag != "0" && flag != "1")
        || path.is_empty()
        || !path.starts_with('/')
        || has_control_chars(path)
    {
        return Ok(None);
    }
    Ok(Some(ResolvedTerminalFile {
        path: path.to_owned(),
        matched_literal: flag == "1",
    }))
}

#[cfg(test)]
mod tests {
    use uuid::Uuid;

    use super::*;

    /// Truncated and malformed percent escapes are rejected instead of read past the end
    /// (SIGO-1173).
    #[test]
    fn percent_decoding_rejects_truncated_escapes() {
        assert_eq!(percent_decode_utf8(""), Some(String::new()));
        assert_eq!(percent_decode_utf8("a%20b"), Some("a b".to_owned()));
        assert_eq!(percent_decode_utf8("%41"), Some("A".to_owned()));
        for raw in ["%", "a%", "%4", "a%4", "%zz", "%e4%b8"] {
            assert_eq!(percent_decode_utf8(raw), None, "{raw}");
        }
    }

    #[tokio::test]
    async fn resolves_absolute_relative_file_uri_and_prefers_literal_raw_value() {
        let dir = PathBuf::from("/tmp").join(format!("sigo-term-res-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let real_dir = fs::canonicalize(&dir).unwrap();
        let sample = real_dir.join("hello.rs");
        let literal = real_dir.join("hello.rs:12");
        fs::write(&sample, "fn main() {}\n").unwrap();
        fs::write(&literal, "literal file\n").unwrap();

        let (_tx, cancel) = watch::channel(false);

        // Literal raw_value wins over stripped value when literal exists.
        let target_lit = FilesTerminalPathTarget {
            kind: FilesTerminalPathTargetKind::Path as i32,
            value: sample.to_string_lossy().into_owned(),
            raw_value: literal.to_string_lossy().into_owned(),
            directory_uri: String::new(),
        };
        let resolved =
            resolve_local_terminal_path(&crate::scans::Scans::default(), &target_lit, &cancel)
                .await
                .unwrap()
                .unwrap();
        assert!(resolved.matched_literal);
        assert_eq!(resolved.path, literal.to_string_lossy());

        // Relative target using kitty-shell-cwd:// directory_uri.
        let target_rel = FilesTerminalPathTarget {
            kind: FilesTerminalPathTargetKind::Relative as i32,
            value: "hello.rs".to_owned(),
            raw_value: String::new(),
            directory_uri: format!("kitty-shell-cwd://localhost{}", real_dir.display()),
        };
        let resolved_rel =
            resolve_local_terminal_path(&crate::scans::Scans::default(), &target_rel, &cancel)
                .await
                .unwrap()
                .unwrap();
        assert!(!resolved_rel.matched_literal);
        assert_eq!(resolved_rel.path, sample.to_string_lossy());

        // Directory itself must return None (regular files only).
        let target_dir = FilesTerminalPathTarget {
            kind: FilesTerminalPathTargetKind::Path as i32,
            value: real_dir.to_string_lossy().into_owned(),
            raw_value: String::new(),
            directory_uri: String::new(),
        };
        assert!(
            resolve_local_terminal_path(&crate::scans::Scans::default(), &target_dir, &cancel)
                .await
                .unwrap()
                .is_none()
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
