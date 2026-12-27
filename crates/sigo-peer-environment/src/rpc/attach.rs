//! Handshake frames preceding the raw terminal records tunnel.

use prost::Message;
use sigo_channel::session::MuxStream;
use sigo_protocol::environment::v1::{
    PeerEnvironmentOutcome, RemoteTerminalAttachInit, RemoteTerminalAttachReply,
};

use crate::model::Target;
use crate::peer::PrepareOutcome;

pub(crate) fn decode_attach(bytes: &[u8]) -> Result<Option<(Target, String)>, prost::DecodeError> {
    let init = RemoteTerminalAttachInit::decode(bytes)?;
    let label = format!(
        "{} / {} / {}",
        init.environment_id, init.core_id, init.terminal_id
    );
    Ok(init
        .target
        .and_then(|target| target.try_into().ok())
        .map(|target| (target, label)))
}

pub(crate) fn ready_reply(writable: bool) -> Vec<u8> {
    RemoteTerminalAttachReply {
        outcome: PeerEnvironmentOutcome::Ready as i32,
        writable,
        ..Default::default()
    }
    .encode_to_vec()
}

pub(crate) async fn send_attach_reply(stream: &MuxStream, outcome: PrepareOutcome) {
    let reply = match outcome {
        PrepareOutcome::Pending {
            code,
            expires_at_ms,
        } => RemoteTerminalAttachReply {
            outcome: PeerEnvironmentOutcome::Pending as i32,
            verification_code: code,
            pending_expires_at_ms: expires_at_ms,
            ..Default::default()
        },
        PrepareOutcome::Error(error) => RemoteTerminalAttachReply {
            outcome: PeerEnvironmentOutcome::Error as i32,
            error_code: error.code().to_owned(),
            ..Default::default()
        },
        PrepareOutcome::Ready(_) => return,
    };
    let _ = stream.send(reply.encode_to_vec()).await;
    stream.close();
}
