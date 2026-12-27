//! Viewer presence projection and mount-release tracking for `sigo-terminal-client`
//! (ADR-0014, ADR-0087, DP-075, decision 0063).

use sigo_types::id::PaneId;
use std::sync::Mutex;

use sigo_records::records::ControlHolder;
use sigo_terminal_machine::{PresenceRoster, ViewerPresence};

/// Maps `DownstreamRecord::Control.viewers` entries into pure [`ViewerPresence`] values.
#[must_use]
pub fn map_control_holders(holders: &[ControlHolder]) -> Vec<ViewerPresence> {
    let mut out = Vec::with_capacity(holders.len());
    for holder in holders {
        let mapped = match holder {
            ControlHolder::Computer => ViewerPresence::Computer,
            ControlHolder::Device { name } => ViewerPresence::Device { name: name.clone() },
        };
        if !out.contains(&mapped) {
            out.push(mapped);
        }
    }
    out
}

/// Thread-safe viewer presence roster across all mounted panes in a [`crate::TerminalSession`].
#[derive(Debug, Default)]
pub struct SessionPresenceTracker {
    roster: Mutex<PresenceRoster>,
}

impl SessionPresenceTracker {
    /// Creates an empty session presence tracker.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Updates the reported other viewers for `pane_id`.
    pub fn update_pane(&self, pane_id: &PaneId, viewers: Vec<ViewerPresence>) {
        self.roster
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .set_pane_viewers(pane_id.clone(), viewers);
    }

    /// Removes `pane_id` on unmount or leaving terminal view.
    pub fn remove_pane(&self, pane_id: &PaneId) {
        self.roster
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove_pane(pane_id);
    }

    /// Clears all tracked presence entries (e.g., when leaving the terminal view or shutting down).
    pub fn clear(&self) {
        self.roster
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
    }

    /// Returns deduplicated viewers across all active panes.
    #[must_use]
    pub fn active_viewers(&self) -> Vec<ViewerPresence> {
        self.roster
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .active_viewers()
    }

    /// Formats the canonical observer presence label across all active panes.
    #[must_use]
    pub fn label(&self) -> Option<String> {
        self.roster
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .label()
    }

