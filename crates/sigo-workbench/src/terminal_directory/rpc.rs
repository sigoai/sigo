use super::{
    Arc, CoreId, DEFAULT_PREVIEW_LINES, DirectoryTarget, DomainError, Duration, EnvironmentId,
    ErrorKind, HashSet, MAX_PREVIEW_BATCH, MAX_PREVIEW_LINES, Notify, PREVIEW_REFRESH_DELAY,
    PreviewTopicCursor, TerminalAttachParams, TerminalDirectoryManager, diff_preview_maps,
    invalid_request_error, is_valid_ref_part, preview_replay_key, session_required_error, watch,
};
use sigo_protocol::terminals::v1::{
    EndTerminalRequest, EndTerminalResponse, ListDirectoryRequest, ListDirectoryResponse,
    PreviewTopicCursor as WireCursor, ReadFinishedScreenRequest, ReadFinishedScreenResponse,
    ReadTerminalPreviewsRequest, ReadTerminalPreviewsResponse, ReconnectMachineRequest,
    ReconnectMachineResponse, RemoveMachineRequest, RemoveMachineResponse, RerunTerminalRequest,
    RerunTerminalResponse, StageScreenshotRequest, StageScreenshotResponse,
    StreamTerminalPreviewsRequest, StreamTerminalPreviewsResponse, TerminalDirectoryService,
    TerminalPreviewCaughtUp, TerminalPreviewDelta, TerminalRef, stream_terminal_previews_response,
};
use sigo_rpc::{ResponseSink, RpcAuthorizer, RpcContext, Trailer, WorkbenchCall};
impl From<PreviewTopicCursor> for WireCursor {
    fn from(cursor: PreviewTopicCursor) -> Self {
        Self {
            generation: cursor.generation,
            seq: cursor.seq,
        }
    }
}

fn parse_machine(
    environment_id: &str,
    machine_id: &str,
) -> Result<(CoreId, EnvironmentId), DomainError> {
    let invalid = || invalid_request_error("Invalid machine reference.");
    Ok((
        machine_id.parse().map_err(|_| invalid())?,
        environment_id.parse().map_err(|_| invalid())?,
    ))
}

pub(super) fn validate_terminal_ref(
    reference: Option<&TerminalRef>,
) -> Result<DirectoryTarget, DomainError> {
    let Some(r) = reference else {
        return Err(invalid_request_error("Missing terminal reference."));
    };
    if !is_valid_ref_part(&r.environment_id)
        || !is_valid_ref_part(&r.core_id)
        || !is_valid_ref_part(&r.terminal_id)
    {
        return Err(invalid_request_error("Invalid terminal reference."));
    }
    let invalid = || invalid_request_error("Invalid terminal reference.");
    Ok(DirectoryTarget {
        environment: r.environment_id.parse().map_err(|_| invalid())?,
        core_id: r.core_id.parse().map_err(|_| invalid())?,
        terminal_id: r.terminal_id.parse().map_err(|_| invalid())?,
    })
}

pub(super) fn validate_preview_request(
    references: &[TerminalRef],
    lines: Option<u32>,
) -> Result<(Vec<DirectoryTarget>, usize), DomainError> {
    if references.is_empty() || references.len() > MAX_PREVIEW_BATCH {
        return Err(invalid_request_error(
            "Preview batch must contain 1..=16 references.",
        ));
    }
    let max_lines = match lines {
        None => DEFAULT_PREVIEW_LINES,
        Some(n) if (1..=MAX_PREVIEW_LINES).contains(&(n as usize)) => n as usize,
        Some(_) => {
            return Err(invalid_request_error(
                "Preview lines must be between 1 and 40.",
            ));
        }
    };
    let mut seen = HashSet::with_capacity(references.len());
    let mut unique = Vec::with_capacity(references.len());
    for raw in references {
        let valid = validate_terminal_ref(Some(raw))?;
        if seen.insert(valid.clone()) {
            unique.push(valid);
        }
    }
    Ok((unique, max_lines))
}

