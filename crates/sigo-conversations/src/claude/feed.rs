use super::parse::*;
use super::permission::*;
use super::*;
use crate::feed::{FeedEvent, OpenFeed};
use crate::time::{now_iso_utc, parse_iso_unix_ms};
use sigo_types::sync::MutexExt;
use tokio_util::task::TaskTracker;

#[derive(Debug, Clone)]
pub(crate) struct SubagentFile {
    tool_use_id: String,
    path: PathBuf,
    finished: bool,
}

pub(crate) fn is_agent_meta_filename(name: &str) -> bool {
    let Some(stem) = name
        .strip_prefix("agent-")
        .and_then(|s| s.strip_suffix(".meta.json"))
    else {
        return false;
    };
    !stem.is_empty()
        && stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub(crate) fn list_subagents(transcript_path: &Path) -> Vec<SubagentFile> {
    let stem = transcript_path
        .to_string_lossy()
        .strip_suffix(".jsonl")
        .map(PathBuf::from)
        .unwrap_or_else(|| transcript_path.to_path_buf());
    let dir = stem.join("subagents");
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !is_agent_meta_filename(&name) {
            continue;
        }
        let Ok(raw) = fs::read_to_string(entry.path()) else {
            continue;
        };
        let Ok(Value::Object(meta)) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let Some(tool_use_id) = meta
            .get("toolUseId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 256)
        else {
            continue;
        };
        let spawn_depth = meta.get("spawnDepth").and_then(Value::as_i64).unwrap_or(1);
        if spawn_depth > 1 {
            continue;
        }
        let finished = meta
            .get("finished")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let jsonl_name = name.replace(".meta.json", ".jsonl");
        found.push(SubagentFile {
            tool_use_id: tool_use_id.to_owned(),
            path: dir.join(jsonl_name),
            finished,
        });
    }
    found
}

/// Starts tailing a Claude Code conversation, its subagents, its permission hook report,
/// and its session file (for `/clear` switches).
pub async fn start_claude_feed(
    claude_home: PathBuf,
    conversation: ClaudeConversation,
    permission_path: Option<PathBuf>,
    latest_count: usize,
    poll_ms: Duration,
    event_tx: mpsc::UnboundedSender<FeedEvent>,
) -> std::io::Result<OpenFeed> {
    let (stop_tx, stop_rx) = watch::channel(false);
    let tracker = TaskTracker::new();
    let tails: Arc<StdMutex<Vec<ActiveTail>>> = Arc::new(StdMutex::new(Vec::new()));
    let tracked_subagents: Arc<StdMutex<HashSet<String>>> = Arc::new(StdMutex::new(HashSet::new()));

    let (main_initial, unreadable, main_tail) = start_claude_conversation_tail(
        conversation.transcript_path.clone(),
        event_tx.clone(),
        poll_ms,
        stop_rx.clone(),
        Arc::clone(&tails),
        Arc::clone(&tracked_subagents),
        tracker.clone(),
    )
    .await?;

    tails.lock_unpoisoned().push(main_tail);

    let mut opening_entries =
        latest_within_budget(&main_initial, latest_count, FRAME_ENTRIES_BUDGET);
    let from = main_initial.len().saturating_sub(opening_entries.len());

    let mut initial_asked_at: Option<String> = None;
    if let Some(ref perm_path) = permission_path {
        let pp = perm_path.clone();
        let sess = conversation.session_id.clone();
        if let Ok(Some((perm_entry, perm_ms))) =
            tokio::task::spawn_blocking(move || read_claude_permission(&pp, &sess)).await
        {
            let perm_at = entry_at(&perm_entry).map(ToOwned::to_owned);
            initial_asked_at = perm_at;
            let last_ms = main_initial
                .last()
                .and_then(entry_at)
                .and_then(parse_iso_unix_ms);
            let answered = last_ms.is_some_and(|last| last > perm_ms);
            if !answered {
                opening_entries.push(perm_entry);
            }
        }
    }

    let shared_session = Arc::new(StdMutex::new(conversation.session_id.clone()));

    if !unreadable {
        if let Some(perm_path) = permission_path {
            let perm_session = Arc::clone(&shared_session);
            let perm_tx = event_tx.clone();
            let mut perm_stop = stop_rx.clone();
            let mut asked_at = initial_asked_at;
            tracker.spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(1));
                ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                ticker.tick().await;
                loop {
                    tokio::select! {
                        _ = async { let _ = perm_stop.wait_for(|&v| v).await; } => break,
                        _ = ticker.tick() => {
                            let cur = perm_session.lock_unpoisoned().clone();
                            let pp = perm_path.clone();
                            if let Ok(Some((perm, _))) = tokio::task::spawn_blocking(move || {
                                read_claude_permission(&pp, &cur)
                            })
                            .await
                            {
                                let perm_at = entry_at(&perm).map(ToOwned::to_owned);
                                if perm_at != asked_at {
                                    asked_at = perm_at;
                                    let _ = perm_tx.send(FeedEvent::Entries(vec![perm]));
                                }
                            }
                        }
                    }
                }
            });
        }

        let watch_home = claude_home;
        let watch_pid = conversation.pid;
        let initial_session_id = conversation.session_id.clone();
        let watch_session = Arc::clone(&shared_session);
        let watch_tx = event_tx;
        let mut watch_stop = stop_rx;
        let watch_tails = Arc::clone(&tails);
        let watch_subs = Arc::clone(&tracked_subagents);
        let watch_tracker = tracker.clone();
        tracker.spawn(async move {
            let mut current_session = initial_session_id;
            let mut switches = 0u64;
            let mut ticker = tokio::time::interval(poll_ms.max(Duration::from_millis(250)));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            ticker.tick().await;
            loop {
                tokio::select! {
                    _ = async { let _ = watch_stop.wait_for(|&v| v).await; } => break,
                    _ = ticker.tick() => {
                        let home_clone = watch_home.clone();
                        let session = tokio::task::spawn_blocking(move || {
                            read_claude_session_file(&home_clone, Some(watch_pid))
                        })
                        .await;
                        let Ok(Ok(found)) = session else {
                            continue;
                        };
                        if found.session_id == current_session {
                            continue;
                        }
                        current_session = found.session_id.clone();
                        watch_session.lock_unpoisoned().clone_from(&current_session);
                        for mut tail in watch_tails.lock_unpoisoned().drain(..) {
                            tail.stop();
                        }
                        watch_subs.lock_unpoisoned().clear();
                        switches += 1;
                        let _ = watch_tx.send(FeedEvent::Entries(vec![ConversationEntry {
                            kind: Some(conversation_entry::Kind::Message(MessageEntry {
                                id: format!("new-conversation-{switches}"),
                                kind: MessageKind::NewConversation as i32,
                                text: String::new(),
                                at: Some(now_iso_utc()),
                                usage: None,
                                continues: false,
                                ask: None,
                            })),
                        }]));

                        // Wait until the new session's transcript file appears on disk.
                        let target_session = current_session.clone();
                        loop {
                            let home_c = watch_home.clone();
                            let sess_c = target_session.clone();
                            let found_path = tokio::task::spawn_blocking(move || {
                                find_claude_transcript(&home_c, &sess_c)
                            })
                            .await
                            .ok()
                            .flatten();
                            if *watch_stop.borrow() {
                                return;
                            }
                            if let Some(next_path) = found_path {
                                if let Ok((next_initial, next_unreadable, next_tail)) =
                                    start_claude_conversation_tail(
                                        next_path,
                                        watch_tx.clone(),
                                        poll_ms,
                                        watch_stop.clone(),
                                        Arc::clone(&watch_tails),
                                        Arc::clone(&watch_subs),
                                        watch_tracker.clone(),
                                    )
                                    .await
                                {
                                    watch_tails.lock_unpoisoned().push(next_tail);
                                    if next_unreadable {
                                        let _ = watch_tx.send(FeedEvent::Unreadable);
                                        return;
                                    }
                                    if !next_initial.is_empty() {
                                        let slice = latest_within_budget(
                                            &next_initial,
                                            latest_count,
                                            FRAME_ENTRIES_BUDGET,
                                        );
                                        if !slice.is_empty() {
                                            let _ = watch_tx.send(FeedEvent::Entries(slice));
                                        }
                                    }
                                }
                                break;
                            }
                            // Check if session switched again while waiting.
                            let home_recheck = watch_home.clone();
                            if let Ok(Ok(again)) = tokio::task::spawn_blocking(move || {
                                read_claude_session_file(&home_recheck, Some(watch_pid))
                            })
                            .await
                                && again.session_id != target_session
                            {
                                break;
                            }
                            tokio::select! {
                                _ = watch_stop.wait_for(|&v| v) => return,
                                _ = tokio::time::sleep(poll_ms) => {}
                            }
                        }
                    }
                }
            }
        });
    }

    Ok(OpenFeed {
        conversation_id: conversation.session_id,
        initial_entries: opening_entries,
        initial_more: from > 0,
        unreadable,
        refuses_images: false,
        bridge: None,
        history: main_initial,
        from,
        stop_tx,
        tracker,
        tails,
    })
}

