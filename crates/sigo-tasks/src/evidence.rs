//! The evidence kept with a result. Capturing it and judging the checklist belong to the
//! work on the Task. The Task owns the data, including the agent's untrusted text.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// A commit under a private ref of Sigo.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    /// Where the objects are, also when the directory is gone.
    pub repository: PathBuf,
    pub commit: String,
    pub tree: String,
    pub head: Option<String>,
    pub left_out: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum Changes {
    Captured(CapturedChanges),
    NoRepository,
    /// Says why, as a sentence.
    NotCaptured {
        why: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CapturedChanges {
    /// The commit at the start.
    pub base: String,
    pub end: Snapshot,
    pub files: Vec<ChangedFile>,
    pub total_files: usize,
    pub added: u64,
    pub removed: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChangedFile {
    pub path: String,
    pub previous_path: Option<String>,
    pub kind: ChangeKind,
    /// Lines added and removed. `None` for a file that is not text.
    pub lines: Option<(u32, u32)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum ChangeKind {
    Added,
    Modified,
    Deleted,
    Renamed,
}

impl CapturedChanges {
    pub fn file(&self, path: &str) -> Option<&ChangedFile> {
        self.files.iter().find(|file| file.path == path)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum Commands {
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
pub struct RanCommand {
    pub command: String,
    pub outcome: CommandOutcome,
    pub exit_code: Option<i32>,
    /// The end of the output.
    pub output: String,
    pub output_cut: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum CommandOutcome {
    /// Ended without an error. Not the same as "the check passed".
    Done,
    Failed,
    Interrupted,
    /// Its end is not known.
    Unfinished,
}

impl Commands {
    pub fn list(&self) -> &[RanCommand] {
        match self {
            Self::Read { list, .. } => list,
            Self::NotRead { .. } => &[],
        }
    }

    /// The command with this number, from 1.
    pub fn numbered(&self, number: usize) -> Option<&RanCommand> {
        self.list().get(number.checked_sub(1)?)
    }
}

impl RanCommand {
    /// How it ended, in words.
    pub fn ending(&self) -> String {
        match (self.outcome, self.exit_code) {
            (CommandOutcome::Done, _) => "ran without an error".to_owned(),
            (CommandOutcome::Failed, Some(code)) => format!("failed with exit code {code}"),
            (CommandOutcome::Failed, None) => "failed".to_owned(),
            (CommandOutcome::Interrupted, _) => "was interrupted".to_owned(),
            (CommandOutcome::Unfinished, _) => "has no known end".to_owned(),
        }
    }
}

/// What shows a finding. Both name something in the same Delivery evidence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum Basis {
    /// The number of a command, from 1.
    Command(usize),
    /// The path of a changed file.
    File(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum Finding {
    Met { basis: Basis },
    NotMet { basis: Option<Basis> },
    NotVerified,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ItemCheck {
    /// The item as the agent was given it.
    pub item: String,
    pub finding: Finding,
    /// The Bot's words. Can be empty.
    pub note: String,
}

/// Everything stored about the result of an Attempt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Evidence {
    /// What the agent says. Untrusted text.
    pub summary: String,
    pub changes: Changes,
    pub commands: Commands,
    /// One for each item of the **Acceptance checklist** that the Attempt was given. Empty until the
    /// Bot has checked the result.
    pub checks: Vec<ItemCheck>,
    /// What the result says about what the owner asked, in the words of the Bot that checked it. Empty
    /// until it was presented.
    pub conclusion: String,
    /// All that the Workspace gets of it. `None` on a Local Task, whose result stays here.
    pub published: Option<sigo_types::delivery::Report>,
}
