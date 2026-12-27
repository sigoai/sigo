use super::*;

// --- Local core chunked file transfer (for StageScreenshot) ---

#[derive(Serialize)]
pub(super) struct PutBeginParams<'a> {
    terminal: &'a str,
    name: &'a str,
    bytes: usize,
    transfer: &'a str,
}

#[derive(Deserialize)]
pub(super) struct PutBeginReply {
    transfer: String,
}

#[derive(Serialize)]
pub(super) struct PutChunkParams<'a> {
    transfer: &'a str,
    offset: usize,
    data: String,
}

#[derive(Deserialize)]
pub(super) struct PutChunkReply {
    bytes: usize,
}

#[derive(Serialize)]
pub(super) struct PutFinishParams<'a> {
    transfer: &'a str,
}

#[derive(Deserialize)]
pub(super) struct PutFinishReply {
    bytes: usize,
    path: String,
}

#[derive(Serialize)]
pub(super) struct PutAbortParams<'a> {
    transfer: &'a str,
}

pub(super) async fn verify_live_instance(
    session: &CoreSession,
    address: &TerminalId,
    expected_pid: u32,
    expected_created_ms: u64,
) -> Result<(), ()> {
    let term = session
        .terminal_get(address.as_str())
        .await
        .map_err(|_| ())?;
    if term.state == TerminalState::Live
        && term.pid == Some(expected_pid)
        && term.created_ms == expected_created_ms
    {
        Ok(())
    } else {
        Err(())
    }
}

pub(super) async fn upload_local_core_file(
    socket_path: &Path,
    expected_core_id: &CoreId,
    address: &TerminalId,
    name: &str,
    bytes: &[u8],
    expected_pid: u32,
    expected_created_ms: u64,
) -> Result<String, ()> {
    let session = CoreSession::connect(socket_path, CoreSessionOptions::default())
        .await
        .map_err(|_| ())?;
    if session.core_id() != expected_core_id {
        session.close("core identity mismatch");
        return Err(());
    }
    if verify_live_instance(&session, address, expected_pid, expected_created_ms)
        .await
        .is_err()
    {
        session.close("terminal instance changed");
        return Err(());
    }

    let transfer = Uuid::new_v4().simple().to_string();
    let begin: Result<PutBeginReply, CoreError> = session
        .call_typed(
            "terminal.put_begin",
            &PutBeginParams {
                terminal: address.as_str(),
                name,
                bytes: bytes.len(),
                transfer: &transfer,
            },
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await;
    if begin.map_or(true, |r| r.transfer != transfer) {
        session.close("put_begin failed");
        return Err(());
    }

    let mut upload_err = false;
    let mut offset = 0usize;
    while offset < bytes.len() {
        let end = (offset + FILE_SLICE_BYTES).min(bytes.len());
        let chunk_b64 = BASE64_STANDARD.encode(bytes.get(offset..end).unwrap_or_default());
        let reply: Result<PutChunkReply, CoreError> = session
            .call_typed(
                "terminal.put_chunk",
                &PutChunkParams {
                    transfer: &transfer,
                    offset,
                    data: chunk_b64,
                },
                CoreRpcCallOptions {
                    write: true,
                    ..Default::default()
                },
            )
            .await;
        if reply.map_or(true, |r| r.bytes != end) {
            upload_err = true;
            break;
        }
        offset = end;
    }

    if upload_err
        || verify_live_instance(&session, address, expected_pid, expected_created_ms)
            .await
            .is_err()
    {
        let _: Result<Value, CoreError> = session
            .call_typed(
                "terminal.put_abort",
                &PutAbortParams {
                    transfer: &transfer,
                },
                CoreRpcCallOptions {
                    write: true,
                    timeout: Some(Duration::from_secs(3)),
                },
            )
            .await;
        session.close("put_abort");
        return Err(());
    }

    let finish: Result<PutFinishReply, CoreError> = session
        .call_typed(
            "terminal.put_finish",
            &PutFinishParams {
                transfer: &transfer,
            },
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await;
    session.close("put_finish complete");
    match finish {
        Ok(reply) if reply.bytes == bytes.len() && !reply.path.is_empty() => Ok(reply.path),
        _ => Err(()),
    }
}
