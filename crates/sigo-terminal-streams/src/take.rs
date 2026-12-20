//! Visible attention takes and background presize leases on `TerminalStreams`.

use std::sync::Arc;
use std::time::Duration;

use herdr_client::session::AttachFrame;
use herdr_client::types::{Display as CoreDisplay, TerminalAttachParams};
use sigo_records::records::{ControlHolder, TakeResult, TerminalGrid};
use sigo_types::sync::MutexExt;

use crate::control::{LeaseIo, TakePrepareReply, TerminalControlGroup};
use crate::control_state::TakeRequest;
use crate::manager::TerminalStreams;
use crate::stream::SharedTerminalStream;
use crate::util::has_display;

impl TerminalStreams {
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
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
        let request = TakeRequest {
            viewer_id,
            holder,
            visible,
            resume,
            expected_restart_pty,
            pty: pty_pid.map(|pid| (pid, pty_created_ms)),
        };
        let plan = match control
            .prepare_take(request.clone(), grid, cached_display)
            .await
        {
            TakePrepareReply::Done(decision) => {
                return (decision.result, decision.broadcast_change);
            }
            TakePrepareReply::Acquire(plan) => plan,
        };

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

        if visible && stream.state.lock_unpoisoned().closed {
            drain_task.abort();
            writer.close();
            return (TakeResult::Unavailable, false);
        }
        let io = LeaseIo::new(writer, drain_task, cached_display.clone());
        let decision = control.commit_take(request, plan, io).await;
        (decision.result, decision.broadcast_change)
    }
}
