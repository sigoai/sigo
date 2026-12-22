//! Fixture workspaces written under `CARGO_TARGET_TMPDIR`, one directory per test.

use std::cell::RefCell;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};

/// A member manifest with workspace lints; `extra` goes before `[lints]`.
pub(crate) fn crate_manifest(name: &str, extra: &str) -> String {
    format!(
        "[package]\nname = \"{name}\"\nversion.workspace = true\nedition.workspace = true\n{extra}\n[lints]\nworkspace = true\n"
    )
}

/// `[dependencies]` table inheriting each named workspace dependency.
pub(crate) fn dependencies(names: &[&str]) -> String {
    let lines: Vec<String> = names
        .iter()
        .map(|name| format!("{name}.workspace = true"))
        .collect();
    format!("[dependencies]\n{}\n", lines.join("\n"))
}

/// A minimal valid workspace with a `sigo-types` crate under `crates/*`.
pub(crate) struct Fixture {
    root: PathBuf,
    members: RefCell<Vec<String>>,
    workspace_dependencies: RefCell<String>,
}

impl Fixture {
    /// Creates a fresh fixture; `name` must be unique per test so tests can run in parallel.
    pub(crate) fn new(name: &str) -> Self {
        let root = Path::new(env!("CARGO_TARGET_TMPDIR"))
            .join("xtask-fixtures")
            .join(name);
        if root.exists() {
            fs::remove_dir_all(&root).unwrap();
        }
        let fixture = Self {
            root,
            members: RefCell::new(vec!["crates/*".to_owned()]),
            workspace_dependencies: RefCell::new(
                "sigo-types = { version = \"0.1.0\", path = \"crates/sigo-types\" }\n".to_owned(),
            ),
        };
        fixture.write_root_manifest().member("sigo-types", "");
        fixture
    }

    /// Writes (or replaces) one file relative to the fixture root.
    pub(crate) fn write(&self, path: &str, contents: &str) -> &Self {
        let file = self.root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, contents).unwrap();
        self
    }

    /// Adds a library crate under `crates/<name>` with the given manifest tables.
    pub(crate) fn member(&self, name: &str, extra: &str) -> &Self {
        self.write(
            &format!("crates/{name}/Cargo.toml"),
            &crate_manifest(name, extra),
        )
        .write(&format!("crates/{name}/src/lib.rs"), "//! Fixture.\n")
    }

    /// Appends lines to the root manifest's `[workspace.dependencies]`.
    pub(crate) fn workspace_dependencies(&self, lines: &str) -> &Self {
        self.workspace_dependencies.borrow_mut().push_str(lines);
        self.write_root_manifest()
    }

    /// Adds a `members` entry to the root manifest.
    pub(crate) fn workspace_member(&self, member: &str) -> &Self {
        self.members.borrow_mut().push(member.to_owned());
        self.write_root_manifest()
    }

    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    /// Every violation of `rules`, formatted as `path:line: message`.
    pub(crate) fn violations(&self, rules: &[xtask::Rule]) -> Vec<String> {
        xtask::invariants(&self.root, rules)
            .iter()
            .map(ToString::to_string)
            .collect()
    }

    fn write_root_manifest(&self) -> &Self {
        let members: Vec<String> = self
            .members
            .borrow()
            .iter()
            .map(|member| format!("\"{member}\""))
            .collect();
        let manifest = format!(
            "[workspace]\nresolver = \"3\"\nmembers = [{}]\n\n[workspace.package]\nversion = \"0.1.0\"\nedition = \"2024\"\n\n[workspace.lints.clippy]\nunwrap_used = \"deny\"\n\n[workspace.dependencies]\n{}",
            members.join(", "),
            self.workspace_dependencies.borrow()
        );
        self.write("Cargo.toml", &manifest)
    }
}

/// A `Cargo.lock` with one registry entry per `(name, version)`, then one path entry per name in
/// `paths`. Registry entry `i` starts on line `3 + 5 * i`.
pub(crate) fn lock(registry: &[(&str, &str)], paths: &[&str]) -> String {
    let mut text = String::from("version = 4\n\n");
    for (name, version) in registry {
        write!(
            text,
            "[[package]]\nname = \"{name}\"\nversion = \"{version}\"\nsource = \"registry+https://github.com/rust-lang/crates.io-index\"\n\n"
        )
        .unwrap();
    }
    for name in paths {
        write!(
            text,
            "[[package]]\nname = \"{name}\"\nversion = \"0.0.0\"\n\n"
        )
        .unwrap();
    }
    text
}
