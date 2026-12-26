//! What Sigo tells an agent when it gives it an Attempt.

use sigo_tasks::TaskRequirements;
use sigo_types::report_command::{ReportCommand, ReportOutcome};

/// The whole first message: the Task in the owner's words, then how to report.
pub(super) fn text(task: &TaskRequirements, report: &ReportCommand) -> String {
    let check = if task.description.checklist().is_empty() {
        "check your work against the task above"
    } else {
        "check your work against every `- [ ]` item above"
    };
    let done = report.line(
        ReportOutcome::Done,
        "<what you changed and how you checked it>",
    );
    let gave_up = report.line(ReportOutcome::GaveUp, "<why, and what is missing>");
    format!(
        "Task: {title}

{description}

---

This task comes from Sigo, which waits for your report. To stop without a report leaves the task \
open.

Before you finish, {check}. Then run this command, on its own:

{done}

If you cannot finish the task, run this one instead:

{gave_up}

- Replace only the words in the last quotes, and keep the single quotes. Write a single quote in \
them as '\\''.
- Run it until it says that Sigo has your report. If it prints an error, do what the error says.
- If a sandbox blocks it, ask to run the same command outside the sandbox.
- Do not report before the work is finished. If you need a decision, ask here and do not report.
",
        title = task.title.as_str(),
        description = task.description.as_str(),
    )
}
