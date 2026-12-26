use super::{
    AsyncReadExt, AsyncWriteExt, CoreError, CoreId, CoreIdentityChangedError, CoreSessionError,
    CoreSessionErrorCode, CoreSessionErrorStage, Duration, HandshakeIdentity, Instant,
    MAX_MESSAGE_BYTES, METHOD_HELLO, Path, UnixStream, encode_json_rpc_request, json,
    parse_handshake_result, parse_json_rpc_message,
};

/// Independent active liveness probe: opens a short-lived Unix socket, executes plain `hello`,
/// verifies `expected_core_id` when provided, and closes the socket immediately.
pub async fn probe_core_alive(
    path: impl AsRef<Path>,
    expected_core_id: Option<&CoreId>,
    timeout: Duration,
) -> Result<HandshakeIdentity, CoreError> {
    let path = path.as_ref();
    let started = Instant::now();
    let mut stream = connect_unix_with_timeout(path, timeout).await?;
    let remaining = timeout.saturating_sub(started.elapsed());
    let (identity, _) = perform_handshake(&mut stream, false, false, remaining).await?;
    verify_core_id(expected_core_id, &identity.id)?;
    Ok(identity)
}

pub(super) fn verify_core_id(expected: Option<&CoreId>, actual: &CoreId) -> Result<(), CoreError> {
    if let Some(expected) = expected
        && actual != expected
    {
        return Err(CoreIdentityChangedError {
            expected_core_id: expected.clone(),
            actual_core_id: actual.clone(),
        }
        .into());
    }
    Ok(())
}

pub(super) async fn connect_unix_with_timeout(
    path: &Path,
    timeout: Duration,
) -> Result<UnixStream, CoreError> {
    let started = Instant::now();
    match tokio::time::timeout(timeout, UnixStream::connect(path)).await {
        Ok(Ok(stream)) => Ok(stream),
        Ok(Err(err)) => Err(CoreSessionError::new(
            CoreSessionErrorStage::Connect,
            CoreSessionErrorCode::ConnectFailed,
            err.to_string(),
        )
        .with_source(err)
        .with_duration(started.elapsed())
        .into()),
        Err(err) => Err(CoreSessionError::new(
            CoreSessionErrorStage::Connect,
            CoreSessionErrorCode::Timeout,
            "Core connection timed out.",
        )
        .with_source(err)
        .with_duration(started.elapsed())
        .into()),
    }
}

pub(super) async fn perform_handshake(
    stream: &mut UnixStream,
    framed: bool,
    require_framed: bool,
    timeout: Duration,
) -> Result<(HandshakeIdentity, Vec<u8>), CoreError> {
    let started = Instant::now();
    let mut request = encode_json_rpc_request(
        1,
        METHOD_HELLO,
        &json!({ "generation": 1, "framed": framed }),
    )?;
    request.push(b'\n');

    let handshake_fut = async {
        stream.write_all(&request).await.map_err(|err| {
            CoreError::session(
                CoreSessionError::new(
                    CoreSessionErrorStage::Handshake,
                    CoreSessionErrorCode::Closed,
                    format!("Failed to write core handshake: {err}"),
                )
                .with_source(err)
                .with_duration(started.elapsed()),
            )
        })?;

        let mut buf = Vec::with_capacity(512);
        let mut chunk = [0u8; 4096];
        loop {
            if let Some(newline) = buf.iter().position(|&b| b == b'\n') {
                if newline > MAX_MESSAGE_BYTES {
                    return Err(CoreError::session(
                        CoreSessionError::new(
                            CoreSessionErrorStage::Handshake,
                            CoreSessionErrorCode::ProtocolError,
                            "Core handshake line exceeds limit.",
                        )
                        .with_duration(started.elapsed()),
                    ));
                }
                let (line, remainder) = buf.split_at(newline);
                let line = line.to_vec();
                let remainder = remainder.get(1..).unwrap_or_default().to_vec();
                let incoming = parse_json_rpc_message(&line).map_err(|err| {
                    CoreError::session(
                        CoreSessionError::new(
                            CoreSessionErrorStage::Handshake,
                            CoreSessionErrorCode::HandshakeFailed,
                            err.message.clone(),
                        )
                        .with_source(err)
                        .with_duration(started.elapsed()),
                    )
                })?;
                let result = match incoming {
                    crate::framing::JsonRpcIncoming::Result { id: 1, result } => result,
                    crate::framing::JsonRpcIncoming::Error { id: 1, error } => {
                        return Err(CoreError::rpc(error));
                    }
                    _ => {
                        return Err(CoreError::session(
                            CoreSessionError::new(
                                CoreSessionErrorStage::Handshake,
                                CoreSessionErrorCode::HandshakeFailed,
                                "Unexpected core handshake reply.",
                            )
                            .with_duration(started.elapsed()),
                        ));
                    }
                };
                let identity = parse_handshake_result(&result).map_err(|err| {
                    CoreError::session(
                        CoreSessionError::new(
                            CoreSessionErrorStage::Handshake,
                            CoreSessionErrorCode::HandshakeFailed,
                            err.message.clone(),
                        )
                        .with_source(err)
                        .with_duration(started.elapsed()),
                    )
                })?;
                if require_framed && !identity.framed {
                    return Err(CoreError::session(
                        CoreSessionError::new(
                            CoreSessionErrorStage::Handshake,
                            CoreSessionErrorCode::FramedUnsupported,
                            "Core did not accept framed mode.",
                        )
                        .with_duration(started.elapsed()),
                    ));
                }
                return Ok((identity, remainder));
            }
            if buf.len() > MAX_MESSAGE_BYTES {
                return Err(CoreError::session(
                    CoreSessionError::new(
                        CoreSessionErrorStage::Handshake,
                        CoreSessionErrorCode::ProtocolError,
                        "Core handshake line exceeds limit.",
                    )
                    .with_duration(started.elapsed()),
                ));
            }
            let n = stream.read(&mut chunk).await.map_err(|err| {
                CoreError::session(
                    CoreSessionError::new(
                        CoreSessionErrorStage::Handshake,
                        CoreSessionErrorCode::Closed,
                        err.to_string(),
                    )
                    .with_source(err)
                    .with_duration(started.elapsed()),
                )
            })?;
            if n == 0 {
                return Err(CoreError::session(
                    CoreSessionError::new(
                        CoreSessionErrorStage::Handshake,
                        CoreSessionErrorCode::Closed,
                        "Core socket closed during handshake.",
                    )
                    .with_duration(started.elapsed()),
                ));
            }
            let Some(read) = chunk.get(..n) else {
                return Err(CoreError::session(
                    CoreSessionError::new(
                        CoreSessionErrorStage::Handshake,
                        CoreSessionErrorCode::ProtocolError,
                        "Core socket read reported more bytes than its buffer.",
                    )
                    .with_duration(started.elapsed()),
                ));
            };
            buf.extend_from_slice(read);
        }
    };

    match tokio::time::timeout(timeout, handshake_fut).await {
        Ok(res) => res,
        Err(err) => Err(CoreError::session(
            CoreSessionError::new(
                CoreSessionErrorStage::Handshake,
                CoreSessionErrorCode::Timeout,
                "Core handshake timed out.",
            )
            .with_source(err)
            .with_duration(started.elapsed()),
        )),
    }
}