    /// Formats the canonical observer presence label for a specific tab's panes.
    #[must_use]
    pub fn label_for_panes(&self, pane_ids: &[&PaneId]) -> Option<String> {
        self.roster
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .label_for_panes(pane_ids)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_types::BoxFuture;
    use sigo_types::id::{CoreId, EnvironmentId, TerminalId};

    #[test]
    fn maps_holders_and_aggregates_session_presence_without_duplicates() {
        let mapped = map_control_holders(&[
            ControlHolder::Device {
                name: Some(String::from("Ada's iPhone")),
            },
            ControlHolder::Device {
                name: Some(String::from("Ada's iPhone")),
            },
            ControlHolder::Computer,
        ]);
        assert_eq!(mapped.len(), 2);

        let tracker = SessionPresenceTracker::new();
        tracker.update_pane(&PaneId::from_static("pane-a"), vec![mapped[0].clone()]);
        tracker.update_pane(&PaneId::from_static("pane-b"), vec![mapped[0].clone()]);
        assert_eq!(
            tracker.label(),
            Some(String::from("Ada's iPhone is observing"))
        );

        tracker.remove_pane(&PaneId::from_static("pane-a"));
        assert_eq!(
            tracker.label(),
            Some(String::from("Ada's iPhone is observing"))
        );

        tracker.clear();
        assert_eq!(tracker.label(), None);
        assert_eq!(tracker.active_viewers(), Vec::<ViewerPresence>::new());
    }

    #[tokio::test]
    async fn release_all_mounts_sends_unmount_and_clears_presence_immediately() {
        use std::time::Duration;

        use sigo_environment_client::{
            EnvironmentClientError, RecordsStreamPort, TerminalStreamPriority,
        };
        use sigo_records::records::{
            ControlOwner, DownstreamRecord, RecordDecoder, TERMINAL_RECORDS_VERSION, TakeResult,
            UpstreamRecord, encode_downstream,
        };
        use tokio::sync::{Mutex as AsyncMutex, mpsc};

        use crate::{TerminalAddress, TerminalPaneConfig, TerminalSession};

        struct FakeStream {
            up_tx: mpsc::UnboundedSender<Vec<u8>>,
            down_rx: AsyncMutex<mpsc::UnboundedReceiver<Vec<u8>>>,
        }

        impl RecordsStreamPort for FakeStream {
            fn send(&self, bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
                let ok = self.up_tx.send(bytes).is_ok();
                Box::pin(async move {
                    if ok {
                        Ok(())
                    } else {
                        Err(EnvironmentClientError::Closed)
                    }
                })
            }

            fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
                Box::pin(async move { Ok(self.down_rx.lock().await.recv().await) })
            }

            fn close(&self) {}
        }

        let (up_tx, mut up_rx) = mpsc::unbounded_channel();
        let (down_tx, down_rx) = mpsc::unbounded_channel();
        down_tx
            .send(
                encode_downstream(&DownstreamRecord::Hello {
                    version: TERMINAL_RECORDS_VERSION,
                    max_record_bytes: 65_536,
                })
                .unwrap(),
            )
            .unwrap();

        let session = TerminalSession::from_streams(
            Box::new(FakeStream {
                up_tx,
                down_rx: AsyncMutex::new(down_rx),
            }),
            None,
        )
        .await
        .unwrap();

        let cfg = TerminalPaneConfig::new(
            PaneId::from_static("pane-1"),
            TerminalAddress {
                environment_id: EnvironmentId::from_static("env-1"),
                core_id: CoreId::from_static("core-1"),
                terminal_id: TerminalId::from_static("t7"),
            },
            sigo_terminal_machine::GridSize::new(80, 24),
        );
        let pane = session
            .mount_pane(cfg, TerminalStreamPriority::Interactive)
            .unwrap();

        down_tx
            .send(encode_downstream(&DownstreamRecord::Mounted { mount_id: 1 }).unwrap())
            .unwrap();
        down_tx
            .send(
                encode_downstream(&DownstreamRecord::Control {
                    mount_id: 1,
                    epoch: 3,
                    take_id: 0,
                    take: TakeResult::None,
                    grid: None,
                    owner: ControlOwner::Other {
                        holder: ControlHolder::Device {
                            name: Some(String::from("Ada's iPhone")),
                        },
                        same_device: false,
                    },
                    viewers: vec![ControlHolder::Device {
                        name: Some(String::from("Ada's iPhone")),
                    }],
                })
                .unwrap(),
            )
            .unwrap();

        let mut vm_rx = pane.subscribe_view_model();
        tokio::time::timeout(Duration::from_secs(2), async {
            while vm_rx.borrow().viewer_presence_label.as_deref()
                != Some("Ada's iPhone is observing")
            {
                vm_rx.changed().await.unwrap();
            }
        })
        .await
        .unwrap();
        assert_eq!(
            session.active_viewers_label().as_deref(),
            Some("Ada's iPhone is observing")
        );
        assert_eq!(
            pane.view_model().control_state,
            sigo_terminal_machine::ControlPhase::Observing
        );

        // Leaving terminal view releases mount and emits UpstreamRecord::Unmount.
        let released = session.release_all_mounts();
        assert_eq!(released, 1);
        assert_eq!(session.active_viewers_label(), None);

        let mut dec = RecordDecoder::<UpstreamRecord>::upstream();
        let mut saw_unmount = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while tokio::time::Instant::now() < deadline && !saw_unmount {
            if let Ok(Some(bytes)) =
                tokio::time::timeout(Duration::from_millis(200), up_rx.recv()).await
            {
                for rec in dec.push(&bytes).unwrap() {
                    if matches!(rec, UpstreamRecord::Unmount { mount_id: 1 }) {
                        saw_unmount = true;
                        break;
                    }
                }
            }
        }
        assert!(
            saw_unmount,
            "release_all_mounts must emit UpstreamRecord::Unmount"
        );
        session.shutdown().await;
    }
}
