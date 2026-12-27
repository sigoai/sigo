//! Live Preview of the result of a Local Task (`LivePreviewService`): ask for a one-time link, keep its
//! session, end it (SIGO-1215).
//!
//! `sigo_protocol` types stay in this module.

use prost::Message as _;
use sigo_protocol::bots::v1::{
    EndLivePreviewRequest, OpenLivePreviewRequest, OpenLivePreviewResponse,
    RenewLivePreviewRequest, RenewLivePreviewResponse,
};
use sigo_types::id::{AttemptId, BotId, CoreId, PreviewSessionId, TerminalId};
use sigo_types::secret::SecretString;

use crate::EnvironmentClient;
use crate::error::{CallError, EnvironmentClientError};

const OPEN_PATH: &str = "/sigo.bots.v1.LivePreviewService/OpenLivePreview";
const RENEW_PATH: &str = "/sigo.bots.v1.LivePreviewService/RenewLivePreview";
const END_PATH: &str = "/sigo.bots.v1.LivePreviewService/EndLivePreview";

/// The terminal that delivered a result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LivePreviewTerminal {
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
}

/// The computer's answer to a request for a preview.
#[derive(Debug, Clone)]
pub enum LivePreviewOffer {
    Ready {
        /// `/preview/redeem?grant=...`. It works once.
        redeem_path: SecretString,
        /// Where this computer serves its previews. Empty for another computer.
        origin: String,
        terminal: Option<LivePreviewTerminal>,
    },
    /// The preview sleeps, and the request did not ask to wake it.
    Asleep,
    /// The result is gone or has nothing to show.
    Gone,
}

/// What became of a request for more time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LivePreviewRenewal {
    Renewed,
    /// The computer has no such session any more.
    Ended,
    /// The computer runs an older Sigo that cannot renew a session.
    Unsupported,
}

impl EnvironmentClient {
    /// Asks for a one-time link to the preview of a result, and wakes it when `wake` is set.
    pub async fn open_live_preview(
        &self,
        bot_id: &BotId,
        attempt_id: &AttemptId,
        wake: bool,
    ) -> Result<LivePreviewOffer, EnvironmentClientError> {
        let request = OpenLivePreviewRequest {
            bot_id: bot_id.to_string(),
            attempt_id: attempt_id.to_string(),
            wake,
        }
        .encode_to_vec();
        let bytes = self.unary_rpc_bytes(OPEN_PATH, request, false).await?;
        decode_offer(&bytes)
    }

    /// Gives the session another full lifetime.
    pub async fn renew_live_preview(
        &self,
        session_id: &PreviewSessionId,
    ) -> Result<LivePreviewRenewal, EnvironmentClientError> {
        let request = RenewLivePreviewRequest {
            session_id: session_id.to_string(),
        }
        .encode_to_vec();
        match self.unary_rpc_bytes(RENEW_PATH, request, true).await {
            Ok(bytes) => decode_renewal(&bytes),
            Err(error) if error.is_unknown_call() => Ok(LivePreviewRenewal::Unsupported),
            Err(error) => Err(error),
        }
    }

    /// Ends the session. On a computer that cannot do it, the session runs out by itself.
    pub async fn end_live_preview(
        &self,
        session_id: &PreviewSessionId,
    ) -> Result<(), EnvironmentClientError> {
        let request = EndLivePreviewRequest {
            session_id: session_id.to_string(),
        }
        .encode_to_vec();
        match self.unary_rpc_bytes(END_PATH, request, true).await {
            Err(error) if error.is_unknown_call() => Ok(()),
            answer => answer.map(drop),
        }
    }
}

fn decode_offer(bytes: &[u8]) -> Result<LivePreviewOffer, EnvironmentClientError> {
    let answer = OpenLivePreviewResponse::decode(bytes).map_err(|error| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid OpenLivePreviewResponse: {error}"
        )))
    })?;
    if !answer.ok {
        return Ok(if answer.reason == "asleep" {
            LivePreviewOffer::Asleep
        } else {
            LivePreviewOffer::Gone
        });
    }
    let terminal = (!answer.terminal_core_id.is_empty() && !answer.terminal_address.is_empty())
        .then(|| {
            Ok::<_, EnvironmentClientError>(LivePreviewTerminal {
                core_id: answer.terminal_core_id.parse()?,
                terminal_id: answer.terminal_address.parse()?,
            })
        })
        .transpose()?;
    Ok(LivePreviewOffer::Ready {
        redeem_path: SecretString::new(answer.redeem_path),
        origin: answer.preview_origin,
        terminal,
    })
}

fn decode_renewal(bytes: &[u8]) -> Result<LivePreviewRenewal, EnvironmentClientError> {
    let answer = RenewLivePreviewResponse::decode(bytes).map_err(|error| {
        EnvironmentClientError::Call(CallError::invalid_response(format!(
            "invalid RenewLivePreviewResponse: {error}"
        )))
    })?;
    Ok(if answer.renewed {
        LivePreviewRenewal::Renewed
    } else {
        LivePreviewRenewal::Ended
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offer(answer: &OpenLivePreviewResponse) -> LivePreviewOffer {
        decode_offer(&answer.encode_to_vec()).unwrap()
    }

    fn refused(reason: &str) -> LivePreviewOffer {
        offer(&OpenLivePreviewResponse {
            reason: reason.into(),
            ..OpenLivePreviewResponse::default()
        })
    }

    #[test]
    fn tells_a_sleeping_preview_from_one_that_is_gone() {
        assert!(matches!(refused("asleep"), LivePreviewOffer::Asleep));
        for reason in ["not_found", "not_previewable", "invalid_target"] {
            assert!(matches!(refused(reason), LivePreviewOffer::Gone));
        }
    }

    #[test]
    fn names_a_terminal_only_when_the_result_has_a_whole_one() {
        let ready = |core: &str, address: &str| {
            let answer = offer(&OpenLivePreviewResponse {
                ok: true,
                redeem_path: "/preview/redeem?grant=tok_secret".into(),
                terminal_core_id: core.into(),
                terminal_address: address.into(),
                ..OpenLivePreviewResponse::default()
            });
            assert!(!format!("{answer:?}").contains("tok_secret"));
            match answer {
                LivePreviewOffer::Ready { terminal, .. } => terminal,
                other => panic!("not ready: {other:?}"),
            }
        };
        assert_eq!(ready("", ""), None);
        assert_eq!(ready("core", ""), None);
        assert_eq!(
            ready("core", "t1"),
            Some(LivePreviewTerminal {
                core_id: CoreId::from_static("core"),
                terminal_id: TerminalId::from_static("t1")
            })
        );
    }

    #[test]
    fn a_session_that_the_computer_does_not_know_has_ended() {
        let renewal = |renewed| {
            decode_renewal(
                &RenewLivePreviewResponse {
                    renewed,
                    expires_at: 0,
                }
                .encode_to_vec(),
            )
            .unwrap()
        };
        assert_eq!(renewal(true), LivePreviewRenewal::Renewed);
        assert_eq!(renewal(false), LivePreviewRenewal::Ended);
    }
}
