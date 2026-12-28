use super::{
    BTreeMap, CoreId, Duration, HashMap, HashSet, LayoutManager, LayoutTopicCursor,
    MAX_WATCH_CORES, RepositoryProjection, Value, VersionedSnapshot, build_layout_view_value,
    codes, diff_topic_value, home_dir, invalid_req, mpsc, read_layout_doc, space_places,
    validate_id,
};
use sigo_protocol::layout::v1::{
    LayoutCaughtUp, LayoutPatch, WatchLayoutRequest, WatchLayoutResponse,
};
use sigo_rpc::{ResponseSink, RpcContext, StatusCode, Trailer};

impl From<LayoutTopicCursor> for sigo_protocol::layout::v1::LayoutTopicCursor {
    fn from(cursor: LayoutTopicCursor) -> Self {
        Self {
            generation: cursor.generation,
            seq: cursor.seq,
        }
    }
}
impl From<sigo_protocol::layout::v1::LayoutTopicCursor> for LayoutTopicCursor {
    fn from(cursor: sigo_protocol::layout::v1::LayoutTopicCursor) -> Self {
        Self {
            generation: cursor.generation,
            seq: cursor.seq,
        }
    }
}

impl LayoutManager {
    /// Handles `LayoutService/WatchLayout` (server-streaming RPC).
    pub async fn watch_layout(
        &self,
        req: WatchLayoutRequest,
        resp: &ResponseSink<WatchLayoutResponse>,
        ctx: &RpcContext,
    ) -> Result<(), Trailer> {
        let unique_ids = parse_watch_cores(req.core_ids)?;
        let resume = req.resume_cursor.map(Into::into);
        let mut topic_key = unique_ids.clone();
        topic_key.sort();

        let mut subs = Vec::new();
        let mut last_sent = HashMap::<CoreId, u64>::new();
        let mut last_snapshots = HashMap::<CoreId, VersionedSnapshot>::new();
        let mut last_repo_fingerprints = HashMap::new();
        // Cores whose last frame went out while Git was still reading.
        let mut unsettled = HashSet::<CoreId>::new();
        let mut local_core_ids = HashSet::<CoreId>::new();
        let mut current_views = BTreeMap::<CoreId, Value>::new();
        let mut initial_entries = Vec::new();
        let home = home_dir();

        for core_id in &unique_ids {
            let Some((session, on)) = self.resolve_layout_target(core_id).await else {
                continue;
            };
            let Ok(fresh) = read_layout_doc(&session, on.as_deref()).await else {
                continue;
            };
            let mut sub = self.subscribe_core(core_id, fresh, on.is_some());
            let fresh = sub.rx.borrow_and_update().clone();
            let cwds = self.config.agent_projection.terminal_cwds(core_id);
            let places = space_places(fresh.value.as_ref(), &cwds);
            let RepositoryProjection {
                repositories_json,
                pending: pending_repositories,
                settled,
            } = if on.is_some() {
                RepositoryProjection::none()
            } else {
                local_core_ids.insert(core_id.clone());
                last_repo_fingerprints.insert(
                    core_id.clone(),
                    crate::worktree::space_repositories_fingerprint(fresh.value.as_ref(), &cwds),
                );
                self.repositories.refresh(fresh.value.as_ref(), &cwds).await
            };
            if !settled {
                unsettled.insert(core_id.clone());
            }
            let view_val = build_layout_view_value(
                &fresh,
                &places,
                home.as_deref(),
                &repositories_json,
                &pending_repositories,
            );
            current_views.insert(core_id.clone(), view_val);
            last_sent.insert(core_id.clone(), fresh.version);
            last_snapshots.insert(core_id.clone(), fresh.clone());
            initial_entries.push((
                core_id.clone(),
                fresh,
                places,
                repositories_json,
                pending_repositories,
            ));
            subs.push((core_id.clone(), sub));
        }

        if subs.is_empty() {
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::CORE_UNAVAILABLE,
                "None of the requested cores are available.",
            ));
        }

        let (initial_cursor, resumed_views) =
            self.checkpoint_topic(&topic_key, &current_views, resume.as_ref());

        if !send_initial_frames(
            resp,
            &initial_entries,
            &current_views,
            home.as_deref(),
            initial_cursor,
            resume.is_some(),
            resumed_views,
        )
        .await?
        {
            return Ok(());
        }
        let (tx, mut rx) = mpsc::channel::<(CoreId, VersionedSnapshot)>(32);
        // Aborts the forwarders when this future is dropped, for example at the call deadline.
        let mut forwarders = tokio::task::JoinSet::new();
        for (core_id, mut sub) in subs {
            let tx = tx.clone();
            forwarders.spawn(async move {
                // Keep `sub` alive for the full watch lifetime so Drop decrements subscribers.
                while sub.rx.changed().await.is_ok() {
                    let snap = sub.rx.borrow_and_update().clone();
                    if tx.send((core_id.clone(), snap)).await.is_err() {
                        break;
                    }
                }
                drop(sub);
            });
        }
        drop(tx);

        let mut repo_tick = tokio::time::interval(Duration::from_secs(1));
        repo_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        repo_tick.tick().await;

        loop {
            tokio::select! {
                () = ctx.cancelled() => break,
                _ = repo_tick.tick(), if !local_core_ids.is_empty() => {
                    let mut send_failed = false;
                    for core_id in &local_core_ids {
                        let Some(snap) = last_snapshots.get(core_id).cloned() else {
                            continue;
                        };
                        let cwds = self.config.agent_projection.terminal_cwds(core_id);
                        let fp = crate::worktree::space_repositories_fingerprint(
                            snap.value.as_ref(),
                            &cwds,
                        );
                        let has_changed = last_repo_fingerprints.get(core_id) != Some(&fp);
                        if !has_changed && !unsettled.contains(core_id) {
                            continue;
                        }
                        last_repo_fingerprints.insert(core_id.clone(), fp);
                        let RepositoryProjection {
                            repositories_json,
                            pending: pending_repositories,
                            settled,
                        } = if has_changed {
                            self.repositories.refresh(snap.value.as_ref(), &cwds).await
                        } else {
                            self.repositories.known(snap.value.as_ref(), &cwds)
                        };
                        if settled {
                            unsettled.remove(core_id);
                        } else {
                            unsettled.insert(core_id.clone());
                        }
                        let places = space_places(snap.value.as_ref(), &cwds);
                        let next_view = build_layout_view_value(
                            &snap,
                            &places,
                            home.as_deref(),
                            &repositories_json,
                            &pending_repositories,
                        );
                        if !has_changed && current_views.get(core_id) == Some(&next_view) {
                            continue;
                        }
                        current_views.insert(core_id.clone(), next_view);
                        let (next_cursor, _) = self.checkpoint_topic(&topic_key, &current_views, None);
                        let frame = WatchLayoutResponse {
                            core_id: core_id.to_string(),
                            snapshot: Some(snap.to_proto()?),
                            places,
                            home: home.clone(),
                            cursor: Some(next_cursor.into()),
                            caught_up: None,
                            patch: None,
                            repositories_json,
                            pending_repositories,
                        };
                        if resp.send(&frame).await.is_err() {
                            send_failed = true;
                            break;
                        }
                    }
                    if send_failed {
                        break;
                    }
                }
                maybe_update = rx.recv() => {
                    let Some((core_id, snap)) = maybe_update else {
                        break;
                    };
                    if last_sent.get(&core_id).copied() == Some(snap.version) {
                        continue;
                    }
                    let cwds = self.config.agent_projection.terminal_cwds(&core_id);
                    let places = space_places(snap.value.as_ref(), &cwds);
                    let RepositoryProjection {
                        repositories_json,
                        pending: pending_repositories,
                        settled,
                    } = if local_core_ids.contains(&core_id) {
                        last_repo_fingerprints.insert(
                            core_id.clone(),
                            crate::worktree::space_repositories_fingerprint(
                                snap.value.as_ref(),
                                &cwds,
                            ),
                        );
                        self.repositories.refresh(snap.value.as_ref(), &cwds).await
                    } else {
                        RepositoryProjection::none()
                    };
                    if settled {
                        unsettled.remove(&core_id);
                    } else {
                        unsettled.insert(core_id.clone());
                    }
                    let next_view = build_layout_view_value(
                        &snap,
                        &places,
                        home.as_deref(),
                        &repositories_json,
                        &pending_repositories,
                    );
                    let prev_view = current_views.insert(core_id.clone(), next_view.clone());
                    last_snapshots.insert(core_id.clone(), snap.clone());
                    let (next_cursor, _) = self.checkpoint_topic(&topic_key, &current_views, None);
                    let frame = if resume.is_some()
                        && let Some(ref before) = prev_view
                        && let Some(ops) = diff_topic_value(before, &next_view)
                        && let Ok(patch_json) = serde_json::to_string(&ops)
                    {
                        WatchLayoutResponse {
                            core_id: core_id.to_string(),
                            snapshot: None,
                            places: HashMap::new(),
                            home: None,
                            cursor: Some(next_cursor.into()),
                            caught_up: None,
                            patch: Some(LayoutPatch {
                                core_id: core_id.to_string(),
                                patch_json,
                            }),
                            repositories_json: HashMap::new(),
                            pending_repositories: Vec::new(),
                        }
                    } else {
                        WatchLayoutResponse {
                            core_id: core_id.to_string(),
                            snapshot: Some(snap.to_proto()?),
                            places,
                            home: home.clone(),
                            cursor: Some(next_cursor.into()),
                            caught_up: None,
                            patch: None,
                            repositories_json,
                            pending_repositories,
                        }
                    };
                    if resp.send(&frame).await.is_err() {
                        break;
                    }
                    last_sent.insert(core_id, snap.version);
                }
            }
        }

        Ok(())
    }
}

