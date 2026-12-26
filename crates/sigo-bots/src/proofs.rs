//! Goes away with the last callers, in files that SIGO-1329 is changing.

use std::sync::Arc;

use serde_json::Value;
use sigo_protocol::runtime::v1::{PrepareLivePreviewRequest, PrepareLivePreviewResponse};
use sigo_rpc::Trailer;
use sigo_store::StoreError;

use crate::core::BotCore;

pub struct ProofCoordinator(Arc<BotCore>);

impl ProofCoordinator {
    pub(crate) fn new(core: Arc<BotCore>) -> Arc<Self> {
        Arc::new(Self(core))
    }

    pub fn proof_store(&self) -> &Self {
        self
    }

    pub fn list_proofs(&self, _: &str, _: Option<&str>) -> Result<Vec<Value>, StoreError> {
        Ok(Vec::new())
    }

    pub fn prepare_live_preview(
        &self,
        request: &PrepareLivePreviewRequest,
    ) -> Result<PrepareLivePreviewResponse, Trailer> {
        crate::live_preview::prepare(&self.0, request)
    }
}
