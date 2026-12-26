mod attach;
mod initiator;
mod outbound;
mod target;

use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::codes;

fn invalid_request(message: &str) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::INVALID_REQUEST, message)
}

pub(crate) use attach::{decode_attach, ready_reply, send_attach_reply};
pub(crate) use outbound::{check_protocol, newest_protocol};
