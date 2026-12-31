//! What `sigo attempt report --from` reads, and the example of it that `sigo task start` prints
//! (ADR-0132). Both are made here, so that the example is always what the command takes.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::json;
use sigo_protocol::bots::v1::{
    AttemptReportCheck, AttemptReportCheckResult, AttemptReportDetails, AttemptReportFile,
    AttemptReportFinding, AttemptReportFindingKind,
};
use sigo_types::delivery::{Check, CheckResult, Finding, ItemFinding, MAX_FILES, MAX_FILES_BYTES};
use sigo_types::report_command::{ReportCommand, ReportOutcome};

use crate::codes::ErrorCode;
use crate::output::CliError;
use crate::task::{content_type, read_attached_files, read_text};

const HELP: &str = "sigo attempt report --help";
/// The Service keeps up to 512 KB of a report.
const MAX_REPORT_UNITS: usize = 512 * 1024;
const NOTE: &str = "<why, when it is not met or not verified>";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReportFile {
    #[serde(default)]
    checklist: Vec<ItemFinding>,
    #[serde(default)]
    checks: Vec<Check>,
    #[serde(default)]
    pull_request: Option<String>,
    /// Paths, from the directory in which the command runs.
    #[serde(default)]
    files: Vec<PathBuf>,
}

/// Reads the report from a file, or from stdin for `-`, and every file that it names.
pub(crate) fn read_report(path: &Path) -> Result<AttemptReportDetails, CliError> {
    let usage = |message: String| {
        CliError::new(
            ErrorCode::Usage,
            format!("Not reported. {message}"),
            "Correct the report and run the same command again.",
        )
    };
    let text = read_text(path, MAX_REPORT_UNITS).ok_or_else(|| {
        usage("Give --from a UTF-8 file with JSON, or - to read it from stdin.".to_owned())
    })?;
    let report: ReportFile = serde_json::from_str(&text)
        .map_err(|error| usage(format!("The report is not in the expected form: {error}.")))?;
    if report.files.len() > MAX_FILES {
        return Err(usage(format!("A report takes up to {MAX_FILES} files.")));
    }
    let files = read_attached_files(&report.files, HELP)?;
    if files.iter().map(|file| file.content.len()).sum::<usize>() > MAX_FILES_BYTES {
        return Err(usage("The files are over 50 MB together.".to_owned()));
    }
    Ok(AttemptReportDetails {
        findings: report
            .checklist
            .into_iter()
            .map(|it| AttemptReportFinding {
                item: it.item,
                finding: match it.finding {
                    Finding::Met => AttemptReportFindingKind::Met,
                    Finding::NotMet => AttemptReportFindingKind::NotMet,
                    Finding::NotVerified => AttemptReportFindingKind::NotVerified,
                }
                .into(),
                note: it.note,
            })
            .collect(),
        checks: report
            .checks
            .into_iter()
            .map(|it| AttemptReportCheck {
                name: it.name,
                result: match it.result {
                    CheckResult::Passed => AttemptReportCheckResult::Passed,
                    CheckResult::Failed => AttemptReportCheckResult::Failed,
                    CheckResult::Skipped => AttemptReportCheckResult::Skipped,
                }
                .into(),
                url: it.url,
            })
            .collect(),
        pull_request: report.pull_request,
        files: files
            .into_iter()
            .map(|file| AttemptReportFile {
                content_type: content_type(&file.name).to_owned(),
                name: file.name,
                content: file.content,
            })
            .collect(),
    })
}

/// The whole command with a report to fill in. The items are the ones that the report has to answer.
pub(crate) fn report_line(report: &ReportCommand, checklist: &[String]) -> String {
    let done = report.line(
        ReportOutcome::Done,
        "<what you changed and how you checked it>",
    );
    format!("{done} --from - <<'REPORT'\n{}\nREPORT", example(checklist))
}

