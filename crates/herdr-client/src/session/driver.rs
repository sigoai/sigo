use super::{
    AttachChannelState, CoreError, CoreSessionError, CoreSessionErrorCode, CoreSessionErrorStage,
    CoreSessionInner, DriverCmd, DriverState, FrameKind, HEADER_BYTES, MAX_MESSAGE_BYTES,
    PendingRpc, RpcCancelGuard, RpcKind, command_overflow, encode_credit_payload,
    encode_json_rpc_request,
};
#[cfg(unix)]
use super::{CoreConnectionHandoff, CoreHandoffMetadata};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io,
    sync::Arc,
};
use tokio::{
    io::{Interest, Ready},
    net::UnixStream,
    sync::{mpsc, watch},
};

fn socket_error(source: io::Error) -> CoreError {
    CoreError::session(
        CoreSessionError::new(
            CoreSessionErrorStage::Stream,
            CoreSessionErrorCode::Closed,
            source.to_string(),
        )
        .with_source(source),
    )
}

impl DriverState {
    fn handle_socket(
        &mut self,
        stream: &UnixStream,
        ready: Ready,
        scratch: &mut [u8],
    ) -> Result<(), CoreError> {
        if ready.is_writable() {
            while !self.outbound_buf.is_empty() {
                match stream.try_write(&self.outbound_buf) {
                    Ok(0) => {
                        return Err(CoreError::session(CoreSessionError::new(
                            CoreSessionErrorStage::Stream,
                            CoreSessionErrorCode::Closed,
                            "Core socket closed on write.",
                        )));
                    }
                    Ok(n) => {
                        self.outbound_buf.drain(..n);
                    }
                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => break,
                    Err(err) => return Err(socket_error(err)),
                }
            }
        }
        if ready.is_readable() {
            let mut eof = false;
            loop {
                match stream.try_read(scratch) {
                    Ok(0) => {
                        eof = true;
                        break;
                    }
                    Ok(n) => self
                        .inbound_buf
                        .extend_from_slice(scratch.get(..n).unwrap_or_default()),
                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => break,
                    Err(err) => return Err(socket_error(err)),
                }
            }
            self.drain_inbound()?;
            if eof {
                return Err(CoreError::session(CoreSessionError::new(
                    CoreSessionErrorStage::Stream,
                    CoreSessionErrorCode::Closed,
                    "Core socket closed.",
                )));
            }
        }
        Ok(())
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(super) async fn run_driver(
    inner: Arc<CoreSessionInner>,
    stream: UnixStream,
    initial_inbound: Vec<u8>,
    initial_credit: BTreeMap<u32, u32>,
    next_rpc_id: u64,
    initial_attach: HashMap<u32, AttachChannelState>,
    return_initial_credit: bool,
    mut cmd_rx: mpsc::Receiver<DriverCmd>,
    close_tx: watch::Sender<Option<CoreError>>,
) {
    let mut state = DriverState {
        inner,
        inbound_buf: initial_inbound,
        outbound_buf: Vec::new(),
        pending_rpcs: HashMap::new(),
        event_channels: HashMap::new(),
        attach_channels: initial_attach,
        closing_channels: HashSet::new(),
        aborted_channel_rpcs: HashSet::new(),
        outstanding_credit: initial_credit,
        next_rpc_id,
    };

    if return_initial_credit && state.inner.identity.framed {
        let to_return: Vec<(u32, u32)> = state
            .outstanding_credit
            .iter()
            .filter_map(|(&ch, &owed)| {
                (owed > 0 && state.attach_channels.contains_key(&ch)).then_some((ch, owed))
            })
            .collect();
        for (ch, owed) in to_return {
            state.outstanding_credit.remove(&ch);
            let _ = state.queue_frame(ch, FrameKind::Credit, &encode_credit_payload(owed));
        }
    }

    if !state.inbound_buf.is_empty()
        && let Err(err) = state.drain_inbound()
    {
        state.fail_all(&err);
        let _ = close_tx.send(Some(err));
        return;
    }

    // On the heap so the driver future stays below the large_futures limit.
    let mut read_scratch = vec![0u8; 8192];

    let overflow = state.inner.cmd_tx.overflow.clone();
    loop {
        // Allow one complete frame plus its header. A blocked socket must not
        // turn the bounded command queue into an unlimited byte buffer.
        if state.outbound_buf.len() > MAX_MESSAGE_BYTES + HEADER_BYTES {
            let err = CoreError::session(CoreSessionError::new(
                CoreSessionErrorStage::Stream,
                CoreSessionErrorCode::Backpressure,
                "Core socket write backlog exceeds limit.",
            ));
            state.fail_all(&err);
            let _ = close_tx.send(Some(err));
            return;
        }
        let interest = if state.outbound_buf.is_empty() {
            Interest::READABLE
        } else {
            Interest::READABLE | Interest::WRITABLE
        };

        tokio::select! {
            () = overflow.cancelled() => {
                let err = command_overflow();
                state.fail_all(&err);
                let _ = close_tx.send(Some(err));
                return;
            }
            ready_res = stream.ready(interest) => {
                match ready_res {
                    Ok(ready) => {
                        if let Err(err) = state.handle_socket(&stream, ready, &mut read_scratch) {
                            state.fail_all(&err);
                            let _ = close_tx.send(Some(err));
                            return;
                        }
                    }
                    Err(err) => {
                        let cerr = CoreError::session(CoreSessionError::new(
                            CoreSessionErrorStage::Stream,
                            CoreSessionErrorCode::Closed,
                            err.to_string(),
                        ).with_source(err));
                        state.fail_all(&cerr);
                        let _ = close_tx.send(Some(cerr));
                        return;
                    }
                }
            }
            maybe_cmd = cmd_rx.recv() => {
                if overflow.is_cancelled() {
                    continue;
                }
                let Some(cmd) = maybe_cmd else {
                    let err = CoreError::session(CoreSessionError::new(
                        CoreSessionErrorStage::Stream,
                        CoreSessionErrorCode::Closed,
                        "Core session handles dropped.",
                    ));
                    state.fail_all(&err);
                    let _ = close_tx.send(Some(err));
                    return;
                };
                match cmd {
                    DriverCmd::Rpc { method, params, write, kind, guard_tx } => {
                        let id = state.next_rpc_id;
                        state.next_rpc_id = state.next_rpc_id.saturating_add(1);
                        let guard = RpcCancelGuard {
                            cmd_tx: state.inner.cmd_tx.clone(),
                            rpc_id: id,
                            armed: true,
                        };
                        if let Err(guard) = guard_tx.send(guard) {
                            guard.disarm();
                            continue;
                        }
                        match encode_json_rpc_request(id, &method, &params) {
                            Ok(payload) => {
                                if let Err(err) = state.queue_rpc_payload(&payload) {
                                    kind.fail(CoreError::Protocol(err));
                                } else {
                                    state.pending_rpcs.insert(id, PendingRpc { method, write, kind });
                                }
                            }
                            Err(err) => {
                                kind.fail(CoreError::Protocol(err));
                            }
                        }
                    }
                    DriverCmd::CancelRpc { rpc_id } => {
                        if let Some(pending) = state.pending_rpcs.remove(&rpc_id)
                            && !matches!(pending.kind, RpcKind::Standard(_))
                        {
                            state.aborted_channel_rpcs.insert(rpc_id);
                        }
                    }
                    DriverCmd::CloseEventChannel { channel } => {
                        let active = state.event_channels.remove(&channel).is_some();
                        if active && state.inner.identity.framed && channel > 0 {
                            let _ = state.queue_frame(channel, FrameKind::Close, &[]);
                            state.closing_channels.insert(channel);
                        }
                    }
                    DriverCmd::SendAttachFrame { channel, kind, payload } => {
                        if state.attach_channels.contains_key(&channel) {
                            let _ = state.queue_frame(channel, kind, &payload);
                        }
                    }
                    DriverCmd::ReturnAttachCredit { channel, bytes } => {
                        if state.attach_channels.contains_key(&channel) {
                            if let Some(owed) = state.outstanding_credit.get_mut(&channel) {
                                *owed = owed.saturating_sub(bytes);
                                if *owed == 0 {
                                    state.outstanding_credit.remove(&channel);
                                }
                            }
                            let _ = state.queue_frame(channel, FrameKind::Credit, &encode_credit_payload(bytes));
                        }
                    }
                    DriverCmd::CloseAttachChannel { channel } => {
                        let active = state.attach_channels.remove(&channel).is_some();
                        state.outstanding_credit.remove(&channel);
                        if active && state.inner.identity.framed && channel > 0 {
                            let _ = state.queue_frame(channel, FrameKind::Close, &[]);
                            state.closing_channels.insert(channel);
                        }
                    }
                    DriverCmd::AdoptAttachChannel { channel, tx, ack } => {
                        state.closing_channels.remove(&channel);
                        state.attach_channels.insert(channel, AttachChannelState { tx });
                        let _ = ack.send(Ok(()));
                        if !state.inbound_buf.is_empty()
                            && let Err(err) = state.drain_inbound()
                        {
                            state.fail_all(&err);
                            let _ = close_tx.send(Some(err));
                            return;
                        }
                    }
                    #[cfg(unix)]
                    DriverCmd::ExportHandoff { reply } => {
                        // Flush any pending outbound bytes before detaching the UnixStream.
                        while !state.outbound_buf.is_empty() {
                            let ready = tokio::select! {
                                () = overflow.cancelled() => {
                                    let err = command_overflow();
                                    state.fail_all(&err);
                                    let _ = close_tx.send(Some(err.clone()));
                                    let _ = reply.send(Err(err));
                                    return;
                                }
                                ready = stream.ready(Interest::WRITABLE) => ready,
                            };
                            match ready {
                                Ok(_) => match stream.try_write(&state.outbound_buf) {
                                    Ok(0) => break,
                                    Ok(n) => {
                                        state.outbound_buf.drain(..n);
                                    }
                                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => {}
                                    Err(_) => break,
                                },
                                Err(_) => break,
                            }
                        }
                        let handoff_err = CoreError::session(CoreSessionError::new(
                            CoreSessionErrorStage::Stream,
                            CoreSessionErrorCode::Closed,
                            "Core session exported for handoff.",
                        ));
                        let metadata = CoreHandoffMetadata {
                            socket_path: state.inner.path.clone(),
                            core_id: state.inner.identity.id.clone(),
                            core_name: state.inner.identity.name.clone(),
                            core_version: state.inner.identity.version.clone(),
                            framed: state.inner.identity.framed,
                            size_control: state.inner.identity.size_control,
                            features: state.inner.identity.features.clone(),
                            methods: state.inner.identity.methods.clone(),
                            next_rpc_id: state.next_rpc_id,
                            unparsed_inbound: std::mem::take(&mut state.inbound_buf),
                            outstanding_credit: std::mem::take(&mut state.outstanding_credit),
                        };
                        state.fail_all(&handoff_err);
                        let _ = close_tx.send(Some(handoff_err));
                        let res = stream.into_std().map(|std_stream| CoreConnectionHandoff {
                            stream: std_stream,
                            metadata,
                        }).map_err(|err| CoreError::session(CoreSessionError::new(
                            CoreSessionErrorStage::Stream,
                            CoreSessionErrorCode::Closed,
                            format!("Failed to export core socket fd: {err}"),
                        ).with_source(err)));
                        let _ = reply.send(res);
                        return;
                    }
                    DriverCmd::Terminate { error } => {
                        state.fail_all(&error);
                        let _ = close_tx.send(Some(error));
                        return;
                    }
                }
            }
        }
    }
}
