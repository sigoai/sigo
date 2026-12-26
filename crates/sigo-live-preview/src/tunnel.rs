use std::collections::BTreeMap;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use serde::{Deserialize, Serialize};
use sigo_types::secret::SecretString;

use super::{LivePreviewBroker, json_error_outcome};

/// Relay control-frame prefix for incoming Remote Live Preview requests (matches `@sigo/cloud-environments/contract`).
pub const RELAY_PREVIEW_REQUEST: &str = "preview:req ";

/// Relay control-frame prefix for outgoing Remote Live Preview responses (matches `@sigo/cloud-environments/contract`).
pub const RELAY_PREVIEW_RESPONSE: &str = "preview:res ";

const MAX_TUNNELED_PREVIEW_BODY_BYTES: usize = 4 * 1024 * 1024;

/// The relay needs the original correlation ID even in a 400 response.
#[derive(Clone, Serialize, Deserialize)]
#[serde(transparent)]
pub(super) struct PreviewRequestId(pub(super) String);

impl PreviewRequestId {
    fn is_valid(&self) -> bool {
        !self.0.is_empty() && self.0.len() <= 128
    }
}

/// Wire payload arriving after `RELAY_PREVIEW_REQUEST` on the Relay control WebSocket.
// No `Debug`: the path and cookie carry preview grants and session secrets.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewProxyRequest {
    pub(super) request_id: PreviewRequestId,
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub cookie: Option<SecretString>,
    #[serde(default)]
    pub accept: Option<String>,
}

/// Wire payload emitted after `RELAY_PREVIEW_RESPONSE` on the Relay control WebSocket.
// No `Debug`: the headers can carry a preview session cookie.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewProxyResponse {
    request_id: PreviewRequestId,
    pub status: u16,
    pub headers: BTreeMap<String, String>,
    pub body_base64: String,
}

impl LivePreviewBroker {
    /// Handles a remote Live Preview request tunneled over the authenticated Relay control socket.
    pub async fn handle_tunneled_request(
        &self,
        request: PreviewProxyRequest,
    ) -> PreviewProxyResponse {
        let outcome = if !request.request_id.is_valid()
            || request.path.is_empty()
            || request.path.len() > 2048
            || !matches!(request.method.as_str(), "GET" | "HEAD")
        {
            json_error_outcome(400, "invalid_request", &[])
        } else {
            self.proxy
                .process_request(
                    &request.method,
                    &request.path,
                    request.cookie.as_ref().map(SecretString::expose_secret),
                    request.accept.as_deref(),
                    MAX_TUNNELED_PREVIEW_BODY_BYTES,
                )
                .await
        };
        PreviewProxyResponse {
            request_id: request.request_id,
            status: outcome.status,
            headers: outcome.headers,
            body_base64: BASE64_STANDARD.encode(&outcome.body),
        }
    }
}