/// Generated `sigo.terminals.v1.TerminalDirectoryService` implementation (ADR-0081).
pub struct TerminalDirectoryRpcService {
    directory: TerminalDirectoryManager,
}

impl TerminalDirectoryRpcService {
    pub fn new(directory: TerminalDirectoryManager) -> Self {
        Self { directory }
    }
}

impl<A> TerminalDirectoryService<A> for TerminalDirectoryRpcService
where
    A: RpcAuthorizer,
    A::WorkbenchCtx: WorkbenchCall,
{
    async fn list_directory(
        &self,
        _caller: A::WorkbenchCtx,
        request: ListDirectoryRequest,
    ) -> Result<ListDirectoryResponse, Trailer> {
        Ok(ListDirectoryResponse {
            directory: Some(self.directory.list_directory(request.refresh).await?.into()),
        })
    }

    async fn rerun_terminal(
        &self,
        caller: A::WorkbenchCtx,
        request: RerunTerminalRequest,
    ) -> Result<RerunTerminalResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.directory.config.allow_remote_writes;
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        let reference = validate_terminal_ref(request.reference.as_ref())?;
        let terminal_id = self
            .directory
            .rerun_terminal(reference, &env_id, may_control)
            .await?;
        Ok(RerunTerminalResponse {
            terminal_id: terminal_id.into_inner(),
        })
    }

    async fn end_terminal(
        &self,
        caller: A::WorkbenchCtx,
        request: EndTerminalRequest,
    ) -> Result<EndTerminalResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.directory.config.allow_remote_writes;
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        let reference = validate_terminal_ref(request.reference.as_ref())?;
        self.directory
            .end_terminal(reference, &env_id, may_control)
            .await?;
        Ok(EndTerminalResponse {})
    }

    async fn reconnect_machine(
        &self,
        caller: A::WorkbenchCtx,
        request: ReconnectMachineRequest,
    ) -> Result<ReconnectMachineResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.directory.config.allow_remote_writes;
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        let (id, environment) = parse_machine(&request.environment_id, &request.machine_id)?;
        self.directory
            .reconnect_machine(id, environment, &env_id, may_control)
            .await?;
        Ok(ReconnectMachineResponse {})
    }

    async fn remove_machine(
        &self,
        caller: A::WorkbenchCtx,
        request: RemoveMachineRequest,
    ) -> Result<RemoveMachineResponse, Trailer> {
        let may_control = caller.is_local_owner() || self.directory.config.allow_remote_writes;
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        let (id, environment) = parse_machine(&request.environment_id, &request.machine_id)?;
        self.directory
            .remove_machine(id, environment, &env_id, may_control)
            .await?;
        Ok(RemoveMachineResponse {})
    }

    async fn read_finished_screen(
        &self,
        caller: A::WorkbenchCtx,
        request: ReadFinishedScreenRequest,
    ) -> Result<ReadFinishedScreenResponse, Trailer> {
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        let reference = validate_terminal_ref(request.reference.as_ref())?;
        let ctx = caller.rpc_context();
        let fut = self.directory.read_finished_screen(reference, &env_id);
        if ctx.is_cancelled() {
            return Err(if ctx.is_revoked() {
                session_required_error().into()
            } else {
                DomainError::new(ErrorKind::Cancelled, "", "Request cancelled.").into()
            });
        }
        let out = tokio::select! {
            res = fut => res,
            () = ctx.cancelled() => {
                return Err(if ctx.is_revoked() {
                    session_required_error().into()
                } else {
                    DomainError::new(ErrorKind::Cancelled, "", "Request cancelled.").into()
                });
            }
        };
        if ctx.is_revoked() {
            Err(session_required_error().into())
        } else {
            Ok(ReadFinishedScreenResponse { text: out? })
        }
    }

    async fn read_terminal_previews(
        &self,
        _caller: A::WorkbenchCtx,
        request: ReadTerminalPreviewsRequest,
    ) -> Result<ReadTerminalPreviewsResponse, Trailer> {
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        self.directory
            .read_terminal_previews(request, &env_id)
            .await
    }

    async fn stream_terminal_previews(
        &self,
        caller: A::WorkbenchCtx,
        request: StreamTerminalPreviewsRequest,
        responses: ResponseSink<StreamTerminalPreviewsResponse>,
    ) -> Result<(), Trailer> {
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        self.directory
            .stream_terminal_previews(request, responses, caller.rpc_context(), env_id)
            .await
    }

    async fn stage_screenshot(
        &self,
        _caller: A::LocalOwnerCtx,
        request: StageScreenshotRequest,
    ) -> Result<StageScreenshotResponse, Trailer> {
        let env_id = self
            .directory
            .config
            .environment_scope
            .environment_id()
            .await;
        let target = validate_terminal_ref(request.target.as_ref())?;
        Ok(StageScreenshotResponse {
            path: self
                .directory
                .stage_screenshot(target, request.name, request.data, &env_id)
                .await?,
        })
    }
}

