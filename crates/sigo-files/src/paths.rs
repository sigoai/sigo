//! Pure path validation, root confinement, and sensitive-file classification for Files (ADR-0038).

use std::path::{Component, Path, PathBuf};

pub(crate) const MAX_RELATIVE_PATH_LENGTH: usize = 4096;

/// Validates a root-relative POSIX path (`""` for root directory).
///
/// Rejects absolute paths, Windows drive prefixes, backslashes, `.` / `..` segments,
/// NUL / ASCII control characters, trailing slashes, empty segments, and overly long paths.
pub(crate) fn validate_relative_path(value: &str) -> Result<&str, &'static str> {
    if value.len() > MAX_RELATIVE_PATH_LENGTH {
        return Err("Path exceeds maximum length.");
    }
    if value.is_empty() {
        return Ok("");
    }
    if value.starts_with('/') || value.starts_with('\\') {
        return Err("Absolute paths are not allowed.");
    }
    let bytes = value.as_bytes();
    if let [drive, b':', ..] = bytes
        && drive.is_ascii_alphabetic()
    {
        return Err("Drive-qualified paths are not allowed.");
    }
    if value.contains('\\') {
        return Err("Backslashes are not allowed in root-relative paths.");
    }
    for &b in bytes {
        if b <= 0x1f || b == 0x7f {
            return Err("Control characters are not allowed in paths.");
        }
    }
    if value.ends_with('/') {
        return Err("Trailing slashes are not allowed.");
    }
    for segment in value.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err("Empty or dot path segments are not allowed.");
        }
    }
    Ok(value)
}

/// Sensitive files per ADR-0038: listed normally in directory trees, but never prefetched or cached.
/// Matches `.env*`, `id_*`, `.npmrc`, and `.netrc` on the file basename, plus any basename that ends
/// with `.pem`, `.key`, or `.p12` compared ASCII case-insensitively (so a bare `.pem` and `X.PEM`
/// match too). The TypeScript contract `isSensitiveFilePath` applies the same rule.
pub fn is_sensitive_file_path(relative_path: &str) -> bool {
    let base = relative_path
        .rsplit_once('/')
        .map_or(relative_path, |(_, base)| base);
    if base.is_empty() {
        return false;
    }
    base == ".npmrc"
        || base == ".netrc"
        || base.starts_with(".env")
        || base.starts_with("id_")
        || SENSITIVE_SUFFIXES
            .iter()
            .any(|suffix| ends_with_ignore_ascii_case(base, suffix))
}

const SENSITIVE_SUFFIXES: [&str; 3] = [".pem", ".key", ".p12"];

fn ends_with_ignore_ascii_case(value: &str, suffix: &str) -> bool {
    value.len() >= suffix.len()
        && value
            .as_bytes()
            .iter()
            .rev()
            .zip(suffix.as_bytes().iter().rev())
            .all(|(a, b)| a.eq_ignore_ascii_case(b))
}