fn example(checklist: &[String]) -> String {
    let mut text = "{\n  \"checklist\": [".to_owned();
    for (index, item) in checklist.iter().enumerate() {
        // By hand, because the item belongs first and `json!` sorts its fields.
        let item = json!(item);
        let comma = if index + 1 < checklist.len() { "," } else { "" };
        let _ = write!(
            text,
            "\n    {{ \"item\": {item}, \"finding\": \"<met, not met or not verified>\", \"note\": \"{NOTE}\" }}{comma}"
        );
    }
    text.push_str(if checklist.is_empty() {
        "],\n"
    } else {
        "\n  ],\n"
    });
    text.push_str(
        r#"  "checks": [
    { "name": "<command or job>", "result": "<passed, failed or skipped>", "url": "https://..." }
  ],
  "pullRequest": "https://...",
  "files": ["<path of a picture or a recording>"]
}"#,
    );
    text
}

/// How the agent of a Workspace Task ends its work. It is all that the agent is told, so no skill has
/// to repeat it.
pub(crate) fn instructions(report: &ReportCommand, checklist: &[String]) -> String {
    let check = if checklist.is_empty() {
        "check your work against the Task above"
    } else {
        "check your work against every item of its checklist"
    };
    let gave_up = report.line(ReportOutcome::GaveUp, "<why, and what is missing>");
    let answer = if checklist.is_empty() {
        ""
    } else {
        "- Give every item of \"checklist\" one finding, and keep its words as they are. Say \"met\" only for \
what you checked. For \"not met\" and \"not verified\", \"note\" says why. A person reads both and decides.\n"
    };
    format!(
        "Before you finish, {check}. Then fill in this command and run it on its own:

{done}

If you cannot finish the Task, run this one instead:

{gave_up}

{answer}\
- \"checks\", \"pullRequest\" and \"files\" are optional. Leave out what you do not have. Links start with \
https. Files are up to {MAX_FILES} paths, 25 MB each.
- In the last single quotes, write a single quote as '\\''. Instead of stdin, --from also takes the path of \
a JSON file.
- Everyone in the Workspace can read the report. Leave out secrets and private paths.
- Run it until it says that Sigo has your report. If it prints an error, correct what the error names and \
run the same command again. It also works offline.
- If a sandbox blocks it, ask to run the same command outside the sandbox.
- Do not report before the work is finished. If you need a decision, ask here and do not report.
",
        done = report_line(report, checklist),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str) -> Result<AttemptReportDetails, CliError> {
        let path = std::env::temp_dir().join(format!("sigo-report-{}.json", uuid::Uuid::new_v4()));
        std::fs::write(&path, text).unwrap();
        let read = read_report(&path);
        std::fs::remove_file(path).unwrap();
        read
    }

    #[test]
    fn the_printed_example_is_what_the_command_reads_once_it_is_filled_in() {
        let items = ["It's \"fast\"".to_owned(), "B".to_owned()];
        let filled = example(&items)
            .replace("<met, not met or not verified>", "not verified")
            .replace("<passed, failed or skipped>", "passed")
            .replace("\"<path of a picture or a recording>\"", "");
        let details = read(&filled).unwrap();
        assert_eq!(
            details
                .findings
                .iter()
                .map(|it| it.item.as_str())
                .collect::<Vec<_>>(),
            ["It's \"fast\"", "B"]
        );
        assert_eq!(
            details.findings[0].finding(),
            AttemptReportFindingKind::NotVerified
        );
        assert_eq!(details.checks[0].url.as_deref(), Some("https://..."));
        // Nothing that was left as it is can pass for an answer.
        assert!(read(&example(&items)).is_err());
        assert_eq!(read("{}").unwrap(), AttemptReportDetails::default());
    }

    #[test]
    fn a_report_that_cannot_be_read_names_what_is_wrong() {
        for (text, named) in [
            ("not json", "expected"),
            (r#"{ "checklists": [] }"#, "checklists"),
            (
                r#"{ "checklist": [{ "item": "A", "finding": "done" }] }"#,
                "done",
            ),
            (r#"{ "files": ["/no/such/file.png"] }"#, "/no/such/file.png"),
        ] {
            let error = read(text).unwrap_err();
            assert_eq!(error.code, ErrorCode::Usage);
            assert!(error.message.contains(named), "{}", error.message);
        }
    }
}
