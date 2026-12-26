//! Local herdr-core discovery and the directory roots watched for changes.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::FileTypeExt;

fn scan_roots() -> (Vec<PathBuf>, Option<PathBuf>) {
    let mut runtime_roots = Vec::new();
    if let Ok(xdg) = std::env::var("XDG_RUNTIME_DIR")
        && !xdg.is_empty()
        && Path::new(&xdg).is_absolute()
    {
        runtime_roots.push(PathBuf::from(xdg));
    }
    #[cfg(target_os = "linux")]
    {
        let run_user = PathBuf::from(format!(
            "/run/user/{}",
            sigo_platform::host::effective_user_id()
        ));
        if !runtime_roots.contains(&run_user) {
            runtime_roots.push(run_user);
        }
    }

    let state_base = std::env::var("XDG_STATE_HOME")
        .ok()
        .filter(|v| !v.is_empty() && Path::new(v).is_absolute())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var("HOME")
                .ok()
                .filter(|v| !v.is_empty())
                .map(|home| PathBuf::from(home).join(".local").join("state"))
        });

    (runtime_roots, state_base)
}

/// Directories whose contents determine the set of discovered sockets.
pub fn local_core_directories() -> Vec<PathBuf> {
    let (runtime, state) = scan_roots();
    runtime
        .into_iter()
        .chain(state)
        .map(|base| base.join("herdr-core"))
        .collect()
}

/// Scans local `herdr-core` Unix domain sockets matching `local-core-sockets.ts`:
/// - `$XDG_RUNTIME_DIR/herdr-core/*.sock` (plus `/run/user/<uid>/herdr-core` on Linux)
/// - `$XDG_STATE_HOME/herdr-core/<name>/<name>.sock` (or `~/.local/state/herdr-core/<name>/<name>.sock`)
///
/// Excludes `.holder.` sockets, honors `HC_SESSION`, deduplicates by canonical path keeping the
/// shortest path, and returns sorted paths.
pub fn scan_local_core_sockets() -> Vec<PathBuf> {
    let (runtime, state_base) = scan_roots();
    let mut raw_paths = Vec::new();

    for root in runtime {
        let dir = root.join("herdr-core");
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if is_candidate_socket(&path) {
                    raw_paths.push(path);
                }
            }
        }
    }

    if let Some(base) = state_base {
        let state_dir = base.join("herdr-core");
        if let Ok(entries) = fs::read_dir(&state_dir) {
            for entry in entries.flatten() {
                let Ok(file_type) = entry.file_type() else {
                    continue;
                };
                if !file_type.is_dir() {
                    continue;
                }
                let name = entry.file_name();
                let Some(name_str) = name.to_str() else {
                    continue;
                };
                let candidate = entry.path().join(format!("{name_str}.sock"));
                if is_candidate_socket(&candidate) {
                    raw_paths.push(candidate);
                }
            }
        }
    }

    let session_filter = std::env::var("HC_SESSION")
        .ok()
        .filter(|v| !v.is_empty())
        .map(|s| format!("{s}.sock"));

    let mut by_canonical: BTreeMap<PathBuf, PathBuf> = BTreeMap::new();
    for path in raw_paths {
        if let Some(ref wanted) = session_filter
            && path.file_name().and_then(|n| n.to_str()) != Some(wanted.as_str())
        {
            continue;
        }
        let identity = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
        match by_canonical.get(&identity) {
            Some(existing) if existing.as_os_str().len() <= path.as_os_str().len() => {}
            _ => {
                by_canonical.insert(identity, path);
            }
        }
    }

    let mut sockets: Vec<PathBuf> = by_canonical.into_values().collect();
    sockets.sort();
    sockets
}

fn is_candidate_socket(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let is_sock = path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("sock"));
    if !is_sock || name.contains(".holder.") {
        return false;
    }
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        meta.file_type().is_socket()
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        false
    }
}
