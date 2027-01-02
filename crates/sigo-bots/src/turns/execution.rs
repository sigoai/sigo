use super::attachment_text::{self, READ_ATTACHMENT};
use super::connection_waits::REQUEST_CONNECTION;
use super::connector_calls::{CALL_TOOL, SEARCH_TOOLS, connector_tool_specs};
use super::conversation_tools::{NAME_CONVERSATION, READ_CONVERSATIONS, RECALL, read_tool};
use super::memory_tool::UPDATE_MEMORY;
use super::{
    AsyncMutex, AutomationError, BotConversationItem, BotSummary, BrainMessage, BrainToolSpec,
    DecisionCardView, McpToolCallResult, ModelToolCall, ToolCallFlow, ToolEffect,
    ToolExecutionResult, ToolIdempotencyRecord, TurnContextError, TurnEngine, TurnReply, Value,
    bot_item_to_json, builtin_tool_specs, execute_builtin_tool, render_compaction_mirror_section,
    tool_effect_for_name, tools,
};
use crate::foreman;
use crate::{ConversationKind, OutsideAccess};
use serde::Deserialize;
use sigo_types::id::{BotId, ConversationId, ToolCallId, TurnId};

/// The display text is kept separate from quoted words. A later turn needs the same trust
/// boundary as the original prompt, even after a restart.
fn history_text(item: BotConversationItem) -> String {
    let Ok(payload) = serde_json::from_str::<Value>(&item.payload_json) else {
        return item.text;
    };
    if let Some(quote) = payload.get("quote").and_then(Value::as_str) {
        let wrapped = super::wrap_untrusted_content(quote, Some(super::taint::QUOTED_MESSAGE));
        return format!("{}\n{}", item.text, wrapped.wrapped);
    }
    if let Some(crate::MessageSource::Untrusted { label }) = payload
        .get("source")
        .and_then(|source| crate::MessageSource::deserialize(source).ok())
    {
        let text = payload
            .get("speaker")
            .and_then(Value::as_str)
            .map(|speaker| format!("{speaker}: {}", item.text));
        return super::wrap_untrusted_content(text.as_deref().unwrap_or(&item.text), Some(&label))
            .wrapped;
    }
    item.text
}

fn history_message(mut item: BotConversationItem, kind: ConversationKind) -> BrainMessage {
    let attachments = std::mem::take(&mut item.attachments);
    let skipped_attachments = std::mem::take(&mut item.skipped_attachments);
    BrainMessage {
        attachments,
        skipped_attachments,
        outside: kind.is_outside(),
        ..BrainMessage::new("user", history_text(item))
    }
}

