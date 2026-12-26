//! Consumer-owned transport ports for `sigo-layout-client` (ADR-0087 section 9).

use sigo_layout_machine::LayoutIntent;
use sigo_types::BoxFuture;
use sigo_types::id::{CoreId, LayoutIntentId};

use crate::types::{
    LayoutClientError, LayoutEditResult, LayoutReadResult, LayoutTopicCursor, LayoutWatchFrame,
};

/// A direct RPC and the shared layout hub supply different stream implementations.
/// Server-streaming watch port delivering decoded `LayoutWatchFrame`s.
pub trait LayoutWatchStreamPort: Send {
    fn next_frame(&mut self) -> BoxFuture<'_, Result<Option<LayoutWatchFrame>, LayoutClientError>>;
    fn cancel(&self);
}

/// Transport port bridging `LayoutClient` to Host daemon `LayoutService` (or S2 in-memory fakes).
pub trait LayoutTransportPort: Send + Sync {
    fn read_layout<'a>(
        &'a self,
        core_id: &'a CoreId,
    ) -> BoxFuture<'a, Result<LayoutReadResult, LayoutClientError>>;

    /// Reads the current layout and asks for proof of an already dispatched create.
    fn read_create_placement<'a>(
        &'a self,
        core_id: &'a CoreId,
        _operation_id: &'a LayoutIntentId,
    ) -> BoxFuture<'a, Result<LayoutReadResult, LayoutClientError>> {
        self.read_layout(core_id)
    }

    fn edit_layout<'a>(
        &'a self,
        core_id: &'a CoreId,
        version: u64,
        intent: LayoutIntent,
    ) -> BoxFuture<'a, Result<LayoutEditResult, LayoutClientError>>;

    fn watch_layout(
        &self,
        core_ids: Vec<CoreId>,
        resume_cursor: Option<LayoutTopicCursor>,
    ) -> BoxFuture<'_, Result<Box<dyn LayoutWatchStreamPort>, LayoutClientError>>;
}
