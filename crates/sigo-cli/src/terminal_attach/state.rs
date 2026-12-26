use super::{
    ClientInstanceId, INPUT_QUEUE_LIFETIME, Instant, MAX_QUEUED_INPUT_BYTES,
    MAX_TERMINAL_INPUT_CHUNK_BYTES, MOUNT_ID, OutputWriter, Serialize, TerminalGrid,
    TerminalResumeCursor, UpstreamRecord, VecDeque,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AttachStatusRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<&'a sigo_types::id::ApprovalRequestId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<&'a str>,
}

/// Whether the terminal has been mounted, and whether that happened on the current attempt.
#[cfg(unix)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum MountHistory {
    Never,
    /// Mounted on an earlier connection attempt, not on the current one.
    Earlier,
    /// Mounted on the current connection attempt.
    ThisAttempt,
}

#[cfg(unix)]
pub(super) struct AttachState {
    pub(super) cursor: Option<TerminalResumeCursor>,
    pub(super) mounts: MountHistory,
    pub(super) ready: bool,
    /// This attach, the same on every connection it opens (ADR-0095).
    pub(super) client: ClientInstanceId,
    pub(super) resume_control: bool,
    pub(super) epoch: Option<u32>,
    pub(super) sent_size: Option<TerminalGrid>,
    /// Resizes sent since the last take.
    resize_seq: u32,
    seq: u32,
    pub(super) in_flight_seq: Option<u32>,
    take_id: u32,
    pub(super) pending_take: Option<(u32, bool)>,
    queue: VecDeque<Vec<u8>>,
    pub(super) queued_bytes: usize,
    pub(super) queue_expires: Option<Instant>,
    /// The grid measured last. A mount and a take state it (ADR-0095).
    pub(super) grid: TerminalGrid,
    pub(super) measure: fn() -> Option<TerminalGrid>,
}

#[cfg(unix)]
impl AttachState {
    pub(super) fn new(grid: TerminalGrid, measure: fn() -> Option<TerminalGrid>) -> Self {
        Self {
            cursor: None,
            mounts: MountHistory::Never,
            ready: false,
            client: ClientInstanceId(uuid::Uuid::new_v4().into_bytes()),
            resume_control: false,
            epoch: None,
            sent_size: None,
            resize_seq: 0,
            seq: 0,
            in_flight_seq: None,
            take_id: 0,
            pending_take: None,
            queue: VecDeque::new(),
            queued_bytes: 0,
            queue_expires: None,
            grid,
            measure,
        }
    }

    /// Measures again. A terminal that stopped reporting its size keeps the last one.
    pub(super) fn current_grid(&mut self) -> TerminalGrid {
        self.grid = (self.measure)().unwrap_or(self.grid);
        self.grid
    }

    pub(super) fn report(
        output: &mut OutputWriter<'_>,
        state: &'static str,
        message: Option<&str>,
    ) {
        Self::report_with_request(output, state, None, message);
    }

    pub(super) fn report_with_request(
        output: &mut OutputWriter<'_>,
        state: &'static str,
        request_id: Option<&sigo_types::id::ApprovalRequestId>,
        message: Option<&str>,
    ) {
        if output.is_json() {
            output.record(&AttachStatusRecord {
                record_type: "terminal_attach_status",
                state,
                request_id,
                message,
            });
        } else if let Some(msg) = message {
            output.progress(msg);
        }
    }

    pub(super) fn drop_queue(&mut self, output: &mut OutputWriter<'_>, message: Option<&str>) {
        let had = self.queued_bytes > 0 || self.in_flight_seq.is_some();
        self.queue.clear();
        self.queued_bytes = 0;
        self.queue_expires = None;
        self.in_flight_seq = None;
        if had && let Some(msg) = message {
            Self::report(output, "notice", Some(msg));
        }
    }

    pub(super) fn enqueue_input(&mut self, data: Vec<u8>, output: &mut OutputWriter<'_>) {
        if data.is_empty() {
            return;
        }
        if let Some(exp) = self.queue_expires
            && Instant::now() > exp
        {
            self.drop_queue(output, Some("Queued Terminal input expired."));
        }
        if self.queued_bytes.saturating_add(data.len()) > MAX_QUEUED_INPUT_BYTES {
            Self::report(
                output,
                "notice",
                Some("Terminal input queue is full. New input was dropped."),
            );
            return;
        }
        if self.queued_bytes == 0 {
            self.queue_expires = Some(Instant::now() + INPUT_QUEUE_LIFETIME);
        }
        self.queued_bytes += data.len();
        self.queue.push_back(data);
    }

    pub(super) fn on_disconnect(&mut self, output: &mut OutputWriter<'_>) {
        let had_control = self.epoch.is_some() || self.pending_take.is_some();
        let had_in_flight = self.in_flight_seq.is_some();
        self.ready = false;
        self.epoch = None;
        self.pending_take = None;
        self.sent_size = None;
        if had_in_flight {
            // CRITICAL: Never replay unacknowledged input!
            self.drop_queue(
                output,
                Some("Terminal input was not confirmed. It will not be sent again."),
            );
        }
        // Preserve `resume_control` across multiple failed reconnect attempts until a new
        // connection receives `Control` and either resumes or yields control.
        self.resume_control |= had_control;
    }

    pub(super) fn next_upstream_to_send(
        &mut self,
        output: &mut OutputWriter<'_>,
    ) -> Option<UpstreamRecord> {
        if !self.ready || self.pending_take.is_some() || self.in_flight_seq.is_some() {
            return None;
        }
        if self.queued_bytes == 0 {
            return None;
        }
        if let Some(exp) = self.queue_expires
            && Instant::now() > exp
        {
            self.drop_queue(output, Some("Queued Terminal input expired."));
            return None;
        }
        let Some(epoch) = self.epoch else {
            return Some(self.build_take(false));
        };
        let mut front = self.queue.pop_front()?;
        let data = if front.len() > MAX_TERMINAL_INPUT_CHUNK_BYTES {
            let rest = front.split_off(MAX_TERMINAL_INPUT_CHUNK_BYTES);
            self.queue.push_front(rest);
            front
        } else {
            front
        };
        self.queued_bytes = self.queued_bytes.saturating_sub(data.len());
        if self.queued_bytes == 0 {
            self.queue_expires = None;
        }
        self.seq = self.seq.saturating_add(1).max(1);
        self.in_flight_seq = Some(self.seq);
        Some(UpstreamRecord::Input {
            mount_id: MOUNT_ID,
            epoch,
            seq: self.seq,
            data,
            trace: false,
        })
    }

    pub(super) fn build_take(&mut self, resume: bool) -> UpstreamRecord {
        self.take_id = self.take_id.saturating_add(1).max(1);
        self.pending_take = Some((self.take_id, resume));
        let grid = self.current_grid();
        self.sent_size = Some(grid);
        self.resize_seq = 0;
        UpstreamRecord::Take {
            mount_id: MOUNT_ID,
            take_id: self.take_id,
            cols: grid.cols,
            rows: grid.rows,
            resume,
        }
    }

    pub(super) fn build_resize_if_changed(&mut self) -> Option<UpstreamRecord> {
        let epoch = self.epoch?;
        let grid = self.current_grid();
        if self.sent_size == Some(grid) {
            return None;
        }
        self.sent_size = Some(grid);
        self.resize_seq = self.resize_seq.saturating_add(1);
        Some(UpstreamRecord::Resize {
            mount_id: MOUNT_ID,
            epoch,
            seq: self.resize_seq,
            cols: grid.cols,
            rows: grid.rows,
        })
    }
}