type InitialEntry = (
    CoreId,
    VersionedSnapshot,
    HashMap<String, String>,
    HashMap<String, String>,
    Vec<String>,
);

async fn send_initial_frames(
    resp: &ResponseSink<WatchLayoutResponse>,
    initial_entries: &[InitialEntry],
    current_views: &BTreeMap<CoreId, Value>,
    home: Option<&str>,
    initial_cursor: LayoutTopicCursor,
    resuming: bool,
    resumed_views: Option<BTreeMap<CoreId, Value>>,
) -> Result<bool, Trailer> {
    if resuming {
        if let Some(before_views) = resumed_views {
            if &before_views != current_views {
                for (core_id, fresh, places, repositories_json, pending_repositories) in
                    initial_entries
                {
                    let after_view = current_views.get(core_id);
                    let before_view = before_views.get(core_id);
                    if let (Some(b), Some(a)) = (before_view, after_view) {
                        if b == a {
                            continue;
                        }
                        if let Some(ops) = diff_topic_value(b, a)
                            && let Ok(patch_json) = serde_json::to_string(&ops)
                        {
                            let patch_frame = WatchLayoutResponse {
                                core_id: core_id.to_string(),
                                snapshot: None,
                                places: HashMap::new(),
                                home: None,
                                cursor: Some(initial_cursor.clone().into()),
                                caught_up: None,
                                patch: Some(LayoutPatch {
                                    core_id: core_id.to_string(),
                                    patch_json,
                                }),
                                repositories_json: HashMap::new(),
                                pending_repositories: Vec::new(),
                            };
                            if resp.send(&patch_frame).await.is_err() {
                                return Ok(false);
                            }
                            continue;
                        }
                    }
                    let full_frame = WatchLayoutResponse {
                        core_id: core_id.to_string(),
                        snapshot: Some(fresh.to_proto()?),
                        places: places.clone(),
                        home: home.map(str::to_owned),
                        cursor: Some(initial_cursor.clone().into()),
                        caught_up: None,
                        patch: None,
                        repositories_json: repositories_json.clone(),
                        pending_repositories: pending_repositories.clone(),
                    };
                    if resp.send(&full_frame).await.is_err() {
                        return Ok(false);
                    }
                }
            }
        } else {
            for (core_id, fresh, places, repositories_json, pending_repositories) in initial_entries
            {
                let initial_frame = WatchLayoutResponse {
                    core_id: core_id.to_string(),
                    snapshot: Some(fresh.to_proto()?),
                    places: places.clone(),
                    home: home.map(str::to_owned),
                    cursor: Some(initial_cursor.clone().into()),
                    caught_up: None,
                    patch: None,
                    repositories_json: repositories_json.clone(),
                    pending_repositories: pending_repositories.clone(),
                };
                if resp.send(&initial_frame).await.is_err() {
                    return Ok(false);
                }
            }
        }
        let caught_up_frame = WatchLayoutResponse {
            core_id: String::new(),
            snapshot: None,
            places: HashMap::new(),
            home: None,
            cursor: Some(initial_cursor.clone().into()),
            caught_up: Some(LayoutCaughtUp {
                cursor: Some(initial_cursor.into()),
            }),
            patch: None,
            repositories_json: HashMap::new(),
            pending_repositories: Vec::new(),
        };
        if resp.send(&caught_up_frame).await.is_err() {
            return Ok(false);
        }
    } else {
        for (core_id, fresh, places, repositories_json, pending_repositories) in initial_entries {
            let initial_frame = WatchLayoutResponse {
                core_id: core_id.to_string(),
                snapshot: Some(fresh.to_proto()?),
                places: places.clone(),
                home: home.map(str::to_owned),
                cursor: Some(initial_cursor.clone().into()),
                caught_up: None,
                patch: None,
                repositories_json: repositories_json.clone(),
                pending_repositories: pending_repositories.clone(),
            };
            if resp.send(&initial_frame).await.is_err() {
                return Ok(false);
            }
        }
    }

    Ok(true)
}

fn parse_watch_cores(core_ids: Vec<String>) -> Result<Vec<CoreId>, Trailer> {
    if core_ids.is_empty() || core_ids.len() > MAX_WATCH_CORES {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            codes::INVALID_REQUEST,
            "WatchLayout requires between 1 and 64 core IDs.",
        ));
    }

    let mut unique_ids = Vec::with_capacity(core_ids.len());
    let mut seen = HashSet::new();
    for id in core_ids {
        validate_id(&id, "core_id")?;
        let id: CoreId = id.parse().map_err(|_| invalid_req("Invalid core_id."))?;
        if seen.insert(id.clone()) {
            unique_ids.push(id);
        }
    }

    Ok(unique_ids)
}