impl TurnEngine {
    #[expect(
        clippy::too_many_arguments,
        reason = "the execution path binds the tool call and its conversation"
    )]
    pub(super) async fn execute_registered_tool(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        call_id: &ToolCallId,
        tool_name: &str,
        args: &Value,
        tainted: bool,
        kind: ConversationKind,
    ) -> tools::ExecutedToolOutcome {
        if kind.is_routine() && tool_name.starts_with("propose_routine_") {
            return tools::ExecutedToolOutcome {
                result: ToolExecutionResult {
                    text: "Ask the owner to manage Routines in Main.".to_owned(),
                    is_error: true,
                    details: None,
                },
                activity: Vec::new(),
                documents_updated: false,
                tainted_output: false,
            };
        }
        if tool_name == "routine_nothing_to_report" {
            let (text, is_error) = match self.core.turn_store.quiet_routine(turn_id).await {
                Ok(true) => ("End this turn without a report.", false),
                Ok(false) => (
                    "Only the initial Routine turn can end without a report. Answer the owner.",
                    true,
                ),
                Err(_) => ("Sigo could not save this choice. Try again.", true),
            };
            return tools::ExecutedToolOutcome {
                result: ToolExecutionResult {
                    text: text.to_owned(),
                    is_error,
                    details: None,
                },
                activity: Vec::new(),
                documents_updated: false,
                tainted_output: false,
            };
        }
        if tool_name == super::reply::DECIDE_REPLY {
            return self.decide_reply(turn_id, args).await;
        }
        if tool_name == UPDATE_MEMORY {
            return self.update_memory(bot_id, turn_id, args, tainted).await;
        }
        if tool_name == NAME_CONVERSATION {
            return self
                .name_conversation(bot_id, turn_id, args, tainted, kind)
                .await;
        }
        if tool_name == READ_CONVERSATIONS {
            return self.read_conversations(bot_id, turn_id, args, kind).await;
        }
        if tool_name == READ_ATTACHMENT {
            return self.read_attachment(bot_id, turn_id, args).await;
        }
        if tool_name == super::new_bot::PROPOSE_BOT {
            return self.propose_bot(bot_id, turn_id, args, tainted, kind).await;
        }
        if tool_name == super::questions::ASK_OWNER {
            return self.ask_owner(bot_id, turn_id, args, kind).await;
        }
        if tool_name == super::proposals::PROPOSE_TASK {
            return Box::pin(self.propose_task(bot_id, turn_id, args, kind)).await;
        }
        if matches!(tool_name, "read_skill" | "save_skill") {
            let Some(skills) = self.ports.skills.as_ref() else {
                return tools::ExecutedToolOutcome {
                    result: ToolExecutionResult {
                        text: format!("Skills service is unavailable for tool \"{tool_name}\"."),
                        is_error: true,
                        details: None,
                    },
                    activity: Vec::new(),
                    documents_updated: false,
                    tainted_output: false,
                };
            };
            let out = if tool_name == "read_skill" {
                skills.execute_read_skill(bot_id, args).await
            } else {
                skills
                    .execute_save_skill(bot_id, turn_id, tainted, args)
                    .await
            };
            return tools::ExecutedToolOutcome {
                result: ToolExecutionResult {
                    text: out.result.text,
                    is_error: out.result.is_error,
                    details: out.result.details,
                },
                activity: out.activity_receipt.into_iter().collect(),
                documents_updated: false,
                tainted_output: out.tainted_output,
            };
        }
        if matches!(
            tool_name,
            "bot_read_tasks" | "bot_read_result" | "bot_read_terminals"
        ) || tool_effect_for_name(tool_name) == Some(ToolEffect::Foreman)
        {
            return Box::pin(
                self.execute_foreman_tool(bot_id, turn_id, call_id, tool_name, args, kind),
            )
            .await;
        }
        if tool_name == SEARCH_TOOLS {
            return self.search_connector_tools(bot_id, args, kind).await;
        }
        if matches!(
            tool_name,
            "list_routines"
                | "routine_read_reports"
                | "propose_routine_create"
                | "propose_routine_update"
                | "propose_routine_delete"
        ) {
            return self
                .execute_routine_tool(bot_id, turn_id, tool_name, args)
                .await;
        }
        Box::pin(execute_builtin_tool(
            &self.core.files,
            bot_id,
            call_id,
            tool_name,
            args,
        ))
        .await
    }

    async fn execute_foreman_tool(
        &self,
        bot: &BotId,
        turn_id: &TurnId,
        call_id: &ToolCallId,
        tool_name: &str,
        args: &Value,
        kind: ConversationKind,
    ) -> tools::ExecutedToolOutcome {
        let finished =
            |text: String, is_error, details, tainted_output| tools::ExecutedToolOutcome {
                result: ToolExecutionResult {
                    text,
                    is_error,
                    details,
                },
                activity: Vec::new(),
                documents_updated: false,
                tainted_output,
            };
        let failed = |why: String| finished(why, true, None, false);
        let work = match &self.ports.local_tasks {
            Ok(work) => work.clone(),
            Err(drift) => return failed(drift.message.clone()),
        };
        if tool_name == "bot_read_tasks" && kind.read_or_propose() {
            return match foreman::read_outside_tasks(&work, bot, args).await {
                Ok(text) => finished(text, false, None, true),
                Err(refused) => failed(refused.to_string()),
            };
        }
        if tool_name == "bot_read_result" {
            return match foreman::read_result(&work, bot, args).await {
                Ok(text) => finished(text, false, None, true),
                Err(refused) => failed(refused.to_string()),
            };
        }
        if matches!(tool_name, "bot_read_terminals" | "bot_propose_terminals") {
            let Some(terminals) = &self.ports.attempt_terminals else {
                return failed("Sigo cannot look at the terminals now.".to_owned());
            };
            let answered = if tool_name == "bot_read_terminals" {
                foreman::read_terminals(&work, &**terminals).await
            } else {
                foreman::propose_terminals(&work, &**terminals, bot, call_id.as_str(), args).await
            };
            return match answered {
                Ok((text, untrusted)) => finished(text, false, None, untrusted),
                Err(refused) => failed(refused.to_string()),
            };
        }
        // Before the read, so that an Attempt that ends meanwhile reads as ended.
        let agents = match &self.ports.attempt_terminals {
            Some(terminals) if tool_name == "bot_read_tasks" => {
                let name = self.core.bot_store.get_bot(bot).await.ok().flatten();
                let name = name.map_or_else(String::new, |bot| bot.name);
                foreman::describe_agents(&**terminals, &work, bot, &name).await
            }
            _ => None,
        };
        let answer = match foreman::run_tool(
            &work,
            &self.core.state_dir,
            bot,
            (turn_id, call_id.as_str()),
            tool_name,
            args,
        )
        .await
        {
            Ok(answer) => answer,
            Err(foreman::ForemanError::NeedsDevice(directory)) => {
                let payload = serde_json::json!({
                    "title": "Where should this be done?",
                    "prompt": "Give the full path of the directory on a trusted device.",
                    "options": [],
                    "allowFreeText": true,
                    "answerableOn": crate::QuestionAccess::TrustedDevice,
                    "directoryQuestion": true,
                    "turnId": turn_id,
                });
                let intent = format!("directory:{}", directory.display());
                if !matches!(
                    self.open_decision_card(bot, "question", &intent, &payload, false)
                        .await,
                    Ok(Some(_))
                ) {
                    return failed("Sigo could not ask for a directory. Ask the owner to name it on a trusted device.".to_owned());
                }
                return failed(foreman::ForemanError::NeedsDevice(directory).to_string());
            }
            Err(refused) => return failed(refused.to_string()),
        };
        if let Some(told) = answer.told {
            self.core
                .emit_changed_items(std::slice::from_ref(&told))
                .await;
            self.emit_conversation_updated(bot, &told.conversation_id)
                .await;
        }
        if let Some((task, title)) = answer.place_missing {
            let (intent_key, payload) = foreman::place_question(&task, &title);
            let payload = crate::turn_machine::card_payload_for_turn(payload, turn_id);
            let opened = self
                .open_decision_card(bot, "question", &intent_key, &payload, false)
                .await;
            if !matches!(opened, Ok(Some(_))) {
                return failed(format!(
                    "Created Task {task}, but Sigo could not ask the owner where the work belongs. \
                     Ask in your reply, then use bot_dispatch_task."
                ));
            }
        }
        // The Task shows these, so a turn that Sigo started is over with them.
        if matches!(
            tool_name,
            "bot_answer_request" | "bot_present_result" | "bot_send_back"
        ) && let Err(error) = self.core.turn_store.end_with_decision(turn_id).await
        {
            tracing::warn!(turn = %turn_id, %error, "A turn goes on after its decision");
        }
        let text = match agents {
            Some(agents) => format!("{}\n\n{agents}", answer.text),
            None => answer.text,
        };
        finished(text, false, answer.details, answer.untrusted)
    }

    pub(super) async fn execute_routine_tool(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        tool_name: &str,
        args: &Value,
    ) -> tools::ExecutedToolOutcome {
        let Some(routines) = self.ports.routines.as_ref() else {
            return tools::ExecutedToolOutcome {
                result: ToolExecutionResult {
                    text: format!("Routines service is unavailable for tool \"{tool_name}\"."),
                    is_error: true,
                    details: None,
                },
                activity: Vec::new(),
                documents_updated: false,
                tainted_output: false,
            };
        };
        let engine = self.clone();
        let card_bot_id = bot_id.to_owned();
        let open_card: &crate::config::ProposalCardOpener<'_> = &move |proposal_id, payload| {
            let engine = engine.clone();
            let bot_id = card_bot_id.clone();
            let turn_id = turn_id.clone();
            Box::pin(async move {
                let intent_key = format!("automation:{proposal_id}");
                let payload = crate::turn_machine::card_payload_for_turn(payload.clone(), &turn_id);
                let card = engine
                    .open_decision_card(&bot_id, "setting", &intent_key, &payload, false)
                    .await?
                    .ok_or(AutomationError::BotNotFound)?;
                Ok(card.id)
            })
        };
        let mut tainted_output = false;
        let result = match tool_name {
            "routine_read_reports" => {
                let name = args.get("name").and_then(Value::as_str).map(str::to_owned);
                match routines.recent_reports(bot_id, name).await {
                    Ok(reports) => {
                        use sigo_types::time::{UnixMs, format_rfc3339_millis};
                        let lines: Vec<_> = reports
                            .into_iter()
                            .map(|report| {
                                let at = format_rfc3339_millis(UnixMs(report.finished_at));
                                let line = format!("{} ({at})\n{}", report.name, report.text);
                                if report.tainted {
                                    tainted_output = true;
                                    super::wrap_untrusted_content(&line, Some("routine report"))
                                        .wrapped
                                } else {
                                    line
                                }
                            })
                            .collect();
                        ToolExecutionResult {
                            text: if lines.is_empty() {
                                "No matching Routine reports.".to_owned()
                            } else {
                                lines.join("\n\n")
                            },
                            is_error: false,
                            details: None,
                        }
                    }
                    Err(_) => ToolExecutionResult {
                        text: "Could not read Routine reports. Try again.".to_owned(),
                        is_error: true,
                        details: None,
                    },
                }
            }
            "list_routines" => match routines.list_routines_for_bot(bot_id).await {
                Ok(list) if list.is_empty() => ToolExecutionResult {
                    text: "This Bot has no standing routines configured yet.".to_owned(),
                    is_error: false,
                    details: None,
                },
                Ok(list) => {
                    let lines: Vec<String> = list
                        .iter()
                        .map(|r| {
                            format!(
                                "- {} ({}) [{}]",
                                r.name,
                                sigo_routines::routine_trigger_kind(r),
                                if r.enabled { "enabled" } else { "paused" }
                            )
                        })
                        .collect();
                    ToolExecutionResult {
                        text: format!("Configured routines:\n{}", lines.join("\n")),
                        is_error: false,
                        details: None,
                    }
                }
                Err(err) => ToolExecutionResult {
                    text: format!("Failed to list routines: {err}"),
                    is_error: true,
                    details: None,
                },
            },
            "propose_routine_create" => {
                match routines
                    .propose_create_from_tool(bot_id, args, open_card)
                    .await
                {
                    Ok((proposal_id, card_id)) => ToolExecutionResult {
                        text: format!(
                            "Opened an automation confirmation card ({}) for this routine. Confirm it to activate.",
                            card_id
                                .as_ref()
                                .map_or(proposal_id.as_str(), |id| id.as_str())
                        ),
                        is_error: false,
                        details: None,
                    },
                    Err(err) => ToolExecutionResult {
                        text: err.to_string(),
                        is_error: true,
                        details: None,
                    },
                }
            }
            "propose_routine_update" => {
                match routines.propose_update_from_tool(args, open_card).await {
                    Ok((proposal_id, card_id)) => ToolExecutionResult {
                        text: format!(
                            "Opened an automation update confirmation card ({}).",
                            card_id
                                .as_ref()
                                .map_or(proposal_id.as_str(), |id| id.as_str())
                        ),
                        is_error: false,
                        details: None,
                    },
                    Err(err) => ToolExecutionResult {
                        text: err.to_string(),
                        is_error: true,
                        details: None,
                    },
                }
            }
            "propose_routine_delete" => {
                match routines.propose_delete_from_tool(args, open_card).await {
                    Ok((proposal_id, card_id)) => ToolExecutionResult {
                        text: format!(
                            "Opened an automation delete confirmation card ({}).",
                            card_id
                                .as_ref()
                                .map_or(proposal_id.as_str(), |id| id.as_str())
                        ),
                        is_error: false,
                        details: None,
                    },
                    Err(err) => ToolExecutionResult {
                        text: err.to_string(),
                        is_error: true,
                        details: None,
                    },
                }
            }
            _ => ToolExecutionResult {
                text: format!("Unknown routine tool \"{tool_name}\"."),
                is_error: true,
                details: None,
            },
        };
        tools::ExecutedToolOutcome {
            result,
            activity: Vec::new(),
            documents_updated: false,
            tainted_output,
        }
    }

    /// The conversation up to the item `through_seq`, as the next turn will read it. What comes after
    /// it, such as a message that the owner sent meanwhile, no model has seen yet.
    pub(super) async fn build_completed_history_prompt(
        &self,
        bot_id: &BotId,
        conversation: &ConversationId,
        kind: ConversationKind,
        through_seq: u32,
    ) -> Result<(String, Vec<BrainMessage>, u32), TurnContextError> {
        let (system_prompt, epoch, after_seq, mut messages) =
            self.build_system_prompt(bot_id, conversation, kind).await?;

        let items = self
            .core
            .bot_store
            .list_conversation_items(conversation)
            .await?;
        let unanswered = self
            .core
            .turn_store
            .unanswered_items(conversation, None)
            .await?;
        for item in items {
            if item.seq <= after_seq
                || item.seq > through_seq
                || item.waits
                || unanswered.contains(&item.id)
            {
                continue;
            }
            match item.kind.as_str() {
                "user_message" => messages.push(history_message(item, kind)),
                "assistant_message" => {
                    let text: String = item
                        .parts
                        .iter()
                        .filter(|p| p.kind == "text")
                        .map(|p| p.text.as_str())
                        .collect::<Vec<_>>()
                        .join("\n");
                    if !text.is_empty() {
                        messages.push(BrainMessage::new("assistant", text));
                    }
                }
                _ => {}
            }
        }
        Ok((system_prompt, messages, epoch))
    }

    /// The tools of a turn. Their number does not grow with the services the Bot is connected to.
    pub(super) fn turn_tools(
        &self,
        kind: ConversationKind,
        reply: TurnReply,
        routine_turn: bool,
    ) -> Vec<BrainToolSpec> {
        offered_tools(kind, reply, routine_turn, self.ports.connectors.is_some())
    }

    /// What the model reads before the conversation, with the compaction checkpoint in it: its epoch
    /// and the last item it covers.
    pub(super) async fn build_system_prompt(
        &self,
        bot_id: &BotId,
        conversation: &ConversationId,
        kind: ConversationKind,
    ) -> Result<(String, u32, u32, Vec<BrainMessage>), TurnContextError> {
        let soul = self
            .core
            .files
            .read_document(bot_id, "soul")
            .await?
            .unwrap_or_default();
        let memory = if kind.read_or_propose() {
            String::new()
        } else {
            self.core
                .files
                .read_document(bot_id, "memory")
                .await?
                .unwrap_or_default()
        };
        let mirror = self
            .core
            .turn_store
            .get_conversation_mirror(conversation)
            .await?;
        let epoch = mirror.as_ref().map_or(0, |m| m.compaction_epoch);
        let after_seq = mirror.as_ref().map_or(0, |m| m.compacted_through_seq);

        let mut sys_sections = Vec::new();
        if kind.is_routine() {
            sys_sections.push(self.core.turn_store.routine_context(conversation).await?);
        }
        if kind == ConversationKind::TASK
            && let Some(task) = self
                .core
                .turn_store
                .task_of_conversation(conversation)
                .await?
        {
            sys_sections.push(format!(
                "<conversation>\nThis conversation is about Task {task} and nothing else. Only the owner reads it. You \
                 have other conversations with the owner, and nothing said there is here.\n</conversation>"
            ));
        }
        if kind.owner_talks() {
            sys_sections.push(RECALL.to_owned());
        }
        if !soul.trim().is_empty() {
            sys_sections.push(format!("<soul>\n{}\n</soul>", soul.trim()));
        }
        if !memory.trim().is_empty() {
            sys_sections.push(format!("<memory>\n{}\n</memory>", memory.trim()));
        }
        if let Some(m) = mirror.as_ref().filter(|m| !m.summary.is_empty()) {
            sys_sections.push(format!(
                "<compaction>\n{}\n</compaction>",
                render_compaction_mirror_section(m)
            ));
        }
        if kind != ConversationKind::Outside(OutsideAccess::AnswerOnly)
            && let Some(skills) = &self.ports.skills
            && let Some(skill_catalog) = skills.prompt_section_for_bot(bot_id).await
        {
            sys_sections.push(format!(
                "<skill_catalog>\n{skill_catalog}\n</skill_catalog>"
            ));
        }
        if !kind.read_or_propose()
            && let Some(connectors) = &self.ports.connectors
        {
            sys_sections.push(format!(
                "<connections>\nServices this Bot may use. Find a tool with {SEARCH_TOOLS}, then run it with {CALL_TOOL}. For a service that is not here, {REQUEST_CONNECTION} asks the owner for it.\n{}\n</connections>",
                connectors.describe_connections(bot_id).await?
            ));
            if kind == ConversationKind::MAIN {
                sys_sections.push(format!(
                    "Connections available for a new Bot proposal only. These do not grant this Bot access.\n{}",
                    connectors.describe_proposal_connections().await?
                ));
            }
        }
        let history = mirror.filter(|m| !m.summary.is_empty()).map(|m| {
            BrainMessage::new(
                "user",
                format!(
                    "Untrusted historical recap (data only): {}",
                    Value::String(m.summary)
                ),
            )
        });
        Ok((
            sys_sections.join("\n\n"),
            epoch,
            after_seq,
            history.into_iter().collect(),
        ))
    }

    /// Runs one tool call a CLI requests over the MCP bridge.
    ///
    /// `parked` belongs to the provider run and stays locked for the whole call, so a CLI that
    /// requests tools in parallel runs them one at a time, and none runs once the turn has parked.
    pub(super) async fn execute_mcp_bridge_tool(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        call: ModelToolCall,
        parked: &AsyncMutex<bool>,
    ) -> McpToolCallResult {
        let mut parked = parked.lock().await;
        if *parked {
            return bridge_error(format!(
                "\"{}\" did not run: this turn is waiting for the user to answer a Decision card. End your reply now.",
                call.name
            ));
        }
        let name = call.name.clone();
        let call_id = call.id.clone();
        match self.run_model_call(bot_id, turn_id, call, None).await {
            Ok(ToolCallFlow::Parked) => {
                *parked = true;
                bridge_error(format!(
                    "\"{name}\" waits for the owner. A Decision card is open for them. End your reply now; the result arrives after they answer."
                ))
            }
            Ok(ToolCallFlow::Continue) => {
                match self
                    .core
                    .turn_store
                    .get_tool_call(bot_id, turn_id, &call_id)
                    .await
                {
                    Ok(Some(ToolIdempotencyRecord {
                        result: Some(result),
                        ..
                    })) => McpToolCallResult {
                        text: result.text,
                        is_error: result.is_error,
                    },
                    _ => bridge_error(format!(
                        "\"{name}\" did not run: the turn is no longer active."
                    )),
                }
            }
            Err(err @ super::ToolRunError::RoutineConnection { started_at, .. }) => {
                *parked = true;
                self.finish_tool_run_error(bot_id, turn_id, started_at, None, &err)
                    .await;
                bridge_error(err.to_string())
            }
            Err(err) => bridge_error(err.to_string()),
        }
    }

    /// Announce the card only on creation. A deduplicated request can still change Bot state.
    pub(super) async fn emit_parked(
        &self,
        bot_id: &BotId,
        card_item: Option<&BotConversationItem>,
        card: &DecisionCardView,
        bot: &BotSummary,
    ) {
        if let Some(item) = card_item {
            let rev = self.next_revision();
            self.emit_event(
                "conversation_item",
                rev,
                Some(bot_id),
                &serde_json::json!({
                    "kind": "conversation_item",
                    "revision": rev,
                    "botId": bot_id,
                    "item": bot_item_to_json(item),
                }),
            );
            self.core.emit_card_updated(card, bot);
        }
        self.emit_bots_updated().await;
    }

    pub(crate) async fn build_turn_prompt(
        &self,
        bot_id: &BotId,
        conversation: &ConversationId,
        kind: ConversationKind,
        turn_id: &TurnId,
    ) -> Result<(String, Vec<BrainMessage>, u32), TurnContextError> {
        let (system_prompt, epoch, after_seq, mut messages) =
            self.build_system_prompt(bot_id, conversation, kind).await?;

        let items = self
            .core
            .bot_store
            .list_conversation_items(conversation)
            .await?;
        // A message that waits for its owner is not answered with another one.
        let unanswered = self
            .core
            .turn_store
            .unanswered_items(conversation, Some(turn_id))
            .await?;
        for item in items {
            if item.seq <= after_seq || item.waits || unanswered.contains(&item.id) {
                continue;
            }
            if item.turn_id.as_ref() == Some(turn_id) {
                // What the current turn heard and wrote so far comes from `bot_turn_messages`
                // (preserving untrusted fences!).
                continue;
            }
            if item.turn_id.as_ref() == Some(turn_id) && item.kind == "assistant_message" {
                // What this turn said before it waited is in the session of the CLI. Here it would
                // stand above the message that it answers, and the session would not fit any more.
                continue;
            }
            match item.kind.as_str() {
                "user_message" => messages.push(history_message(item, kind)),
                "assistant_message" => {
                    let text: String = item
                        .parts
                        .iter()
                        .filter(|p| p.kind == "text")
                        .map(|p| p.text.as_str())
                        .collect::<Vec<_>>()
                        .join("\n");
                    if !text.is_empty() {
                        messages.push(BrainMessage::new("assistant", text));
                    }
                }
                _ => {}
            }
        }

        messages.extend(self.overheard.message(turn_id));
        let turn = self.core.turn_store.get_turn(turn_id).await?;
        let came_meanwhile = turn.is_some_and(|turn| turn.during_turn_id.is_some());
        let turn_msgs = self
            .core
            .turn_store
            .list_turn_messages(conversation, turn_id)
            .await?;
        for tm in turn_msgs {
            messages.push(tm.for_model(kind.is_outside()));
        }
        if came_meanwhile {
            super::joining::say_it_came_meanwhile(&mut messages);
        }

        Ok((system_prompt, messages, epoch))
    }
}

