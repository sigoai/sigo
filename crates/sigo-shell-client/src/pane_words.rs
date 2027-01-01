//! What was said last in each pane of the Pane overview (design decision 0266). It is read when the overview opens and
//! not kept, so an idle window reads no transcript.

use serde::{Deserialize, Serialize};
use sigo_environment_client::{EnvironmentClient, TerminalsOf};
use sigo_types::id::{EnvironmentId, PaneId};

use crate::slices::{PaneCardSlice, PaneOverviewSlice, PaneRest};

/// Enough to find the last output above the prompt of a shell.
const LINES: u32 = 8;

/// A pane that has any.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneWords {
    pub pane_id: PaneId,
    /// What the person last asked the agent.
    pub asked: Option<String>,
    /// The branch the agent works on now, or the name of its checkout when that is on none.
    pub branch: Option<String>,
    /// The last line that a program without an agent wrote.
    pub last_line: Option<String>,
}

/// Reads them from the Computer of the Space. What cannot be read is left out, as with an older Host daemon: the cards
/// say less, and still lead to their panes.
pub async fn read_pane_words(
    env: &EnvironmentClient,
    environment_id: &EnvironmentId,
    overview: &PaneOverviewSlice,
) -> Vec<PaneWords> {
    let (agents, others): (Vec<_>, Vec<_>) = overview
        .panes
        .iter()
        .filter(|pane| pane.terminal_id.is_some() && pane.core_id.is_some())
        .partition(|pane| pane.is_agent);
    let of = |panes: &[&PaneCardSlice]| TerminalsOf {
        environment_id: environment_id.clone(),
        terminals: panes
            .iter()
            .filter_map(|pane| pane.core_id.clone().zip(pane.terminal_id.clone()))
            .collect(),
    };
    let (of_agents, of_others) = (of(&agents), of(&others));
    let (work, lines) = tokio::join!(
        env.agent_work(&of_agents),
        env.last_lines(&of_others, LINES)
    );
    let work = work.unwrap_or_else(|err| {
        tracing::debug!(%err, "cannot read what the agents work on");
        Vec::new()
    });
    let lines = lines.unwrap_or_else(|err| {
        tracing::debug!(%err, "cannot read the last lines of the terminals");
        Vec::new()
    });
    let work = agents.iter().zip(work).map(|(pane, work)| PaneWords {
        pane_id: pane.pane_id.clone(),
        asked: Some(work.asked).filter(|asked| !asked.is_empty()),
        branch: Some(work.branch).filter(|branch| !branch.is_empty()),
        last_line: None,
    });
    let lines = others.iter().zip(lines).map(|(pane, screen)| PaneWords {
        pane_id: pane.pane_id.clone(),
        asked: None,
        branch: None,
        last_line: last_output(&screen, pane.rest),
    });
    work.chain(lines)
        .filter(|words| {
            words.asked.is_some() || words.branch.is_some() || words.last_line.is_some()
        })
        .collect()
}

/// The prompt that a resting shell waits at says nothing about the pane.
fn last_output(screen: &str, rest: PaneRest) -> Option<String> {
    screen
        .lines()
        .rev()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .nth(usize::from(rest == PaneRest::AtPrompt))
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use sigo_environment_client::FakeHost;

    use super::*;

    fn pane(id: &str, is_agent: bool, rest: PaneRest) -> PaneCardSlice {
        PaneCardSlice {
            pane_id: id.parse().unwrap(),
            core_id: Some("core-1".parse().unwrap()),
            terminal_id: Some(id.parse().unwrap()),
            tab_id: "tab".parse().unwrap(),
            given_name: None,
            title: id.to_owned(),
            cwd: None,
            branch: None,
            file_path: None,
            program_key: None,
            is_agent,
            rest,
            agent_state: None,
            since: None,
            message: None,
            focused: false,
        }
    }

    async fn read(host: &'static str, panes: Vec<PaneCardSlice>) -> Vec<(String, String)> {
        let connected = FakeHost::connect(host).await;
        let overview = PaneOverviewSlice {
            panes,
            ..PaneOverviewSlice::default()
        };
        read_pane_words(
            &connected.client,
            &EnvironmentId::from_static(host),
            &overview,
        )
        .await
        .into_iter()
        .map(|words| {
            let said = words.asked.or(words.last_line).unwrap();
            (words.pane_id.to_string(), said)
        })
        .collect()
    }

    fn said(pane: &str, text: &str) -> (String, String) {
        (pane.to_owned(), text.to_owned())
    }

    #[tokio::test]
    async fn an_agent_has_what_it_was_asked_and_a_terminal_its_last_output() {
        let file = PaneCardSlice {
            terminal_id: None,
            ..pane("file", false, PaneRest::Busy)
        };
        let panes = vec![
            pane("server", false, PaneRest::Busy),
            pane("agent", true, PaneRest::Busy),
            pane("shell", false, PaneRest::AtPrompt),
            pane("quiet", true, PaneRest::Busy),
            file,
        ];
        assert_eq!(
            read("env-1", panes).await,
            [
                said("agent", "asked agent"),
                said("server", "$ server"),
                said("shell", "output of shell"),
            ]
        );
    }

    #[tokio::test]
    async fn an_agent_has_the_branch_it_works_on() {
        let connected = FakeHost::connect("env-1").await;
        let overview = PaneOverviewSlice {
            panes: vec![pane("agent", true, PaneRest::Busy)],
            ..PaneOverviewSlice::default()
        };
        let environment = EnvironmentId::from_static("env-1");
        let words = read_pane_words(&connected.client, &environment, &overview).await;
        assert_eq!(words.first().unwrap().branch.as_deref(), Some("fix/agent"));
    }

    #[tokio::test]
    async fn two_panes_of_one_terminal_say_the_same() {
        let twice = PaneCardSlice {
            pane_id: "again".parse().unwrap(),
            ..pane("server", false, PaneRest::Busy)
        };
        let panes = vec![pane("server", false, PaneRest::Busy), twice];
        assert_eq!(
            read("env-1", panes).await,
            [said("server", "$ server"), said("again", "$ server")]
        );
    }

    #[tokio::test]
    async fn a_program_that_ended_keeps_its_last_line() {
        let ended = pane("build", false, PaneRest::Ended);
        assert_eq!(read("env-1", vec![ended]).await, [said("build", "$ build")]);
    }

    #[tokio::test]
    async fn every_pane_of_a_large_space_is_read() {
        let panes = (0..150)
            .map(|index| pane(&format!("t{index}"), index % 2 == 0, PaneRest::Busy))
            .collect();
        assert_eq!(read("env-1", panes).await.len(), 150);
    }

    #[tokio::test]
    async fn a_host_daemon_that_knows_no_last_question_still_gives_the_lines() {
        let panes = vec![
            pane("agent", true, PaneRest::Busy),
            pane("server", false, PaneRest::Busy),
        ];
        assert_eq!(read("older", panes).await, [said("server", "$ server")]);
    }
}
