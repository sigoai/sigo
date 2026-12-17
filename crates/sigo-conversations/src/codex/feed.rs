use super::discovery::*;
use super::entries::*;
use super::parse::*;
use super::*;
use crate::feed::{FeedEvent, OpenFeed};
use crate::time::now_iso_utc;
use tokio_util::task::TaskTracker;

async fn start_rollout(
    transcript_path: PathBuf,
    event_tx: mpsc::UnboundedSender<FeedEvent>,
) -> std::io::Result<(Vec<ConversationEntry>, bool, ActiveTail)> {
    let base_path = transcript_path.clone();
    let base = tokio::task::spawn_blocking(move || codex_base_history(&base_path, 0))
        .await
        .unwrap_or_default();
    let tx_entries = event_tx.clone();
    let tx_unreadable = event_tx;
    let mut parser = CodexLineParser::new();
    let (initial, unreadable, tail) = ActiveTail::start(
        transcript_path,
        Box::new(move |line| parser.parse(line)),
        Box::new(move |entries| {
            let _ = tx_entries.send(FeedEvent::Entries(entries));
        }),
        Box::new(move || {
            let _ = tx_unreadable.send(FeedEvent::Unreadable);
        }),
    )
    .await?;
    let mut history = base;
    history.extend(initial);
    Ok((history, unreadable, tail))
}

/// Starts tailing a Codex rollout, watching its SessionStart & PermissionRequest hook reports.
pub async fn start_codex_feed(
    report_path: PathBuf,
    report: CodexReport,
    latest_count: usize,
    poll_ms: Duration,
    event_tx: mpsc::UnboundedSender<FeedEvent>,
) -> std::io::Result<OpenFeed> {
    let (stop_tx, stop_rx) = watch::channel(false);
    let tracker = TaskTracker::new();
    let tails: Arc<StdMutex<Vec<ActiveTail>>> = Arc::new(StdMutex::new(Vec::new()));

    let (history, unreadable, rollout_tail) =
        start_rollout(report.transcript_path.clone(), event_tx.clone()).await?;
    tails.lock_unpoisoned().push(rollout_tail);

    let latest = latest_within_budget(&history, latest_count, FRAME_ENTRIES_BUDGET);
    let from = history.len().saturating_sub(latest.len());

    let permission_path = codex_permission_path(&report_path);
    let initial_perm_path = permission_path.clone();
    let initial_session_id = report.session_id.clone();
    let initial_perm = tokio::task::spawn_blocking(move || {
        read_codex_permission(&initial_perm_path, &initial_session_id)
    })
    .await
    .ok()
    .flatten();

    let mut opening_entries = latest;
    let mut initial_asked_at: Option<String> = None;
    if let Some((perm_entry, _)) = initial_perm {
        let perm_at = entry_at(&perm_entry).map(ToOwned::to_owned);
        initial_asked_at = perm_at.clone();
        let last_at = history.last().and_then(entry_at);
        let answered = match (last_at, perm_at.as_deref()) {
            (Some(last), Some(asked)) => last > asked,
            _ => false,
        };
        if !answered {
            opening_entries.push(perm_entry);
        }
    }

    if !unreadable {
        let mut watch_stop = stop_rx;
        let watch_tails = Arc::clone(&tails);
        let watch_tx = event_tx;
        let mut current_session = report.session_id.clone();
        let mut asked_at = initial_asked_at;
        tracker.spawn(async move {
            let mut switches = 0u64;
            let mut ticker = tokio::time::interval(poll_ms.max(Duration::from_millis(250)));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            ticker.tick().await;
            loop {
                tokio::select! {
                    _ = async { let _ = watch_stop.wait_for(|&v| v).await; } => break,
                    _ = ticker.tick() => {
                        let pp = permission_path.clone();
                        let cur = current_session.clone();
                        if let Ok(Some((perm, _))) = tokio::task::spawn_blocking(move || {
                            read_codex_permission(&pp, &cur)
                        })
                        .await
                        {
                            let perm_at = entry_at(&perm).map(ToOwned::to_owned);
                            if perm_at != asked_at {
                                asked_at = perm_at;
                                let _ = watch_tx.send(FeedEvent::Entries(vec![perm]));
                            }
                        }

                        let rp = report_path.clone();
                        let next_report = tokio::task::spawn_blocking(move || read_codex_report(&rp))
                            .await
                            .ok()
                            .flatten();
                        let Some(next_report) = next_report else {
                            continue;
                        };
                        if next_report.session_id == current_session {
                            continue;
                        }
                        current_session = next_report.session_id.clone();
                        asked_at = None;
                        for mut tail in watch_tails.lock_unpoisoned().drain(..) {
                            tail.stop();
                        }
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

                        let target = current_session.clone();
                        loop {
                            let rp2 = report_path.clone();
                            let resolved = tokio::task::spawn_blocking(move || {
                                resolve_codex_conversation(&rp2)
                            })
                            .await
                            .ok();
                            if *watch_stop.borrow() {
                                return;
                            }
                            if let Some(Ok(found)) = resolved
                                && found.session_id == target
                            {
                                if let Ok((next_history, next_unreadable, next_tail)) =
                                    start_rollout(found.transcript_path, watch_tx.clone()).await
                                {
                                    watch_tails.lock_unpoisoned().push(next_tail);
                                    if next_unreadable {
                                        let _ = watch_tx.send(FeedEvent::Unreadable);
                                        return;
                                    }
                                    if !next_history.is_empty() {
                                        let slice = latest_within_budget(
                                            &next_history,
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
        conversation_id: report.session_id,
        initial_entries: opening_entries,
        initial_more: from > 0,
        unreadable,
        refuses_images: false,
        bridge: None,
        history,
        from,
        stop_tx,
        tracker,
        tails,
    })
}
