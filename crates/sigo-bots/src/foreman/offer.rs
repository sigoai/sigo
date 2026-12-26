//! Looks for running agents whose terminals the owner may want to lend, and offers them on a card.

use std::fmt::Write;

use serde::Deserialize;
use serde_json::Value;
use sigo_types::id::BotId;

use super::state::fence;
use super::terminals::AttemptTerminalsPort;
use super::tools::{ForemanError, MAX_OFFERED, parse};
use crate::attempts::AttemptsError;
use crate::lending::{Found, Offer};
use crate::local_tasks::LocalTaskWork;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Propose {
    terminals: Vec<String>,
}

/// How the model names a terminal.
fn id_of(found: &Found) -> String {
    let terminal = &found.terminal.0;
    format!("{}:{}", terminal.core_id, terminal.terminal_id)
}

async fn find(
    work: &LocalTaskWork,
    terminals: &dyn AttemptTerminalsPort,
) -> Result<Vec<Found>, ForemanError> {
    let agents = terminals.agents().await?;
    let work = work.clone();
    let found = tokio::task::spawn_blocking(move || work.offerable(agents))
        .await
        .map_err(AttemptsError::from)??;
    Ok(found)
}

/// Runs the tool `bot_read_terminals`. Titles are what agents wrote, so the answer is untrusted.
pub(crate) async fn read_terminals(
    work: &LocalTaskWork,
    terminals: &dyn AttemptTerminalsPort,
) -> Result<(String, bool), ForemanError> {
    let mut text = String::new();
    for found in find(work, terminals).await? {
        let facts = &found.facts;
        let _ = write!(
            text,
            "Terminal {}: \"{}\", {} in {}.",
            id_of(&found),
            facts.title,
            facts.agent_name,
            facts.directory
        );
        match found.why_not() {
            Some(why) => {
                let _ = writeln!(text, " It cannot be lent. {why}");
            }
            None => text.push('\n'),
        }
    }
    if text.is_empty() {
        text.push_str("No agent runs in a terminal of the owner.");
    }
    Ok((fence(&text, "sigo:terminals"), true))
}

/// Runs the tool `bot_propose_terminals`. It lends nothing.
pub(crate) async fn propose_terminals(
    work: &LocalTaskWork,
    terminals: &dyn AttemptTerminalsPort,
    bot: &BotId,
    call: &str,
    args: &Value,
) -> Result<(String, bool), ForemanError> {
    let propose: Propose = parse(args)?;
    let known = find(work, terminals).await?;
    let mut offer = Offer::default();
    for id in propose.terminals.iter().take(MAX_OFFERED) {
        let found = known
            .iter()
            .find(|found| id_of(found) == *id)
            .ok_or_else(|| ForemanError::UnknownTerminal(id.clone()))?;
        match found.why_not() {
            None => offer.candidates.push(found.offered()),
            // The card says why, so that the owner does not look for it in vain.
            Some(_) if found.is_remote() => offer
                .remote
                .push((found.facts.title.clone(), found.facts.machine_name.clone())),
            Some(why) => return Err(ForemanError::CannotOffer(id.clone(), why)),
        }
    }
    let count = offer.candidates.len();
    let (work, bot, call) = (work.clone(), bot.clone(), call.to_owned());
    tokio::task::spawn_blocking(move || work.propose(&bot, &call, &offer))
        .await
        .map_err(AttemptsError::from)??;
    Ok((
        match count {
            0 => "The owner sees that no terminal here can be lent, and can start one.",
            _ => {
                "The owner sees the card and chooses. Nothing is lent until then, so do not say \
                 that you look after a terminal."
            }
        }
        .to_owned(),
        false,
    ))
}
