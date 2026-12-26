//! Synchronous admission and receive-side frame handling under the session state lock.

use super::{IncomingMessage, MuxStream, SessionInner, SessionState, StreamState};
use crate::compression::decompress_message;
use crate::error::MuxError;
use crate::limits::{
    COMPRESSION_THRESHOLD, CREDIT_THRESHOLD, CREDIT_WINDOW, MAX_STREAM_MESSAGE, MAX_STREAMS,
    MUX_HEADER_SIZE,
};
use crate::mux_frames::{
    DATA_COMPRESSED, DATA_END, DATA_START, FRAME_CLOSE, FRAME_CREDIT, FRAME_DATA, FRAME_OPEN,
    FRAME_RESET, decode_open, encode_mux_frame,
};
use crate::transport::AUTH_ACK;
use sigo_types::sync::MutexExt;
use std::sync::Arc;
use tokio::time::Instant;

pub(super) fn dispatch_incoming(inner: &Arc<SessionInner>, bytes: &[u8]) -> Result<(), MuxError> {
    let mut wake_writer = false;
    let res = {
        let mut state = inner.state.lock_unpoisoned();
        state.last_inbound = Instant::now();

        if state.pending_auth {
            if bytes != [AUTH_ACK] {
                return Err(MuxError::ExpectedAuthAck);
            }
            state.pending_auth = false;
            state.authenticated = true;
            inner.auth_tx.send_replace(Some(Ok(())));
            return Ok(());
        }

        let Some((&[frame_type, id0, id1, id2, id3], payload)) =
            bytes.split_first_chunk::<MUX_HEADER_SIZE>()
        else {
            return Err(MuxError::InvalidFrame);
        };
        if !matches!(
            frame_type,
            FRAME_OPEN | FRAME_DATA | FRAME_CREDIT | FRAME_CLOSE | FRAME_RESET
        ) {
            return Err(MuxError::InvalidFrame);
        }
        let id = u32::from_be_bytes([id0, id1, id2, id3]);
        if id == 0 {
            return Err(MuxError::InvalidStreamId);
        }
        let from_remote = (id % 2) == state.remote_parity;

        if frame_type == FRAME_OPEN {
            if !from_remote || id <= state.latest_remote_id || state.streams.len() >= MAX_STREAMS {
                return Err(MuxError::InvalidPeerStreamId);
            }
            let options = decode_open(payload)?;
            state.latest_remote_id = id;
            let max_incoming = state
                .max_incoming_fn
                .as_ref()
                .map_or(MAX_STREAM_MESSAGE, |f| f(&options));
            let stream_state = StreamState::new(id, options.clone(), true, max_incoming);
            let cancel_rx = stream_state.cancel_tx.subscribe();
            let finished_rx = stream_state.finished_tx.subscribe();
            let close_sent_rx = stream_state.close_sent_tx.subscribe();
            state.streams.insert(id, stream_state);
            state.stream_order.push(id);
            let handle = MuxStream {
                id,
                options,
                session: Arc::clone(inner),
                cancel_rx,
                finished_rx,
                close_sent_rx,
            };
            if state.incoming_stream_tx.try_send(handle).is_err() {
                // Reject only the new stream. The receiver may still drain already admitted
                // streams, including their final messages, in order.
                state.abort_stream(id, MuxError::StreamReset);
                state.enqueue_control(encode_mux_frame(FRAME_RESET, id, &[]))?;
                inner.write_notify.notify_one();
            }
            return Ok(());
        }

        if !state.streams.contains_key(&id) {
            let unopened = if from_remote {
                id > state.latest_remote_id
            } else {
                u64::from(id) >= state.next_id
            };
            if unopened {
                return Err(MuxError::UnopenedStream);
            }
            // In-flight frame arrived after local reset/retire: ignore safely.
            return Ok(());
        }

        let is_opened = state.streams.get(&id).is_some_and(|s| s.opened);
        if !is_opened {
            return Err(MuxError::UnopenedStream);
        }

        match frame_type {
            FRAME_DATA => {
                wake_writer = receive_data(&mut state, id, payload)?;
            }
            FRAME_CREDIT => {
                receive_credit(&mut state, id, payload)?;
                wake_writer = true;
            }
            FRAME_CLOSE => {
                receive_close(&mut state, id, payload)?;
            }
            FRAME_RESET => {
                if !payload.is_empty() {
                    return Err(MuxError::InvalidReset);
                }
                state.abort_stream(id, MuxError::StreamReset);
            }
            _ => return Err(MuxError::InvalidFrame),
        }
        Ok(())
    };
    if wake_writer {
        inner.write_notify.notify_one();
    }
    res
}

fn receive_credit(state: &mut SessionState, id: u32, payload: &[u8]) -> Result<(), MuxError> {
    let &[complete @ (0 | 1), a0, a1, a2, a3] = payload else {
        return Err(MuxError::InvalidCredit);
    };
    let complete = complete == 1;
    let amount = u32::from_be_bytes([a0, a1, a2, a3]) as usize;
    let stream = state.streams.get_mut(&id).ok_or(MuxError::UnopenedStream)?;
    let credit = stream.outgoing_credit.saturating_add(amount);
    if amount == 0
        || credit > CREDIT_WINDOW
        || (complete && (!stream.awaiting_consumption || credit != CREDIT_WINDOW))
    {
        return Err(MuxError::CreditOutOfOrder);
    }
    stream.outgoing_credit = credit;
    if complete {
        stream.awaiting_consumption = false;
    }
    Ok(())
}

