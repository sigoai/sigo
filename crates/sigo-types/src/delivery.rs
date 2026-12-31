//! What an agent delivers on a Workspace Task (ADR-0132): the fields of `tasks.deliver` in the sync
//! contract that a report makes.
//!
//! These types are all that can leave the computer with a report. None of them can hold a folder, a
//! command, its output or the text of a change.

use serde::{Deserialize, Serialize};

pub const DELIVER_TASK_MUTATION: &str = "tasks.deliver";
/// Where the files of a report wait below the state directory, each under its attachment ID.
pub const REPORT_FILES_FOLDER: &str = "report-files";

pub const MAX_SUMMARY_CHARS: usize = 10_000;
pub const MAX_CHECKS: usize = 50;
pub const MAX_FILES: usize = 10;
/// Of one file, as the Service takes it.
pub const MAX_FILE_BYTES: usize = 25 * 1024 * 1024;
/// Of all files together: they travel to the Host daemon in one message.
pub const MAX_FILES_BYTES: usize = 50 * 1024 * 1024;
/// Changed files that are named. The totals count all of them.
pub const MAX_CHANGED_FILES: usize = 200;
/// The whole report as JSON. The Service counts characters, so a report within this always fits.
const MAX_REPORT_BYTES: usize = 512 * 1024;
const MAX_FINDINGS: usize = 500;
const MAX_ITEM_CHARS: usize = 2_000;
const MAX_NOTE_CHARS: usize = 2_000;
const MAX_CHECK_NAME_CHARS: usize = 200;
const MAX_LINK_CHARS: usize = 2_000;

/// What the agent says about one item of the **Acceptance checklist**. Nobody has checked it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Finding {
    Met,
    #[serde(alias = "not met")]
    NotMet,
    #[serde(alias = "not verified")]
    NotVerified,
}

impl Finding {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Met => "Met",
            Self::NotMet => "Not met",
            Self::NotVerified => "Not verified",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ItemFinding {
    pub item: String,
    pub finding: Finding,
    /// Why, for everything that is not met or not verified.
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckResult {
    Passed,
    Failed,
    Skipped,
}

impl CheckResult {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Passed => "Passed",
            Self::Failed => "Failed",
            Self::Skipped => "Skipped",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Check {
    pub name: String,
    pub result: CheckResult,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveredFile {
    /// The ID that the attachment gets on the Workspace. Chosen here, so that an upload can be repeated.
    pub id: String,
    pub name: String,
    pub content_type: String,
    pub size: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FileChange {
    Added,
    Modified,
    Deleted,
    Renamed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    /// From the top of the repository.
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_path: Option<String>,
    pub kind: FileChange,
    /// Lines. `None` for a file that is not text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed: Option<u32>,
}

/// What Sigo read itself where the agent worked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Source {
    #[serde(rename_all = "camelCase")]
    Recorded {
        branch: Option<String>,
        commit: Option<String>,
        /// The folder holds changes that are not in `commit`.
        uncommitted: bool,
        files: Vec<ChangedFile>,
        total_files: usize,
        added: u64,
        removed: u64,
    },
    NoRepository,
    NotRecorded,
}

/// What the agent says beside its summary.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Claims {
    pub findings: Vec<ItemFinding>,
    pub checks: Vec<Check>,
    pub pull_request: Option<String>,
}

/// The Published evidence of one Delivery revision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub summary: String,
    pub findings: Vec<ItemFinding>,
    pub checks: Vec<Check>,
    pub pull_request: Option<String>,
    pub files: Vec<DeliveredFile>,
    pub source: Source,
}

/// Why a report cannot be sent as it is. The agent reads this and reports again with the same token.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ReportRefused {
    #[error("No finding for {}. Add one for each.", quoted(.0))]
    Missing(Vec<String>),
    #[error("The Task has no checklist item {}. Copy each item as the Task has it.", quoted(.0))]
    Unknown(Vec<String>),
    #[error("Say in \"note\" why {} is not met or not verified.", quoted(.0))]
    NoReason(Vec<String>),
    #[error("The note for {} is over {MAX_NOTE_CHARS} characters. Shorten it.", quoted(std::slice::from_ref(.0)))]
    LongNote(String),
    #[error(
        "Give each check a name of 1 to {MAX_CHECK_NAME_CHARS} characters, and at most {MAX_CHECKS} checks."
    )]
    BadCheck,
    #[error("{0} is not a link that starts with https://.")]
    BadLink(String),
    #[error("The report is too long. Shorten the notes.")]
    TooLong,
}

/// Names up to five items and counts the others.
fn quoted(items: &[String]) -> String {
    const SHOWN: usize = 5;
    let mut names: Vec<String> = items
        .iter()
        .take(SHOWN)
        .map(|item| format!("\"{item}\""))
        .collect();
    if let Some(more) = items.len().checked_sub(SHOWN).filter(|more| *more > 0) {
        names.push(format!("{more} more"));
    }
    names.join(", ")
}