impl TerminalDirectoryManager {
    /// Reads a batch of trimmed read-only screen previews without taking control.
    pub async fn read_terminal_previews(
        &self,
        req: ReadTerminalPreviewsRequest,
        environment_id: &EnvironmentId,
    ) -> Result<ReadTerminalPreviewsResponse, Trailer> {
        let (targets, max_lines) = validate_preview_request(&req.references, req.lines)?;
        let previews = self
            .fetch_preview_map(&targets, environment_id, max_lines)
            .await;
        Ok(ReadTerminalPreviewsResponse { previews })
    }

    /// Streams an initial preview snapshot followed by debounced deltas on terminal output.
    pub async fn stream_terminal_previews(
        &self,
        parsed: StreamTerminalPreviewsRequest,
        sink: ResponseSink<StreamTerminalPreviewsResponse>,
        ctx: &RpcContext,
        environment_id: EnvironmentId,
    ) -> Result<(), Trailer> {
        let (targets, max_lines) = validate_preview_request(&parsed.references, parsed.lines)?;

        let mut current = self
            .fetch_preview_map(&targets, &environment_id, max_lines)
            .await;
        if ctx.is_cancelled() {
            return if ctx.is_revoked() {
                Err(session_required_error().into())
            } else {
                Ok(())
            };
        }

        let topic_mode = parsed.resume_cursor.is_some();
        let resume = parsed.resume_cursor.map(|cursor| PreviewTopicCursor {
            generation: cursor.generation,
            seq: cursor.seq,
        });
        let replay_key = preview_replay_key(&targets, &environment_id, max_lines);
        let (initial_cursor, resumed_previews) =
            self.checkpoint_previews(&replay_key, &current, resume.as_ref());

        let mut revision: u64 = initial_cursor.seq.max(1);
        if topic_mode {
            if let Some(before) = resumed_previews {
                if let Some(delta) = diff_preview_maps(&before, &current) {
                    let delta_msg = StreamTerminalPreviewsResponse {
                        revision,
                        cursor: Some(initial_cursor.clone().into()),
                        event: Some(stream_terminal_previews_response::Event::Delta(
                            TerminalPreviewDelta {
                                upserts: delta.upserts,
                                removes: delta.removes,
                            },
                        )),
                    };
                    if sink.send(&delta_msg).await.is_err() {
                        return Ok(());
                    }
                }
            } else {
                let initial = StreamTerminalPreviewsResponse {
                    revision,
                    cursor: Some(initial_cursor.clone().into()),
                    event: Some(stream_terminal_previews_response::Event::Snapshot(
                        ReadTerminalPreviewsResponse {
                            previews: current.clone(),
                        },
                    )),
                };
                if sink.send(&initial).await.is_err() {
                    return Ok(());
                }
            }
            let caught_up = StreamTerminalPreviewsResponse {
                revision,
                cursor: Some(initial_cursor.clone().into()),
                event: Some(stream_terminal_previews_response::Event::CaughtUp(
                    TerminalPreviewCaughtUp {
                        cursor: Some(initial_cursor.into()),
                    },
                )),
            };
            if sink.send(&caught_up).await.is_err() {
                return Ok(());
            }
        } else {
            let initial = StreamTerminalPreviewsResponse {
                revision,
                cursor: Some(initial_cursor.into()),
                event: Some(stream_terminal_previews_response::Event::Snapshot(
                    ReadTerminalPreviewsResponse {
                        previews: current.clone(),
                    },
                )),
            };
            if sink.send(&initial).await.is_err() {
                return Ok(());
            }
        }

        // Spawn passive observe-only invalidation watchers for each targeted terminal in this environment.
        // They never request a viewer lease or send input, and drop immediately when the stream ends.
        let invalidation = Arc::new(Notify::new());
        let (stop_tx, stop_rx) = watch::channel(false);
        let mut watcher_tasks = tokio::task::JoinSet::new();
        for target_ref in targets.iter().filter(|r| r.environment == environment_id) {
            let mgr = self.clone();
            let ref_clone = target_ref.clone();
            let notify = Arc::clone(&invalidation);
            let mut stop = stop_rx.clone();
            watcher_tasks.spawn(async move {
                let Some(core_target) = mgr.resolve_core_target(&ref_clone.core_id).await else {
                    return;
                };
                if !core_target.session.is_framed() {
                    return;
                }
                let routed = core_target.route_address(ref_clone.terminal_id.as_str());
                let params = TerminalAttachParams {
                    caller: None,
                    cols: 80,
                    display: None,
                    history: Some(0),
                    observe: Some(true),
                    resize_notifications: Some(false),
                    resumed: None,
                    rows: 24,
                    terminal: routed,
                    size_control: None,
                };
                let Ok(mut channel) = core_target
                    .session
                    .attach_terminal(params, Some(Duration::from_secs(5)))
                    .await
                else {
                    return;
                };
                loop {
                    tokio::select! {
                        _ = stop.wait_for(|&v| v) => break,
                        frame = channel.next_frame() => {
                            notify.notify_one();
                            if frame.is_none() {
                                break;
                            }
                        }
                    }
                }
            });
        }

        let stream_result = loop {
            if ctx.is_cancelled() {
                break if ctx.is_revoked() {
                    Err(session_required_error().into())
                } else {
                    Ok(())
                };
            }

            tokio::select! {
                () = ctx.cancelled() => {
                    break if ctx.is_revoked() {
                        Err(session_required_error().into())
                    } else {
                        Ok(())
                    };
                }
                () = invalidation.notified() => {
                    // Coalesce bursty PTY output before re-reading plain screen text.
                    tokio::select! {
                        () = ctx.cancelled() => {
                            break if ctx.is_revoked() {
                                Err(session_required_error().into())
                            } else {
                                Ok(())
                            };
                        }
                        () = tokio::time::sleep(PREVIEW_REFRESH_DELAY) => {}
                    }
                    if ctx.is_revoked() {
                        break Err(session_required_error().into());
                    }
                    let next = self
                        .fetch_preview_map(&targets, &environment_id, max_lines)
                        .await;
                    if let Some(delta) = diff_preview_maps(&current, &next) {
                        current = next;
                        let (next_cursor, _) = self.checkpoint_previews(&replay_key, &current, None);
                        revision = next_cursor.seq.max(revision.saturating_add(1));
                        let msg = StreamTerminalPreviewsResponse {
                            revision,
                            cursor: Some(next_cursor.into()),
                            event: Some(stream_terminal_previews_response::Event::Delta(TerminalPreviewDelta { upserts: delta.upserts, removes: delta.removes })),
                        };
                        if sink.send(&msg).await.is_err() {
                            break Ok(());
                        }
                    }
                }
            }
        };

        let _ = stop_tx.send_replace(true);
        watcher_tasks.abort_all();
        stream_result
    }
}
