use super::{
    AdoptedAttachSpec, AttachChannelState, CoreConnectionHandoff, CoreError, CoreProtocolError,
    CoreSession, CoreSessionError, CoreSessionErrorCode, CoreSessionErrorStage, CoreSessionOptions,
    CoreTerminalChannel, DriverCmd, HashMap, UnixStream, oneshot, stream_channel,
};

impl CoreSession {
    /// Adopt a live `herdr-core` socket transferred via `CoreConnectionHandoff` without re-running `hello`.
    /// Any already-buffered `unparsed_inbound` bytes are drained immediately without losing a single byte.
    pub fn adopt_handoff(
        handoff: CoreConnectionHandoff,
        options: &CoreSessionOptions,
    ) -> Result<Self, CoreError> {
        let (session, _) = Self::adopt_handoff_with_channels(handoff, Vec::new(), options)?;
        Ok(session)
    }

    /// Adopt a live `herdr-core` socket AND pre-register its active `terminal.attach` channels
    /// BEFORE draining any `unparsed_inbound` bytes or reading from the socket.
    ///
    /// Pre-existing `outstanding_credit` entries for adopted channels are returned to `herdr-core`
    /// immediately so PTY output never stalls across a planned daemon restart.
    pub fn adopt_handoff_with_channels(
        handoff: CoreConnectionHandoff,
        specs: Vec<AdoptedAttachSpec>,
        options: &CoreSessionOptions,
    ) -> Result<(Self, Vec<CoreTerminalChannel>), CoreError> {
        handoff.stream.set_nonblocking(true).map_err(|err| {
            CoreError::session(
                CoreSessionError::new(
                    CoreSessionErrorStage::Connect,
                    CoreSessionErrorCode::ConnectFailed,
                    format!("Failed to set adopted socket non-blocking: {err}"),
                )
                .with_source(err),
            )
        })?;
        let stream = UnixStream::from_std(handoff.stream).map_err(|err| {
            CoreError::session(
                CoreSessionError::new(
                    CoreSessionErrorStage::Connect,
                    CoreSessionErrorCode::ConnectFailed,
                    format!("Failed to adopt core socket into Tokio: {err}"),
                )
                .with_source(err),
            )
        })?;
        let identity = handoff.metadata.identity();
        let mut initial_attach = HashMap::with_capacity(specs.len());
        let mut channel_rxs = Vec::with_capacity(specs.len());
        for spec in specs {
            let (tx, rx) = stream_channel();
            initial_attach.insert(spec.channel, AttachChannelState { tx });
            channel_rxs.push((spec, rx));
        }
        let session = Self::spawn_from_stream_with_channels(
            handoff.metadata.socket_path,
            stream,
            identity,
            handoff.metadata.unparsed_inbound,
            handoff.metadata.outstanding_credit,
            handoff.metadata.next_rpc_id.max(2),
            initial_attach,
            true,
            options,
        );
        let channels = channel_rxs
            .into_iter()
            .map(|(spec, rx)| CoreTerminalChannel {
                channel: spec.channel,
                terminal: spec.terminal,
                features: spec.features,
                rx,
                cmd_tx: session.inner.cmd_tx.clone(),
                closed: false,
            })
            .collect();
        Ok((session, channels))
    }

    /// Re-register an existing framed `terminal.attach` channel on an adopted session so inbound
    /// PTY frames continue flowing into the returned `CoreTerminalChannel`.
    pub async fn adopt_attach_channel(
        &self,
        spec: AdoptedAttachSpec,
    ) -> Result<CoreTerminalChannel, CoreError> {
        if !self.is_framed() {
            return Err(CoreError::Protocol(CoreProtocolError::new(
                "Adopted attach channel requires a framed CoreSession.",
            )));
        }
        let (tx, rx) = stream_channel();
        let (ack_tx, ack_rx) = oneshot::channel();
        self.inner
            .cmd_tx
            .send(DriverCmd::AdoptAttachChannel {
                channel: spec.channel,
                tx,
                ack: ack_tx,
            })
            .map_err(|_| self.closed_error())?;
        ack_rx.await.map_err(|_| self.closed_error())??;
        Ok(CoreTerminalChannel {
            channel: spec.channel,
            terminal: spec.terminal,
            features: spec.features,
            rx,
            cmd_tx: self.inner.cmd_tx.clone(),
            closed: false,
        })
    }

    /// Stop the session driver cleanly without closing the Unix socket, returning the live
    /// `CoreConnectionHandoff` (socket fd + unparsed inbound bytes + outstanding byte credits).
    pub async fn export_handoff(&self) -> Result<CoreConnectionHandoff, CoreError> {
        let (tx, rx) = oneshot::channel();
        self.inner
            .cmd_tx
            .send(DriverCmd::ExportHandoff { reply: tx })
            .map_err(|_| self.closed_error())?;
        rx.await.map_err(|_| self.closed_error())?
    }
}
