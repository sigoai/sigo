use super::state::*;
use super::*;

/// Awaits an ACP request while concurrently draining incoming ACP notifications (e.g., `session/load`
/// replay chunks and `available_commands_update`).
async fn request_while_draining(
    state: &mut BridgeState,
    acp_rx: &mut mpsc::UnboundedReceiver<AcpIncoming>,
    method: &str,
    params: Value,
) -> Result<Value, AcpError> {
    let acp = state.acp.clone();
    let method_owned = method.to_owned();
    let mut fut = Box::pin(async move { acp.request(&method_owned, params).await });
    loop {
        tokio::select! {
            biased;
            incoming = acp_rx.recv() => {
                if let Some(msg) = incoming {
                    state.handle_acp_incoming(msg);
                }
            }
            res = &mut fut => {
                // Drain any notifications already queued before returning.
                while let Ok(msg) = acp_rx.try_recv() {
                    state.handle_acp_incoming(msg);
                }
                return res;
            }
        }
    }
}

async fn open_initial_session(
    state: &mut BridgeState,
    acp_rx: &mut mpsc::UnboundedReceiver<AcpIncoming>,
) -> Result<Option<String>, AcpError> {
    let recorded = state
        .conversation_file
        .as_deref()
        .and_then(recorded_session);
    if let Some(rec) = recorded {
        state.loading = true;
        let res = request_while_draining(
            state,
            acp_rx,
            "session/load",
            json!({
                "sessionId": rec.session_id,
                "cwd": state.cwd.to_string_lossy(),
                "mcpServers": [],
            }),
        )
        .await;
        state.loading = false;
        state.streaming = None;
        state.write("\n");
        match res {
            Ok(val) => {
                state.apply_config(val.get("configOptions"));
                let choices = rec.config.unwrap_or_default();
                reapply_choices(state, acp_rx, &rec.session_id, choices).await;
                return Ok(Some(rec.session_id));
            }
            Err(err) if err.is_signed_out() => return Ok(None),
            Err(_) => {
                state.entries.clear();
            }
        }
    }

    let res = request_while_draining(
        state,
        acp_rx,
        "session/new",
        json!({
            "cwd": state.cwd.to_string_lossy(),
            "mcpServers": [],
        }),
    )
    .await;
    match res {
        Ok(val) => {
            let Some(created) = val
                .get("sessionId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty() && s.len() <= 256)
                .map(ToOwned::to_owned)
            else {
                return Err(AcpError::Exited(
                    "The agent did not start a conversation".to_owned(),
                ));
            };
            state.apply_config(val.get("configOptions"));
            state.chosen.clear();
            if let Some(ref file) = state.conversation_file
                && record_session(file, &created, None).is_err()
            {
                state.write(
                    "\nThis conversation could not be saved, so running this terminal again starts a new one.\n",
                );
            }
            Ok(Some(created))
        }
        Err(err) if err.is_signed_out() => Ok(None),
        Err(err) => Err(err),
    }
}

async fn reapply_choices(
    state: &mut BridgeState,
    acp_rx: &mut mpsc::UnboundedReceiver<AcpIncoming>,
    session_id: &str,
    choices: ConfigChoices,
) {
    state.chosen = choices.clone();
    for (config_id, value) in choices {
        let should_apply = state
            .config
            .iter()
            .find(|opt| opt.id == config_id)
            .is_some_and(|opt| opt.value != value && opt.choices.iter().any(|c| c.value == value));
        if should_apply
            && let Ok(val) = request_while_draining(
                state,
                acp_rx,
                "session/set_config_option",
                json!({
                    "sessionId": session_id,
                    "configId": config_id,
                    "value": value,
                }),
            )
            .await
        {
            state.apply_config(val.get("configOptions"));
        }
    }
}

fn spawn_stdin_reader() -> mpsc::UnboundedReceiver<Vec<u8>> {
    let (tx, rx) = mpsc::unbounded_channel();
    std::thread::spawn(move || {
        use std::io::Read as _;
        let mut stdin = std::io::stdin().lock();
        let mut buf = [0u8; 1024];
        loop {
            match stdin.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
    });
    rx
}

fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        builder.mode(0o700);
    }
    builder.create(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

/// Runs the Chat bridge until the ACP agent exits, stdin closes, or a termination signal arrives.
pub async fn run_chat_bridge(options: ChatBridgeOptions) -> i32 {
    let ChatBridgeOptions {
        agent,
        socket_path,
        cwd,
        conversation_file,
        output,
        stdin_rx,
        handle_signals,
    } = options;

    (output)(&format!(
        "{} · Sigo Chat\nMessages from Chat on any device show here. Type a message and press Enter.\n",
        agent.name
    ));

    if let Some(ref file) = conversation_file {
        match claim_conversation(file) {
            Ok(true) => {}
            Ok(false) | Err(_) => {
                (output)(
                    "\nThis conversation is open in another terminal, so this one stops here.\n",
                );
                return 1;
            }
        }
    }

    let unsupported = check_unsupported_version(&agent).await;
    if let Some(ref printed) = unsupported {
        let ver_label = if printed.is_empty() {
            format!("This version of {}", agent.name)
        } else {
            format!("{} {printed}", agent.name)
        };
        (output)(&format!(
            "\n{ver_label} is not supported by this version of Sigo, so Chat is unavailable. It still works here.\n"
        ));
    }

    let (acp, mut acp_rx) = AcpConnection::spawn(&agent.command, &cwd);
    let mut exited_rx = acp.exited_rx();
    let (event_tx, mut event_rx) = mpsc::unbounded_channel::<BridgeEvent>();
    let tasks = TaskTracker::new();
    let cancel = CancellationToken::new();

    let mut state = BridgeState {
        agent,
        cwd,
        conversation_file,
        unsupported,
        output,
        acp: acp.clone(),
        entries: Vec::new(),
        subscribers: HashMap::new(),
        counter: 0,
        streaming: None,
        loading: false,
        commands: Vec::new(),
        config: Vec::new(),
        chosen: ConfigChoices::new(),
        session_id: None,
        takes_images: false,
        images: VecDeque::new(),
        image_count: 0,
        calls: HashMap::new(),
        shown: HashSet::new(),
        ended: HashSet::new(),
        pending_permission: None,
        prompt_queue: VecDeque::new(),
        active_turn: None,
        retrying_signin: false,
        tty: if stdin_rx.is_some() {
            // Injected stdin (tests) should never touch process fd 0 termios.
            TtyController::non_tty()
        } else {
            TtyController::from_stdin()
        },
        editor: LineEditor::new(),
        typed: String::new(),
        event_tx: event_tx.clone(),
        tasks,
        cancel,
    };

    let init_res = request_while_draining(
        &mut state,
        &mut acp_rx,
        "initialize",
        json!({
            "protocolVersion": 1,
            "clientCapabilities": {
                "fs": { "readTextFile": false, "writeTextFile": false },
                "terminal": false
            }
        }),
    )
    .await;
    match init_res {
        Ok(initialized) => {
            state.takes_images = initialized
                .get("agentCapabilities")
                .and_then(Value::as_object)
                .and_then(|c| c.get("promptCapabilities"))
                .and_then(Value::as_object)
                .and_then(|p| p.get("image"))
                .and_then(Value::as_bool)
                == Some(true);
        }
        Err(err) => {
            state.write_could_not_start(&err);
            state.acp.close();
            if let Some(ref file) = state.conversation_file {
                release_conversation(file);
            }
            return 1;
        }
    }

    match open_initial_session(&mut state, &mut acp_rx).await {
        Ok(sid) => state.session_id = sid,
        Err(err) => {
            state.write_could_not_start(&err);
            state.acp.close();
            if let Some(ref file) = state.conversation_file {
                release_conversation(file);
            }
            return 1;
        }
    }
    if state.session_id.is_none() {
        state.write_sign_in_prompt();
    }

    if let Some(parent) = socket_path.parent()
        && let Err(err) = create_private_dir(parent)
    {
        state.write(&format!("\nCould not create bridge directory: {err}\n"));
        state.acp.close();
        if let Some(ref file) = state.conversation_file {
            release_conversation(file);
        }
        return 1;
    }
    let _ = fs::remove_file(&socket_path);
    let listener = match UnixListener::bind(&socket_path) {
        Ok(l) => l,
        Err(err) => {
            state.write(&format!("\nCould not bind bridge socket: {err}\n"));
            state.acp.close();
            if let Some(ref file) = state.conversation_file {
                release_conversation(file);
            }
            return 1;
        }
    };

    let accept_tx = event_tx.clone();
    let accept_tasks = state.tasks.clone();
    let accept_cancel = state.cancel.clone();
    state.tasks.spawn(async move {
        let mut next_sub_id = 1u64;
        loop {
            let (stream, _) = tokio::select! {
                biased;
                () = accept_cancel.cancelled() => break,
                res = listener.accept() => match res {
                    Ok(accepted) => accepted,
                    Err(_) => break,
                },
            };
            let sub_id = next_sub_id;
            next_sub_id += 1;
            let (read_half, mut write_half) = stream.into_split();
            let (sub_out_tx, mut sub_out_rx) = mpsc::unbounded_channel::<String>();
            if accept_tx
                .send(BridgeEvent::SubscriberConnected {
                    sub_id,
                    tx: sub_out_tx,
                })
                .is_err()
            {
                break;
            }
            let writer_cancel = accept_cancel.clone();
            let writer = accept_tasks.spawn(async move {
                loop {
                    let line = tokio::select! {
                        biased;
                        () = writer_cancel.cancelled() => break,
                        maybe = sub_out_rx.recv() => match maybe {
                            Some(line) => line,
                            None => break,
                        },
                    };
                    if write_half.write_all(line.as_bytes()).await.is_err() {
                        break;
                    }
                    let _ = write_half.flush().await;
                }
            });
            let ev_tx = accept_tx.clone();
            let reader_cancel = accept_cancel.clone();
            accept_tasks.spawn(async move {
                let mut reader = BufReader::new(read_half);
                let mut line = String::new();
                loop {
                    let read = tokio::select! {
                        biased;
                        () = reader_cancel.cancelled() => break,
                        res = reader.read_line(&mut line) => res,
                    };
                    let Ok(n) = read else {
                        break;
                    };
                    if n == 0 {
                        break;
                    }
                    let trimmed = line.trim_end_matches(['\r', '\n']);
                    if let Some(req) = parse_bridge_request(trimmed) {
                        let _ = ev_tx.send(BridgeEvent::SubscriberRequest {
                            sub_id,
                            request: req,
                        });
                    }
                    line.clear();
                }
                writer.abort();
                let _ = ev_tx.send(BridgeEvent::SubscriberDisconnected { sub_id });
            });
        }
    });

    state.status("idle", None);

    let mut stdin_rx = stdin_rx.unwrap_or_else(spawn_stdin_reader);

    #[cfg(unix)]
    let (mut sigint, mut sigterm, mut sighup) = if handle_signals {
        (
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt()).ok(),
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).ok(),
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::hangup()).ok(),
        )
    } else {
        (None, None, None)
    };

    let exit_code: i32 = loop {
        #[cfg(unix)]
        let sig_fut = async {
            tokio::select! {
                _ = async {
                    if let Some(ref mut s) = sigint { s.recv().await; } else { std::future::pending::<()>().await; }
                } => 130i32,
                _ = async {
                    if let Some(ref mut s) = sigterm { s.recv().await; } else { std::future::pending::<()>().await; }
                } => 143i32,
                _ = async {
                    if let Some(ref mut s) = sighup { s.recv().await; } else { std::future::pending::<()>().await; }
                } => 129i32,
            }
        };
        #[cfg(not(unix))]
        let sig_fut = std::future::pending::<i32>();

        tokio::select! {
            code = sig_fut => break code,
            _ = async { let _ = exited_rx.wait_for(|&v| v).await; } => {
                state.write(&format!("\n{} exited.\n", state.agent.name));
                break 1;
            }
            maybe_stdin = stdin_rx.recv() => {
                match maybe_stdin {
                    Some(bytes) => {
                        if let Some(code) = state.handle_stdin_chunk(&bytes) {
                            break code;
                        }
                    }
                    None => break 0,
                }
            }
            Some(msg) = acp_rx.recv() => {
                state.handle_acp_incoming(msg);
            }
            Some(ev) = event_rx.recv() => {
                match ev {
                    BridgeEvent::SubscriberConnected { sub_id, tx } => {
                        if state.unsupported.is_some() || state.session_id.is_none() {
                            let reason = if state.unsupported.is_some() {
                                BridgeUnavailable::UnsupportedAgentVersion
                            } else {
                                BridgeUnavailable::AgentSignedOut
                            };
                            let mut line = serialize_bridge_message(&BridgeMessage::Unavailable { reason });
                            line.push('\n');
                            let _ = tx.send(line);
                            // Drop `tx` so the writer closes cleanly after flushing.
                            continue;
                        }
                        let Some(sid) = state.session_id.clone() else {
                            continue;
                        };
                        state.subscribers.insert(sub_id, tx);
                        state.send_to(
                            sub_id,
                            &BridgeMessage::Hello {
                                conversation_id: sid,
                                entries: state.entries.clone(),
                                images: state.takes_images,
                            },
                        );
                        if !state.config.is_empty() {
                            state.send_to(
                                sub_id,
                                &BridgeMessage::Config {
                                    options: state.config.clone(),
                                },
                            );
                        }
                        if !state.commands.is_empty() {
                            state.send_to(
                                sub_id,
                                &BridgeMessage::Commands {
                                    commands: state.commands.clone(),
                                },
                            );
                        }
                    }
                    BridgeEvent::SubscriberDisconnected { sub_id } => {
                        state.subscribers.remove(&sub_id);
                    }
                    BridgeEvent::SubscriberRequest { sub_id, request } => {
                        match request {
                            BridgeRequest::Prompt { seq, text } => {
                                state.enqueue_prompt(text, true);
                                state.send_to(sub_id, &BridgeMessage::Prompted { seq });
                            }
                            BridgeRequest::SetConfig { seq, config_id, value } => {
                                let Some(sid) = state.session_id.clone() else {
                                    state.send_to(sub_id, &BridgeMessage::ConfigSet { seq, ok: false });
                                    continue;
                                };
                                let acp = state.acp.clone();
                                let tx = state.event_tx.clone();
                                state.tasks.spawn(async move {
                                    let result = acp
                                        .request(
                                            "session/set_config_option",
                                            json!({
                                                "sessionId": sid,
                                                "configId": config_id,
                                                "value": value,
                                            }),
                                        )
                                        .await;
                                    let _ = tx.send(BridgeEvent::ConfigSetFinished {
                                        sub_id,
                                        seq,
                                        session_id: sid,
                                        config_id,
                                        value,
                                        result,
                                    });
                                });
                            }
                            BridgeRequest::Stop { seq } => {
                                if state.active_turn.is_none() {
                                    state.send_to(sub_id, &BridgeMessage::Stopped { seq, stopped: true });
                                    continue;
                                }
                                let (done_tx, done_rx) = oneshot::channel();
                                if let Some(ref mut turn) = state.active_turn {
                                    turn.done_waiters.push(done_tx);
                                }
                                state.cancel_active_turn();
                                let sub_tx = state.subscribers.get(&sub_id).cloned();
                                state.tasks.spawn(async move {
                                    let stopped = tokio::time::timeout(STOP_WAIT_TIMEOUT, done_rx)
                                        .await
                                        .is_ok();
                                    if let Some(tx) = sub_tx {
                                        let mut line = serialize_bridge_message(&BridgeMessage::Stopped {
                                            seq,
                                            stopped,
                                        });
                                        line.push('\n');
                                        let _ = tx.send(line);
                                    }
                                });
                            }
                            BridgeRequest::Attach { seq, media_type, data } => {
                                if state.takes_images {
                                    let name = state.attach_image(media_type, data);
                                    state.send_to(sub_id, &BridgeMessage::Attached { seq, name });
                                }
                            }
                        }
                    }
                    BridgeEvent::TurnFinished { result } => {
                        state.finish_turn(result);
                    }
                    BridgeEvent::ConfigSetFinished {
                        sub_id,
                        seq,
                        session_id,
                        config_id,
                        value,
                        result,
                    } => {
                        match result {
                            Ok(val) => {
                                state.apply_config(val.get("configOptions"));
                                state.chosen.insert(config_id, value);
                                if let Some(ref file) = state.conversation_file {
                                    let _ = record_session(file, &session_id, Some(&state.chosen));
                                }
                                state.send_to(sub_id, &BridgeMessage::ConfigSet { seq, ok: true });
                            }
                            Err(_) => {
                                state.send_to(sub_id, &BridgeMessage::ConfigSet { seq, ok: false });
                            }
                        }
                    }
                    BridgeEvent::RetrySignInFinished {
                        result,
                        loaded_config,
                        reapply_choices: maybe_choices,
                        clear_entries,
                    } => {
                        state.retrying_signin = false;
                        if clear_entries {
                            state.entries.clear();
                        }
                        match result {
                            Ok(Some(sid)) => {
                                state.session_id = Some(sid.clone());
                                if let Some(opts) = loaded_config {
                                    state.config = opts;
                                    state.broadcast(&BridgeMessage::Config {
                                        options: state.config.clone(),
                                    });
                                }
                                if let Some(choices) = maybe_choices {
                                    reapply_choices(&mut state, &mut acp_rx, &sid, choices).await;
                                }
                                state.write(&format!("\nSigned in to {}.\n", state.agent.name));
                            }
                            Ok(None) => state.write_sign_in_prompt(),
                            Err(err) => state.write_could_not_start(&err),
                        }
                    }
                }
            }
        }
    };

    // Teardown: restore TTY, stop listener & subscribers, close ACP, unlink socket, release claim.
    state.tty.set_raw_mode(false);
    state.cancel.cancel();
    state.tasks.close();
    state.subscribers.clear();
    state.acp.close();
    let _ = fs::remove_file(&socket_path);
    if let Some(ref file) = state.conversation_file {
        release_conversation(file);
    }
    let _ = tokio::time::timeout(Duration::from_secs(1), state.tasks.wait()).await;
    let _ = std::io::stdout().flush();
    exit_code
}
