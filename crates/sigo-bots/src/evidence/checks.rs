//! What the Bot found for each item of the **Acceptance checklist**. A `Met` cannot be made without
//! something Sigo captured that shows it.

use serde::{Deserialize, Serialize};
use thiserror::Error;

use super::commands::{CommandOutcome, Commands};
use super::{Changes, Evidence};

const MAX_NOTE_CHARS: usize = 1_000;
const NOT_CHECKED: &str = "The Bot did not check this.";

/// What shows a finding. Both name something in the same Delivery evidence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Basis {
    /// The number of a command, from 1.
    Command(usize),
    /// The path of a changed file.
    File(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Finding {
    Met { basis: Basis },
    NotMet { basis: Option<Basis> },
    NotVerified,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ItemCheck {
    /// The item as the agent was given it.
    pub item: String,
    pub finding: Finding,
    /// The Bot's words. Can be empty.
    pub note: String,
}

/// One finding as the model gives it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GivenCheck {
    /// The place in the checklist, from 1.
    pub item: usize,
    pub finding: GivenFinding,
    /// `c1`, `c2` and so on.
    pub command: Option<String>,
    pub file: Option<String>,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum GivenFinding {
    Met,
    NotMet,
    NotVerified,
}

/// Why findings cannot stand. The text tells the model what to do instead.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub(crate) enum CheckRefused {
    #[error("The checklist has {items} items, so there is no item {item}.")]
    NoItem { item: usize, items: usize },
    #[error("Give one finding for item {0}, not several.")]
    Twice(usize),
    #[error(
        "Item {0} cannot be met without something that shows it. Name a command or a changed file \
         from bot_read_result, or say not_verified."
    )]
    NoBasis(usize),
    #[error("Name either a command or a file for item {0}, not both.")]
    TwoBases(usize),
    #[error("This result has no command {0}. Read the commands with bot_read_result.")]
    NoCommand(String),
    #[error("Command {command} {ending}, so it does not show that item {item} is met.")]
    CommandShowsNothing {
        item: usize,
        command: String,
        ending: String,
    },
    #[error("{0} is not among the changed files. Read them with bot_read_result.")]
    NoFile(String),
    #[error("Say in the note what is missing for item {0}.")]
    NoReason(usize),
}

/// Turns what the model found into one check for each of `items`. An item it left out is not
/// verified.
pub(crate) fn judge(
    items: &[&str],
    evidence: &Evidence,
    given: Vec<GivenCheck>,
) -> Result<Vec<ItemCheck>, CheckRefused> {
    let mut found: Vec<Option<ItemCheck>> = vec![None; items.len()];
    for check in given {
        let place = check.item.checked_sub(1);
        let (Some(slot), Some(item)) = (
            place.and_then(|at| found.get_mut(at)),
            place.and_then(|at| items.get(at)),
        ) else {
            return Err(CheckRefused::NoItem {
                item: check.item,
                items: items.len(),
            });
        };
        if slot.is_some() {
            return Err(CheckRefused::Twice(check.item));
        }
        *slot = Some(ItemCheck {
            item: (*item).to_owned(),
            finding: finding(&check, evidence)?,
            note: check.note.trim().chars().take(MAX_NOTE_CHARS).collect(),
        });
    }
    Ok(found
        .into_iter()
        .zip(items)
        .map(|(check, item)| {
            check.unwrap_or_else(|| ItemCheck {
                item: (*item).to_owned(),
                finding: Finding::NotVerified,
                note: NOT_CHECKED.to_owned(),
            })
        })
        .collect())
}

fn finding(check: &GivenCheck, evidence: &Evidence) -> Result<Finding, CheckRefused> {
    let basis = basis(check, evidence)?;
    match check.finding {
        GivenFinding::Met => {
            let basis = basis.ok_or(CheckRefused::NoBasis(check.item))?;
            if let Basis::Command(number) = basis
                && let Some(ran) = evidence.commands.numbered(number)
                && ran.outcome != CommandOutcome::Done
            {
                return Err(CheckRefused::CommandShowsNothing {
                    item: check.item,
                    command: format!("c{number}"),
                    ending: ran.ending(),
                });
            }
            Ok(Finding::Met { basis })
        }
        GivenFinding::NotMet if check.note.trim().is_empty() => {
            Err(CheckRefused::NoReason(check.item))
        }
        GivenFinding::NotMet => Ok(Finding::NotMet { basis }),
        GivenFinding::NotVerified => Ok(Finding::NotVerified),
    }
}

