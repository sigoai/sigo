//! Exact per-file counts grouped by boundary and owning crate, with no spare capacity.

use std::collections::BTreeMap;
use std::path::Path;

use crate::Violation;
use crate::manifest::Toml;

const PATH: &str = "tooling/xtask/boundaries.toml";
type Key = (String, String, String);

#[derive(Default)]
pub(super) struct Baseline {
    entries: BTreeMap<Key, (usize, usize)>,
    violations: Vec<Violation>,
}

impl Baseline {
    pub(super) fn load(root: &Path) -> Result<Self, Violation> {
        let mut current = Self::parse(&Toml::load(root, PATH)?)?;
        if let Some(previous) = crate::rules::baseline::committed(root, PATH)? {
            let previous = Self::parse(&previous)?;
            for (key, &(count, line)) in &current.entries {
                let limit = previous.entries.get(key).map_or(0, |&(count, _)| count);
                if count > limit {
                    let (rule, krate, file) = key;
                    current.violations.push(Violation::new(PATH, line, format!(
                        "{rule} in {krate}/{file} has {count} entries, committed limit {limit}; remove new violations and lower the baseline (ADR-0103 section 8)"
                    )));
                }
            }
        }
        Ok(current)
    }

    fn parse(manifest: &Toml) -> Result<Self, Violation> {
        let mut baseline = Self::default();
        for (rule, group) in manifest.root() {
            let group = group
                .as_table()
                .filter(|_| matches!(rule, "unbounded" | "ids" | "blocking" | "wire" | "trailer"))
                .ok_or_else(|| invalid(manifest.key_line(manifest.root(), rule)))?;
            for (krate, files) in group {
                let at = manifest.key_line(group, krate);
                let files = files.as_table().ok_or_else(|| invalid(at))?;
                let ticket = files
                    .get("ticket")
                    .and_then(toml_edit::Item::as_str)
                    .and_then(|ticket| ticket.strip_prefix("SIGO-"))
                    .and_then(|number| number.parse::<u32>().ok());
                if ticket.is_none_or(|number| number == 0) || files.len() < 2 {
                    return Err(invalid(at));
                }
                for (file, item) in files {
                    if file == "ticket" {
                        continue;
                    }
                    let line = manifest.key_line(files, file);
                    let count = item
                        .as_integer()
                        .and_then(|count| usize::try_from(count).ok())
                        .filter(|&count| count > 0)
                        .ok_or_else(|| invalid(line))?;
                    baseline.entries.insert(
                        (rule.to_owned(), krate.to_owned(), file.to_owned()),
                        (count, line),
                    );
                }
            }
        }
        Ok(baseline)
    }

    pub(super) fn check(
        &mut self,
        rule: &str,
        krate: &str,
        file: &str,
        mut findings: Vec<Violation>,
    ) {
        let key = (rule.to_owned(), krate.to_owned(), file.to_owned());
        let count = findings.len();
        let (limit, line) = self.entries.remove(&key).unwrap_or_default();
        if count > limit {
            for finding in &mut findings {
                finding.message = format!(
                    "{rule} has {count} violations in this file, limit {limit}; {}",
                    finding.message
                );
            }
            self.violations.extend(findings);
        } else if count < limit {
            self.violations.push(Violation::new(PATH, line, format!(
                "{rule} in {krate}/{file} has {count} violations, baseline {limit}; lower the entry to {count} (ADR-0103 section 8)"
            )));
        }
    }

    pub(super) fn finish(mut self) -> Vec<Violation> {
        for ((rule, krate, file), (count, line)) in self.entries {
            self.violations.push(Violation::new(PATH, line, format!(
                "{rule} in {krate}/{file} has 0 violations, baseline {count}; delete the stale entry (ADR-0103 section 8)"
            )));
        }
        self.violations
    }
}

fn invalid(line: usize) -> Violation {
    Violation::new(
        PATH,
        line,
        "expected a rule and crate with a SIGO-<number> ticket and positive per-file counts; fix the baseline (ADR-0103 section 8)",
    )
}
