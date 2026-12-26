//! Takes an agent's report: captures the evidence first, then ends the Attempt with it.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use sigo_protocol::runtime::v1::AttemptTerminal;
use sigo_types::report_command::ReportOutcome;
use uuid::Uuid;

use super::{Changes, Commands, Evidence};
use crate::attempts::{Attempts, AttemptsError, Reporting};
use crate::foreman::AttemptTerminalsPort;
use crate::store::BotStore;

/// Together less than the report command waits (`sigo attempt report`): a slow repository costs the
/// evidence, not the report.
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone)]
pub(crate) struct EvidenceCapture {
    pub(crate) attempts: Attempts,
    pub(crate) bots: BotStore,
    pub(crate) state_dir: PathBuf,
    pub(crate) terminals: Option<Arc<dyn AttemptTerminalsPort>>,
}

impl EvidenceCapture {
    /// Ends the Attempt that `token` belongs to with what its agent says. The Bot judges it later.
    pub(crate) async fn report(
        &self,
        token: String,
        outcome: ReportOutcome,
        summary: String,
    ) -> Result<(), AttemptsError> {
        let (attempts, bots, asked) = (self.attempts.clone(), self.bots.clone(), token.clone());
        let (reporting, bot_name) = tokio::task::spawn_blocking(move || {
            let reporting = attempts.reporting(&asked)?;
            let bot = bots.get_bot(reporting.bot.as_str())?;
            Ok::<_, AttemptsError>((reporting, bot.map_or_else(String::new, |bot| bot.name)))
        })
        .await??;
        let _held = self.attempts.hold_for_report(&reporting.attempt);
        let evidence = match outcome {
            ReportOutcome::Done => Some(self.capture(&reporting, bot_name, summary.clone()).await),
            ReportOutcome::GaveUp => None,
        };
        let attempts = self.attempts.clone();
        tokio::task::spawn_blocking(move || attempts.report(&token, summary, evidence)).await?
    }

    async fn capture(&self, reporting: &Reporting, bot_name: String, summary: String) -> Evidence {
        let changes = async {
            let Some(directory) = &reporting.directory else {
                return Changes::NotCaptured {
                    why: "Sigo does not know where this agent works.".to_owned(),
                };
            };
            // A report that comes twice at once must not move the snapshot of the one that counts.
            let name = format!(
                "attempts/{}/end-{}",
                reporting.attempt.as_str(),
                Uuid::new_v4().simple()
            );
            let base = reporting.baseline.clone();
            Changes::since(base, &self.state_dir, directory, &name, CAPTURE_TIMEOUT).await
        };
        let (changes, commands) = tokio::join!(changes, self.commands(reporting, bot_name));
        Evidence {
            summary,
            changes,
            commands,
            checks: Vec::new(),
        }
    }

    async fn commands(&self, reporting: &Reporting, bot_name: String) -> Commands {
        let not_read = |why: String| Commands::NotRead { why };
        let (Some(terminals), Some(label)) = (&self.terminals, &reporting.label) else {
            return not_read("Sigo cannot read this agent's conversation.".to_owned());
        };
        let terminal = AttemptTerminal {
            bot_id: reporting.bot.to_string(),
            bot_name,
            attempt_id: label.as_str().to_owned(),
        };
        let read = terminals.record(terminal, reporting.created_at_ms);
        match tokio::time::timeout(CAPTURE_TIMEOUT, read).await {
            Ok(Ok(record)) => Commands::from_record(record),
            Ok(Err(error)) => not_read(format!("{}.", error.to_string().trim_end_matches('.'))),
            Err(_) => not_read("Reading the agent's conversation took too long.".to_owned()),
        }
    }
}
