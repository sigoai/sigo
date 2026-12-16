use std::io::{self, Read as _};
use std::time::Duration;

use serde::Serialize;
use sigo_daemon::client::LocalDaemonClient;

use crate::account::build_runtime;
use crate::codes::{ErrorCode, ExitCode};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};

const HELP: &str = "sigo explainer answer --stdin";
const TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Serialize)]
struct AnswerReceipt {
    #[serde(rename = "type")]
    record_type: &'static str,
    follow_up_id: String,
}

pub fn run(output: &mut OutputWriter<'_>) -> ExitCode {
    match save(output) {
        Ok(()) => ExitCode::Success,
        Err(error) => output.failure(&error),
    }
}

fn save(output: &mut OutputWriter<'_>) -> Result<(), CliError> {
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
    let runtime = build_runtime()?;
    let result = runtime
        .block_on(async {
            let client = LocalDaemonClient::connect(&cli_state_dir(), TIMEOUT).await?;
            let receipt = client.answer_explainer(trimmed.to_owned(), TIMEOUT).await;
            client.close();
            receipt
        })
        .map_err(|error| {
            CliError::new(
                ErrorCode::Failed,
                &error.to_string(),
                "Answer from the assigned terminal.",
            )
        })?;
    output.result(
        &AnswerReceipt {
            record_type: "explainer_answer",
            follow_up_id: result.follow_up_id,
        },
        "Answer saved.",
    );
    Ok(())
}