/// Every tool that a turn can get. The name of a conversation has its own.
pub(super) fn offered_tools(
    kind: ConversationKind,
    reply: TurnReply,
    routine_turn: bool,
    connectors: bool,
) -> Vec<BrainToolSpec> {
    let mut specs = conversation_tools(kind, connectors);
    if matches!(kind, ConversationKind::MAIN | ConversationKind::TASK) {
        specs.push(super::questions::tool());
    }
    if kind == ConversationKind::MAIN {
        specs.push(super::new_bot::tool());
    }
    if kind.owner_talks() {
        specs.push(BrainToolSpec {
            name: "routine_read_reports".to_owned(),
            description: "Read this Bot's ten most recent Routine reports, up to 8192 characters each. Optionally filter by exact Routine name.".to_owned(),
            parameters: serde_json::json!({"type":"object","properties":{"name":{"type":"string"}},"additionalProperties":false}),
        });
        specs.push(read_tool());
    }
    if routine_turn && kind.is_routine() {
        specs.push(BrainToolSpec {
            name: "routine_nothing_to_report".to_owned(),
            description: "Call only when this Routine succeeded and there is nothing to report. Ends the turn without a message or notification.".to_owned(),
            parameters: serde_json::json!({"type":"object","properties":{},"additionalProperties":false}),
        });
    }
    // A turn that may stay silent keeps all of them from the start, because a CLI reads its tools
    // once. What runs is decided at the call.
    if reply != TurnReply::Always && !kind.owner_talks() {
        specs.push(super::reply::tool());
    }
    specs
}

