//! What was delivered on a Task, as `sigo task view` prints it. The words of the agent and what Sigo
//! recorded stand apart, as on the page of the Task.

use sigo_types::delivery::{Finding, Source};
use sigo_workspace_replica::{TaskDelivery, TaskDeliveryDecision};

use crate::local_state::format_iso_utc_ms;
use crate::workspace::sanitize_display;

/// The newest revision in full, and one line for each earlier one.
pub(super) fn result_text(deliveries: &[TaskDelivery]) -> Vec<String> {
    let Some((current, earlier)) = deliveries.split_first() else {
        return Vec::new();
    };
    let mut lines = vec![format!("Result: {}", standing(current, true))];
    if let Some(TaskDeliveryDecision::ChangesRequested { feedback, .. }) = &current.decision {
        lines.push("Requested changes:".to_owned());
        lines.extend(indented(feedback));
    }
    let report = &current.report;
    let agent = if current.agent_name.is_empty() {
        "the agent".to_owned()
    } else {
        sanitize_display(&current.agent_name)
    };
    lines.push(format!("What {agent} says:"));
    lines.extend(indented(&report.summary));
    let mut findings: Vec<_> = report.findings.iter().collect();
    findings.sort_by_key(|it| match it.finding {
        Finding::NotMet => 0,
        Finding::NotVerified => 1,
        Finding::Met => 2,
    });
    for it in findings {
        let item = sanitize_display(&it.item);
        lines.push(format!("  {}: {item}", it.finding.label()));
        if !it.note.is_empty() {
            lines.extend(indented(&it.note).map(|line| format!("  {line}")));
        }
    }
    for check in &report.checks {
        let name = sanitize_display(&check.name);
        let link = check.url.as_deref().map(sanitize_display);
        let link = link.map_or_else(String::new, |link| format!("  {link}"));
        lines.push(format!("  Check {name}: {}{link}", check.result.label()));
    }
    if let Some(link) = &report.pull_request {
        lines.push(format!("  Pull request: {}", sanitize_display(link)));
    }
    for file in &report.files {
        lines.push(format!("  File: {}", sanitize_display(&file.name)));
    }
    lines.push(format!("What Sigo recorded: {}", source(&report.source)));
    lines.extend(
        earlier
            .iter()
            .map(|it| format!("Earlier: {}", standing(it, false))),
    );
    lines.push(String::new());
    lines
}

/// "r2, waits for a review", with who decided and when.
fn standing(delivery: &TaskDelivery, is_current: bool) -> String {
    let by = |name: &Option<String>, at: i64| {
        let name = name
            .as_deref()
            .map_or_else(|| "a person".to_owned(), sanitize_display);
        format!("{name}, {}", format_iso_utc_ms(at))
    };
    let state = match &delivery.decision {
        Some(TaskDeliveryDecision::Accepted { name, at, .. }) => {
            format!("accepted by {}", by(name, *at))
        }
        Some(TaskDeliveryDecision::ChangesRequested { name, at, .. }) => {
            format!("changes requested by {}", by(name, *at))
        }
        None if delivery.queued => {
            "waits on this computer and is sent when it is online".to_owned()
        }
        None if is_current => "waits for a review".to_owned(),
        None => "superseded".to_owned(),
    };
    format!("r{}, {state}", delivery.revision)
}

fn source(source: &Source) -> String {
    let Source::Recorded {
        branch,
        commit,
        uncommitted,
        total_files,
        added,
        removed,
        ..
    } = source
    else {
        return "nothing".to_owned();
    };
    let mut parts = Vec::new();
    if let Some(branch) = branch {
        parts.push(format!("branch {}", sanitize_display(branch)));
    }
    if let Some(commit) = commit {
        let short: String = commit.chars().take(7).collect();
        parts.push(format!("commit {short}"));
    }
    if *uncommitted {
        parts.push("changes that are not committed".to_owned());
    }
    let files = if *total_files == 1 { "file" } else { "files" };
    parts.push(format!(
        "{total_files} changed {files}, +{added} -{removed}"
    ));
    parts.join(", ")
}

fn indented(text: &str) -> impl Iterator<Item = String> + '_ {
    text.lines().map(|line| {
        format!("  {}", sanitize_display(line))
            .trim_end()
            .to_owned()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn delivery(revision: u32, decision: &serde_json::Value) -> TaskDelivery {
        serde_json::from_value(json!({
            "id": "work", "taskId": "task", "revision": revision, "environmentName": "Mac",
            "agentName": "Codex", "deliveredBy": "ada", "deliveredByName": "Ada", "deliveredAt": 0,
            "summary": "It works.\nI tried it.\u{1b}[2J",
            "findings": [
                { "item": "Opens fast", "finding": "met", "note": "" },
                { "item": "VoiceOver", "finding": "not_verified", "note": "No device." }
            ],
            "checks": [{ "name": "ci-ok", "result": "passed", "url": "https://ci.example/1" }],
            "pullRequest": "https://github.com/acme/app/pull/1", "files": [],
            "source": { "kind": "recorded", "branch": "fix/pay", "commit": "a".repeat(40),
                "uncommitted": false, "files": [], "totalFiles": 1, "added": 3, "removed": 1 },
            "decision": decision
        }))
        .unwrap()
    }

    #[test]
    fn the_newest_revision_is_whole_and_the_others_are_one_line() {
        let asked = json!({ "kind": "changes_requested", "accountId": "ada", "name": "Ada", "at": 0, "feedback": "Keep the word Pay." });
        let text = result_text(&[delivery(2, &json!(null)), delivery(1, &asked)]).join("\n");
        assert_eq!(
            text,
            "Result: r2, waits for a review
What Codex says:
  It works.
  I tried it. [2J
  Not verified: VoiceOver
    No device.
  Met: Opens fast
  Check ci-ok: Passed  https://ci.example/1
  Pull request: https://github.com/acme/app/pull/1
What Sigo recorded: branch fix/pay, commit aaaaaaa, 1 changed file, +3 -1
Earlier: r1, changes requested by Ada, 1970-01-01T00:00:00.000Z
"
        );
        assert_eq!(result_text(&[]), Vec::<String>::new());
    }
}
