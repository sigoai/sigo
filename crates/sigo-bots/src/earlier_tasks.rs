//! The one conversion of Bot tasks, runs, proofs and delegated answers from before ADR-0103 into
//! **Local Tasks** and **Attempts**, which the migration of `bots.sqlite` runs.

/// Migration 11 of the `bots` namespace. It writes the `task_` tables of `sigo-tasks` too, so those
/// come first.
pub(crate) const MOVE_TO_LOCAL_TASKS: &str = concat!(
    include_str!("earlier_tasks/create.sql"),
    include_str!("earlier_tasks/convert.sql"),
    include_str!("earlier_tasks/bots.sql"),
);

/// `SOUL.md` without the time limit that Sigo wrote into every new one, or `None` when the text of
/// that section is not Sigo's own any more. Nothing stops an agent after two hours (ADR-0104).
pub(crate) fn soul_without_time_limit(soul: &str) -> Option<String> {
    const WRITTEN: &str = "## Default Guardrails\n\n\
        - Merging to main requires explicit human approval.\n\
        - Pause on login, 2FA, or credential prompts.\n";
    const LIMIT: &str = "- Limit each single coding session to at most 2 hours.";
    let start = soul.find(&format!("{WRITTEN}{LIMIT}"))?;
    let (before, rest) = soul.split_at(start + WRITTEN.len());
    let after = &rest[LIMIT.len()..];
    let after = match after.strip_prefix('\n') {
        Some(after) => after,
        None if after.is_empty() => "",
        None => return None,
    };
    let starts_line = start == 0 || soul[..start].ends_with('\n');
    // Another item below it: the owner wrote on in this list.
    let ends_list = after.is_empty() || after.starts_with('\n');
    (starts_line && ends_list).then(|| format!("{before}{after}"))
}

#[cfg(test)]
mod tests;
