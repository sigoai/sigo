use prost::Message;
use sigo_protocol::terminals::v1::{InboxCursor, StreamInboxRequest, inbox_service};

pub(super) fn is_inbox_stream(method: &str) -> bool {
    method == inbox_service::methods::STREAM_INBOX
}

/// Decodes an early `StreamInbox` request and returns its usable resume cursor, if any.
pub(super) fn decode_early_inbox_request(
    payload: &[u8],
) -> Result<Option<InboxCursor>, prost::DecodeError> {
    let req = StreamInboxRequest::decode(payload)?;
    Ok(req
        .resume_cursor
        .filter(|cursor| !cursor.id.is_empty() && cursor.seq > 0))
}
