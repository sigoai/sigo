use super::{
    ATTACH_NOTICE_SENTINEL, Arc, AttachState, AttachTarget, BASE64_STD, CONNECT_TIMEOUT,
    CliDaemonClient, CliError, ControlOwner, DETAIL_REQUEST_ID, Deserialize, DownstreamRecord,
    Duration, EnvironmentId, ErrorCode, FailureContext, InputReceiptResult, InputRejection,
    Instant, LocalClientError, MOUNT_ID, MountHistory, MountMode, OutputWriter, Path,
    REMOTE_CATALOG_TIMEOUT, RESIZE_DEBOUNCE, RecordDecoder, RemoteConnectError, Serialize,
    TERMINAL_RECORDS_VERSION, TakeResult, TerminalReference, UpstreamRecord, encode_upstream,
    local_client_failure, mpsc, open_remote_terminal_attach, recv_opt, recv_stop_signal,
    reported_failure,
};
use base64::Engine as _;
use sigo_types::id::ApprovalRequestId;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AttachDataRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    encoding: &'static str,
    data: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AttachDaemonNotice {
    kind: String,
    #[serde(default)]
    request_id: Option<ApprovalRequestId>,
    #[serde(default)]
    code: Option<String>,
}

#[cfg(unix)]
pub(super) enum AttemptOutcome {
    CleanExit,
    Disconnected,
    Fatal(CliError),
}

/// The update failure for a Computer service whose terminal records revision is not this CLI's.
/// `computer_id` names the selected Computer, or is `None` for this one.
pub(super) fn records_revision_failure(
    version: u16,
    computer_id: Option<&EnvironmentId>,
) -> Option<CliError> {
    let cli_outdated = match version.cmp(&TERMINAL_RECORDS_VERSION) {
        std::cmp::Ordering::Equal => return None,
        std::cmp::Ordering::Less => false,
        std::cmp::Ordering::Greater => true,
    };
    let daemon_version = None;
    Some(match computer_id {
        Some(computer_id) => CliError::from_domain(
            reported_failure(if cli_outdated {
                "update_client"
            } else {
                "update_daemon"
            }),
            FailureContext::RemoteComputer { computer_id },
        ),
        None => CliError::from_domain(
            local_client_failure(if cli_outdated {
                LocalClientError::UpdateClient { daemon_version }
            } else {
                LocalClientError::UpdateDaemon { daemon_version }
            }),
            FailureContext::LocalDaemon,
        ),
    })
}