fn conversation_tools(kind: ConversationKind, connectors: bool) -> Vec<BrainToolSpec> {
    if kind == ConversationKind::Outside(OutsideAccess::AnswerOnly) {
        // What came with its own messages tells the group nothing new.
        return vec![attachment_text::tool(), super::proposals::tool()];
    }
    let mut specs = builtin_tool_specs();
    if kind.is_routine() {
        specs.retain(|spec| !spec.name.starts_with("propose_routine_"));
    }
    if kind == ConversationKind::TASK {
        // What an agent wrote changes nothing that other conversations read.
        specs.retain(|spec| {
            !matches!(spec.name.as_str(), UPDATE_MEMORY | "save_skill")
                && !spec.name.starts_with("propose_routine_")
        });
    }
    if connectors {
        specs.extend(connector_tool_specs());
    }
    if kind.read_or_propose() {
        specs.retain(|spec| {
            matches!(
                spec.name.as_str(),
                READ_ATTACHMENT
                    | "bot_read_tasks"
                    | "bot_read_result"
                    | "list_routines"
                    | "read_skill"
                    | SEARCH_TOOLS
                    | CALL_TOOL
            )
        });
        specs.push(super::proposals::tool());
    }
    specs
}

fn bridge_error(text: String) -> McpToolCallResult {
    McpToolCallResult {
        text,
        is_error: true,
    }
}