async fn start_claude_conversation_tail(
    transcript_path: PathBuf,
    event_tx: mpsc::UnboundedSender<FeedEvent>,
    poll_ms: Duration,
    stop_rx: watch::Receiver<bool>,
    tails: Arc<StdMutex<Vec<ActiveTail>>>,
    tracked_subagents: Arc<StdMutex<HashSet<String>>>,
    tracker: TaskTracker,
) -> std::io::Result<(Vec<ConversationEntry>, bool, ActiveTail)> {
    let tx_entries = event_tx.clone();
    let tx_unreadable = event_tx.clone();
    let sub_path = transcript_path.clone();
    let sub_tails = Arc::clone(&tails);
    let sub_tracked = Arc::clone(&tracked_subagents);
    let sub_stop = stop_rx.clone();
    let sub_tracker = tracker.clone();

    let (main_initial, main_unreadable, main_tail) = ActiveTail::start(
        transcript_path.clone(),
        Box::new(|line| parse_claude_line(line, None)),
        Box::new(move |entries| {
            let new_agents: Vec<String> = entries
                .iter()
                .filter_map(|e| match e.kind.as_ref() {
                    Some(conversation_entry::Kind::ToolCall(c))
                        if c.tool == ToolKind::Agent as i32 && c.parent.is_none() =>
                    {
                        Some(c.tool_use_id.clone())
                    }
                    _ => None,
                })
                .collect();
            let _ = tx_entries.send(FeedEvent::Entries(entries));
            for tool_use_id in new_agents {
                let p = sub_path.clone();
                let t = Arc::clone(&sub_tails);
                let tr = Arc::clone(&sub_tracked);
                let tx = tx_entries.clone();
                let mut st = sub_stop.clone();
                let task_tracker = sub_tracker.clone();
                task_tracker.spawn(async move {
                    let deadline = Instant::now() + FIND_SUBAGENT_TIMEOUT;
                    while Instant::now() < deadline && !*st.borrow() {
                        if tr.lock_unpoisoned().contains(&tool_use_id) {
                            return;
                        }
                        let pc = p.clone();
                        let found = tokio::task::spawn_blocking(move || list_subagents(&pc))
                            .await
                            .ok()
                            .and_then(|list| {
                                list.into_iter().find(|s| s.tool_use_id == tool_use_id)
                            });
                        if let Some(sub) = found {
                            let inserted = tr.lock_unpoisoned().insert(sub.tool_use_id.clone());
                            if !inserted {
                                return;
                            }
                            let parent_id = sub.tool_use_id.clone();
                            let tx_sub = tx.clone();
                            if let Ok((sub_init, _, mut sub_tail)) = ActiveTail::start(
                                sub.path,
                                Box::new(move |line| parse_claude_line(line, Some(&parent_id))),
                                Box::new(move |ev| {
                                    let _ = tx_sub.send(FeedEvent::Entries(ev));
                                }),
                                Box::new(|| {}),
                            )
                            .await
                            {
                                if !sub_init.is_empty() {
                                    let _ = tx.send(FeedEvent::Entries(sub_init));
                                }
                                if sub.finished || *st.borrow() {
                                    sub_tail.stop();
                                } else {
                                    t.lock_unpoisoned().push(sub_tail);
                                }
                            }
                            return;
                        }
                        tokio::select! {
                            _ = st.wait_for(|&v| v) => return,
                            _ = tokio::time::sleep(poll_ms) => {}
                        }
                    }
                });
            }
        }),
        Box::new(move || {
            let _ = tx_unreadable.send(FeedEvent::Unreadable);
        }),
    )
    .await?;

    // Collect existing subagent transcripts and nest them right after their Agent call.
    let tp_clone = transcript_path.clone();
    let subagents = tokio::task::spawn_blocking(move || list_subagents(&tp_clone))
        .await
        .unwrap_or_default();
    let mut nested_map: HashMap<String, Vec<ConversationEntry>> = HashMap::new();
    for sub in subagents {
        let already = !tracked_subagents
            .lock_unpoisoned()
            .insert(sub.tool_use_id.clone());
        if already {
            continue;
        }
        let parent_id = sub.tool_use_id.clone();
        let tx_sub = event_tx.clone();
        if let Ok((sub_init, _, mut sub_tail)) = ActiveTail::start(
            sub.path,
            Box::new(move |line| parse_claude_line(line, Some(&parent_id))),
            Box::new(move |ev| {
                let _ = tx_sub.send(FeedEvent::Entries(ev));
            }),
            Box::new(|| {}),
        )
        .await
        {
            nested_map.insert(sub.tool_use_id.clone(), sub_init);
            if sub.finished || *stop_rx.borrow() {
                sub_tail.stop();
            } else {
                tails.lock_unpoisoned().push(sub_tail);
            }
        }
    }

    let mut combined = Vec::with_capacity(main_initial.len());
    for entry in main_initial {
        let agent_call_id = match entry.kind.as_ref() {
            Some(conversation_entry::Kind::ToolCall(c)) if c.tool == ToolKind::Agent as i32 => {
                Some(c.tool_use_id.clone())
            }
            _ => None,
        };
        combined.push(entry);
        if let Some(call_id) = agent_call_id
            && let Some(sub_entries) = nested_map.remove(&call_id)
        {
            combined.extend(sub_entries);
        }
    }

    Ok((combined, main_unreadable, main_tail))
}