#[cfg(unix)]
#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(super) async fn run_single_connection(
    state_dir: &Path,
    target: &mut AttachTarget,
    reference: &TerminalReference,
    state: &mut AttachState,
    output: &mut OutputWriter<'_>,
    stdin_rx: &mut mpsc::Receiver<Vec<u8>>,
    sigint: &mut Option<tokio::signal::unix::Signal>,
    sigterm: &mut Option<tokio::signal::unix::Signal>,
    sighup: &mut Option<tokio::signal::unix::Signal>,
    sigquit: &mut Option<tokio::signal::unix::Signal>,
    sigwinch: &mut Option<tokio::signal::unix::Signal>,
) -> AttemptOutcome {
    let computer_id = match &*target {
        AttachTarget::Local => None,
        AttachTarget::Remote(remote) => Some(remote.entry.computer.id.clone()),
    };
    let (client, raw_stream, writable) = match target {
        AttachTarget::Local => {
            let Ok(c) = CliDaemonClient::connect(state_dir, CONNECT_TIMEOUT).await else {
                return AttemptOutcome::Disconnected;
            };
            let Ok(raw_stream) = c.open_terminal_records_stream() else {
                c.close();
                return AttemptOutcome::Disconnected;
            };
            (c, raw_stream, true)
        }
        AttachTarget::Remote(remote) => {
            match open_remote_terminal_attach(
                state_dir,
                &remote.catalog,
                &remote.entry,
                reference,
                REMOTE_CATALOG_TIMEOUT,
            )
            .await
            {
                Ok(attached) => (attached.client, attached.stream, attached.writable),
                Err(
                    RemoteConnectError::Other(err)
                    | RemoteConnectError::PendingApproval { error: err, .. },
                ) => return AttemptOutcome::Fatal(err),
                Err(_) => return AttemptOutcome::Disconnected,
            }
        }
    };
    let stream = Arc::new(raw_stream);
    // Dedicated reader task keeps `MuxStream::recv()` out of `tokio::select!` (it is not cancel-safe).
    // A full queue pauses the reader, applying mux backpressure without dropping records.
    let (stream_rx_tx, mut stream_rx) = mpsc::channel(4);
    let reader_stream = Arc::clone(&stream);
    let reader_tracker = tokio_util::task::TaskTracker::new();
    let reader_task = reader_tracker.spawn(async move {
        loop {
            match reader_stream.recv().await {
                Ok(Some(bytes)) => {
                    if stream_rx_tx.send(Ok(bytes)).await.is_err() {
                        break;
                    }
                }
                Ok(None) => break,
                Err(_) => {
                    let _ = stream_rx_tx.send(Err(())).await;
                    break;
                }
            }
        }
    });

    let mut connection = Connection {
        state,
        stream: &stream,
        reference,
        computer_id,
        writable,
        decoder: RecordDecoder::downstream(),
        saw_hello: false,
        mounted: false,
    };
    let mut pending_resize_at: Option<Instant> = None;

    let outcome = loop {
        let resize_fut = async {
            if let Some(at) = pending_resize_at {
                tokio::time::sleep_until(tokio::time::Instant::from_std(at)).await;
            } else {
                std::future::pending::<()>().await;
            }
        };

        tokio::select! {
            biased;
            () = recv_stop_signal(sigint, sigterm, sighup, sigquit) => {
                if connection.mounted
                    && let Ok(bytes) = encode_upstream(&UpstreamRecord::Unmount { mount_id: MOUNT_ID })
                {
                    let _ = stream.send(bytes).await;
                }
                break AttemptOutcome::CleanExit;
            }
            maybe_bytes = stdin_rx.recv() => {
                match maybe_bytes {
                    Some(bytes) => {
                        connection.state.enqueue_input(bytes, output);
                        let mut write_denied = false;
                        while let Some(up) = connection.state.next_upstream_to_send(output) {
                            if !connection.writable && matches!(up, UpstreamRecord::Take { .. }) {
                                write_denied = true;
                                break;
                            }
                            if let Ok(encoded) = encode_upstream(&up)
                                && stream.send(encoded).await.is_err()
                            {
                                break;
                            }
                        }
                        if write_denied {
                            break AttemptOutcome::Fatal(CliError::new(
                                ErrorCode::RemoteWriteDisabled,
                                "Cross-Computer writes are disabled by a Computer service.",
                                "Run sigo update on the selected Computer.",
                            ));
                        }
                    }
                    None => break AttemptOutcome::CleanExit,
                }
            }
            () = recv_opt(sigwinch) => {
                if connection.state.epoch.is_some() {
                    pending_resize_at = Some(Instant::now() + RESIZE_DEBOUNCE);
                }
            }
            () = resize_fut => {
                pending_resize_at = None;
                if let Some(up) = connection.state.build_resize_if_changed()
                    && let Ok(encoded) = encode_upstream(&up)
                    && stream.send(encoded).await.is_err()
                {
                    break AttemptOutcome::Disconnected;
                }
            }
            recv_res = stream_rx.recv() => {
                let Some(Ok(raw)) = recv_res else { break AttemptOutcome::Disconnected };
                if let Some(end) = connection.receive(&raw, output).await {
                    break end;
                }
            }
        }
    };

    stream.close();
    reader_task.abort();
    client.close();
    outcome
}

struct Connection<'a> {
    state: &'a mut AttachState,
    stream: &'a sigo_channel::session::MuxStream,
    reference: &'a TerminalReference,
    computer_id: Option<EnvironmentId>,
    writable: bool,
    decoder: RecordDecoder<DownstreamRecord>,
    saw_hello: bool,
    mounted: bool,
}