fn same_words(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_link(link: &str) -> bool {
    link.chars().count() <= MAX_LINK_CHARS
        && link.strip_prefix("https://").is_some_and(|rest| {
            !rest.is_empty()
                && !rest.starts_with('/')
                && !rest.contains(|c: char| c.is_whitespace() || c.is_control())
        })
        // The Service refuses what a browser cannot open, when the agent is long gone.
        && url::Url::parse(link).is_ok()
}

impl Claims {
    /// Checks the claims against the `checklist` that the agent was given, and puts the findings in its
    /// order. Every item needs exactly one finding, and two items with the same words need two.
    pub fn checked(self, checklist: &[&str]) -> Result<Self, ReportRefused> {
        let mut given: Vec<Option<ItemFinding>> = self.findings.into_iter().map(Some).collect();
        let mut findings = Vec::with_capacity(checklist.len());
        let mut missing = Vec::new();
        for item in checklist.iter().take(MAX_FINDINGS) {
            let words = same_words(item);
            let found = given
                .iter_mut()
                .find(|it| it.as_ref().is_some_and(|it| same_words(&it.item) == words));
            match found.and_then(Option::take) {
                Some(found) => findings.push(ItemFinding {
                    item: item.chars().take(MAX_ITEM_CHARS).collect(),
                    note: found.note.trim().to_owned(),
                    ..found
                }),
                None => missing.push((*item).to_owned()),
            }
        }
        let unknown: Vec<String> = given.into_iter().flatten().map(|it| it.item).collect();
        if !unknown.is_empty() {
            return Err(ReportRefused::Unknown(unknown));
        }
        if !missing.is_empty() {
            return Err(ReportRefused::Missing(missing));
        }
        let unexplained: Vec<String> = findings
            .iter()
            .filter(|it| it.finding != Finding::Met && it.note.is_empty())
            .map(|it| it.item.clone())
            .collect();
        if !unexplained.is_empty() {
            return Err(ReportRefused::NoReason(unexplained));
        }
        if let Some(long) = findings
            .iter()
            .find(|it| it.note.chars().count() > MAX_NOTE_CHARS)
        {
            return Err(ReportRefused::LongNote(long.item.clone()));
        }
        let fits = |name: &str| (1..=MAX_CHECK_NAME_CHARS).contains(&name.trim().chars().count());
        if self.checks.len() > MAX_CHECKS || !self.checks.iter().all(|it| fits(&it.name)) {
            return Err(ReportRefused::BadCheck);
        }
        let links = self.checks.iter().filter_map(|it| it.url.as_ref());
        if let Some(bad) = links.chain(&self.pull_request).find(|link| !is_link(link)) {
            return Err(ReportRefused::BadLink(bad.clone()));
        }
        Ok(Self { findings, ..self })
    }
}

impl Report {
    /// Refuses what the Service would not take. The size of `json` is the one of this report.
    pub fn check_size(json: &str) -> Result<(), ReportRefused> {
        if json.len() > MAX_REPORT_BYTES {
            return Err(ReportRefused::TooLong);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(item: &str, finding: Finding, note: &str) -> ItemFinding {
        ItemFinding {
            item: item.to_owned(),
            finding,
            note: note.to_owned(),
        }
    }

    fn checked(findings: Vec<ItemFinding>, checklist: &[&str]) -> Result<Vec<ItemFinding>, String> {
        let claims = Claims {
            findings,
            ..Claims::default()
        };
        let checked = claims.checked(checklist);
        checked.map(|it| it.findings).map_err(|it| it.to_string())
    }

    #[test]
    fn findings_come_in_the_order_of_the_checklist() {
        let found = checked(
            vec![
                said("B", Finding::NotVerified, " No device. "),
                said("A  with room", Finding::Met, ""),
            ],
            &["A with room", "B"],
        );
        assert_eq!(
            found.unwrap(),
            [
                said("A with room", Finding::Met, ""),
                said("B", Finding::NotVerified, "No device."),
            ]
        );
    }

    #[test]
    fn a_missing_an_unknown_and_an_unexplained_item_are_named() {
        let refused = |findings, list: &[&str]| checked(findings, list).unwrap_err();
        assert_eq!(
            refused(vec![said("A", Finding::Met, "")], &["A", "B", "C"]),
            "No finding for \"B\", \"C\". Add one for each."
        );
        assert!(
            refused(vec![said("X", Finding::Met, "")], &["A"]).contains("no checklist item \"X\"")
        );
        assert!(
            refused(vec![said("A", Finding::NotMet, " ")], &["A"]).contains("why \"A\" is not met")
        );
        // The same words twice are two items.
        assert!(
            refused(vec![said("A", Finding::Met, "")], &["A", "A"])
                .contains("No finding for \"A\"")
        );
        assert!(
            refused(
                vec![said("A", Finding::Met, ""), said("A", Finding::Met, "")],
                &["A"]
            )
            .contains("no checklist item")
        );
        let many: Vec<String> = (0..7).map(|n| format!("i{n}")).collect();
        let many: Vec<&str> = many.iter().map(String::as_str).collect();
        assert!(refused(Vec::new(), &many).contains("\"i4\", 2 more"));
    }

    #[test]
    fn only_links_to_the_web_are_taken() {
        for (link, ok) in [
            ("https://github.com/acme/checkout/pull/12", true),
            ("http://github.com/x", false),
            ("https://", false),
            ("https:///etc/passwd", false),
            ("https://<host>/pull/1", false),
            ("https://host:99999/", false),
            ("https://[x", false),
            ("https://a%zz/", false),
            ("file:///etc/passwd", false),
            ("https://a b", false),
        ] {
            let claims = Claims {
                pull_request: Some(link.to_owned()),
                ..Claims::default()
            };
            assert_eq!(claims.checked(&[]).is_ok(), ok, "{link}");
        }
    }

    #[test]
    fn the_words_of_the_review_card_are_read_too() {
        let read = |text: &str| serde_json::from_str::<Finding>(text).unwrap();
        assert_eq!(read("\"not met\""), Finding::NotMet);
        assert_eq!(read("\"not_verified\""), Finding::NotVerified);
        assert_eq!(
            serde_json::to_string(&Finding::NotMet).unwrap(),
            "\"not_met\""
        );
    }
}
