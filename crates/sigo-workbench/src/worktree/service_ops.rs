use super::{
    Arc, BTreeMap, Catalog, Choice, Config, CoreError, CoreId, CreateTerminalPlacement,
    DomainError, EnteredWorktree, ErrorKind, HERDR_APP_DOC_NAME, HERDR_SEEN_LABEL,
    HERDR_SPACE_LABEL, HERDR_TAB_LABEL, HashMap, HashSet, LayoutEditOutcome, LayoutIntent,
    LayoutManager, Mutex, SpaceId, StartedTerminal, TerminalRunParams, TerminalStreams,
    VersionedSnapshot, WorktreeBranchPlanKind, WorktreeCatalogCheckout, WorktreeLocation,
    WorktreeManager, build_enter_response, codes, compute_branch_intent,
    deterministic_worktree_intent_id, edit_layout_document, enter_support,
    find_spaces_for_checkouts, git_location, invalid_req, layout_has_space, layout_ids,
    login_shell, path_basename, read_git_catalog, read_layout_doc, reclaim_terminal,
    recover_worktree_terminal, resolve_or_create_branch_checkout, space_places,
    verify_git_checkout,
};

impl WorktreeManager {
    pub fn new(config: Config, streams: TerminalStreams, layout: LayoutManager) -> Self {
        Self {
            config,
            streams,
            layout,
            enter_locks: Arc::new(Mutex::new(HashMap::new())),
            uncertain_launches: Arc::new(Mutex::new(HashSet::new())),
            scratch_in_flight: Arc::new(Mutex::new(HashMap::new())),
            local_availability: Arc::new(Mutex::new(None)),
            remembered_availability: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub(super) async fn core_enter_lock(&self, core_id: &CoreId) -> Arc<Mutex<()>> {
        let mut guard = self.enter_locks.lock().await;
        Arc::clone(
            guard
                .entry(core_id.to_owned())
                .or_insert_with(|| Arc::new(Mutex::new(()))),
        )
    }

    /// Handles `WorktreeService/GetWorktreeCatalog`.
    pub(super) async fn get_worktree_catalog(
        &self,
        core_id: CoreId,
        space_id: SpaceId,
        expected: Option<WorktreeLocation>,
        branch: Option<String>,
    ) -> Result<Catalog, DomainError> {
        let Some((_, session)) = self.streams.find_core_session(&core_id).await else {
            return Err(DomainError::new(
                ErrorKind::NotFound,
                codes::CORE_UNAVAILABLE,
                format!("Core `{core_id}` is unavailable."),
            ));
        };

        let snapshot = read_layout_doc(&session).await.map_err(|_| {
            DomainError::new(
                ErrorKind::Unavailable,
                codes::WORKTREE_CATALOG_UNAVAILABLE,
                "Could not read layout document.",
            )
        })?;
        let cwds = self.collect_terminal_cwds(&core_id, &session).await;
        let places = space_places(snapshot.value.as_ref(), &cwds);
        let Some(source_cwd) = places.get(space_id.as_str()) else {
            return Err(DomainError::new(
                ErrorKind::Unavailable,
                codes::WORKTREE_CATALOG_UNAVAILABLE,
                "Space checkout unavailable.",
            ));
        };

        let source = git_location(source_cwd).await.map_err(|()| {
            DomainError::new(
                ErrorKind::Unavailable,
                codes::WORKTREE_CATALOG_UNAVAILABLE,
                "Could not inspect repository checkout.",
            )
        })?;

        if let Some(expected) = expected {
            let matches = source.as_ref().is_some_and(|s| {
                s.common_dir == expected.common_dir && s.checkout == expected.checkout
            });
            if !matches {
                return Err(DomainError::new(
                    ErrorKind::FailedPrecondition,
                    codes::WORKTREE_SOURCE_CHANGED,
                    "The source checkout changed.",
                ));
            }
        }

        let Some(source) = source else {
            return Ok(Catalog::NotGit);
        };

        let catalog = read_git_catalog(&source).await.map_err(|()| {
            DomainError::new(
                ErrorKind::Unavailable,
                codes::WORKTREE_CATALOG_UNAVAILABLE,
                "Could not list repository worktrees.",
            )
        })?;

        let (intent, existing_spaces) = if let Some(ref branch) = branch {
            let computed = compute_branch_intent(&catalog, branch)
                .await
                .map_err(|()| {
                    DomainError::new(
                        ErrorKind::Unavailable,
                        codes::WORKTREE_CATALOG_UNAVAILABLE,
                        "Could not resolve branch intent.",
                    )
                })?;
            (Some(computed), HashMap::new())
        } else {
            let paths: HashSet<String> = catalog.checkouts.iter().map(|c| c.path.clone()).collect();
            let found = find_spaces_for_checkouts(
                snapshot.value.as_ref(),
                &places,
                &source.common_dir,
                &paths,
            )
            .await;
            (None, found)
        };

        let checkouts = catalog
            .checkouts
            .into_iter()
            .map(|entry| {
                let space = existing_spaces.get(&entry.path).map(|(id, name)| {
                    let display = name
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map_or_else(|| path_basename(&entry.path), ToOwned::to_owned);
                    (id.clone(), display)
                });
                WorktreeCatalogCheckout {
                    path: entry.path,
                    branch: entry.branch,
                    head: entry.head,
                    space,
                }
            })
            .collect();

        Ok(Catalog::Repository {
            source: catalog.source,
            main: catalog.main,
            checkouts,
            intent,
        })
    }

    #[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
    pub(super) async fn enter_worktree(
        &self,
        core_id: CoreId,
        space_id: SpaceId,
        source: WorktreeLocation,
        choice: Choice,
        may_control: bool,
    ) -> Result<EnteredWorktree, DomainError> {
        let Some((_, session)) = self.streams.find_core_session(&core_id).await else {
            return Err(DomainError::new(
                ErrorKind::NotFound,
                codes::CORE_UNAVAILABLE,
                format!("Core `{core_id}` is unavailable."),
            ));
        };

        let lock = self.core_enter_lock(&core_id).await;
        let _guard = lock.lock().await;

        let initial_snapshot = read_layout_doc(&session).await.map_err(|_| {
            DomainError::new(
                ErrorKind::Unavailable,
                codes::WORKTREE_OPEN_FAILED,
                "Could not read layout document.",
            )
        })?;
        let initial_cwds = self.collect_terminal_cwds(&core_id, &session).await;
        let initial_places = space_places(initial_snapshot.value.as_ref(), &initial_cwds);
        let Some(source_cwd) = initial_places.get(space_id.as_str()) else {
            return Err(DomainError::new(
                ErrorKind::Unavailable,
                codes::WORKTREE_OPEN_FAILED,
                "Space checkout unavailable.",
            ));
        };
        let current = git_location(source_cwd).await.map_err(|()| {
            DomainError::new(
                ErrorKind::Unavailable,
                codes::WORKTREE_OPEN_FAILED,
                "Could not inspect source checkout.",
            )
        })?;
        if current.as_ref() != Some(&source) {
            return Err(DomainError::new(
                ErrorKind::FailedPrecondition,
                codes::WORKTREE_SOURCE_CHANGED,
                "The source checkout changed.",
            ));
        }

        let catalog = read_git_catalog(&source).await.map_err(|()| {
            DomainError::new(
                ErrorKind::Unavailable,
                codes::WORKTREE_OPEN_FAILED,
                "Could not read repository worktree catalog.",
            )
        })?;

        let target_path = match choice {
            Choice::Open(path) => {
                if catalog.checkouts.iter().any(|c| c.path == path) {
                    path
                } else {
                    return Err(DomainError::new(
                        ErrorKind::FailedPrecondition,
                        codes::INVALID_WORKTREE,
                        "This checkout is no longer available.",
                    ));
                }
            }
            Choice::Branch {
                branch,
                kind: expected_kind,
                path,
            } => {
                if expected_kind != WorktreeBranchPlanKind::Open && !may_control {
                    return Err(DomainError::new(
                        ErrorKind::PermissionDenied,
                        codes::CONTROL_DENIED,
                        "Control permission is required to create a worktree.",
                    ));
                }
                resolve_or_create_branch_checkout(
                    &catalog,
                    &branch,
                    expected_kind,
                    &path,
                    may_control,
                )
                .await?
            }
        };

        let id = deterministic_worktree_intent_id(&core_id, &source.common_dir, &target_path)?;
        let ids = layout_ids(&id).ok_or_else(|| invalid_req("Invalid worktree intent."))?;
        let launch_key = (core_id.clone(), id.clone());

        for _attempt in 0..5 {
            let snapshot = read_layout_doc(&session).await.map_err(|_| {
                DomainError::new(
                    ErrorKind::Unavailable,
                    codes::WORKTREE_OPEN_FAILED,
                    "Could not read layout document.",
                )
            })?;
            let cwds = self.collect_terminal_cwds(&core_id, &session).await;
            let places = space_places(snapshot.value.as_ref(), &cwds);
            let mut single_path = HashSet::new();
            single_path.insert(target_path.clone());
            let existing = find_spaces_for_checkouts(
                snapshot.value.as_ref(),
                &places,
                &source.common_dir,
                &single_path,
            )
            .await;

            let verified = verify_git_checkout(&source, &target_path)
                .await
                .map_err(|()| {
                    DomainError::new(
                        ErrorKind::Unavailable,
                        codes::WORKTREE_OPEN_FAILED,
                        "Could not verify checkout.",
                    )
                })?;
            let Some(verified_path) = verified else {
                return Err(DomainError::new(
                    ErrorKind::FailedPrecondition,
                    codes::INVALID_WORKTREE,
                    "This checkout is no longer available.",
                ));
            };

            let matched_space_id = if verified_path == source.checkout
                && layout_has_space(snapshot.value.as_ref(), &space_id)
            {
                Some(space_id.clone())
            } else {
                existing.get(&verified_path).map(|(sid, _)| sid.clone())
            };

            if let Some(existing_space_id) = matched_space_id {
                self.uncertain_launches.lock().await.remove(&launch_key);
                return Ok(build_enter_response(
                    existing_space_id,
                    verified_path,
                    &snapshot,
                ));
            }

            if !may_control {
                return Err(DomainError::new(
                    ErrorKind::PermissionDenied,
                    codes::CONTROL_DENIED,
                    "Control permission is required to open a worktree Space.",
                ));
            }

            let recovered = recover_worktree_terminal(
                &session,
                snapshot.value.as_ref(),
                &ids.space_id,
                &ids.tab_id,
                &verified_path,
            )
            .await?;

            let (address, adopted) = if let Some(addr) = recovered {
                (addr, true)
            } else {
                if self.uncertain_launches.lock().await.contains(&launch_key) {
                    return Err(DomainError::new(
                        ErrorKind::DeadlineExceeded,
                        codes::OUTCOME_UNKNOWN,
                        "Worktree terminal launch outcome is uncertain.",
                    ));
                }
                let mut labels = BTreeMap::new();
                labels.insert(HERDR_SPACE_LABEL.to_owned(), ids.space_id.to_string());
                labels.insert(HERDR_TAB_LABEL.to_owned(), ids.tab_id.to_string());
                labels.insert(HERDR_SEEN_LABEL.to_owned(), "0".to_owned());
                let params = TerminalRunParams {
                    argv: Some(vec![login_shell(), "-l".to_owned()]),
                    cwd: Some(verified_path.clone()),
                    labels: Some(labels),
                    keep: Some(false),
                    no_parent: Some(true),
                    no_notify: Some(true),
                    ..Default::default()
                };
                match session.terminal_run(params).await {
                    Ok(res) => (enter_support::parse_worktree_address(&res.address)?, false),
                    Err(err) if err.is_write_outcome_unknown() => {
                        self.uncertain_launches
                            .lock()
                            .await
                            .insert(launch_key.clone());
                        return Err(DomainError::new(
                            ErrorKind::DeadlineExceeded,
                            codes::OUTCOME_UNKNOWN,
                            "Worktree terminal launch outcome is unknown.",
                        ));
                    }
                    Err(CoreError::Rpc(ref rpc_err))
                        if rpc_err.kind == herdr_client::types::CoreErrorKind::SpawnFailed =>
                    {
                        return Err(DomainError::new(
                            ErrorKind::Unavailable,
                            codes::WORKTREE_SPAWN_FAILED,
                            "Could not start worktree shell.",
                        ));
                    }
                    Err(_) => {
                        return Err(DomainError::new(
                            ErrorKind::Unavailable,
                            codes::WORKTREE_OPEN_FAILED,
                            "Could not open worktree.",
                        ));
                    }
                }
            };

            let started = StartedTerminal {
                address: address.clone(),
                cwd: Some(verified_path.clone()),
            };
            let intent = LayoutIntent::CreateTerminal {
                id: id.clone(),
                placement: CreateTerminalPlacement::Space {
                    name: None,
                    folder: Some(verified_path.clone()),
                },
                name: None,
            };
            let edited = edit_layout_document(
                snapshot.version,
                snapshot.value.as_ref(),
                snapshot.version,
                &intent,
                Some(&started),
            );
            let Some(after_doc) = edited.after else {
                if !adopted {
                    reclaim_terminal(&session, &address).await;
                }
                if matches!(edited.outcome, LayoutEditOutcome::Conflict) {
                    continue;
                }
                return Err(DomainError::new(
                    ErrorKind::FailedPrecondition,
                    codes::INVALID_WORKTREE,
                    "Could not place worktree Space.",
                ));
            };

            match session
                .doc_set(HERDR_APP_DOC_NAME, snapshot.version, after_doc.clone())
                .await
            {
                Ok(res) => {
                    let committed = VersionedSnapshot {
                        version: res.version,
                        value: Some(after_doc),
                    };
                    self.layout.notify(&core_id, committed.clone());
                    self.uncertain_launches.lock().await.remove(&launch_key);
                    return Ok(build_enter_response(
                        ids.space_id,
                        verified_path,
                        &committed,
                    ));
                }
                // A conflict retries the loop with a fresh snapshot.
                Err(err) if err.is_conflict() => {
                    if !adopted {
                        reclaim_terminal(&session, &address).await;
                    }
                }
                Err(err) if err.is_write_outcome_unknown() => {
                    return Err(DomainError::new(
                        ErrorKind::DeadlineExceeded,
                        codes::OUTCOME_UNKNOWN,
                        "Worktree layout commit outcome is unknown.",
                    ));
                }
                Err(_) => {
                    if !adopted {
                        reclaim_terminal(&session, &address).await;
                    }
                    return Err(DomainError::new(
                        ErrorKind::Unavailable,
                        codes::WORKTREE_OPEN_FAILED,
                        "Could not commit worktree Space.",
                    ));
                }
            }
        }

        Err(DomainError::new(
            ErrorKind::Unavailable,
            codes::LAYOUT_UNAVAILABLE,
            "Layout kept changing while opening worktree.",
        ))
    }
}
