//! Consumer-owned transport ports for `sigo-layout-client` (ADR-0087 section 9).

use std::future::Future;
use std::pin::Pin;

use sigo_layout_machine::LayoutIntent;

use crate::types::{
    LayoutClientError, LayoutEditResult, LayoutReadResult, LayoutTopicCursor, LayoutWatchFrame,
};

/// Heap-allocated `Send` future alias for object-safe async ports.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Server-streaming watch port delivering decoded `LayoutWatchFrame`s.
pub trait LayoutWatchStreamPort: Send {
    fn next_frame(&mut self) -> BoxFuture<'_, Result<Option<LayoutWatchFrame>, LayoutClientError>>;
    fn cancel(&self);
}

/// Transport port bridging `LayoutClient` to Host daemon `LayoutService` (or S2 in-memory fakes).
pub trait LayoutTransportPort: Send + Sync {
    fn read_layout<'a>(
        &'a self,
        core_id: &'a str,
    ) -> BoxFuture<'a, Result<LayoutReadResult, LayoutClientError>>;

    /// Reads the current layout and asks for proof of an already dispatched create.
    fn read_create_placement<'a>(
        &'a self,
        core_id: &'a str,
        _operation_id: &'a str,
    ) -> BoxFuture<'a, Result<LayoutReadResult, LayoutClientError>> {
        self.read_layout(core_id)
    }

    fn edit_layout<'a>(
        &'a self,
        core_id: &'a str,
        version: u64,
        intent: LayoutIntent,
    ) -> BoxFuture<'a, Result<LayoutEditResult, LayoutClientError>>;

    fn watch_layout<'a>(
        &'a self,
        core_ids: Vec<String>,
        resume_cursor: Option<LayoutTopicCursor>,
    ) -> BoxFuture<'a, Result<Box<dyn LayoutWatchStreamPort>, LayoutClientError>>;
}