fn receive_data(state: &mut SessionState, id: u32, payload: &[u8]) -> Result<bool, MuxError> {
    let Some((&flags, after_flags)) = payload.split_first() else {
        return Err(MuxError::InvalidData);
    };
    let first = (flags & DATA_START) != 0;
    let end = (flags & DATA_END) != 0;
    let compressed = (flags & DATA_COMPRESSED) != 0;
    // A START chunk carries `[original_len: u32][wire_len: u32]` before its bytes.
    let (lengths, chunk) = if first {
        match after_flags.split_first_chunk::<8>() {
            Some((lengths, chunk)) => (Some(*lengths), chunk),
            None => (None, after_flags),
        }
    } else {
        (None, after_flags)
    };

    let (should_reset_stream, begin_reservation) = {
        let stream = state.streams.get(&id).ok_or(MuxError::UnopenedStream)?;
        if stream.received_close
            || (first && lengths.is_none())
            || payload.len() > stream.incoming_credit
            || (flags & !(DATA_START | DATA_END | DATA_COMPRESSED)) != 0
            || (!first && (compressed || chunk.is_empty()))
            || first == stream.incoming.is_some()
            || stream
                .incoming
                .as_ref()
                .is_some_and(|i| i.completed.is_some())
        {
            return Err(MuxError::InvalidData);
        }

        if let Some([o0, o1, o2, o3, w0, w1, w2, w3]) = lengths {
            let orig_len = u32::from_be_bytes([o0, o1, o2, o3]) as usize;
            let wire_len = u32::from_be_bytes([w0, w1, w2, w3]) as usize;
            if orig_len > stream.max_incoming_bytes
                && stream.max_incoming_bytes < MAX_STREAM_MESSAGE
            {
                (true, None)
            } else {
                let valid_lengths = orig_len <= MAX_STREAM_MESSAGE
                    && if compressed {
                        stream.options.compressible
                            && orig_len >= COMPRESSION_THRESHOLD
                            && wire_len < orig_len
                    } else {
                        wire_len == orig_len
                    };
                if !valid_lengths {
                    return Err(MuxError::InvalidMessageLengths);
                }
                let reserved = if compressed {
                    wire_len.saturating_add(orig_len).saturating_add(1)
                } else {
                    orig_len
                };
                (false, Some((orig_len, wire_len, reserved)))
            }
        } else {
            (false, None)
        }
    };

    if should_reset_stream {
        state.enqueue_control(encode_mux_frame(FRAME_RESET, id, &[]))?;
        state.abort_stream(id, MuxError::StreamReset);
        return Ok(true);
    }

    if let Some((orig_len, wire_len, reserved)) = begin_reservation {
        state.reserve(reserved)?;
        let stream = state.streams.get_mut(&id).ok_or(MuxError::UnopenedStream)?;
        stream.incoming = Some(IncomingMessage {
            wire: vec![0u8; wire_len],
            original_len: orig_len,
            reserved,
            offset: 0,
            completed: None,
        });
    }

    let mut wake_writer = false;
    let mut credit_frame_to_send: Option<Vec<u8>> = None;
    let mut consumed_reserved: Option<usize> = None;

    {
        let stream = state.streams.get_mut(&id).ok_or(MuxError::UnopenedStream)?;
        let inc = stream.incoming.as_mut().ok_or(MuxError::InvalidData)?;
        let next_offset = inc.offset.saturating_add(chunk.len());
        let completes = next_offset == inc.wire.len();
        let destination = inc
            .wire
            .get_mut(inc.offset..next_offset)
            .filter(|_| end == completes)
            .ok_or(MuxError::MessageLengthMismatch)?;
        destination.copy_from_slice(chunk);
        stream.incoming_credit = stream
            .incoming_credit
            .checked_sub(payload.len())
            .ok_or(MuxError::InvalidCredit)?;
        inc.offset = next_offset;

        if end {
            let result = if inc.wire.len() == inc.original_len {
                std::mem::take(&mut inc.wire)
            } else {
                decompress_message(&inc.wire, inc.original_len)?
            };
            if let Some(reader) = stream.reader.take() {
                match reader.send(Ok(Some(result))) {
                    Ok(()) => {
                        consumed_reserved = Some(inc.reserved);
                        stream.incoming = None;
                        credit_frame_to_send = Some(stream.grant_credit_frame(true));
                    }
                    Err(Ok(Some(undelivered))) => {
                        inc.completed = Some(undelivered);
                    }
                    Err(_) => {}
                }
            } else {
                inc.completed = Some(result);
            }
        } else if stream.incoming_credit <= CREDIT_THRESHOLD {
            credit_frame_to_send = Some(stream.grant_credit_frame(false));
        }
    }

    if let Some(reserved) = consumed_reserved {
        state.release(reserved);
        state.try_retire(id);
    }
    if let Some(frame) = credit_frame_to_send {
        state.enqueue_control(frame)?;
        wake_writer = true;
    }

    Ok(wake_writer)
}

fn receive_close(state: &mut SessionState, id: u32, payload: &[u8]) -> Result<(), MuxError> {
    {
        let stream = state.streams.get_mut(&id).ok_or(MuxError::UnopenedStream)?;
        let has_incomplete_incoming = stream
            .incoming
            .as_ref()
            .is_some_and(|inc| inc.completed.is_none());
        if !payload.is_empty() || stream.received_close || has_incomplete_incoming {
            return Err(MuxError::InvalidClose);
        }
        stream.received_close = true;
        if let Some(reader) = stream.reader.take() {
            let _ = reader.send(Ok(None));
        }
    }
    state.try_retire(id);
    Ok(())
}
