//! The report of an agent as `sigo attempt report` sends it.

use sigo_protocol::bots::v1::{
    AttemptReportCheckResult, AttemptReportDetails, AttemptReportFile, AttemptReportFindingKind,
    AttemptReportOutcome, ReportAttemptRequest,
};
use sigo_rpc::Trailer;
use sigo_types::delivery::{
    Check, CheckResult, Claims, Finding, ItemFinding, MAX_FILE_BYTES, MAX_FILES, MAX_FILES_BYTES,
};
use sigo_types::report_command::ReportOutcome;

use super::invalid_request;
use crate::evidence::{Handed, HandedFile};

const MAX_REPORT_SUMMARY_CHARS: usize = 8_000;

/// The outcome and the trimmed summary of a report.
pub(crate) fn read_report(
    request: &ReportAttemptRequest,
) -> Result<(ReportOutcome, String), Trailer> {
    let outcome = match request.outcome() {
        AttemptReportOutcome::Done => ReportOutcome::Done,
        AttemptReportOutcome::GaveUp => ReportOutcome::GaveUp,
        AttemptReportOutcome::Unspecified => {
            return Err(invalid_request("Say whether the work is done or given up."));
        }
    };
    let summary = request.summary.trim();
    if summary.is_empty() || summary.chars().count() > MAX_REPORT_SUMMARY_CHARS {
        return Err(invalid_request(format!(
            "Write a summary of 1 to {MAX_REPORT_SUMMARY_CHARS} characters."
        )));
    }
    Ok((outcome, summary.to_owned()))
}

/// What an agent hands in beside its summary. Its meaning is checked against the Task later.
pub(crate) fn read_handed(details: AttemptReportDetails) -> Result<Handed, Trailer> {
    let AttemptReportDetails {
        findings,
        checks,
        pull_request,
        files,
    } = details;
    let findings = findings
        .into_iter()
        .map(|it| {
            let finding = match it.finding() {
                AttemptReportFindingKind::Met => Finding::Met,
                AttemptReportFindingKind::NotMet => Finding::NotMet,
                AttemptReportFindingKind::NotVerified => Finding::NotVerified,
                AttemptReportFindingKind::Unspecified => {
                    return Err(invalid_request(
                        "Say for each item whether it is met, not met or not verified.",
                    ));
                }
            };
            Ok(ItemFinding {
                finding,
                item: it.item,
                note: it.note,
            })
        })
        .collect::<Result<_, Trailer>>()?;
    let checks = checks
        .into_iter()
        .map(|it| {
            let result = match it.result() {
                AttemptReportCheckResult::Passed => CheckResult::Passed,
                AttemptReportCheckResult::Failed => CheckResult::Failed,
                AttemptReportCheckResult::Skipped => CheckResult::Skipped,
                AttemptReportCheckResult::Unspecified => {
                    return Err(invalid_request(
                        "Say for each check whether it passed, failed or was skipped.",
                    ));
                }
            };
            Ok(Check {
                result,
                name: it.name.trim().to_owned(),
                url: it.url,
            })
        })
        .collect::<Result<_, Trailer>>()?;
    let bytes: usize = files.iter().map(|file| file.content.len()).sum();
    let fits = |file: &AttemptReportFile| {
        !file.name.is_empty() && (1..=MAX_FILE_BYTES).contains(&file.content.len())
    };
    if files.len() > MAX_FILES || bytes > MAX_FILES_BYTES || !files.iter().all(fits) {
        return Err(invalid_request(
            "A report takes up to 10 files of up to 25 MB each, and 50 MB together.",
        ));
    }
    Ok(Handed {
        claims: Claims {
            findings,
            checks,
            pull_request,
        },
        files: files
            .into_iter()
            .map(|file| HandedFile {
                name: file.name,
                content_type: file.content_type,
                content: file.content,
            })
            .collect(),
    })
}
