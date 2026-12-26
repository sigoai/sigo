use crate::InboxResume;
use prost::Message;
use sigo_protocol::terminals::v1::{StreamInboxRequest, inbox_service};

pub(super) fn is_inbox_stream(method: &str) -> bool {
    method == inbox_service::methods::STREAM_INBOX
}

/// Decodes an early `StreamInbox` request and returns its usable resume cursor, if any.
pub(super) fn decode_early_inbox_request(
    payload: &[u8],
) -> Result<Option<InboxResume>, prost::DecodeError> {
    let req = StreamInboxRequest::decode(payload)?;
    Ok(req.resume_cursor.and_then(|cursor| {
        Some(InboxResume {
            id: cursor.id.parse().ok()?,
            seq: std::num::NonZeroU64::new(cursor.seq)?,
        })
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_protocol::terminals::v1::InboxCursor;
    #[test]
    fn decodes_early_inbox_request_from_protobuf_and_rejects_json() {
        assert_eq!(decode_early_inbox_request(&[]), Ok(None));
        let with_cursor = StreamInboxRequest {
            resume_cursor: Some(InboxCursor {
                id: "gen-1".to_owned(),
                seq: 7,
            }),
            enable_resume: true,
        }
        .encode_to_vec();
        assert_eq!(
            decode_early_inbox_request(&with_cursor),
            Ok(Some(InboxResume {
                id: "gen-1".parse().unwrap(),
                seq: std::num::NonZeroU64::new(7).unwrap()
            }))
        );
        let empty_id = StreamInboxRequest {
            resume_cursor: Some(InboxCursor {
                id: String::new(),
                seq: 1,
            }),
            enable_resume: true,
        }
        .encode_to_vec();
        assert_eq!(decode_early_inbox_request(&empty_id), Ok(None));
        let zero_seq = StreamInboxRequest {
            resume_cursor: Some(InboxCursor {
                id: "gen-1".to_owned(),
                seq: 0,
            }),
            enable_resume: true,
        }
        .encode_to_vec();
        assert_eq!(decode_early_inbox_request(&zero_seq), Ok(None));
        // Legacy JSON payload is rejected.
        assert!(decode_early_inbox_request(br"{}").is_err());
        assert!(
            decode_early_inbox_request(br#"{"cursor":{"generation":"gen-1","seq":7}}"#).is_err()
        );
    }
}
