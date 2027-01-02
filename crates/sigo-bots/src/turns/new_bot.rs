mod start;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sigo_connectors::{ProposalGrant, ProposalGrantResult, ProposalRequest};
use sigo_types::id::{BotId, ModelId, TurnId};
use start::{Start, StartRequest};
use std::io;

use super::{
    BrainToolSpec, DecisionCardView, StoreError, ToolExecutionResult, TurnCommandError, TurnEngine,
    decisions::CardAnswer, store, tools::ExecutedToolOutcome,
};
use crate::{ConversationKind, bots_service::BotDraft, error::BotError, records::BotAvatar};

pub(super) const PROPOSE_BOT: &str = "bot_propose_bot";

pub(super) fn tool() -> BrainToolSpec {
    BrainToolSpec {
        name: PROPOSE_BOT.to_owned(),
        description: "Propose one new Bot on this computer. Ask only for missing information costly to guess, one question at a time, at most three. If clear, propose directly. Give the whole job, including all necessary context, and a one-sentence summary. Omit start to wait for the owner to message it. For immediate work use start.kind now. For a scheduled or repository-triggered job use start.kind routine with one trigger. Use UTC for cron and ask for the time zone if needed. The new Bot can propose a Webhook later. Include only existing Skills needed for the job, by slug. Set modelId only if the owner named a coding plan. Only the owner can create it in Sigo. List only the services its job needs in uses, at the lowest level that does the job. Use read for reading and write only for changes. Choose from the services available for a proposal. If signIn is true, give only connectorId and level. If there are several accounts, ask the owner which one and give its connectionId. If they request changes, propose again. Do not make a second confirmation.".to_owned(),
        parameters: json!({
            "type":"object","additionalProperties":false,
            "properties":{
                "name":{"type":"string","minLength":1,"maxLength":80},
                "summary":{"type":"string","minLength":1,"maxLength":400},
                "responsibility":{"type":"string","minLength":1,"maxLength":2000},
                "skills":{"type":"array","items":{"type":"string","minLength":1,"maxLength":64},"uniqueItems":true},
                "modelId":{"type":"string","enum":["claude-code","codex","antigravity"]},
                "start":start::schema(),
                "uses":{"type":"array","items":{
                    "type":"object","additionalProperties":false,
                    "properties":{
                        "connectorId":{"type":"string","minLength":1,"maxLength":128},
                        "connectionId":{"type":"string","minLength":1,"maxLength":128},
                        "level":{"type":"string","enum":["read","write"]}
                    },
                    "required":["connectorId","level"]
                }}
            },
            "required":["name","summary","responsibility"]
        }),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    name: String,
    summary: String,
    responsibility: String,
    #[serde(default)]
    start: StartRequest,
    #[serde(default)]
    uses: Vec<ProposalRequest>,
    #[serde(default)]
    skills: Vec<String>,
    #[serde(rename = "modelId")]
    model_id: Option<ModelId>,
}

impl Draft {
    fn parse(args: &Value) -> Option<Self> {
        let mut draft = Self::deserialize(args).ok()?;
        let valid = |text: &mut String, max| {
            *text = text.trim().to_owned();
            !text.is_empty()
                && text.encode_utf16().count() <= max
                && !sigo_types::reveal::has_hidden_characters(text)
        };
        let mut seen = std::collections::HashSet::new();
        if draft
            .skills
            .iter()
            .any(|slug| !seen.insert(slug) || slug.is_empty() || slug.len() > 64)
            || !valid(&mut draft.name, 80)
            || !valid(&mut draft.summary, 400)
            || !valid(&mut draft.responsibility, 2000)
            || draft.name.contains(['\n', '\r'])
            || draft.summary.contains(['\n', '\r'])
        {
            return None;
        }
        Some(draft)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Proposal {
    title: String,
    bot_id: BotId,
    name: String,
    avatar: BotAvatar,
    summary: String,
    responsibility: String,
    start: Start,
    uses: Vec<ProposalGrant>,
    skills: Vec<sigo_skills::ProposalSkill>,
    model_id: Option<ModelId>,
    computer: String,
    outside_text: bool,
}

#[derive(Serialize)]
#[serde(
    tag = "decision",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
enum Settled {
    Created {
        bot_id: BotId,
        model_id: Option<ModelId>,
        #[serde(skip_serializing_if = "Option::is_none")]
        needs_sign_in: Option<String>,
    },
    NotNow,
}

#[derive(Deserialize)]
#[serde(
    tag = "decision",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Answer {
    Create {
        model_id: Option<ModelId>,
        #[serde(default)]
        full_text_opened: bool,
    },
    NotNow,
}

fn result(text: &str, is_error: bool) -> ExecutedToolOutcome {
    ExecutedToolOutcome {
        result: ToolExecutionResult {
            text: text.to_owned(),
            is_error,
            details: None,
        },
        activity: Vec::new(),
        documents_updated: false,
        tainted_output: false,
    }
}

#[derive(Debug, thiserror::Error)]
#[error("Bot name already taken")]
struct NameTaken;

fn name_taken(conn: &Connection, name: &str, exclude: Option<&BotId>) -> Result<bool, StoreError> {
    let names = conn
        .prepare("SELECT name FROM bot_bots WHERE id != ?1")?
        .query_map([exclude.map_or("", BotId::as_str)], |r| {
            r.get::<_, String>(0)
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let key = name.to_lowercase();
    Ok(names.iter().any(|name| name.to_lowercase() == key))
}

impl TurnEngine {
    pub(super) async fn propose_bot(
        &self,
        bot: &BotId,
        turn: &TurnId,
        args: &Value,
        tainted: bool,
        kind: ConversationKind,
    ) -> ExecutedToolOutcome {
        if kind != ConversationKind::MAIN {
            return result("Propose a Bot only in Main.", true);
        }
        let Some(draft) = Draft::parse(args) else {
            return result(
                "Give a name of up to 80 characters, a one-sentence summary of up to 400, and the whole job of up to 2000. Choose just one start. Use distinct existing Skill slugs and a ready coding plan if specified. For each service, give connectorId and level (read or write).",
                true,
            );
        };
        let start = match draft.start.validate() {
            Ok(start) => start,
            Err(error) => return result(&error.to_string(), true),
        };
        let Ok(bot_id) = format!("bot_{}", store::short_hex_12()).parse() else {
            return result("Sigo could not prepare this proposal. Try again.", true);
        };
        let uses = if draft.uses.is_empty() {
            Vec::new()
        } else {
            let Some(connectors) = &self.ports.connectors else {
                return result("Choose a signed-in connection on this computer.", true);
            };
            match connectors.resolve_proposal_grants(&draft.uses).await {
                Ok(grants) => grants,
                Err(sigo_connectors::ConnectorsError::InvalidRequest(message)) => {
                    return result(&message, true);
                }
                Err(_) => {
                    return result(
                        "Check the connections on this computer and try again.",
                        true,
                    );
                }
            }
        };
        let seed = uuid::Uuid::new_v4().as_fields().0;
        let mut proposal = Proposal {
            title: format!("Create {}?", draft.name),
            bot_id,
            name: draft.name,
            avatar: BotAvatar {
                seed: seed % 9999 + 1,
                tone: seed % 5 + 1,
            },
            summary: draft.summary,
            responsibility: draft.responsibility,
            start,
            uses,
            skills: Vec::new(),
            model_id: draft.model_id,
            computer: self
                .core
                .environment_name
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "This computer".to_owned()),
            outside_text: tainted,
        };
        let now = self.core.now_ms();
        let owner = bot.clone();
        let turn = turn.clone();
        let skills = self.ports.skills.clone();
        let models = self.ports.model_access.clone();
        if proposal.model_id.is_some()
            && let Some(port) = &models
        {
            port.refresh_host_runtimes(false).await;
        }
        let opened = self
            .core
            .turn_store
            .sqlite()
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let main = crate::store::main_conversation(&tx, &owner)?;
                if name_taken(&tx, &proposal.name, None)? {
                    return Ok(Err("That Bot name is taken. Choose another name and propose again.".to_owned()));
                }
                if let Some(id) = proposal.model_id.as_ref() {
                    let ready = match models {
                        Some(port) => port.proposal_model_ready(&tx, id)?,
                        None => false,
                    };
                    if !ready {
                        return Ok(Err("That model is not ready on this computer. Ask the owner to choose another model.".to_owned()));
                    }
                }
                for slug in draft.skills {
                    let skill = match &skills {
                        Some(port) => port.proposal_skill(&tx, &slug)?,
                        None => None,
                    };
                    let Some(skill) = skill else {
                        return Ok(Err(format!("Skill {slug} is unavailable. Choose an existing Skill and propose again.")));
                    };
                    proposal.skills.push(skill);
                }
                let payload = crate::turn_machine::card_payload_for_turn(json!(proposal), &turn);
                let previous = store::query_cards_by_conversation(&tx, &main)?
                    .into_iter()
                    .find(|card| card.kind == "new_bot" && card.status == "pending");
                let opened = store::open_card_tx(
                    &tx,
                    &owner,
                    &main,
                    "new_bot",
                    proposal.bot_id.as_str(),
                    &payload,
                    None,
                    now,
                )?;
                let replaced = if let Some(old) = previous {
                    tx.execute(
                        "UPDATE bot_decision_cards SET status='superseded', version=version+1,
                     updated_at=?1, settled_at=?1, superseded_by=?2 WHERE id=?3",
                        params![now, opened.card.id.as_str(), old.id.as_str()],
                    )?;
                    store::query_card_by_id(&tx, &old.id)?
                } else {
                    None
                };
                tx.commit()?;
                Ok(Ok((opened, replaced)))
            })
            .await;
        match opened {
            Ok(Ok((opened, replaced))) => {
                if let Some(old) = replaced {
                    self.core.emit_card_updated(&old, &opened.bot);
                }
                self.emit_parked(bot, opened.card_item.as_ref(), &opened.card, &opened.bot)
                    .await;
                result(
                    "The proposal is waiting for the owner in Sigo. End this turn.",
                    false,
                )
            }
            Ok(Err(reason)) => result(&reason, true),
            Err(_) => result("Sigo could not open the proposal. Try again.", true),
        }
    }

    pub(super) async fn answer_new_bot(
        &self,
        card: DecisionCardView,
        version: u32,
        answer: Value,
        by: String,
    ) -> Result<CardAnswer, TurnCommandError> {
        let reject = |reason, detail: &str| CardAnswer::Rejected {
            reason,
            detail: Some(detail.to_owned()),
            card: Some(card.clone()),
        };
        if card.status == "answered" {
            return self.replay_new_bot(card).await;
        }
        if card.status != "pending" {
            return Ok(reject("expired", "This proposal is no longer open."));
        }
        if version != card.version {
            return Ok(reject(
                "conflict",
                "Read the current proposal and try again.",
            ));
        }
        let Ok(answer) = Answer::deserialize(answer) else {
            return Ok(reject("invalid_answer", "Choose Create or Not now."));
        };
        let Ok(proposal) = Proposal::deserialize(&card.payload) else {
            return Ok(reject("invalid_answer", "Ask the Bot to propose again."));
        };
        let now = self.core.now_ms();
        let id = card.id.clone();
        let saved = match answer {
            Answer::NotNow => self
                .core
                .turn_store
                .sqlite()
                .write_async(move |conn| {
                    settle(conn, &id, version, &by, now, &json!(Settled::NotNow))
                })
                .await
                .map_err(BotError::from),
            Answer::Create {
                model_id,
                full_text_opened,
            } => {
                let job = &proposal.responsibility;
                if !full_text_opened && (job.chars().count() > 600 || job.split('\n').count() > 12)
                {
                    return Ok(reject("invalid_answer", "Show the full text to create it."));
                }
                if model_id
                    .as_ref()
                    .is_some_and(|id| sigo_model_access::coding_plan_name(id.as_str()).is_none())
                {
                    return Ok(reject("invalid_answer", "Choose a model on this computer."));
                }
                self.create_proposed_bot(proposal, model_id, id, version, by, now)
                    .await
            }
        };
        let latest = self.core.turn_store.get_decision_card(&card.id).await?;
        let Some(latest) = latest else {
            return Ok(reject("not_found", "Open the conversation again."));
        };
        if latest.status == "answered" {
            let result = self.replay_new_bot(latest).await?;
            if saved.is_ok()
                && let CardAnswer::Answered { bot, card, .. } = &result
            {
                self.core.emit_card_updated(card, bot);
                self.emit_bots_updated().await;
            }
            return Ok(result);
        }
        if latest.status != "pending" {
            return Ok(CardAnswer::Rejected {
                reason: "expired",
                detail: None,
                card: Some(latest),
            });
        }
        let detail = if matches!(
            saved,
            Err(BotError::Store(StoreError::Io(error))) if error
                .get_ref()
                .is_some_and(<dyn std::error::Error + Send + Sync>::is::<NameTaken>)
        ) {
            "That Bot name is taken. Ask for another name or free the name and try again."
        } else {
            "The Bot was not created, and nothing was changed. Check the computer and try again."
        };
        Ok(reject("invalid_answer", detail))
    }

    async fn create_proposed_bot(
        &self,
        proposal: Proposal,
        model_id: Option<ModelId>,
        id: sigo_types::id::DecisionCardId,
        version: u32,
        by: String,
        now: i64,
    ) -> Result<(), BotError> {
        let requested = model_id.or(proposal.model_id);
        let bot = proposal.bot_id;
        let draft = BotDraft {
            name: proposal.name,
            preset: "blank".to_owned(),
            avatar: Some(proposal.avatar),
            responsibility: proposal.responsibility,
            runtime: String::new(),
            agent_driver: String::new(),
            imports: None,
        };
        let opening = proposal.start.opening(&proposal.summary);
        let state_dir = self.core.state_dir.clone();
        let routines = self.ports.routines.clone();
        let instructions = draft.responsibility.clone();
        let dispatch = proposal.start.dispatch(bot.clone());
        let require_wake = dispatch.is_some();
        let connectors = self.ports.connectors.clone();
        let model_access = self.ports.model_access.clone();
        if let Some(port) = &model_access {
            port.refresh_host_runtimes(false).await;
        }
        let skills = self.ports.skills.clone();
        let new_bot = bot.clone();
        let name = draft.name.clone();
        self.core
            .create_bot(bot, draft, opening, move |tx| {
                if name_taken(tx, &name, Some(&new_bot))? {
                    return Err(StoreError::Io(io::Error::other(NameTaken)));
                }
                match proposal.start {
                    Start::OnMessage => {}
                    Start::Now => start::queue_now(tx, &new_bot, now)?,
                    Start::Routine { trigger, .. } => {
                        let routines = routines.ok_or_else(|| io::Error::other("Routines unavailable"))?;
                        routines.insert_bot_proposal_tx(tx, &new_bot, trigger, &name, &instructions, now)?;
                    }
                }
                let selected = match model_access {
                    Some(port) => port.assign_proposal_model(tx, &new_bot, requested.as_ref(), now)?,
                    None => None,
                };
                let mut notices = Vec::new();
                let needs_sign_in = add_services(tx, &new_bot, &name, &proposal.uses, connectors.as_deref(), &mut notices, now)?;
                if selected.is_none() {
                    let text = match requested.as_ref().and_then(|id| sigo_model_access::coding_plan_name(id.as_str())) {
                        Some(name) => format!("{name} is no longer ready. Choose a model in Bot settings."),
                        None => "I need a model. Choose one in Bot settings.".to_owned(),
                    };
                    notices.push(text);
                }
                let missing = match skills {
                    Some(port) => port.bind_proposal_skills_tx(tx, &new_bot, &proposal.skills)?,
                    None => proposal.skills.into_iter().map(|skill| skill.name).collect(),
                };
                for name in missing {
                    notices.push(format!("The Skill {name} is no longer available. Add it in Bot settings."));
                }
                if !notices.is_empty() {
                    let text = notices.join("\n\n");
                    let message = json!({
                        "kind":"assistant_message","turnId":format!("turn_{}",store::short_hex_12()),
                        "parts":[{"id":"reply","kind":"text","text":text}]
                    });
                    store::append_conversation_item_tx(
                        tx, &new_bot, "assistant_message", None, &message, now, Some(&text), true,
                    )?;
                }
                let result = Settled::Created {
                    bot_id: new_bot,
                    model_id: selected,
                    needs_sign_in,
                };
                settle(tx, &id, version, &by, now, &json!(result))?;
                // A crash between commit and dispatch must wake the Host. The database
                // alone decides which work is due, even if commit itself fails.
                if require_wake {
                    sigo_host_state::set_routine_recovery(&state_dir, true)?;
                }
                Ok(())
            })
            .await?;
        if let Some(dispatch) = dispatch {
            dispatch.after_commit(self).await;
        }
        Ok(())
    }

    async fn replay_new_bot(&self, card: DecisionCardView) -> Result<CardAnswer, TurnCommandError> {
        let Some(bot) = self.core.bot_store.get_bot(&card.bot_id).await? else {
            return Ok(CardAnswer::Rejected {
                reason: "not_found",
                detail: None,
                card: None,
            });
        };
        Ok(CardAnswer::Answered {
            card,
            bot: Box::new(bot),
            turn: None,
        })
    }
}

fn add_services(
    tx: &rusqlite::Transaction<'_>,
    bot: &BotId,
    name: &str,
    uses: &[ProposalGrant],
    connectors: Option<&dyn crate::config::ConnectorsPort>,
    notices: &mut Vec<String>,
    now: i64,
) -> Result<Option<String>, StoreError> {
    let mut needs_sign_in = None;
    for (order, grant) in uses.iter().enumerate() {
        let outcome = match &connectors {
            Some(port) => port.grant_proposal_tx(tx, bot, grant, now)?,
            None => ProposalGrantResult::Unavailable,
        };
        match outcome {
            ProposalGrantResult::Granted => continue,
            ProposalGrantResult::Unavailable => {}
            ProposalGrantResult::SignIn { missing, level } => {
                let mut payload = super::connection_waits::card_payload(&missing, name, None)
                    .map_err(io::Error::other)?;
                let fields = payload
                    .as_object_mut()
                    .ok_or_else(|| io::Error::other("Invalid connector card"))?;
                fields.insert("proposalLevel".to_owned(), json!(level));
                fields.insert("proposalOrder".to_owned(), json!(order));
                let intent = super::compute_intent_hash(&json!({
                    "kind": "connector",
                    "botId": bot,
                    "connection": missing.connector_id,
                }));
                store::open_card_tx(
                    tx,
                    bot,
                    &crate::store::main_conversation(tx, bot)?,
                    "connector",
                    &intent,
                    &payload,
                    None,
                    now,
                )?;
                needs_sign_in.get_or_insert(missing.service);
                continue;
            }
        }
        let service = match &grant.account {
            Some(account) => format!("{} ({account})", grant.service),
            None => grant.service.clone(),
        };
        notices.push(format!(
            "I need access to {service}. Check Connectors and turn it on for me."
        ));
    }
    Ok(needs_sign_in)
}

fn settle(
    conn: &Connection,
    id: &sigo_types::id::DecisionCardId,
    version: u32,
    by: &str,
    now: i64,
    answer: &Value,
) -> Result<(), StoreError> {
    let changed = conn.execute(
        "UPDATE bot_decision_cards SET status='answered', version=version+1, answer_json=?1,
         answered_by=?2, updated_at=?3, settled_at=?3
         WHERE id=?4 AND version=?5 AND status='pending'",
        params![answer.to_string(), by, now, id.as_str(), version],
    )?;
    if changed != 1 {
        return Err(StoreError::Io(io::Error::other("Proposal already settled")));
    }
    Ok(())
}