fn basis(check: &GivenCheck, evidence: &Evidence) -> Result<Option<Basis>, CheckRefused> {
    match (&check.command, &check.file) {
        (Some(_), Some(_)) => Err(CheckRefused::TwoBases(check.item)),
        (None, None) => Ok(None),
        (Some(id), None) => {
            let number = id.strip_prefix('c').and_then(|digits| digits.parse().ok());
            number
                .filter(|number| is_known(&evidence.commands, *number))
                .map(|number| Some(Basis::Command(number)))
                .ok_or_else(|| CheckRefused::NoCommand(id.clone()))
        }
        (None, Some(path)) => match &evidence.changes {
            Changes::Captured(changes) if changes.file(path).is_some() => {
                Ok(Some(Basis::File(path.clone())))
            }
            _ => Err(CheckRefused::NoFile(path.clone())),
        },
    }
}

fn is_known(commands: &Commands, number: usize) -> bool {
    commands.numbered(number).is_some()
}

#[cfg(test)]
mod tests {
    use super::super::changes::{CapturedChanges, ChangeKind, ChangedFile};
    use super::super::commands::RanCommand;
    use super::*;

    const ITEMS: [&str; 2] = ["Works in Firefox", "A test covers it"];

    fn evidence() -> Evidence {
        let ran = |command: &str, outcome| RanCommand {
            command: command.to_owned(),
            outcome,
            exit_code: None,
            output: String::new(),
            output_cut: false,
        };
        Evidence {
            summary: "Everything passes, trust me".to_owned(),
            changes: Changes::Captured(CapturedChanges {
                files: vec![ChangedFile {
                    path: "login.rs".to_owned(),
                    previous_path: None,
                    kind: ChangeKind::Modified,
                    lines: Some((1, 1)),
                }],
                ..CapturedChanges::default()
            }),
            commands: Commands::Read {
                list: vec![
                    ran("make test", CommandOutcome::Done),
                    ran("make lint", CommandOutcome::Failed),
                    ran("make slow", CommandOutcome::Unfinished),
                    ran("make gone", CommandOutcome::Interrupted),
                ],
                incomplete: false,
            },
            checks: Vec::new(),
        }
    }

    fn given(checks: serde_json::Value) -> Result<Vec<Finding>, CheckRefused> {
        let given = serde_json::from_value(checks).unwrap();
        let checks = judge(&ITEMS, &evidence(), given)?;
        assert_eq!(
            checks.iter().map(|it| it.item.as_str()).collect::<Vec<_>>(),
            ITEMS
        );
        Ok(checks.into_iter().map(|it| it.finding).collect())
    }

    #[test]
    fn met_needs_something_that_shows_it() {
        let found = given(serde_json::json!([
            { "item": 1, "finding": "met", "command": "c1" },
            { "item": 2, "finding": "met", "file": "login.rs" },
        ]));
        let command = Basis::Command(1);
        let file = Basis::File("login.rs".to_owned());
        assert_eq!(
            found.unwrap(),
            [
                Finding::Met { basis: command },
                Finding::Met { basis: file }
            ]
        );
        for refused in [
            serde_json::json!({ "item": 1, "finding": "met", "note": "The agent says so" }),
            // None of these ended well.
            serde_json::json!({ "item": 1, "finding": "met", "command": "c2" }),
            serde_json::json!({ "item": 1, "finding": "met", "command": "c3" }),
            serde_json::json!({ "item": 1, "finding": "met", "command": "c4" }),
            // None of these is in the evidence.
            serde_json::json!({ "item": 1, "finding": "met", "command": "c5" }),
            serde_json::json!({ "item": 1, "finding": "met", "command": "c0" }),
            serde_json::json!({ "item": 1, "finding": "met", "command": "make test" }),
            serde_json::json!({ "item": 1, "finding": "met", "file": "other.rs" }),
            serde_json::json!({ "item": 1, "finding": "met", "command": "c1", "file": "login.rs" }),
            serde_json::json!({ "item": 3, "finding": "met", "command": "c1" }),
            serde_json::json!({ "item": 0, "finding": "met", "command": "c1" }),
            serde_json::json!({ "item": 1, "finding": "not_met" }),
        ] {
            assert!(given(serde_json::json!([refused])).is_err(), "{refused}");
        }
    }

    #[test]
    fn an_item_nobody_checked_is_not_verified() {
        let found = given(serde_json::json!([
            { "item": 2, "finding": "not_met", "command": "c2", "note": "Lint fails" },
        ]));
        let basis = Some(Basis::Command(2));
        assert_eq!(
            found.unwrap(),
            [Finding::NotVerified, Finding::NotMet { basis }]
        );
        let twice = serde_json::json!([
            { "item": 1, "finding": "not_verified" },
            { "item": 1, "finding": "met", "command": "c1" },
        ]);
        assert_eq!(given(twice), Err(CheckRefused::Twice(1)));
    }
}
