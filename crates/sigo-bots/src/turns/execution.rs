use super::{
    AsyncMutex, AutomationError, BotConnectorToolRoute, BotConversationItem, BotId, BotSummary,
    BrainMessage, BrainToolSpec, ConnectorCall, ConnectorCallError, ConnectorOutcome,
    ConnectorsError, DecisionCardView, ExecuteConnectorToolRequest, HashSet, McpToolCallResult,
    McpToolRoute, McpToolRouting, ModelToolCall, ParkTurnDecisionInput, StoreError, ToolCallFlow,
    ToolEffect, ToolExecutionResult, ToolIdempotencyRecord, ToolRunError, TurnContextError,
    TurnEngine, Value, bot_item_to_json, bot_summary_to_json, builtin_tool_specs, canonical_json,
    compute_intent_hash, compute_tool_args_hash, execute_builtin_tool,
    render_compaction_mirror_section, short_hex_12, tool_effect_for_name, tools, wait_at_barrier,
};
use crate::approval_text::ApprovalText;
use crate::foreman;

impl TurnEngine {
    pub(super) async fn execute_registered_tool(
        &self,
        bot_id: &str,
        turn_id: &str,
        call_id: &str,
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
                skills.execute_read_skill(bot_id, args)
            } else {
                skills.execute_save_skill(bot_id, turn_id, tainted, args)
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
            return self.execute_connect_services_card_tool(bot_id, args);
        }
        if matches!(
            tool_name,
            "list_routines"
                | "propose_routine_create"
                | "propose_routine_update"
                | "propose_routine_delete"
        ) {
            return self.execute_routine_tool(bot_id, tool_name, args);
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
        bot_id: &str,
        call_id: &str,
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
        let bot = match BotId::try_from(bot_id.to_owned()) {
            Ok(bot) => bot,
            Err(error) => return failed(error.to_string()),
        };
        if tool_name == "bot_read_result" {
            return match foreman::read_result(&work, &bot, args).await {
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
                foreman::propose_terminals(&work, &**terminals, &bot, call_id, args).await
            };
            return match answered {
                Ok((text, untrusted)) => finished(text, false, None, untrusted),
                Err(refused) => failed(refused.to_string()),
            };
        }
        // Before the read, so that an Attempt that ends meanwhile reads as ended.
        let agents = match &self.ports.attempt_terminals {
            Some(terminals) if tool_name == "bot_read_tasks" => {
                let name = self.core.bot_store.get_bot(bot_id).ok().flatten();
                let name = name.map_or_else(String::new, |bot| bot.name);
                foreman::describe_agents(&**terminals, &work, &bot, &name).await
            }
            _ => None,
        };
        let (call, name, args) = (call_id.to_owned(), tool_name.to_owned(), args.clone());
        let ran = tokio::task::spawn_blocking(move || {
            foreman::run_tool(&work, &bot, &call, &name, &args)
        })
        .await;
        let answer = match ran {
            Ok(Ok(answer)) => answer,
            Ok(Err(refused)) => return failed(refused.to_string()),
            Err(error) => return failed(error.to_string()),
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
            let opened = self.open_decision_card(bot_id, "question", &intent_key, &payload, false);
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

    pub(super) fn execute_routine_tool(
        &self,
        bot_id: &str,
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
        let open_card = |proposal_id: &str, payload: &Value| -> Result<String, AutomationError> {
            let intent_key = format!("automation:{proposal_id}");
            let card = self
                .open_decision_card(bot_id, "setting", &intent_key, payload, false)?
                .ok_or(AutomationError::BotNotFound)?;
            Ok(card.id)
        };
        let result = match tool_name {
            "list_routines" => match routines.list_routines_for_bot(bot_id) {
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
                match routines.propose_create_from_tool(bot_id, args, &open_card) {
                    Ok((proposal_id, card_id)) => ToolExecutionResult {
                        text: format!(
                            "Opened an automation confirmation card ({}) for this routine. Confirm it to activate.",
                            card_id.as_deref().unwrap_or(&proposal_id)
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
            "propose_routine_update" => match routines.propose_update_from_tool(args, &open_card) {
                Ok((proposal_id, card_id)) => ToolExecutionResult {
                    text: format!(
                        "Opened an automation update confirmation card ({}).",
                        card_id.as_deref().unwrap_or(&proposal_id)
                    ),
                    is_error: false,
                    details: None,
                },
                Err(err) => ToolExecutionResult {
                    text: err.to_string(),
                    is_error: true,
                    details: None,
                },
            },
            "propose_routine_delete" => match routines.propose_delete_from_tool(args, &open_card) {
                Ok((proposal_id, card_id)) => ToolExecutionResult {
                    text: format!(
                        "Opened an automation delete confirmation card ({}).",
                        card_id.as_deref().unwrap_or(&proposal_id)
                    ),
                    is_error: false,
                    details: None,
                },
                Err(err) => ToolExecutionResult {
                    text: err.to_string(),
                    is_error: true,
                    details: None,
                },
            },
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

    pub(super) fn execute_connect_services_card_tool(
        &self,
        bot_id: &str,
        args: &Value,
    ) -> tools::ExecutedToolOutcome {
        let allowed = ["github", "linear", "sentry", "slack"];
        let requested: Vec<String> = args
            .get("connectorIds")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .filter(|s| allowed.contains(s))
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let connector_ids: Vec<String> = if requested.is_empty() {
            allowed.iter().map(|s| (*s).to_owned()).collect()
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
                    .map(|s| Value::String(s.clone()))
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
        let names = connector_ids.join(", ");
        let result = match self.open_decision_card(bot_id, "setting", &intent_key, &payload, false)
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

    pub(super) fn build_completed_history_prompt(
        &self,
        bot_id: &str,
    ) -> Result<(String, Vec<BrainMessage>, u32), TurnContextError> {
        let soul = self
            .core
            .files
            .read_document(bot_id, "soul")?
            .unwrap_or_default();
        let memory = self
            .core
            .files
            .read_document(bot_id, "memory")?
            .unwrap_or_default();
        let mirror = self.core.turn_store.get_compaction_mirror(bot_id)?;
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
        if let Some(skill_catalog) = self
            .ports
            .skills
            .as_ref()
            .and_then(|s| s.prompt_section_for_bot(bot_id))
        {
            sys_sections.push(format!(
                "<skill_catalog>\n{skill_catalog}\n</skill_catalog>"
            ));
        }
        let system_prompt = sys_sections.join("\n\n");

        let mut messages = Vec::new();
        let items = self.core.bot_store.list_items(bot_id)?;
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

    pub(super) fn build_mcp_toolset_for_bot(
        &self,
        bot_id: &str,
    ) -> Result<(Vec<BrainToolSpec>, McpToolRouting), ConnectorsError> {
        let mut specs = builtin_tool_specs();
        let mut seen: HashSet<String> = specs.iter().map(|t| t.name.clone()).collect();
        let mut routing = McpToolRouting::default();

        let Some(connectors) = self.ports.connectors.as_ref() else {
            return Ok((specs, routing));
        };
        let catalog = connectors.bot_tools(bot_id)?;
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
        bot_id: &str,
        turn_id: &str,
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
                match self.core.turn_store.get_tool_call(bot_id, &call_id) {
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
                connection_id: non_empty("connectionId").unwrap_or_else(|| connection_id.clone()),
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
        bot_id: &str,
        turn_id: &str,
        call: &ConnectorCall,
    ) -> Result<ToolCallFlow, ToolRunError> {
        let store = &self.core.turn_store;
        let not_run = |reason: StoreError| ToolRunError::NotRun {
            tool: call.tool_name.clone(),
            reason: reason.into(),
        };
        let tainted = store
            .load_bot_durable_state(bot_id)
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
                        return self.commit_refused_call(
                            bot_id,
                            turn_id,
                            call,
                            &too_long.to_string(),
                        );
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
                    .map_err(not_run)?;
                let Some(parked) = parked else {
                    return Ok(ToolCallFlow::Continue);
                };
                self.emit_parked(bot_id, parked.card_item.as_ref(), &parked.card, &parked.bot);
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
            .map_err(|reason| ToolRunError::ResultNotSaved {
                tool: call.tool_name.clone(),
                reason: reason.into(),
            })?;
        Ok(ToolCallFlow::Continue)
    }

    /// Closes the write-ahead record of a connector call that did not run, with the reason for the
    /// model.
    fn commit_refused_call(
        &self,
        bot_id: &str,
        turn_id: &str,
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
        bot_id: &str,
        turn_id: &str,
        connection_id: &str,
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
        let response = match connectors
            .execute_tool(ExecuteConnectorToolRequest {
                bot_id: bot_id.to_owned(),
                connection_id: connection_id.to_owned(),
                tool_name: tool_name.to_owned(),
                args_json: args_json.to_owned(),
                tainted: Some(tainted),
                guardrail_approved: Some(approved),
            })
            .await
        {
            Ok(response) => response,
            Err(trailer) => {
                return finished(
                    format!("Connector tool \"{tool_name}\" failed: {}", trailer.message),
                    true,
                    false,
                );
            }
        };
        if response.outcome == "park_for_decision" && !approved {
            return ConnectorOutcome::NeedsApproval(response);
        }
        if response.tainted {
            // Saving the result latches the taint; this only adds where it came from.
            let source = format!("connector:{connection_id}:{tool_name}");
            let _ =
                self.core
                    .turn_store
                    .mark_turn_tainted(turn_id, Some(&source), self.core.now_ms());
        }
        if response.ok {
            return finished(response.text, false, response.tainted);
        }
        let mut text = format!("{}: {}", response.code, response.message);
        if !response.text.is_empty() {
            // What the remote service sent, already fenced by the connector.
            text.push('\n');
            text.push_str(&response.text);
        }
        finished(text, true, response.tainted)
    }

    /// Announces the Decision card a turn has just parked behind.
    pub(super) fn emit_parked(
        &self,
        bot_id: &str,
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
        self.emit_bots_updated();
    }

    pub(crate) fn build_turn_prompt(
        &self,
        bot_id: &str,
        turn_id: &str,
    ) -> Result<(String, Vec<BrainMessage>, u32), TurnContextError> {
        let soul = self
            .core
            .files
            .read_document(bot_id, "soul")?
            .unwrap_or_default();
        let memory = self
            .core
            .files
            .read_document(bot_id, "memory")?
            .unwrap_or_default();
        let mirror = self.core.turn_store.get_compaction_mirror(bot_id)?;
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
        if let Some(skill_catalog) = self
            .ports
            .skills
            .as_ref()
            .and_then(|s| s.prompt_section_for_bot(bot_id))
        {
            sys_sections.push(format!(
                "<skill_catalog>\n{skill_catalog}\n</skill_catalog>"
            ));
        }
        let system_prompt = sys_sections.join("\n\n");

        let mut messages = Vec::new();
        let items = self.core.bot_store.list_items(bot_id)?;
        for item in items {
            if item.seq <= after_seq {
                continue;
            }
            if item.turn_id == turn_id && item.kind == "user_message" {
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

        let turn_msgs = self.core.turn_store.list_turn_messages(bot_id, turn_id)?;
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
