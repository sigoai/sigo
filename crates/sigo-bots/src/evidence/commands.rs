//! The commands an agent ran, as its own conversation records them.

use sigo_types::report_command::parse_report_line;

use crate::foreman::AgentRecord;

pub(crate) use sigo_tasks::evidence::Commands;
pub use sigo_tasks::evidence::{CommandOutcome, RanCommand};

pub(super) fn from_record(record: AgentRecord) -> Commands {
    let list = record
        .commands
        .into_iter()
        // How the agent reports says nothing about its work.
        .filter(|ran| parse_report_line(ran.command.trim()).is_none())
        .collect();
    Commands::Read {
        list,
        incomplete: record.commands_left_out > 0 || record.cut_off,
    }
}
