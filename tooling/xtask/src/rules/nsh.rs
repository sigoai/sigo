//! `apps/desktop/nsh.json`, the workspace NSH pins and both locks name one NSH version
//! (ADR-0097 section 2). The CLI cache and CI install derive their version from `nsh.json`.

use std::fs;
use std::path::Path;

use toml_edit::Item;

use crate::Violation;
use crate::lock::{DESKTOP_LOCK, NSH_JSON, ROOT_LOCK, desktop_update_hint, third_party};
use crate::manifest::Toml;

pub(crate) fn check(root: &Path) -> Vec<Violation> {
    let manifest = match Toml::load(root, "Cargo.toml") {
        Ok(manifest) => manifest,
        Err(violation) => return vec![violation],
    };
    let pins = workspace_pins(&manifest);
    if pins.is_empty() {
        return Vec::new();
    }
    let version = match pinned_version(root) {
        Ok(version) => version,
        Err(violation) => return vec![violation],
    };
    let requirement = format!("={version}");
    let mut violations: Vec<Violation> = pins
        .into_iter()
        .filter(|pin| pin.requirement != requirement)
        .map(|pin| {
            Violation::new(
                "Cargo.toml",
                pin.line,
                format!(
                    "workspace dependency '{}' requires \"{}\" but {NSH_JSON} pins NSH \"{requirement}\": set it to \"{requirement}\" (ADR-0097 section 2)",
                    pin.name, pin.requirement
                ),
            )
        })
        .collect();
    for lock in [ROOT_LOCK, DESKTOP_LOCK] {
        if !root.join(lock).exists() {
            continue;
        }
        match third_party(root, lock) {
            Ok(packages) => violations.extend(
                packages
                    .into_iter()
                    .filter(|package| is_nsh(&package.name) && package.version != version)
                    .map(|package| {
                        let fix = if lock == ROOT_LOCK {
                            format!("`cargo update -p {} --precise {version}`", package.name)
                        } else {
                            desktop_update_hint(&package.name, "", &version)
                        };
                        Violation::new(
                            lock,
                            package.line,
                            format!(
                                "locks '{}' {} but {NSH_JSON} pins NSH \"{requirement}\": run {fix} (ADR-0097 section 2)",
                                package.name, package.version
                            ),
                        )
                    }),
            ),
            Err(violation) => violations.push(violation),
        }
    }
    violations
}

fn is_nsh(name: &str) -> bool {
    name == "nsh" || name.starts_with("nsh-")
}

/// An NSH crate in the root `[workspace.dependencies]`.
struct Pin {
    name: String,
    requirement: String,
    line: usize,
}

fn workspace_pins(manifest: &Toml) -> Vec<Pin> {
    let Some(table) = manifest
        .root()
        .get("workspace")
        .and_then(|workspace| workspace.get("dependencies"))
        .and_then(Item::as_table_like)
    else {
        return Vec::new();
    };
    table
        .iter()
        .filter(|(name, _)| is_nsh(name))
        .map(|(name, item)| {
            let requirement = item
                .as_str()
                .or_else(|| item.as_table_like()?.get("version")?.as_str())
                .unwrap_or_default();
            Pin {
                name: name.to_owned(),
                requirement: requirement.to_owned(),
                line: manifest.key_line(table, name),
            }
        })
        .collect()
}

/// The `X.Y.Z` of `nsh.json` `"nsh": "=X.Y.Z"`.
fn pinned_version(root: &Path) -> Result<String, Violation> {
    let text = fs::read_to_string(root.join(NSH_JSON)).map_err(|_| {
        Violation::new(
            NSH_JSON,
            1,
            format!(
                "cannot read {NSH_JSON}, the single source of the NSH version, while Cargo.toml pins NSH crates: restore it with \"nsh\": \"=X.Y.Z\" (ADR-0097 section 2)"
            ),
        )
    })?;
    let line = text
        .lines()
        .position(|line| line.trim_start().starts_with("\"nsh\""))
        .map_or(1, |index| index + 1);
    let value: serde_json::Value = serde_json::from_str(&text).map_err(|error| {
        Violation::new(
            NSH_JSON,
            1,
            format!("{NSH_JSON} is not valid JSON: {error}"),
        )
    })?;
    let requirement = value.get("nsh").and_then(serde_json::Value::as_str);
    requirement
        .and_then(|requirement| requirement.strip_prefix('='))
        .filter(|version| is_exact(version))
        .map(str::to_owned)
        .ok_or_else(|| {
            let got = requirement.map_or_else(|| "nothing".to_owned(), |r| format!("\"{r}\""));
            Violation::new(
                NSH_JSON,
                line,
                format!(
                    "\"nsh\" must pin an exact version like \"=0.10.1\", got {got}: set the exact version CI installs (ADR-0097 section 2)"
                ),
            )
        })
}

/// True for `X.Y.Z` with decimal parts.
fn is_exact(version: &str) -> bool {
    let parts: Vec<&str> = version.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
}
