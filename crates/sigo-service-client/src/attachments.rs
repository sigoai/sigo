//! Files of a Workspace: `POST /v1/workspaces/:id/attachments` (ADR-0112).

use std::fmt::Write as _;

use serde::Deserialize;
use sigo_types::id::WorkspaceId;

use crate::ServiceClient;
use crate::error::{ServiceError, ServiceResult};
use crate::workspaces::WORKSPACES_PATH;

/// The most bytes that one file may have. The Service refuses a larger one.
pub const WORKSPACE_ATTACHMENT_MAX_BYTES: u64 = 25 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceAttachment {
    /// Its path at the Service, as a comment links it.
    pub url: String,
    /// What the Service will show it as: an image type, or a plain download.
    pub content_type: String,
    pub filename: String,
}

impl ServiceClient {
    pub async fn upload_workspace_attachment(
        &self,
        bearer: &str,
        workspace_id: &WorkspaceId,
        filename: &str,
        content_type: &str,
        content: Vec<u8>,
    ) -> ServiceResult<WorkspaceAttachment> {
        let url = self.endpoint(&format!("{WORKSPACES_PATH}/{workspace_id}/attachments"))?;
        let request = self.http().post(url);
        send_attachment(request, bearer, filename, content_type, content).await
    }

    /// Uploads a file under an `id` that the caller chose. The same upload again changes nothing, so a
    /// lost answer costs only another try.
    pub async fn put_workspace_attachment(
        &self,
        bearer: &str,
        workspace_id: &WorkspaceId,
        id: &str,
        filename: &str,
        content_type: &str,
        content: Vec<u8>,
    ) -> ServiceResult<()> {
        let url = self.endpoint(&format!(
            "{WORKSPACES_PATH}/{workspace_id}/attachments/{id}"
        ))?;
        let request = self.http().put(url);
        send_attachment(request, bearer, filename, content_type, content)
            .await
            .map(drop)
    }
}

async fn send_attachment(
    request: reqwest::RequestBuilder,
    bearer: &str,
    filename: &str,
    content_type: &str,
    content: Vec<u8>,
) -> ServiceResult<WorkspaceAttachment> {
    #[derive(Deserialize)]
    struct Refusal {
        error: Option<String>,
        message: Option<String>,
    }
    let response = request
        .bearer_auth(bearer)
        .header("Content-Type", content_type)
        .header("X-Filename", percent_encode(filename))
        .body(content)
        .send()
        .await?;
    match response.status().as_u16() {
        200..=299 => response
            .json()
            .await
            .map_err(ServiceError::invalid_http_response),
        401 => Err(ServiceError::Unauthorized),
        404 => Err(ServiceError::NotFound),
        429 => Err(ServiceError::RateLimited),
        status => {
            let refusal = response.json::<Refusal>().await.ok();
            let (code, message) =
                refusal.map_or((None, None), |refusal| (refusal.error, refusal.message));
            Err(ServiceError::Status {
                status,
                code,
                message,
            })
        }
    }
}

/// A header carries ASCII only. The Service reads the name with `decodeURIComponent`.
fn percent_encode(name: &str) -> String {
    let mut encoded = String::with_capacity(name.len());
    for byte in name.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}

#[cfg(test)]
mod tests {
    use super::percent_encode;

    #[test]
    fn a_name_in_any_script_fits_in_a_header() {
        assert_eq!(percent_encode("trace-17.log"), "trace-17.log");
        assert_eq!(percent_encode("a b\r\n%"), "a%20b%0D%0A%25");
        assert_eq!(percent_encode("\u{56fe}.png"), "%E5%9B%BE.png");
    }
}
