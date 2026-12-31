//! Takes an agent's report: captures the evidence first, then ends the Attempt with it.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use sigo_types::report_command::ReportOutcome;
use uuid::Uuid;

use super::{Changes, Commands, Evidence};
use crate::SupervisorProfile;
use crate::attempts::{Attempts, AttemptsError, Reporting};
use crate::terminals::{AttemptTerminalsPort, BotsTerminal};

/// Together less than the report command waits (`sigo attempt report`): a slow repository costs the
/// evidence, not the report.
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone)]
pub struct EvidenceCapture {
    pub attempts: Attempts,
    pub profiles: Arc<dyn SupervisorProfile>,
    pub state_dir: PathBuf,
    pub terminals: Option<Arc<dyn AttemptTerminalsPort>>,
    pub workspace_work: Option<Arc<dyn crate::WorkspaceWorkObserver>>,
}

impl EvidenceCapture {
    /// Ends the Attempt that `token` belongs to with what its agent says. The Bot judges it later.
    pub async fn report(
        &self,
        token: String,
        outcome: ReportOutcome,
        summary: String,
    ) -> Result<(), AttemptsError> {
        let reporting = self.attempts.reporting(&token).await?;
        if reporting.workspace
            && let Some(observer) = &self.workspace_work
        {
            self.attempts
                .reconcile_workspace_work(observer.as_ref(), Some(&reporting.attempt))
                .await?;
        }
        let bot_name = match &reporting.assignee {
            sigo_tasks::LocalAssignee::Person => String::new(),
            sigo_tasks::LocalAssignee::Bot(bot) => self
                .profiles
                .profile(bot)
                .await?
                .map_or_else(String::new, |bot| bot.name),
        };
        let _held = self.attempts.hold_for_report(&reporting.attempt);
        let evidence = match outcome {
            ReportOutcome::Done if reporting.workspace => Some(Evidence {
                summary: summary.clone(),
                changes: Changes::NotCaptured {
                    why: "Workspace work is supervised by a member.".into(),
                },
                commands: Commands::NotRead {
                    why: "Workspace work is supervised by a member.".into(),
                },
                checks: Vec::new(),
                conclusion: String::new(),
            }),
            ReportOutcome::Done => Some(self.capture(&reporting, bot_name, summary.clone()).await),
            ReportOutcome::GaveUp => None,
        };
        self.attempts.report(&token, summary, evidence).await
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
            super::changes::since(base, &self.state_dir, directory, &name, CAPTURE_TIMEOUT).await
        };
        let (changes, commands) = tokio::join!(changes, self.commands(reporting, bot_name));
        Evidence {
            summary,
            changes,
            commands,
            checks: Vec::new(),
            conclusion: String::new(),
        }
    }

    async fn commands(&self, reporting: &Reporting, bot_name: String) -> Commands {
        let not_read = |why: String| Commands::NotRead { why };
        let Some(terminals) = &self.terminals else {
            return not_read("Sigo cannot read this agent's conversation.".to_owned());
        };
        let terminal = BotsTerminal::for_assignee(
            &reporting.assignee,
            &bot_name,
            &reporting.terminal,
            reporting.conversation.clone(),
        );
        let read = terminals.record(terminal, reporting.created_at_ms);
        match tokio::time::timeout(CAPTURE_TIMEOUT, read).await {
            Ok(Ok(record)) => super::commands::from_record(record),
            Ok(Err(error)) => not_read(format!("{}.", error.to_string().trim_end_matches('.'))),
            Err(_) => not_read("Reading the agent's conversation took too long.".to_owned()),
        }
    }
}
