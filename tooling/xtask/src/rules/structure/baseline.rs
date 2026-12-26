//! Each entry records the exact current count, never spare capacity.

use std::collections::BTreeMap;
use std::path::Path;
use std::process::Command;

use crate::Violation;
use crate::manifest::Toml;

const PATH: &str = "tooling/xtask/structure.toml";
type Key = (String, String);

#[derive(Default)]
pub(super) struct Baseline {
    entries: BTreeMap<Key, (usize, usize)>,
    pub(super) violations: Vec<Violation>,
}

impl Baseline {
    pub(super) fn load(root: &Path) -> Result<Self, Violation> {
        let mut baseline = Self::parse(&Toml::load(root, PATH)?)?;
        if let Some(previous) = committed(root)? {
            for ((group, key), &(count, at)) in &baseline.entries {
                let limit = previous
                    .entries
                    .get(&(group.clone(), key.clone()))
                    .map_or(0, |&(lines, _)| lines);
                if count > limit {
                    baseline.violations.push(Violation::new(PATH, at, format!("{group} entry {key} has {count} lines, committed limit {limit}; remove new entries and split by responsibility (ADR-0103 section 8)")));
                }
            }
        }
        Ok(baseline)
    }

    fn parse(manifest: &Toml) -> Result<Self, Violation> {
        let mut baseline = Self::default();
        for (group, table) in manifest.root() {
            let Some(table) = table
                .as_table()
                .filter(|_| matches!(group, "files" | "functions" | "shells"))
            else {
                return Err(invalid(manifest.key_line(manifest.root(), group)));
            };
            for (key, item) in table {
                let line = manifest.key_line(table, key);
                let entry = item.as_inline_table().ok_or_else(|| invalid(line))?;
                let count = entry
                    .get("lines")
                    .and_then(toml_edit::Value::as_integer)
                    .and_then(|count| usize::try_from(count).ok())
                    .filter(|&count| count > 0)
                    .ok_or_else(|| invalid(line))?;
                let ticket = entry
                    .get("ticket")
                    .and_then(toml_edit::Value::as_str)
                    .and_then(|ticket| ticket.strip_prefix("SIGO-"))
                    .and_then(|number| number.parse::<u32>().ok());
                if entry.len() != 2 || ticket.is_none_or(|n| n == 0) {
                    return Err(invalid(line));
                }
                baseline
                    .entries
                    .insert((group.to_owned(), key.to_owned()), (count, line));
            }
        }
        Ok(baseline)
    }

    pub(super) fn check(
        &mut self,
        group: &str,
        key: &str,
        location: (&str, usize),
        label: &str,
        count: usize,
        limit: usize,
    ) -> bool {
        let entry = self.entries.remove(&(group.to_owned(), key.to_owned()));
        let maximum = entry.map_or(limit, |(lines, _)| lines);
        if count > maximum {
            self.violations.push(Violation::new(location.0, location.1, format!("{label} has {count} production lines, limit {maximum}; split by responsibility (ADR-0103 section 8)")));
        } else if let Some((lines, at)) = entry
            && (count < lines || count <= limit)
        {
            self.violations.push(Violation::new(PATH, at, format!("{label} has {count} production lines, baseline {lines}, limit {limit}; lower the entry to {count} or delete it at or below the limit (ADR-0103 section 8)")));
        }
        entry.is_some()
    }

    pub(super) fn finish(mut self) -> Vec<Violation> {
        for ((group, key), (lines, at)) in self.entries {
            self.violations.push(Violation::new(PATH, at, format!("{group} entry {key} has 0 production lines, baseline {lines}; delete the stale entry (ADR-0103 section 8)")));
        }
        self.violations
    }
}

// A source archive has no Git history. In a checkout, compare with HEAD locally and the
// incoming change's base in CI. A missing file in the base is the initial rollout.
fn committed(root: &Path) -> Result<Option<Baseline>, Violation> {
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
                PATH,
                1,
                format!(
                    "cannot compare with {base}: {error}; fetch the base commit and rerun cargo xtask invariants (ADR-0103 section 8)"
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
    if git(&["ls-tree", base, "--", PATH])?.is_empty() {
        return Ok(None);
    }
    let previous = git(&["show", &format!("{base}:{PATH}")])?;
    Baseline::parse(&Toml::parse(PATH, &previous)?).map(Some)
}

fn invalid(line: usize) -> Violation {
    Violation::new(
        PATH,
        line,
        "expected files, functions or shells with entries of the form { lines = 1001, ticket = \"SIGO-1258\" }; fix the baseline (ADR-0103 section 8)",
    )
}
