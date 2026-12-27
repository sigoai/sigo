//! The terminal records stream of a Secure channel, the same over the local socket and the Relay.

use std::sync::atomic::{AtomicBool, Ordering};

use sigo_channel::session::MuxStream;
use sigo_rpc::{FRAME_TRAILER, ResponseFrame, StatusCode, decode_response_frame};
use sigo_types::BoxFuture;

use super::RecordsStreamPort;
use crate::error::EnvironmentClientError;
use crate::proto_edge::{map_mux_error, map_rpc_error};

pub(super) struct MuxRecordsStream {
    stream: MuxStream,
    /// Records arrived, so the Host accepted the stream.
    accepted: AtomicBool,
}

impl MuxRecordsStream {
    pub(super) const fn new(stream: MuxStream) -> Self {
        Self {
            stream,
            accepted: AtomicBool::new(false),
        }
    }
}

impl RecordsStreamPort for MuxRecordsStream {
    fn send(&self, bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
        Box::pin(async move {
            self.stream
                .send(bytes)
                .await
                .map_err(|err| map_mux_error(&err))
        })
    }

    fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
        Box::pin(async move {
            let message = self
                .stream
                .recv()
                .await
                .map_err(|err| map_mux_error(&err))?;
            let Some(bytes) = message else {
                return Ok(None);
            };
            // A Host that refuses the stream, for example while it drains, answers with an RPC
            // trailer instead of records. The first record is always `Hello`, whose length byte is
            // not the trailer tag, so only the first message can be one.
            if self.accepted.swap(true, Ordering::AcqRel) || bytes.first() != Some(&FRAME_TRAILER) {
                return Ok(Some(bytes));
            }
            match decode_response_frame(&bytes).map_err(map_rpc_error)? {
                ResponseFrame::Trailer(trailer) if trailer.status != StatusCode::Ok as i32 => {
                    Err(map_rpc_error(trailer.into_rpc_error()))
                }
                ResponseFrame::Trailer(_) | ResponseFrame::Message(_) => Ok(None),
            }
        })
    }

    fn close(&self) {
        self.stream.reset();
    }
}
