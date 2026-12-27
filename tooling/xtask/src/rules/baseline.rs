//! Compare ratchets with the committed version of the same file.

use std::path::Path;
use std::process::Command;

use crate::Violation;
use crate::manifest::Toml;

// A source archive has no Git history. In a checkout, compare with HEAD locally and the
// incoming change's base in CI. A missing file in the base is the initial rollout.
pub(super) fn committed(root: &Path, path: &str) -> Result<Option<Toml>, Violation> {
    if !root.join(".git").exists() {
        return Ok(None);
    }
    let base = if std::env::var_os("GITHUB_WORKSPACE")
        .as_deref()
        .is_some_and(|workspace| Path::new(workspace) == root)
    {
        std::env::var("SIGO_RUST_BASELINE_BASE")
            .ok()
            .filter(|base| !base.is_empty())
    } else {
        None
    };
    let base = base.as_deref().unwrap_or("HEAD");
    let git = |args: &[&str]| {
        let failure = |error| {
            Violation::new(
                path,
                1,
                format!(
                    "cannot compare with {base}: {error}; fetch the base commit and rerun cargo xtask invariants (ADR-0107 section 8)"
                ),
            )
        };
        let output = Command::new("git")
            .current_dir(root)
            .args(args)
            .output()
            .map_err(|error| failure(error.to_string()))?;
        if !output.status.success() {
            return Err(failure(
                String::from_utf8_lossy(&output.stderr).trim().to_owned(),
            ));
        }
        String::from_utf8(output.stdout).map_err(|error| failure(error.to_string()))
    };
    if git(&["ls-tree", base, "--", path])?.is_empty() {
        return Ok(None);
    }
    let previous = git(&["show", &format!("{base}:{path}")])?;
    Toml::parse(path, &previous).map(Some)
}
