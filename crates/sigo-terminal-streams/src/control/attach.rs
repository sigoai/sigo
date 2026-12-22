//! The core-attach port a take crosses at its suspension point, and its `herdr-core` adapter.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use herdr_client::framing::Grid as CoreGrid;
use herdr_client::session::{AttachFrame, CoreTerminalWriter};
use herdr_client::types::{Display as CoreDisplay, TerminalAttachParams};
use sigo_records::records::TerminalGrid;
use sigo_types::sync::MutexExt;

use super::core::LeaseIo;
use crate::manager::TerminalStreams;
use crate::stream::SharedTerminalStream;
use crate::util::{has_display, merge_display};

/// Object-safe lease writer, so the control actor does not depend on how a lease was attached.
pub(crate) trait DynLeaseIo: Send {
    fn input(&self, data: &[u8], automatic: bool) -> bool;
    fn resize(&self, grid: TerminalGrid) -> bool;
    fn apply_display(&mut self, display: &CoreDisplay);
    fn close(self: Box<Self>);
}

pub(crate) type BoxLeaseIo = Box<dyn DynLeaseIo>;

impl LeaseIo for BoxLeaseIo {
    fn input(&self, data: &[u8], automatic: bool) -> bool {
        (**self).input(data, automatic)
    }

    fn resize(&self, grid: TerminalGrid) -> bool {
        (**self).resize(grid)
    }

    fn apply_display(&mut self, display: &CoreDisplay) {
        (**self).apply_display(display);
    }

    fn close(self) {
        DynLeaseIo::close(self);
    }
}

pub(crate) type AttachFuture = Pin<Box<dyn Future<Output = Option<BoxLeaseIo>> + Send>>;

/// Opens a core control channel for one take. `None` means the terminal or its core is gone.
pub(crate) trait AttachTerminal: Send {
    fn attach(self: Box<Self>, grid: TerminalGrid, display: CoreDisplay) -> AttachFuture;
}

/// Attaches a control channel on the `herdr-core` session that serves a shared stream.
pub(crate) struct HerdrAttach {
    pub(crate) streams: TerminalStreams,
    pub(crate) stream: Arc<SharedTerminalStream>,
}

impl AttachTerminal for HerdrAttach {
    fn attach(self: Box<Self>, grid: TerminalGrid, display: CoreDisplay) -> AttachFuture {
        Box::pin(async move {
            let (_, session, routed_address, _) = self
                .streams
                .resolve_terminal_target(&self.stream.reference)
                .await?;
            let params = TerminalAttachParams {
                caller: None,
                cols: grid.cols,
                display: has_display(&display).then(|| display.clone()),
                history: Some(0),
                observe: Some(false),
                resize_notifications: Some(false),
                resumed: None,
                rows: grid.rows,
                terminal: routed_address,
                size_control: None,
            };
            let mut channel = session
                .attach_terminal(params, Some(Duration::from_secs(5)))
                .await
                .ok()?;
            let writer = channel.writer();
            // Drain inbound frames and return byte credit at once so `herdr-core` flow control
            // never stalls during sustained PTY output while the lease is held.
            let drain_task = self.streams.inner.tasks.spawn(async move {
                while let Some(item) = channel.next_frame().await {
                    match item {
                        Ok(AttachFrame::Data(data)) => {
                            let bytes = u32::try_from(data.len()).unwrap_or(u32::MAX);
                            if bytes > 0 {
                                let _ = channel.return_credit(bytes);
                            }
                        }
                        Ok(_) => {}
                        Err(_) => break,
                    }
                }
            });
            let io = HerdrLeaseIo {
                writer,
                drain_task,
                display,
            };
            if self.stream.state.lock_unpoisoned().closed {
                DynLeaseIo::close(Box::new(io));
                return None;
            }
            let io: BoxLeaseIo = Box::new(io);
            Some(io)
        })
    }
}

/// A live `herdr-core` control channel backing a lease.
struct HerdrLeaseIo {
    writer: CoreTerminalWriter,
    drain_task: tokio::task::JoinHandle<()>,
    display: CoreDisplay,
}

impl DynLeaseIo for HerdrLeaseIo {
    fn input(&self, data: &[u8], automatic: bool) -> bool {
        if automatic {
            self.writer.send_automatic_input(data).is_ok()
        } else {
            self.writer.send_input(data).is_ok()
        }
    }

    fn resize(&self, grid: TerminalGrid) -> bool {
        self.writer
            .send_resize(CoreGrid {
                cols: grid.cols,
                rows: grid.rows,
            })
            .is_ok()
    }

    fn apply_display(&mut self, display: &CoreDisplay) {
        merge_display(&mut self.display, display);
        if has_display(&self.display) {
            let _ = self.writer.send_facts(&self.display);
        }
    }

    fn close(self: Box<Self>) {
        self.drain_task.abort();
        self.writer.close();
    }
}
