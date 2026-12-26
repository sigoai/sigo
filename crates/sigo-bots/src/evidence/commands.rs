//! The commands an agent ran, as its own conversation records them.

use serde::{Deserialize, Serialize};
use sigo_protocol::runtime::v1::{AttemptCommandOutcome, AttemptRecord};
use sigo_types::report_command::parse_report_line;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Commands {
    Read {
        /// Oldest first. A command is named by its place: `c1`, `c2` and so on.
        list: Vec<RanCommand>,
        /// Older ones that are not in the list, or may be missing.
        incomplete: bool,
    },
    /// Says why.
    NotRead { why: String },
}

/// All text in it was written by an agent or a tool.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RanCommand {
    pub command: String,
    pub outcome: CommandOutcome,
    pub exit_code: Option<i32>,
    /// The end of the output.
    pub output: String,
    pub output_cut: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum CommandOutcome {
    /// Ended without an error. Not the same as "the check passed".
    Done,
    Failed,
    Interrupted,
    /// Its end is not known.
    Unfinished,
}

impl Commands {
    pub(super) fn from_record(record: AttemptRecord) -> Self {
        let list = record
            .commands
            .into_iter()
            // How the agent reports says nothing about its work.
            .filter(|ran| parse_report_line(ran.command.trim()).is_none())
            .map(|ran| RanCommand {
                outcome: match ran.outcome() {
                    AttemptCommandOutcome::Done => CommandOutcome::Done,
                    AttemptCommandOutcome::Failed => CommandOutcome::Failed,
                    AttemptCommandOutcome::Interrupted => CommandOutcome::Interrupted,
                    AttemptCommandOutcome::Unfinished | AttemptCommandOutcome::Unspecified => {
                        CommandOutcome::Unfinished
                    }
                },
                command: ran.command,
                exit_code: ran.exit_code,
                output: ran.output,
                output_cut: ran.output_cut,
            })
            .collect();
        Self::Read {
            list,
            incomplete: record.commands_left_out > 0 || record.cut_off,
        }
    }

    pub(crate) fn list(&self) -> &[RanCommand] {
        match self {
            Self::Read { list, .. } => list,
            Self::NotRead { .. } => &[],
        }
    }

    /// The command with this number, from 1.
    pub(crate) fn numbered(&self, number: usize) -> Option<&RanCommand> {
        self.list().get(number.checked_sub(1)?)
    }
}

impl RanCommand {
    /// How it ended, in words.
    pub(crate) fn ending(&self) -> String {
        match (self.outcome, self.exit_code) {
            (CommandOutcome::Done, _) => "ran without an error".to_owned(),
            (CommandOutcome::Failed, Some(code)) => format!("failed with exit code {code}"),
            (CommandOutcome::Failed, None) => "failed".to_owned(),
            (CommandOutcome::Interrupted, _) => "was interrupted".to_owned(),
            (CommandOutcome::Unfinished, _) => "has no known end".to_owned(),
        }
    }
}
