use std::io::{self, Read as _};
use std::time::Duration;

use serde::Serialize;
use sigo_host_core::LocalDaemonClient;

use crate::account::build_runtime;
use crate::codes::{ErrorCode, ExitCode};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};

const HELP: &str = "sigo explainer answer --stdin [--checked | --needs-you [--choice <LABEL>]...]";
const TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Serialize)]
struct AnswerReceipt {
    #[serde(rename = "type")]
    record_type: &'static str,
    follow_up_id: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    needs_you: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    checked: bool,
}

pub(crate) fn run(
    needs_you: bool,
    choices: Vec<String>,
    checked: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    match save(needs_you, choices, checked, output) {
        Ok(()) => ExitCode::Success,
        Err(error) => output.failure(&error),
    }
}

fn save(
    needs_you: bool,
    raw_choices: Vec<String>,
    checked: bool,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let mut answer = String::new();
    io::stdin()
        .take(32_001)
        .read_to_string(&mut answer)
        .map_err(|_| {
            CliError::new(
                ErrorCode::Usage,
                "Provide a UTF-8 answer on standard input.",
                HELP,
            )
        })?;
    let trimmed = answer.trim();
    if answer.len() > 32_000 || trimmed.is_empty() || trimmed.encode_utf16().count() > 8000 {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Enter an answer of 1 to 8000 characters.",
            HELP,
        ));
    }
    if checked && needs_you {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Cannot combine --checked with --needs-you.",
            HELP,
        ));
    }
    if raw_choices.len() > 4 {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Provide at most 4 choices.",
            HELP,
        ));
    }
    let mut choices = Vec::with_capacity(raw_choices.len());
    for item in raw_choices {
        let label = item.trim();
        if label.is_empty() || label.encode_utf16().count() > 120 {
            return Err(CliError::new(
                ErrorCode::Usage,
                "Each choice must be 1 to 120 characters.",
                HELP,
            ));
        }
        choices.push(label.to_owned());
    }
    let runtime = build_runtime()?;
    let result = runtime
        .block_on(async {
            let client = LocalDaemonClient::connect(&cli_state_dir(), TIMEOUT).await?;
            let receipt = client
                .answer_explainer(trimmed.to_owned(), needs_you, choices, checked, TIMEOUT)
                .await;
            client.close();
            receipt
        })
        .map_err(|error| {
            CliError::new(
                ErrorCode::Failed,
                error.to_string(),
                "Answer from the assigned terminal.",
            )
        })?;
    output.result(
        &AnswerReceipt {
            record_type: "explainer_answer",
            follow_up_id: result.follow_up_id,
            needs_you,
            checked,
        },
        if needs_you {
            "Clarifying question saved."
        } else if checked {
            "Code check saved."
        } else {
            "Answer saved."
        },
    );
    Ok(())
}
