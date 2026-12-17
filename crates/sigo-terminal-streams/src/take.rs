//! Visible attention takes and background presize leases on `TerminalStreams`.

use std::sync::Arc;
use std::time::Duration;

use herdr_client::framing::Grid as CoreGrid;
use herdr_client::session::AttachFrame;
use herdr_client::types::{Display as CoreDisplay, TerminalAttachParams};
use sigo_records::records::{ControlHolder, TakeResult, TerminalGrid};
use sigo_types::sync::MutexExt;

use crate::control::{ActiveLease, TerminalControlGroup};
use crate::manager::TerminalStreams;
use crate::stream::SharedTerminalStream;
use crate::util::{has_display, merge_display};

impl TerminalStreams {
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn handle_take(
        &self,
        stream: &Arc<SharedTerminalStream>,
        control: &Arc<TerminalControlGroup>,
        viewer_id: u64,
        holder: ControlHolder,
        grid: TerminalGrid,
        visible: bool,
        resume: bool,
        expected_restart_pty: Option<(u32, u64)>,
        cached_display: &CoreDisplay,
    ) -> (TakeResult, bool) {
        let (closed, pty_pid, pty_created_ms) = {
            let sg = stream.state.lock_unpoisoned();
            (sg.closed, sg.pty_pid, sg.pty_created_ms)
        };
        if closed {
            return (TakeResult::Unavailable, false);
        }

        // Background presize (`visible == false`): resize PTY with a suspended lease without
        // stealing attention or preempting another viewer's lease or visible view (SIGO-299/364).
        if !visible {
            if resume {
                return (TakeResult::Conflict, false);
            }
            {
                let mut cg = control.state.lock_unpoisoned();
                if let Some(lease) = cg.lease.as_mut() {
                    if lease.viewer_id != viewer_id || !lease.suspended {
                        return (TakeResult::Conflict, false);
                    }
                    if lease
                        .writer
                        .send_resize(CoreGrid {
                            cols: grid.cols,
                            rows: grid.rows,
                        })
                        .is_err()
                    {
                        if let Some(old) = cg.lease.take() {
                            old.close();
                        }
                        return (TakeResult::Unavailable, false);
                    }
                    merge_display(&mut lease.display, cached_display);
                    if has_display(&lease.display) {
                        let _ = lease.writer.send_facts(&lease.display);
                    }
                    return (TakeResult::Taken, false);
                }
                if cg
                    .viewers
                    .iter()
                    .any(|v| v.viewer_id != viewer_id && v.visible)
                {
                    return (TakeResult::Conflict, false);
                }
            }

            let Some((_, session, routed_address, _)) =
                self.resolve_terminal_target(&stream.reference).await
            else {
                return (TakeResult::Unavailable, false);
            };
            let display_opt = has_display(cached_display).then(|| cached_display.clone());
            let params = TerminalAttachParams {
                caller: None,
                cols: grid.cols,
                display: display_opt,
                history: Some(0),
                observe: Some(false),
                resize_notifications: Some(false),
                resumed: None,
                rows: grid.rows,
                terminal: routed_address,
                size_control: None,
            };
            let mut active_ch = match session
                .attach_terminal(params, Some(Duration::from_secs(5)))
                .await
            {
                Ok(ch) => ch,
                Err(_) => return (TakeResult::Unavailable, false),
            };
            let writer = active_ch.writer();
            let tasks = self.inner.tasks.clone();
            let drain_task = tasks.spawn(async move {
                while let Some(item) = active_ch.next_frame().await {
                    if let Ok(AttachFrame::Data(data)) = item {
                        let bytes = u32::try_from(data.len()).unwrap_or(u32::MAX);
                        if bytes > 0 {
                            let _ = active_ch.return_credit(bytes);
                        }
                    } else if item.is_err() {
                        break;
                    }
                }
            });

            let mut cg = control.state.lock_unpoisoned();
            if cg.lease.is_some()
                || cg
                    .viewers
                    .iter()
                    .any(|v| v.viewer_id != viewer_id && v.visible)
            {
                drain_task.abort();
                writer.close();
                return (TakeResult::Conflict, false);
            }
            if has_display(cached_display) {
                let _ = writer.send_facts(cached_display);
            }
            cg.lease = Some(ActiveLease {
                viewer_id,
                holder,
                writer,
                drain_task,
                display: cached_display.clone(),
                suspended: true,
            });
            return (TakeResult::Taken, false);
        }

        // Visible attention take: check guarded resume & fast-path own lease adoption.
        {
            let mut cg = control.state.lock_unpoisoned();
            if resume {
                if let Some(lease) = &cg.lease
                    && lease.viewer_id != viewer_id
                    && !lease.suspended
                {
                    return (TakeResult::Conflict, false);
                }
                if let Some((ep, ec)) = expected_restart_pty
                    && (pty_pid != Some(ep) || pty_created_ms != ec || cg.taken_since_boot)
                {
                    return (TakeResult::Conflict, false);
                }
            }
            if let Some(lease) = cg.lease.as_mut()
                && lease.viewer_id == viewer_id
            {
                if lease
                    .writer
                    .send_resize(CoreGrid {
                        cols: grid.cols,
                        rows: grid.rows,
                    })
                    .is_err()
                {
                    if let Some(old) = cg.lease.take() {
                        old.close();
                    }
                    cg.epoch = cg.epoch.saturating_add(1);
                    drop(cg);
                    control.broadcast_control(Some(viewer_id), true);
                    return (TakeResult::Unavailable, false);
                }
                lease.suspended = false;
                merge_display(&mut lease.display, cached_display);
                if has_display(&lease.display) {
                    let _ = lease.writer.send_facts(&lease.display);
                }
                cg.epoch = cg.epoch.saturating_add(1);
                cg.taken_since_boot = true;
                return (TakeResult::Taken, true);
            }
        }

        let Some((_, session, routed_address, _)) =
            self.resolve_terminal_target(&stream.reference).await
        else {
            return (TakeResult::Unavailable, false);
        };
        let display_opt = has_display(cached_display).then(|| cached_display.clone());
        let params = TerminalAttachParams {
            caller: None,
            cols: grid.cols,
            display: display_opt,
            history: Some(0),
            observe: Some(false),
            resize_notifications: Some(false),
            resumed: None,
            rows: grid.rows,
            terminal: routed_address,
            size_control: None,
        };
        let mut active_ch = match session
            .attach_terminal(params, Some(Duration::from_secs(5)))
            .await
        {
            Ok(ch) => ch,
            Err(_) => return (TakeResult::Unavailable, false),
        };
        let writer = active_ch.writer();

        // Drain inbound frames on the active channel and return byte credit immediately so
        // `herdr-core` flow control never stalls during sustained PTY output while leased.
        let tasks = self.inner.tasks.clone();
        let drain_task = tasks.spawn(async move {
            while let Some(item) = active_ch.next_frame().await {
                match item {
                    Ok(AttachFrame::Data(data)) => {
                        let bytes = u32::try_from(data.len()).unwrap_or(u32::MAX);
                        if bytes > 0 {
                            let _ = active_ch.return_credit(bytes);
                        }
                    }
                    Ok(_) => {}
                    Err(_) => break,
                }
            }
        });

        let prev_lease = {
            let mut cg = control.state.lock_unpoisoned();
            if stream.state.lock_unpoisoned().closed {
                drain_task.abort();
                writer.close();
                return (TakeResult::Unavailable, false);
            }
            if resume
                && let Some(lease) = &cg.lease
                && lease.viewer_id != viewer_id
                && !lease.suspended
            {
                drain_task.abort();
                writer.close();
                return (TakeResult::Conflict, false);
            }
            if has_display(cached_display) {
                let _ = writer.send_facts(cached_display);
            }
            cg.epoch = cg.epoch.saturating_add(1);
            cg.taken_since_boot = true;
            cg.lease.replace(ActiveLease {
                viewer_id,
                holder,
                writer,
                drain_task,
                display: cached_display.clone(),
                suspended: false,
            })
        };
        if let Some(old) = prev_lease {
            old.close();
        }
        (TakeResult::Taken, true)
    }
}