impl Connection<'_> {
    async fn receive(
        &mut self,
        raw: &[u8],
        output: &mut OutputWriter<'_>,
    ) -> Option<AttemptOutcome> {
        if let Some(notice_json) = raw.strip_prefix(ATTACH_NOTICE_SENTINEL.as_slice())
            && !notice_json.is_empty()
        {
            let Ok(notice) = serde_json::from_slice::<AttachDaemonNotice>(notice_json) else {
                return Some(AttemptOutcome::Fatal(CliError::new(
                    ErrorCode::Failed,
                    "The Computer sent an invalid control notice.",
                    "sigo status",
                )));
            };
            match notice.kind.as_str() {
                "approval_required" => {
                    let req_id = notice.request_id.as_ref();
                    self.state.queue_expires = Some(Instant::now() + Duration::from_secs(125));
                    AttachState::report_with_request(
                        output,
                        "approval_required",
                        req_id,
                        Some("Waiting for approval in Inbox."),
                    );
                }
                "approval_rejected" => {
                    self.state.pending_take = None;
                    self.state
                        .drop_queue(output, Some("Control request was declined or expired."));
                }
                "error" => {
                    let code = notice.code.as_deref().unwrap_or("");
                    let mut failure = reported_failure(code);
                    if let Some(id) = notice.request_id {
                        failure = failure.with_detail(DETAIL_REQUEST_ID, id.into_inner());
                    }
                    let err = CliError::from_domain(failure, FailureContext::TerminalControl);
                    return Some(AttemptOutcome::Fatal(err));
                }
                _ => {}
            }
            return None;
        }
        let Ok(records) = self.decoder.push(raw) else {
            return Some(AttemptOutcome::Fatal(CliError::new(
                ErrorCode::Failed,
                "The Computer sent invalid Terminal records.",
                "sigo status",
            )));
        };

        for record in records {
            if let Some(outcome) = self.handle_record(record, output).await {
                return Some(outcome);
            }
        }
        None
    }

    async fn handle_record(
        &mut self,
        rec: DownstreamRecord,
        output: &mut OutputWriter<'_>,
    ) -> Option<AttemptOutcome> {
        match rec {
            DownstreamRecord::Hello { version, .. } => {
                if let Some(err) = records_revision_failure(version, self.computer_id.as_ref()) {
                    return Some(AttemptOutcome::Fatal(err));
                }
                if self.saw_hello {
                    return Some(AttemptOutcome::Fatal(CliError::new(
                        ErrorCode::Failed,
                        "The Computer sent invalid Terminal records.",
                        "sigo status",
                    )));
                }
                self.saw_hello = true;
                let mount = UpstreamRecord::Mount {
                    mount_id: MOUNT_ID,
                    client: self.state.client,
                    visible: true,
                    screen_only: false,
                    reference: self.reference.clone(),
                    grid: self.state.current_grid(),
                    mode: MountMode::Resume(self.state.cursor.clone()),
                };
                if let Ok(encoded) = encode_upstream(&mount)
                    && self.stream.send(encoded).await.is_err()
                {
                    return Some(AttemptOutcome::Disconnected);
                }
            }
            DownstreamRecord::Mounted { mount_id } if mount_id == MOUNT_ID => {
                self.mounted = true;
                self.state.mounts = MountHistory::ThisAttempt;
            }
            DownstreamRecord::ResumeStarted {
                mount_id,
                cursor,
                snapshot,
            } if mount_id == MOUNT_ID => {
                let had_cursor = self.state.cursor.is_some();
                if had_cursor && snapshot {
                    self.state.drop_queue(output, None);
                    AttachState::report(output, "notice", Some("Terminal history was refreshed."));
                }
                self.state.cursor = Some(cursor);
                self.state.ready = true;
                AttachState::report(output, "observing", None);
                // Flush any queued input immediately if already ready.
                while let Some(up) = self.state.next_upstream_to_send(output) {
                    if !self.writable && matches!(up, UpstreamRecord::Take { .. }) {
                        return Some(AttemptOutcome::Fatal(CliError::new(
                            ErrorCode::RemoteWriteDisabled,
                            "Cross-Computer writes are disabled by a Computer service.",
                            "Run sigo update on the selected Computer.",
                        )));
                    }
                    if let Ok(encoded) = encode_upstream(&up)
                        && self.stream.send(encoded).await.is_err()
                    {
                        return Some(AttemptOutcome::Disconnected);
                    }
                }
            }
            DownstreamRecord::Output { mount_id, data } if mount_id == MOUNT_ID => {
                let write_ok = if output.is_json() {
                    let encoded = BASE64_STD.encode(&data);
                    output.record(&AttachDataRecord {
                        record_type: "terminal_attach_data",
                        encoding: "base64",
                        data: &encoded,
                    });
                    true
                } else {
                    output.write_raw_stdout(&data).is_ok()
                };
                if !write_ok {
                    return Some(AttemptOutcome::CleanExit);
                }
                // Advance cursor offset strictly AFTER bytes are written out!
                if let Some(cur) = self.state.cursor.as_mut() {
                    cur.offset = cur.offset.saturating_add(data.len() as u64);
                }
            }
            DownstreamRecord::Control {
                mount_id,
                epoch,
                take_id,
                take,
                grid,
                owner,
                ..
            } if mount_id == MOUNT_ID => {
                // The Host daemon states where the PTY is; a holder's resize follows below.
                if let Some(grid) = grid {
                    self.state.sent_size = Some(grid);
                }
                if let Some((expected_id, _was_resume)) = self.state.pending_take
                    && take_id == expected_id
                {
                    self.state.pending_take = None;
                    match take {
                        TakeResult::Taken if matches!(owner, ControlOwner::SelfOwned) => {
                            self.state.epoch = Some(epoch);
                            self.state.resume_control = false;
                            AttachState::report(output, "controlling", None);
                        }
                        TakeResult::Conflict => {
                            self.state.epoch = None;
                            self.state.resume_control = false;
                            self.state.drop_queue(
                                output,
                                Some("Another viewer took control. Queued input was dropped."),
                            );
                        }
                        _ => {
                            self.state.epoch = None;
                            self.state.resume_control = false;
                            self.state.drop_queue(
                                output,
                                Some("Could not take control of the Terminal."),
                            );
                        }
                    }
                } else if matches!(owner, ControlOwner::Other { .. }) {
                    let was_controlling = self.state.epoch.take().is_some();
                    self.state.resume_control = false;
                    if was_controlling {
                        AttachState::report(output, "observing", None);
                    }
                    self.state.drop_queue(
                        output,
                        Some("Another viewer took control. Queued input was dropped."),
                    );
                } else if matches!(owner, ControlOwner::None) {
                    if self.state.epoch.take().is_some() {
                        AttachState::report(output, "observing", None);
                    }
                    // If we held control before disconnect and no other viewer took it,
                    // issue a guarded `take(resume=true)` (`0x0f`).
                    if self.state.resume_control && self.state.pending_take.is_none() {
                        self.state.resume_control = false;
                        let take_rec = self.state.build_take(true);
                        if let Ok(encoded) = encode_upstream(&take_rec) {
                            let _ = self.stream.send(encoded).await;
                        }
                    }
                }

                if grid.is_some()
                    && let Some(resize) = self.state.build_resize_if_changed()
                    && let Ok(encoded) = encode_upstream(&resize)
                {
                    let _ = self.stream.send(encoded).await;
                }

                return self.flush_input(output).await;
            }
            DownstreamRecord::InputReceipt {
                mount_id,
                seq,
                result,
            } if mount_id == MOUNT_ID => {
                if self.state.in_flight_seq == Some(seq) {
                    self.state.in_flight_seq = None;
                }
                match result {
                    InputReceiptResult::Accepted { .. } => {}
                    InputReceiptResult::Rejected {
                        reason: InputRejection::OutcomeUnknown,
                    } => {
                        self.state.drop_queue(
                            output,
                            Some("Terminal input was not confirmed. It will not be sent again."),
                        );
                    }
                    InputReceiptResult::Rejected {
                        reason: InputRejection::StaleEpoch | InputRejection::NotHeld,
                    } => {
                        self.state.epoch = None;
                        self.state.drop_queue(
                            output,
                            Some("Terminal input control changed. Queued input was dropped."),
                        );
                    }
                    InputReceiptResult::Rejected { .. } => {
                        self.state
                            .drop_queue(output, Some("Terminal input could not be delivered."));
                    }
                }
                return self.flush_input(output).await;
            }
            DownstreamRecord::Unmounted { mount_id, reason } if mount_id == MOUNT_ID => {
                use sigo_records::records::UnmountReason;
                match reason {
                    UnmountReason::Unmounted | UnmountReason::TerminalEnded => {
                        return Some(AttemptOutcome::CleanExit);
                    }
                    UnmountReason::CoreUnavailable => {
                        return Some(AttemptOutcome::Disconnected);
                    }
                    _ => {
                        return Some(AttemptOutcome::Fatal(CliError::new(
                            ErrorCode::Failed,
                            "The selected Terminal is unavailable.",
                            "sigo terminal list",
                        )));
                    }
                }
            }
            DownstreamRecord::End { .. } => {
                return Some(AttemptOutcome::Disconnected);
            }
            _ => {}
        }

        None
    }
    async fn flush_input(&mut self, output: &mut OutputWriter<'_>) -> Option<AttemptOutcome> {
        while let Some(up) = self.state.next_upstream_to_send(output) {
            if let Ok(encoded) = encode_upstream(&up)
                && self.stream.send(encoded).await.is_err()
            {
                return Some(AttemptOutcome::Disconnected);
            }
        }
        None
    }
}
