use super::{Error, ServiceResult, StreamedPullHeader, Value, parse_streamed_pull_envelope};

/// Owns the response bytes until the replica writer can deserialize each row
/// directly into staging. No SQLite work runs inside the HTTP future.
pub struct StreamedPull(pub(super) bytes::Bytes);

impl StreamedPull {
    pub fn parse(
        self,
        on_snapshot_item: impl FnMut(&str, Value) -> Result<(), SnapshotItemError>,
    ) -> ServiceResult<StreamedPullHeader> {
        parse_streamed_pull_envelope(&self.0, on_snapshot_item)
    }
}

/// Why a snapshot consumer stopped the stream.
#[derive(Debug, Error)]
#[error("{0}")]
pub struct SnapshotItemError(String);

impl From<String> for SnapshotItemError {
    fn from(reason: String) -> Self {
        Self(reason)
    }
}

impl From<&str> for SnapshotItemError {
    fn from(reason: &str) -> Self {
        Self(reason.to_owned())
    }
}
