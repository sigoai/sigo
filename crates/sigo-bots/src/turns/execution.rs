use super::{
    AsyncMutex, AutomationError, BotConnectorToolRoute, BotConversationItem, BotSummary,
    BrainMessage, BrainToolSpec, ConnectorCall, ConnectorCallError, ConnectorOutcome,
    ConnectorToolInput, ConnectorToolResult, ConnectorsError, DecisionCardView, HashSet,
    McpToolCallResult, McpToolRoute, McpToolRouting, ModelToolCall, ParkTurnDecisionInput,
    StoreError, ToolCallFlow, ToolEffect, ToolExecutionResult, ToolIdempotencyRecord, ToolRunError,
    TurnContextError, TurnEngine, Value, bot_item_to_json, bot_summary_to_json, builtin_tool_specs,
    canonical_json, compute_intent_hash, compute_tool_args_hash, execute_builtin_tool,
    render_compaction_mirror_section, short_hex_12, tool_effect_for_name, tools, wait_at_barrier,
};
use crate::approval_text::ApprovalText;
use crate::foreman;
use sigo_types::id::{BotId, ConnectionId, ConnectorId, ToolCallId, TurnId};

impl TurnEngine {
    pub(super) async fn execute_registered_tool(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        call_id: &ToolCallId,
        tool_name: &str,
        args: &Value,
        tainted: bool,
    ) -> tools::ExecutedToolOutcome {
        if matches!(tool_name, "read_skill" | "save_skill") {
            let Some(skills) = self.ports.skills.as_ref() else {
                return tools::ExecutedToolOutcome {
                    result: ToolExecutionResult {
                        text: format!("Skills service is unavailable for tool \"{tool_name}\"."),
                        is_error: true,
                        details: None,
                    },
                    memory_receipt: None,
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
                memory_receipt: out.activity_receipt,
                documents_updated: false,
                tainted_output: out.tainted_output,
            };
        }
        if matches!(
            tool_name,
            "bot_read_tasks" | "bot_read_result" | "bot_read_terminals"
        ) || tool_effect_for_name(tool_name) == Some(ToolEffect::Foreman)
        {
            return self
                .execute_foreman_tool(bot_id, call_id, tool_name, args)
                .await;
        }
        if tool_name == "connectors_open_settings_card" {
            return self.execute_connect_services_card_tool(bot_id, args).await;
        }
        if matches!(
            tool_name,
            "list_routines"
                | "propose_routine_create"
                | "propose_routine_update"
                | "propose_routine_delete"
        ) {
            return self.execute_routine_tool(bot_id, tool_name, args).await;
        }
        Box::pin(execute_builtin_tool(
            &self.core.bot_store,
            &self.core.files,
            self.core.now_ms(),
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
        call_id: &ToolCallId,
        tool_name: &str,
        args: &Value,
    ) -> tools::ExecutedToolOutcome {
        let finished =
            |text: String, is_error, details, tainted_output| tools::ExecutedToolOutcome {
                result: ToolExecutionResult {
                    text,
                    is_error,
                    details,
                },
                memory_receipt: None,
                documents_updated: false,
                tainted_output,
            };
        let failed = |why: String| finished(why, true, None, false);
        let work = match &self.ports.local_tasks {
            Ok(work) => work.clone(),
            Err(drift) => return failed(drift.message.clone()),
        };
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
        let answer = match foreman::run_tool(&work, bot, call_id.as_str(), tool_name, args).await {
            Ok(answer) => answer,
            Err(refused) => return failed(refused.to_string()),
        };
        if let Some((task, title)) = answer.place_missing {
            let payload = serde_json::json!({
                "title": "Where should this be done?",
                "prompt": format!("Give the full path of the repository or directory for \"{title}\"."),
                "options": [],
                "allowFreeText": true,
                "taskId": task.as_str(),
            });
            let intent_key = format!("{}:{task}", foreman::PLACE_QUESTION);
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
        let text = match agents {
            Some(agents) => format!("{}\n\n{agents}", answer.text),
            None => answer.text,
        };
        finished(text, false, answer.details, answer.untrusted)
    }

    pub(super) async fn execute_routine_tool(
        &self,
        bot_id: &BotId,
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
                memory_receipt: None,
                documents_updated: false,
                tainted_output: false,
            };
        };
        let engine = self.clone();
        let card_bot_id = bot_id.to_owned();
        let open_card: &crate::config::ProposalCardOpener<'_> = &move |proposal_id, payload| {
            let engine = engine.clone();
            let bot_id = card_bot_id.clone();
            Box::pin(async move {
                let intent_key = format!("automation:{proposal_id}");
                let card = engine
                    .open_decision_card(&bot_id, "setting", &intent_key, payload, false)
                    .await?
                    .ok_or(AutomationError::BotNotFound)?;
                Ok(card.id)
            })
        };
        let result = match tool_name {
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
            memory_receipt: None,
            documents_updated: false,
            tainted_output: false,
        }
    }

    pub(super) async fn execute_connect_services_card_tool(
        &self,
        bot_id: &BotId,
        args: &Value,
    ) -> tools::ExecutedToolOutcome {
        let allowed = ["github", "linear", "sentry", "slack"];
        let requested: Vec<ConnectorId> = args
            .get("connectorIds")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .filter(|s| allowed.contains(s))
                    .filter_map(|id| id.parse().ok())
                    .collect()
            })
            .unwrap_or_default();
        let connector_ids: Vec<ConnectorId> = if requested.is_empty() {
            allowed.into_iter().map(ConnectorId::from_static).collect()
        } else {
            requested
        };
        let preset = args.get("preset").and_then(Value::as_str);
        let mut details = serde_json::Map::new();
        details.insert(
            "connectorIds".to_owned(),
            Value::Array(
                connector_ids
                    .iter()
                    .map(|s| Value::String(s.to_string()))
                    .collect(),
            ),
        );
        if let Some(p) = preset {
            details.insert("preset".to_owned(), Value::String(p.to_owned()));
        }
        details.insert(
            "requestedBy".to_owned(),
            Value::String("conversation".to_owned()),
        );
        let payload = serde_json::json!({
            "title": "Connect services",
            "prompt": "Connect the external services you want this Bot to access. Credentials stay encrypted on this computer.",
            "settingKind": "connect",
            "primaryLabel": "Done",
            "secondaryLabel": "Later",
            "details": Value::Object(details),
        });
        let intent_key = format!("conversation:connect:{bot_id}:{}", short_hex_12());
        let names = connector_ids
            .iter()
            .map(ConnectorId::as_str)
            .collect::<Vec<_>>()
            .join(", ");
        let result = match self
            .open_decision_card(bot_id, "setting", &intent_key, &payload, false)
            .await
        {
            Ok(Some(card)) => ToolExecutionResult {
                text: format!("Opened Connect services card ({}) for: {names}.", card.id),
                is_error: false,
                details: None,
            },
            Ok(None) => ToolExecutionResult {
                text: format!("Prepared Connect services prompt for: {names}."),
                is_error: false,
                details: None,
            },
            Err(err) => ToolExecutionResult {
                text: format!("Failed to open Connect services card: {err}"),
                is_error: true,
                details: None,
            },
        };
        tools::ExecutedToolOutcome {
            result,
            memory_receipt: None,
            documents_updated: false,
            tainted_output: false,
        }
    }

    pub(super) async fn build_completed_history_prompt(
        &self,
        bot_id: &BotId,
    ) -> Result<(String, Vec<BrainMessage>, u32), TurnContextError> {
        let soul = self
            .core
            .files
            .read_document(bot_id, "soul")
            .await?
            .unwrap_or_default();
        let memory = self
            .core
            .files
            .read_document(bot_id, "memory")
            .await?
            .unwrap_or_default();
        let mirror = self.core.turn_store.get_compaction_mirror(bot_id).await?;
        let epoch = mirror.as_ref().map_or(0, |m| m.compaction_epoch);
        let after_seq = mirror.as_ref().map_or(0, |m| m.compacted_through_seq);

        let mut sys_sections = Vec::new();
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
        if let Some(skills) = &self.ports.skills
            && let Some(skill_catalog) = skills.prompt_section_for_bot(bot_id).await
        {
            sys_sections.push(format!(
                "<skill_catalog>\n{skill_catalog}\n</skill_catalog>"
            ));
        }
        let system_prompt = sys_sections.join("\n\n");

        let mut messages = Vec::new();
        let items = self.core.bot_store.list_items(bot_id).await?;
        for item in items {
            if item.seq <= after_seq {
                continue;
            }
            match item.kind.as_str() {
                "user_message" => messages.push(BrainMessage {
                    role: "user".to_owned(),
                    text: item.text,
                    tool_name: None,
                    tool_call_id: None,
                }),
                "assistant_message" => {
                    let text: String = item
                        .parts
                        .iter()
                        .filter(|p| p.kind == "text")
                        .map(|p| p.text.as_str())
                        .collect::<Vec<_>>()
                        .join("\n");
                    if !text.is_empty() {
                        messages.push(BrainMessage {
                            role: "assistant".to_owned(),
                            text,
                            tool_name: None,
                            tool_call_id: None,
                        });
                    }
                }
                _ => {}
            }
        }
        Ok((system_prompt, messages, epoch))
    }

    pub(super) async fn build_mcp_toolset_for_bot(
        &self,
        bot_id: &BotId,
    ) -> Result<(Vec<BrainToolSpec>, McpToolRouting), ConnectorsError> {
        let mut specs = builtin_tool_specs();
        let mut seen: HashSet<String> = specs.iter().map(|t| t.name.clone()).collect();
        let mut routing = McpToolRouting::default();

        let Some(connectors) = self.ports.connectors.as_ref() else {
            return Ok((specs, routing));
        };
        let catalog = connectors.bot_tools(bot_id).await?;
        for tool in catalog.tools {
            if !seen.insert(tool.name.clone()) {
                continue;
            }
            let parameters = serde_json::from_str::<Value>(&tool.input_schema_json)
                .unwrap_or_else(|_| serde_json::json!({ "type": "object", "properties": {} }));
            specs.push(BrainToolSpec {
                name: tool.name.clone(),
                description: tool.description,
                parameters,
            });
            let effect = match ToolEffect::from_str_lossy(&tool.effect) {
                // Only Sigo's own Task commands have this class.
                ToolEffect::Foreman => ToolEffect::ExternalSend,
                effect => effect,
            };
            let route = match tool.route {
                BotConnectorToolRoute::FirstParty { connection_id } => McpToolRoute::FirstParty {
                    connection_id,
                    effect,
                },
                BotConnectorToolRoute::RemoteMcpDirect {
                    connection_id,
                    remote_tool_name,
                } => McpToolRoute::RemoteMcpDirect {
                    connection_id,
                    remote_tool_name,
                    effect,
                },
            };
            routing.routes.insert(tool.name, route);
        }

        if catalog.has_mcp_connection && seen.insert("mcp_call_tool".to_owned()) {
            specs.push(BrainToolSpec {
                name: "mcp_call_tool".to_owned(),
                description: "Call an owner-approved, non-drifted tool on an existing remote MCP server added in Connected services.".to_owned(),
                parameters: serde_json::json!({
                    "type": "object",
                    "properties": {
                        "connectionId": { "type": "string", "minLength": 1, "maxLength": 128 },
                        "toolName": { "type": "string", "minLength": 1, "maxLength": 160 },
                        "args": { "type": "object" }
                    },
                    "required": ["connectionId", "toolName"]
                }),
            });
            routing
                .routes
                .insert("mcp_call_tool".to_owned(), McpToolRoute::RemoteMcpGeneric);
        }

        Ok((specs, routing))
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
        routing: &McpToolRouting,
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
        let flow = if tool_effect_for_name(&name).is_some() {
            self.handle_tool_call(bot_id, turn_id, call, None).await
        } else {
            match self.resolve_connector_call(call, routing) {
                Ok(call) => self.handle_connector_call(bot_id, turn_id, &call).await,
                Err(err) => return bridge_error(err.to_string()),
            }
        };
        match flow {
            Ok(ToolCallFlow::Parked) => {
                *parked = true;
                bridge_error(format!(
                    "Guardrail approval required for \"{name}\". A Decision card is open for the user. End your reply now; the result arrives after they answer."
                ))
            }
            Ok(ToolCallFlow::Continue) => {
                match self.core.turn_store.get_tool_call(bot_id, &call_id).await {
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
            Err(err) => bridge_error(err.to_string()),
        }
    }

    /// Turns a declared connector tool name and its arguments into the action to run.
    fn resolve_connector_call(
        &self,
        call: ModelToolCall,
        routing: &McpToolRouting,
    ) -> Result<ConnectorCall, ConnectorCallError> {
        let ModelToolCall {
            id: call_id,
            name,
            arguments,
        } = call;
        if self.ports.connectors.is_none() {
            return Err(ConnectorCallError::RuntimeUnavailable(name));
        }
        let route = routing
            .routes
            .get(&name)
            .ok_or_else(|| ConnectorCallError::NotDeclared(name.clone()))?;
        let non_empty = |key: &str| {
            arguments
                .get(key)
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
        };
        let nested_args = || arguments.get("args").filter(|v| v.is_object()).cloned();
        Ok(match route {
            McpToolRoute::FirstParty {
                connection_id,
                effect,
            } => ConnectorCall {
                call_id,
                connection_id: non_empty("connectionId")
                    .map(|id| {
                        id.parse()
                            .map_err(|_| ConnectorCallError::MissingArgument("connectionId"))
                    })
                    .transpose()?
                    .unwrap_or_else(|| connection_id.clone()),
                effect: *effect,
                args: nested_args().unwrap_or_else(|| {
                    let mut own = arguments.as_object().cloned().unwrap_or_default();
                    own.remove("connectionId");
                    Value::Object(own)
                }),
                tool_name: name,
            },
            McpToolRoute::RemoteMcpDirect {
                connection_id,
                remote_tool_name,
                effect,
            } => ConnectorCall {
                call_id,
                connection_id: connection_id.clone(),
                tool_name: remote_tool_name.clone(),
                effect: *effect,
                args: arguments,
            },
            McpToolRoute::RemoteMcpGeneric => ConnectorCall {
                call_id,
                connection_id: non_empty("connectionId")
                    .and_then(|id| id.parse().ok())
                    .ok_or(ConnectorCallError::MissingArgument("connectionId"))?,
                tool_name: non_empty("toolName")
                    .ok_or(ConnectorCallError::MissingArgument("toolName"))?,
                // The manifest entry is only looked up when the call runs; assume the strongest.
                effect: ToolEffect::ExternalSend,
                args: nested_args().unwrap_or_else(|| serde_json::json!({})),
            },
        })
    }

    /// Runs a connector action behind its write-ahead record, or parks the turn when the
    /// connector policy asks for approval. The policy is evaluated by the same request that runs
    /// the action, so the record has to be saved before asking.
    async fn handle_connector_call(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        call: &ConnectorCall,
    ) -> Result<ToolCallFlow, ToolRunError> {
        let store = &self.core.turn_store;
        let not_run = |reason: StoreError| ToolRunError::NotRun {
            tool: call.tool_name.clone(),
            reason: reason.into(),
        };
        let tainted = store
            .load_bot_durable_state(bot_id)
            .await
            .map_err(not_run)?
            .is_none_or(|state| state.context_tainted());
        let args_json = canonical_json(&call.args);
        let args_hash = compute_tool_args_hash(bot_id, &call.tool_name, &call.args);

        store
            .record_tool_in_flight(
                bot_id,
                &call.call_id,
                turn_id,
                &call.tool_name,
                call.effect,
                &args_json,
                &args_hash,
                tainted,
                self.core.now_ms(),
            )
            .await
            .map_err(not_run)?;
        wait_at_barrier("before_tool_exec").await;

        let outcome = self
            .run_connector_action(
                bot_id,
                turn_id,
                &call.connection_id,
                &call.tool_name,
                &args_json,
                tainted,
                false,
            )
            .await;
        let executed = match outcome {
            ConnectorOutcome::Finished(executed) => executed,
            ConnectorOutcome::NeedsApproval(response) => {
                let text =
                    ApprovalText::for_call(&call.tool_name, Some(&call.connection_id), &call.args);
                let text = match text {
                    Ok(text) => text,
                    Err(too_long) => {
                        return self
                            .commit_refused_call(bot_id, turn_id, call, &too_long.to_string())
                            .await;
                    }
                };
                let signal_key = format!("gate:{turn_id}:{}", call.call_id);
                // The policy's own hash is the same for every request of one action. A card approves
                // a single call, so two turns asking for the same action need a card each.
                let intent_hash = compute_intent_hash(&serde_json::json!({
                    "gate": response.code,
                    "signalKey": signal_key,
                    "botId": bot_id,
                    "connectionId": call.connection_id,
                    "tool": call.tool_name,
                    "args": call.args,
                }));
                let mut card_payload = serde_json::json!({
                    "title": format!("Approve {}", call.tool_name),
                    "ruleId": response.code,
                    "ruleLabel": "Connector action requires human approval",
                    "detail": response.message,
                    "signalKey": signal_key,
                    "toolName": call.tool_name,
                    "connectionId": call.connection_id,
                });
                text.add_to(&mut card_payload);
                let parked = store
                    .park_turn_for_decision(ParkTurnDecisionInput {
                        bot_id: bot_id.to_owned(),
                        turn_id: turn_id.to_owned(),
                        call_id: call.call_id.clone(),
                        tool_name: call.tool_name.clone(),
                        effect: call.effect,
                        args_json,
                        intent_hash,
                        args_hash,
                        tainted_at_call: tainted,
                        signal_key,
                        card_payload,
                        expires_at: None,
                        now_ms: self.core.now_ms(),
                    })
                    .await
                    .map_err(not_run)?;
                let Some(parked) = parked else {
                    return Ok(ToolCallFlow::Continue);
                };
                self.emit_parked(bot_id, parked.card_item.as_ref(), &parked.card, &parked.bot)
                    .await;
                return Ok(ToolCallFlow::Parked);
            }
        };
        wait_at_barrier("after_tool_exec_before_commit").await;
        store
            .record_tool_committed(
                bot_id,
                &call.call_id,
                turn_id,
                &call.tool_name,
                &executed.result,
                executed.tainted_output,
                self.core.now_ms(),
            )
            .await
            .map_err(|reason| ToolRunError::ResultNotSaved {
                tool: call.tool_name.clone(),
                reason: reason.into(),
            })?;
        Ok(ToolCallFlow::Continue)
    }

    /// Closes the write-ahead record of a connector call that did not run, with the reason for the
    /// model.
    async fn commit_refused_call(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        call: &ConnectorCall,
        reason: &str,
    ) -> Result<ToolCallFlow, ToolRunError> {
        self.core
            .turn_store
            .record_tool_committed(
                bot_id,
                &call.call_id,
                turn_id,
                &call.tool_name,
                &ToolExecutionResult {
                    text: reason.to_owned(),
                    is_error: true,
                    details: None,
                },
                false,
                self.core.now_ms(),
            )
            .await
            .map_err(|reason| ToolRunError::NotRun {
                tool: call.tool_name.clone(),
                reason: reason.into(),
            })?;
        Ok(ToolCallFlow::Continue)
    }

    /// Asks the connector runtime to run one action. The caller must have saved its write-ahead
    /// record; `approved` is true only for the exact call a user approved.
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub(super) async fn run_connector_action(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
        connection_id: &ConnectionId,
        tool_name: &str,
        args_json: &str,
        tainted: bool,
        approved: bool,
    ) -> ConnectorOutcome {
        let finished = |text: String, is_error: bool, tainted_output: bool| {
            ConnectorOutcome::Finished(tools::ExecutedToolOutcome {
                result: ToolExecutionResult {
                    text,
                    is_error,
                    details: None,
                },
                memory_receipt: None,
                documents_updated: false,
                tainted_output,
            })
        };
        let Some(connectors) = self.ports.connectors.as_ref() else {
            return finished(
                format!("Connector runtime is unavailable for tool \"{tool_name}\"."),
                true,
                false,
            );
        };
        let result = connectors
            .execute_tool(ConnectorToolInput {
                bot_id: bot_id.clone(),
                connection_id: connection_id.clone(),
                tool_name: tool_name.to_owned(),
                args_json: args_json.to_owned(),
                tainted,
                guardrail_approved: approved,
            })
            .await;
        let (text, is_error, tainted_output) = match result {
            Err(error) => {
                let error = sigo_types::error::IntoDomainError::into_domain_error(error);
                return finished(
                    format!("Connector tool \"{tool_name}\" failed: {}", error.message),
                    true,
                    false,
                );
            }
            Ok(ConnectorToolResult::NeedsApproval(approval)) if !approved => {
                return ConnectorOutcome::NeedsApproval(approval);
            }
            Ok(ConnectorToolResult::NeedsApproval(approval)) => (
                format!("{}: {}", approval.code, approval.message),
                true,
                false,
            ),
            Ok(ConnectorToolResult::Success { text, tainted, .. }) => (text, false, tainted),
            Ok(ConnectorToolResult::Failure(failure)) => {
                let mut text = format!("{}: {}", failure.code, failure.message);
                if !failure.text.is_empty() {
                    // The connector already fenced this untrusted remote text.
                    text.push('\n');
                    text.push_str(&failure.text);
                }
                (text, true, failure.tainted)
            }
        };
        if tainted_output {
            let source = format!("connector:{connection_id}:{tool_name}");
            let _ = self
                .core
                .turn_store
                .mark_turn_tainted(turn_id, Some(&source), self.core.now_ms())
                .await;
        }
        finished(text, is_error, tainted_output)
    }

    /// Announces the Decision card a turn has just parked behind.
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
        }
        let rev = self.next_revision();
        self.emit_event(
            "decision_card_updated",
            rev,
            Some(bot_id),
            &serde_json::json!({
                "kind": "decision_card_updated",
                "revision": rev,
                "botId": bot_id,
                "card": card,
                "bot": bot_summary_to_json(bot),
            }),
        );
        self.emit_bots_updated().await;
    }

    pub(crate) async fn build_turn_prompt(
        &self,
        bot_id: &BotId,
        turn_id: &TurnId,
    ) -> Result<(String, Vec<BrainMessage>, u32), TurnContextError> {
        let soul = self
            .core
            .files
            .read_document(bot_id, "soul")
            .await?
            .unwrap_or_default();
        let memory = self
            .core
            .files
            .read_document(bot_id, "memory")
            .await?
            .unwrap_or_default();
        let mirror = self.core.turn_store.get_compaction_mirror(bot_id).await?;
        let epoch = mirror.as_ref().map_or(0, |m| m.compaction_epoch);
        let after_seq = mirror.as_ref().map_or(0, |m| m.compacted_through_seq);

        let mut sys_sections = Vec::new();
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
        if let Some(skills) = &self.ports.skills
            && let Some(skill_catalog) = skills.prompt_section_for_bot(bot_id).await
        {
            sys_sections.push(format!(
                "<skill_catalog>\n{skill_catalog}\n</skill_catalog>"
            ));
        }
        let system_prompt = sys_sections.join("\n\n");

        let mut messages = Vec::new();
        let items = self.core.bot_store.list_items(bot_id).await?;
        for item in items {
            if item.seq <= after_seq {
                continue;
            }
            if item.turn_id.as_ref() == Some(turn_id) && item.kind == "user_message" {
                // Current turn messages come from `bot_turn_messages` (preserving untrusted fences!).
                continue;
            }
            match item.kind.as_str() {
                "user_message" => messages.push(BrainMessage {
                    role: "user".to_owned(),
                    text: item.text,
                    tool_name: None,
                    tool_call_id: None,
                }),
                "assistant_message" => {
                    let text: String = item
                        .parts
                        .iter()
                        .filter(|p| p.kind == "text")
                        .map(|p| p.text.as_str())
                        .collect::<Vec<_>>()
                        .join("\n");
                    if !text.is_empty() {
                        messages.push(BrainMessage {
                            role: "assistant".to_owned(),
                            text,
                            tool_name: None,
                            tool_call_id: None,
                        });
                    }
                }
                _ => {}
            }
        }

        let turn_msgs = self
            .core
            .turn_store
            .list_turn_messages(bot_id, turn_id)
            .await?;
        for tm in turn_msgs {
            messages.push(BrainMessage {
                role: tm.role,
                text: tm.content,
                tool_name: tm.tool_name,
                tool_call_id: tm.tool_call_id,
            });
        }

        Ok((system_prompt, messages, epoch))
    }
}

fn bridge_error(text: String) -> McpToolCallResult {
    McpToolCallResult {
        text,
        is_error: true,
    }
}
