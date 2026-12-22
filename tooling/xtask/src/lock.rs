//! `Cargo.lock` files: the root lock and the committed Desktop lock (ADR-0097 section 1).

use std::path::Path;

use toml_edit::Item;

use crate::Violation;
use crate::manifest::Toml;

/// The root workspace lock.
pub(crate) const ROOT_LOCK: &str = "Cargo.lock";
/// The committed lock of the NSH-generated Desktop workspace.
pub(crate) const DESKTOP_LOCK: &str = "apps/desktop/Cargo.lock";
/// The single source of the NSH version; its presence marks the Desktop app.
pub(crate) const NSH_JSON: &str = "apps/desktop/nsh.json";

/// Fix for a Desktop lock entry: re-resolve the generated workspace and copy its lock back.
pub(crate) fn desktop_update_hint(name: &str, from: &str, to: &str) -> String {
    format!(
        "`cargo update --manifest-path apps/desktop/.nsh/rust-describe/Cargo.toml -p {name}{from} --precise {to}` and copy that lock to {DESKTOP_LOCK}"
    )
}

/// A third-party package (one with a `source`) in a lock file.
pub(crate) struct LockedPackage {
    pub(crate) name: String,
    pub(crate) version: String,
    /// Line of its `[[package]]` header.
    pub(crate) line: usize,
}

/// The third-party packages of the lock at `root/path`, in file order.
pub(crate) fn third_party(root: &Path, path: &str) -> Result<Vec<LockedPackage>, Violation> {
    let lock = Toml::load(root, path)?;
    let Some(packages) = lock
        .root()
        .get("package")
        .and_then(Item::as_array_of_tables)
    else {
        return Ok(Vec::new());
    };
    Ok(packages
        .iter()
        .filter(|table| table.contains_key("source"))
        .filter_map(|table| {
            Some(LockedPackage {
                name: table.get("name")?.as_str()?.to_owned(),
                version: table.get("version")?.as_str()?.to_owned(),
                line: lock.line(table.span()),
            })
        })
        .collect())
}