/// Validates an absolute local or remote file path (rejecting NUL/control bytes and relative paths).
pub(crate) fn is_valid_absolute_path(value: &str) -> bool {
    if value.is_empty() || value.len() > MAX_RELATIVE_PATH_LENGTH {
        return false;
    }
    if value.bytes().any(|b| b <= 0x1f || b == 0x7f) {
        return false;
    }
    if value.starts_with('/') || value.starts_with("\\\\") {
        return true;
    }
    matches!(value.as_bytes(), [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic())
}

/// Component-aware containment check: returns `true` iff `candidate` equals `root_real` or
/// lies strictly underneath `root_real`.
pub(crate) fn is_inside_root(root_real: &Path, candidate: &Path) -> bool {
    candidate == root_real || candidate.starts_with(root_real)
}

/// Resolves a local file path to its canonical realpath, falling back to canonicalizing its
/// parent directory if the file itself was deleted while pinned in layout.
pub(crate) fn canonical_local_file_path(file_path: &Path) -> Option<PathBuf> {
    if let Ok(real) = std::fs::canonicalize(file_path) {
        return Some(real);
    }
    let parent = file_path.parent()?;
    let name = file_path.file_name()?;
    let real_parent = std::fs::canonicalize(parent).ok()?;
    Some(real_parent.join(name))
}

/// Whether `canonical` is `files/<terminal>/<name>` beside the core's `socket`, where the core
/// saves what is sent into a terminal (ADR-0027).
pub(crate) fn is_sent_file(socket: &Path, canonical: &Path) -> bool {
    socket
        .parent()
        .and_then(|state| std::fs::canonicalize(state.join("files")).ok())
        .and_then(|files| Some(canonical.strip_prefix(files).ok()?.components().count() == 2))
        .unwrap_or(false)
}

/// Converts an absolute `file_path` strictly inside `root_path` into a validated non-empty
/// root-relative POSIX path.
pub(crate) fn to_posix_relative(root_path: &Path, file_path: &Path) -> Option<String> {
    let rel = file_path.strip_prefix(root_path).ok()?;
    let mut parts: Vec<String> = Vec::new();
    for component in rel.components() {
        match component {
            Component::Normal(seg) => {
                let s = seg.to_str()?;
                if s.is_empty() {
                    return None;
                }
                parts.push(s.to_owned());
            }
            _ => return None,
        }
    }
    if parts.is_empty() {
        return None;
    }
    let joined = parts.join("/");
    validate_relative_path(&joined)
        .ok()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

/// Converts a remote POSIX/Windows path strictly inside `root_path` into a validated non-empty
/// root-relative POSIX path.
pub(crate) fn remote_posix_relative(root_path: &str, file_path: &str) -> Option<String> {
    let norm_root = root_path.replace('\\', "/");
    let norm_root = norm_root.trim_end_matches('/');
    let norm_file = file_path.replace('\\', "/");
    let prefix = if norm_root.is_empty() {
        "/".to_owned()
    } else {
        format!("{norm_root}/")
    };
    let tail = norm_file.strip_prefix(&prefix)?;
    validate_relative_path(tail)
        .ok()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

/// Splits an absolute path into `(parent_dir, file_name)`.
pub(crate) fn split_parent_dir(file_path: &str, is_remote: bool) -> (String, String) {
    if is_remote {
        let normalized = file_path.replace('\\', "/");
        if let Some(idx) = normalized.rfind('/') {
            let parent = if idx == 0 {
                "/".to_owned()
            } else {
                normalized[..idx].to_owned()
            };
            let name = normalized[idx.saturating_add(1)..].to_owned();
            return (parent, name);
        }
        return (".".to_owned(), normalized);
    }
    let p = Path::new(file_path);
    let parent = p
        .parent()
        .map(|d| d.to_string_lossy().into_owned())
        .unwrap_or_default();
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    (parent, name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_relative_paths_and_rejects_traversal_and_controls() {
        assert_eq!(validate_relative_path(""), Ok(""));
        assert_eq!(validate_relative_path("README.md"), Ok("README.md"));
        assert_eq!(
            validate_relative_path("notes with spaces/中文笔记.md"),
            Ok("notes with spaces/中文笔记.md")
        );

        for bad in [
            "../outside",
            "a/../b",
            ".",
            "./a",
            "/etc/passwd",
            "\\windows",
            "C:/foo",
            "a\\b",
            "a\0b",
            "a\nb",
            "a\x1fb",
            "a\x7fb",
            "dir/",
            "a//b",
        ] {
            assert!(
                validate_relative_path(bad).is_err(),
                "expected invalid_path for {bad:?}"
            );
        }
    }

    #[test]
    fn classifies_sensitive_file_paths() {
        assert!(is_sensitive_file_path(".env"));
        assert!(is_sensitive_file_path("apps/web/.env.local"));
        assert!(is_sensitive_file_path("certs/server.pem"));
        assert!(is_sensitive_file_path("private.key"));
        assert!(is_sensitive_file_path("keys/id_ed25519"));
        assert!(is_sensitive_file_path("cert.p12"));
        assert!(is_sensitive_file_path(".npmrc"));
        assert!(is_sensitive_file_path(".netrc"));

        assert!(!is_sensitive_file_path("README.md"));
        assert!(!is_sensitive_file_path("src/env.ts"));
        assert!(!is_sensitive_file_path("key.txt"));
    }

    #[test]
    fn classifies_bare_and_mixed_case_sensitive_suffixes() {
        for path in [
            ".pem",
            ".key",
            ".p12",
            "certs/.pem",
            "X.PEM",
            "a/b/Private.Key",
            "bundle.P12",
        ] {
            assert!(is_sensitive_file_path(path), "expected sensitive: {path:?}");
        }
        for path in ["pem", "key", "p12", "certs/pem.txt", "monkey", "a/b/p12.md"] {
            assert!(
                !is_sensitive_file_path(path),
                "expected not sensitive: {path:?}"
            );
        }
    }

    #[test]
    fn inside_root_rejects_sibling_prefix_collision() {
        let root = Path::new("/tmp/repo");
        assert!(is_inside_root(root, Path::new("/tmp/repo")));
        assert!(is_inside_root(root, Path::new("/tmp/repo/src/lib.rs")));
        assert!(!is_inside_root(
            root,
            Path::new("/tmp/repo-evil/secret.txt")
        ));
        assert!(!is_inside_root(root, Path::new("/etc/passwd")));
    }

    #[test]
    fn only_files_sent_into_a_terminal_are_sent_files() {
        let state = std::env::temp_dir().join(format!("sigo-sent-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(state.join("files/t1")).unwrap();
        std::fs::write(state.join("files/t1/shot.png"), "x").unwrap();
        std::fs::write(state.join("docs.json"), "x").unwrap();
        std::os::unix::fs::symlink(state.join("docs.json"), state.join("files/t1/link")).unwrap();
        let sent = |path: &str| {
            let canonical = canonical_local_file_path(&state.join(path)).unwrap();
            is_sent_file(&state.join("default.sock"), &canonical)
        };
        assert!(sent("files/t1/shot.png"));
        assert!(!sent("files/t1"));
        assert!(!sent("files/t1/link"));
        assert!(!sent("docs.json"));
        std::fs::remove_dir_all(&state).unwrap();
    }

    #[test]
    fn posix_relative_rejects_outside_and_root_itself() {
        let root = Path::new("/tmp/repo");
        assert_eq!(
            to_posix_relative(root, Path::new("/tmp/repo/a/b.txt")),
            Some("a/b.txt".to_owned())
        );
        assert_eq!(to_posix_relative(root, Path::new("/tmp/repo")), None);
        assert_eq!(
            to_posix_relative(root, Path::new("/tmp/repo-other/a.txt")),
            None
        );
    }
}
