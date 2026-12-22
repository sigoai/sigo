use super::{
    AutomationError, BotConnectorToolRoute, BrainMessage, BrainToolSpec, CapabilityGateDecision,
    CapabilityGateRequest, ConnectorsError, ExecuteConnectorToolRequest, HashSet,
    McpToolCallResult, McpToolRoute, McpToolRouting, ParkTurnDecisionInput, ToolEffect,
    ToolExecutionResult, TurnContextError, TurnEngine, Value, bot_item_to_json,
    bot_summary_to_json, builtin_tool_specs, canonical_json, compute_tool_args_hash,
    evaluate_capability_gate, execute_builtin_tool, render_compaction_mirror_section, short_hex_12,
    tool_effect_for_name, tools,
};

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
            Some(&self.ports.tasks),
            self.core.now_ms(),
            bot_id,
            call_id,
            tool_name,
            args,
        ))
        .await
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
        if let Some(ref m) = mirror {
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
            let route = match tool.route {
                BotConnectorToolRoute::FirstParty { connection_id } => {
                    McpToolRoute::FirstParty { connection_id }
                }
                BotConnectorToolRoute::RemoteMcpDirect {
                    connection_id,
                    remote_tool_name,
                } => McpToolRoute::RemoteMcpDirect {
                    connection_id,
                    remote_tool_name,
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

    pub(super) async fn execute_mcp_bridge_tool(
        &self,
        bot_id: &str,
        turn_id: &str,
        call_id: &str,
        name: &str,
        arguments: Value,
        routing: &McpToolRouting,
    ) -> McpToolCallResult {
        let now_ms = self.core.now_ms();

        // 1. Built-in Sigo Bot tools (CapabilityGate + write-ahead SQLite idempotency).
        if let Some(effect) = tool_effect_for_name(name) {
            let turn_tainted = self
                .core
                .turn_store
                .get_turn(turn_id)
                .ok()
                .flatten()
                .is_some_and(|t| t.tainted);
            let mirror_tainted = self
                .core
                .turn_store
                .get_compaction_mirror(bot_id)
                .ok()
                .flatten()
                .is_some_and(|m| m.tainted);
            let effective_tainted = turn_tainted || mirror_tainted;

            let args_json = canonical_json(&arguments);
            let args_hash = compute_tool_args_hash(bot_id, name, &arguments);

            match evaluate_capability_gate(&CapabilityGateRequest {
                bot_id,
                turn_id,
                call_id,
                tool_name: name,
                effect,
                args: &arguments,
                tainted: effective_tainted,
                approved_for_call: false,
            }) {
                CapabilityGateDecision::ParkForDecision {
                    rule_id,
                    rule_label,
                    title,
                    action_command,
                    detail,
                    signal_key,
                    intent_hash,
                } => {
                    let card_payload = serde_json::json!({
                        "title": title,
                        "ruleId": rule_id,
                        "ruleLabel": rule_label,
                        "actionCommand": action_command,
                        "detail": detail,
                        "signalKey": signal_key,
                        "toolName": name,
                    });
                    let park_input = ParkTurnDecisionInput {
                        bot_id: bot_id.to_owned(),
                        turn_id: turn_id.to_owned(),
                        call_id: call_id.to_owned(),
                        tool_name: name.to_owned(),
                        effect,
                        args_json,
                        args_hash,
                        tainted_at_call: effective_tainted,
                        signal_key,
                        intent_hash,
                        card_payload,
                        expires_at: None,
                        now_ms,
                    };
                    let ts = self.core.turn_store.clone();
                    if let Ok(Ok(Some(parked))) =
                        tokio::task::spawn_blocking(move || ts.park_turn_for_decision(park_input))
                            .await
                    {
                        if let Some(item) = parked.card_item {
                            let rev = self.next_revision();
                            self.emit_event(
                                "conversation_item",
                                rev,
                                Some(bot_id),
                                &serde_json::json!({
                                    "kind": "conversation_item",
                                    "revision": rev,
                                    "botId": bot_id,
                                    "item": bot_item_to_json(&item),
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
                                "card": parked.card,
                                "bot": bot_summary_to_json(&parked.bot),
                            }),
                        );
                        self.emit_bots_updated();
                    }
                    return McpToolCallResult {
                        text: format!(
                            "Guardrail approval required for \"{name}\": {detail} A Decision card was opened for the user."
                        ),
                        is_error: true,
                    };
                }
                CapabilityGateDecision::Allow => {}
            }

            let _ = self.core.turn_store.record_tool_in_flight(
                bot_id,
                call_id,
                turn_id,
                name,
                effect,
                &args_json,
                &args_hash,
                effective_tainted,
                now_ms,
            );
            let executed = self
                .execute_registered_tool(
                    bot_id,
                    turn_id,
                    call_id,
                    name,
                    &arguments,
                    effective_tainted,
                )
                .await;
            let _ = self.core.turn_store.record_tool_committed(
                bot_id,
                call_id,
                turn_id,
                name,
                &executed.result,
                executed.tainted_output,
                self.core.now_ms(),
            );
            if executed.documents_updated
                && let Ok(Some(bot)) = self.core.bot_store.get_bot(bot_id)
                && let Ok(docs) = self.load_documents(&bot)
            {
                self.emit_documents_updated(&bot, &docs);
            }
            if let Some(receipt) = executed.memory_receipt {
                self.push_live_activity(bot_id, receipt);
            }
            return McpToolCallResult {
                text: executed.result.text,
                is_error: executed.result.is_error,
            };
        }

        // 2. Authorized first-party Connector and owner-approved remote MCP tools.
        let Some(connectors) = self.ports.connectors.as_ref() else {
            return McpToolCallResult {
                text: format!("Connector runtime is unavailable for tool \"{name}\"."),
                is_error: true,
            };
        };
        let Some(route) = routing.routes.get(name) else {
            return McpToolCallResult {
                text: format!("Tool \"{name}\" is not declared for this Bot."),
                is_error: true,
            };
        };

        let (connection_id, tool_name, tool_args) = match route {
            McpToolRoute::FirstParty { connection_id } => {
                let explicit_conn = arguments
                    .get("connectionId")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map_or_else(|| connection_id.clone(), ToOwned::to_owned);
                let effective_args =
                    if let Some(nested) = arguments.get("args").filter(|v| v.is_object()) {
                        nested.clone()
                    } else if let Some(map) = arguments.as_object() {
                        let mut filtered = map.clone();
                        filtered.remove("connectionId");
                        Value::Object(filtered)
                    } else {
                        serde_json::json!({})
                    };
                (explicit_conn, name.to_owned(), effective_args)
            }
            McpToolRoute::RemoteMcpDirect {
                connection_id,
                remote_tool_name,
            } => (connection_id.clone(), remote_tool_name.clone(), arguments),
            McpToolRoute::RemoteMcpGeneric => {
                let Some(conn_id) = arguments
                    .get("connectionId")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                else {
                    return McpToolCallResult {
                        text: "mcp_call_tool requires a non-empty connectionId.".to_owned(),
                        is_error: true,
                    };
                };
                let Some(target_tool) = arguments
                    .get("toolName")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                else {
                    return McpToolCallResult {
                        text: "mcp_call_tool requires a non-empty toolName.".to_owned(),
                        is_error: true,
                    };
                };
                let args = arguments
                    .get("args")
                    .filter(|v| v.is_object())
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!({}));
                (conn_id.to_owned(), target_tool.to_owned(), args)
            }
        };

        let turn_tainted = self
            .core
            .turn_store
            .get_turn(turn_id)
            .ok()
            .flatten()
            .is_some_and(|t| t.tainted);
        let mirror_tainted = self
            .core
            .turn_store
            .get_compaction_mirror(bot_id)
            .ok()
            .flatten()
            .is_some_and(|m| m.tainted);
        let effective_tainted = turn_tainted || mirror_tainted;

        let args_json = serde_json::to_string(&tool_args).unwrap_or_else(|_| "{}".to_owned());
        let resp = match connectors
            .execute_tool(ExecuteConnectorToolRequest {
                bot_id: bot_id.to_owned(),
                connection_id: connection_id.clone(),
                tool_name: tool_name.clone(),
                args_json: args_json.clone(),
                tainted: Some(effective_tainted),
                guardrail_approved: Some(false),
            })
            .await
        {
            Ok(r) => r,
            Err(trailer) => {
                return McpToolCallResult {
                    text: format!("Connector tool \"{tool_name}\" failed: {}", trailer.message),
                    is_error: true,
                };
            }
        };

        if resp.ok {
            if resp.tainted {
                let source = format!("connector:{connection_id}:{tool_name}");
                let _ = self.core.turn_store.mark_turn_tainted(
                    turn_id,
                    Some(&source),
                    self.core.now_ms(),
                );
            }
            return McpToolCallResult {
                text: resp.text,
                is_error: false,
            };
        }

        if resp.outcome == "park_for_decision" {
            let intent_hash = resp
                .intent_hash
                .unwrap_or_else(|| compute_tool_args_hash(bot_id, &tool_name, &tool_args));
            let signal_key = format!("gate:{turn_id}:{call_id}");
            let card_payload = serde_json::json!({
                "title": format!("Approve {tool_name}"),
                "ruleId": resp.code,
                "ruleLabel": "Connector action requires human approval",
                "actionCommand": format!("{tool_name} {args_json}"),
                "detail": resp.message,
                "signalKey": signal_key,
                "toolName": tool_name,
                "connectionId": connection_id,
            });
            let park_input = ParkTurnDecisionInput {
                bot_id: bot_id.to_owned(),
                turn_id: turn_id.to_owned(),
                call_id: call_id.to_owned(),
                tool_name: tool_name.clone(),
                effect: ToolEffect::ExternalSend,
                args_json: canonical_json(&tool_args),
                args_hash: compute_tool_args_hash(bot_id, &tool_name, &tool_args),
                tainted_at_call: effective_tainted,
                signal_key,
                intent_hash,
                card_payload,
                expires_at: None,
                now_ms: self.core.now_ms(),
            };
            let ts = self.core.turn_store.clone();
            if let Ok(Ok(Some(parked))) =
                tokio::task::spawn_blocking(move || ts.park_turn_for_decision(park_input)).await
            {
                if let Some(item) = parked.card_item {
                    let rev = self.next_revision();
                    self.emit_event(
                        "conversation_item",
                        rev,
                        Some(bot_id),
                        &serde_json::json!({
                            "kind": "conversation_item",
                            "revision": rev,
                            "botId": bot_id,
                            "item": bot_item_to_json(&item),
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
                        "card": parked.card,
                        "bot": bot_summary_to_json(&parked.bot),
                    }),
                );
                self.emit_bots_updated();
            }
            return McpToolCallResult {
                text: format!(
                    "Guardrail approval required ({}): {}",
                    resp.code, resp.message
                ),
                is_error: true,
            };
        }

        McpToolCallResult {
            text: format!("{}: {}", resp.code, resp.message),
            is_error: true,
        }
    }

    pub(super) fn build_turn_prompt(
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
        if let Some(ref m) = mirror {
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
