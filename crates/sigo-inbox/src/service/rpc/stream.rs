//! Streaming Inbox and display topics, replay frames, and early-subscribe push streams.

use std::time::Duration;

use prost::Message;
use sigo_channel::mux_frames::StreamPriority;
use sigo_protocol::terminals::v1::{
    InboxCursor, InboxRemoved, InboxResumed, StreamInboxDisplayRequest, StreamInboxDisplayResponse,
    StreamInboxRequest, StreamInboxResponse, inbox_service, stream_inbox_display_response,
    stream_inbox_response,
};
use sigo_rpc::{ResponseSink, RpcContext, ServerPushStream, StatusCode, Trailer};
use sigo_types::error::codes;
use sigo_types::sync::MutexExt;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::display::build_display_snapshot;
use crate::inbox::TerminalInbox;
use crate::proto::display::display_to_proto;
use crate::proto::{inbox_entry_to_proto, inbox_to_proto, ref_to_proto};
use crate::replay::{InboxDiff, diff_inbox};

use super::{InboxService, SCREEN_PERMISSION_RETRY_INTERVAL};

const MAX_INBOX_FRAME_BYTES: usize = 4 * 1024 * 1024;

/// A core that is back within this time was never missed, as in `CoreHealthConfig::grace_ms`.
const CORE_GONE_GRACE: Duration = Duration::from_secs(3);

/// The time without any core on an open stream. The stream stays open through it: a short one is
/// not worth a word, and after a longer one nothing that waited in the core can be answered.
#[derive(Default)]
struct Outage {
    gone_at: Option<Instant>,
    told: bool,
}

impl Outage {
    /// What to tell now, or nothing yet. `now` is `None` while no core is there.
    fn shows(&mut self, now: Option<TerminalInbox>) -> Option<TerminalInbox> {
        if now.is_some() {
            return now;
        }
        let gone_at = *self.gone_at.get_or_insert_with(Instant::now);
        self.told = gone_at.elapsed() >= CORE_GONE_GRACE;
        self.told.then(|| TerminalInbox {
            entries: Vec::new(),
            fallback: None,
            handoff: None,
            approvals: Vec::new(),
        })
    }

    /// Resolves when it is time to tell that the core is gone, and never otherwise.
    async fn lasts(&self) {
        match self.gone_at.filter(|_| !self.told) {
            Some(gone_at) => tokio::time::sleep_until(gone_at + CORE_GONE_GRACE).await,
            None => std::future::pending().await,
        }
    }

    /// Ends with a core that is back. Whether there was one, after which clients get everything anew.
    fn end(&mut self) -> bool {
        std::mem::take(self).gone_at.is_some()
    }
}

impl InboxService {
    fn build_frames(
        &self,
        before: Option<&TerminalInbox>,
        next: &TerminalInbox,
        enable_resume: bool,
        reconnect: bool,
    ) -> Vec<StreamInboxResponse> {
        let cursor = if enable_resume {
            Some(self.replay.lock_unpoisoned().checkpoint(next).into())
        } else {
            None
        };
        let Some(prev) = before else {
            return vec![StreamInboxResponse {
                cursor,
                event: Some(stream_inbox_response::Event::Snapshot(inbox_to_proto(next))),
            }];
        };
        let diffs = diff_inbox(prev, next);
        if diffs.is_empty() {
            if reconnect && let Some(c) = cursor {
                return vec![StreamInboxResponse {
                    cursor: Some(c),
                    event: Some(stream_inbox_response::Event::Resumed(InboxResumed {})),
                }];
            }
            return Vec::new();
        }
        let last_idx = diffs.len() - 1;
        diffs
            .into_iter()
            .enumerate()
            .map(|(idx, diff)| {
                let frame_cursor = if idx == last_idx {
                    cursor.clone()
                } else {
                    None
                };
                let event = match diff {
                    InboxDiff::Snapshot(snap) => {
                        stream_inbox_response::Event::Snapshot(inbox_to_proto(&snap))
                    }
                    InboxDiff::Entry(entry) => {
                        stream_inbox_response::Event::Entry(inbox_entry_to_proto(&entry))
                    }
                    InboxDiff::Removed(reference) => {
                        stream_inbox_response::Event::Removed(InboxRemoved {
                            reference: Some(ref_to_proto(&reference)),
                        })
                    }
                };
                StreamInboxResponse {
                    cursor: frame_cursor,
                    event: Some(event),
                }
            })
            .collect()
    }

    /// Handles client-initiated `InboxService/StreamInbox` server-streaming RPC.
    pub async fn stream_inbox(
        &self,
        req: StreamInboxRequest,
        sink: ResponseSink<StreamInboxResponse>,
        ctx: &RpcContext,
    ) -> Result<(), Trailer> {
        let enable_resume = req.enable_resume || req.resume_cursor.is_some();
        let checkpoint = req
            .resume_cursor
            .as_ref()
            .and_then(|c| self.replay.lock_unpoisoned().find(&c.into()));

        let mut proj_rx = self.agents.subscribe_version();
        let mut marks_rx = self.marks.subscribe();
        let mut screen_rx = self.subscribe_screen_read();
        let mut handoff_rx = self.subscribe_handoff();
        let mut approvals_rx = self.subscribe_approvals();

        let Some(mut previous) = self.ensure_decorated().await else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        };
        self.enrich_screen_permissions(&mut previous).await;

        if ctx.is_cancelled() {
            return Ok(());
        }

        let initial_frames = self.build_frames(checkpoint.as_ref(), &previous, enable_resume, true);
        for frame in initial_frames {
            if frame.encoded_len() > MAX_INBOX_FRAME_BYTES {
                return Err(Trailer::error(
                    StatusCode::Internal,
                    "",
                    "Inbox stream frame exceeded limit.",
                ));
            }
            if sink.send(&frame).await.is_err() {
                return Ok(());
            }
        }

        let mut outage = Outage::default();
        loop {
            let retry_screen = self.has_unresolved_screen_permission(&previous);
            tokio::select! {
                () = ctx.cancelled() => return Ok(()),
                () = tokio::time::sleep(SCREEN_PERMISSION_RETRY_INTERVAL), if retry_screen => {}
                () = outage.lasts() => {}
                res = proj_rx.changed() => {
                    if res.is_err() {
                        return Ok(());
                    }
                }
                res = marks_rx.changed() => {
                    if res.is_err() {
                        return Ok(());
                    }
                }
                res = screen_rx.changed() => {
                    if res.is_err() {
                        return Ok(());
                    }
                }
                res = handoff_rx.changed() => {
                    if res.is_err() {
                        return Ok(());
                    }
                }
                res = approvals_rx.changed() => {
                    if res.is_err() {
                        return Ok(());
                    }
                }
            }

            let current = self.current_decorated().await;
            let back = current.is_some() && outage.end();
            let Some(mut next) = outage.shows(current) else {
                continue;
            };
            self.enrich_screen_permissions(&mut next).await;
            let before = (!back).then_some(&previous);
            let frames = self.build_frames(before, &next, enable_resume, false);
            for frame in frames {
                if frame.encoded_len() > MAX_INBOX_FRAME_BYTES {
                    return Err(Trailer::error(
                        StatusCode::Internal,
                        "",
                        "Inbox stream frame exceeded limit.",
                    ));
                }
                if sink.send(&frame).await.is_err() {
                    return Ok(());
                }
            }
            previous = next;
        }
    }

    /// Handles `InboxService/StreamInboxDisplay` server-streaming RPC for the bounded display topic.
    pub async fn stream_inbox_display(
        &self,
        req: StreamInboxDisplayRequest,
        sink: ResponseSink<StreamInboxDisplayResponse>,
        ctx: &RpcContext,
    ) -> Result<(), Trailer> {
        let saved = req
            .resume_cursor
            .as_ref()
            .and_then(|c| self.display_replay.lock_unpoisoned().find(&c.into()));

        let mut proj_rx = self.agents.subscribe_version();
        let mut marks_rx = self.marks.subscribe();
        let mut screen_rx = self.subscribe_screen_read();

        let Some(mut initial_inbox) = self.ensure_decorated().await else {
            return Err(Trailer::error(
                StatusCode::Unavailable,
                codes::CORE_UNAVAILABLE,
                "No reachable herdr-core instance.",
            ));
        };
        self.enrich_screen_permissions(&mut initial_inbox).await;

        if ctx.is_cancelled() {
            return Ok(());
        }

        let mut previous_inbox = initial_inbox;
        let mut previous = build_display_snapshot(&previous_inbox);
        let initial_cursor = self.display_replay.lock_unpoisoned().checkpoint(&previous);
        let initial_frame = if saved.as_ref() == Some(&previous) {
            StreamInboxDisplayResponse {
                cursor: Some(initial_cursor.into()),
                event: Some(stream_inbox_display_response::Event::Resumed(
                    InboxResumed {},
                )),
            }
        } else {
            StreamInboxDisplayResponse {
                cursor: Some(initial_cursor.into()),
                event: Some(stream_inbox_display_response::Event::Snapshot(
                    display_to_proto(&previous),
                )),
            }
        };
        if sink.send(&initial_frame).await.is_err() {
            return Ok(());
        }

        let mut outage = Outage::default();
        loop {
            let retry_screen = self.has_unresolved_screen_permission(&previous_inbox);
            tokio::select! {
                () = ctx.cancelled() => return Ok(()),
                () = tokio::time::sleep(SCREEN_PERMISSION_RETRY_INTERVAL), if retry_screen => {}
                () = outage.lasts() => {}
                res = proj_rx.changed() => {
                    if res.is_err() {
                        return Ok(());
                    }
                }
                res = marks_rx.changed() => {
                    if res.is_err() {
                        return Ok(());
                    }
                }
                res = screen_rx.changed() => {
                    if res.is_err() {
                        return Ok(());
                    }
                }
            }

            let current = self.current_decorated().await;
            let back = current.is_some() && outage.end();
            let Some(mut next_inbox) = outage.shows(current) else {
                continue;
            };
            self.enrich_screen_permissions(&mut next_inbox).await;
            previous_inbox = next_inbox.clone();
            let next = build_display_snapshot(&next_inbox);
            if !back && next == previous {
                continue;
            }
            let cursor = self.display_replay.lock_unpoisoned().checkpoint(&next);
            let frame = StreamInboxDisplayResponse {
                cursor: Some(cursor.into()),
                event: Some(stream_inbox_display_response::Event::Snapshot(
                    display_to_proto(&next),
                )),
            };
            if sink.send(&frame).await.is_err() {
                return Ok(());
            }
            previous = next;
        }
    }

    /// Spawns a server-initiated early-subscribe push stream (even stream ID, ADR-0066 / ADR-0072)
    /// onto `tracker` bound to `session_token`.
    pub fn spawn_early_subscribe(
        &self,
        session: &sigo_channel::session::MuxSession,
        tracker: &TaskTracker,
        session_token: CancellationToken,
    ) -> bool {
        self.spawn_early_subscribe_with_cursor(session, None, tracker, session_token, false, false)
    }

    /// Spawns a server-initiated early-subscribe push stream with optional Flight 1 resume cursor
    /// and compression flag onto `tracker` bound to `session_token` (used by Relay responder for
    /// 1-RTT Inbox delivery on even stream ID 2).
    pub fn spawn_early_subscribe_with_cursor(
        &self,
        session: &sigo_channel::session::MuxSession,
        resume_cursor: Option<InboxCursor>,
        tracker: &TaskTracker,
        session_token: CancellationToken,
        compressible: bool,
        fail_if_no_core: bool,
    ) -> bool {
        let Ok(push) = ServerPushStream::open(
            session,
            inbox_service::methods::STREAM_INBOX,
            "early-subscribe",
            StreamPriority::Metadata,
            compressible,
        ) else {
            return false;
        };
        let service = self.clone();
        tracker.spawn(async move {
            service
                .run_early_push_stream(push, resume_cursor, session_token, fail_if_no_core)
                .await;
        });
        true
    }

    async fn run_early_push_stream(
        &self,
        push: ServerPushStream,
        resume_cursor: Option<InboxCursor>,
        session_token: CancellationToken,
        fail_if_no_core: bool,
    ) {
        let sink = ResponseSink::<StreamInboxResponse>::from_push(push.clone());
        let checkpoint = resume_cursor
            .as_ref()
            .and_then(|c| self.replay.lock_unpoisoned().find(&c.into()));
        let mut proj_rx = self.agents.subscribe_version();
        let mut marks_rx = self.marks.subscribe();
        let mut screen_rx = self.subscribe_screen_read();
        let mut handoff_rx = self.subscribe_handoff();
        let mut approvals_rx = self.subscribe_approvals();

        // Wait for the first available snapshot (immediate if core is already connected).
        let mut previous = if let Some(current) = self.current_decorated().await {
            current
        } else if fail_if_no_core {
            let ensure = tokio::select! {
                () = push.cancelled() => return,
                () = session_token.cancelled() => {
                    sink.reset();
                    return;
                }
                res = self.ensure_decorated() => res,
            };
            if let Some(current) = ensure {
                current
            } else {
                let _ = push
                    .finish_error(Trailer::error(
                        StatusCode::Unavailable,
                        codes::CORE_UNAVAILABLE,
                        "No reachable herdr-core instance.",
                    ))
                    .await;
                return;
            }
        } else {
            loop {
                if let Some(current) = self.current_decorated().await {
                    break current;
                }
                let wait_outcome = tokio::select! {
                    () = push.cancelled() => 0u8,
                    () = session_token.cancelled() => 1u8,
                    res = proj_rx.changed() => if res.is_err() { 1u8 } else { 2u8 },
                    res = approvals_rx.changed() => if res.is_err() { 1u8 } else { 2u8 },
                };
                match wait_outcome {
                    0 => return,
                    1 => {
                        let _ = push.finish_ok().await;
                        return;
                    }
                    _ => {}
                }
            }
        };

        self.enrich_screen_permissions(&mut previous).await;
        if session_token.is_cancelled() {
            sink.reset();
            return;
        }

        let initial_frames = self.build_frames(checkpoint.as_ref(), &previous, true, true);
        for frame in initial_frames {
            if frame.encoded_len() > MAX_INBOX_FRAME_BYTES {
                sink.reset();
                return;
            }
            let sent = tokio::select! {
                biased;
                () = session_token.cancelled() => false,
                res = sink.send(&frame) => res.is_ok(),
            };
            if !sent {
                sink.reset();
                return;
            }
        }

        let mut outage = Outage::default();
        loop {
            let retry_screen = self.has_unresolved_screen_permission(&previous);
            let wait_outcome = tokio::select! {
                () = push.cancelled() => 0u8,
                () = session_token.cancelled() => 1u8,
                () = tokio::time::sleep(SCREEN_PERMISSION_RETRY_INTERVAL), if retry_screen => 2u8,
                () = outage.lasts() => 2u8,
                res = proj_rx.changed() => if res.is_err() { 1u8 } else { 2u8 },
                res = marks_rx.changed() => if res.is_err() { 1u8 } else { 2u8 },
                res = screen_rx.changed() => if res.is_err() { 1u8 } else { 2u8 },
                res = handoff_rx.changed() => if res.is_err() { 1u8 } else { 2u8 },
                res = approvals_rx.changed() => if res.is_err() { 1u8 } else { 2u8 },
            };
            match wait_outcome {
                0 => return,
                1 => {
                    sink.reset();
                    return;
                }
                _ => {}
            }

            let current = self.current_decorated().await;
            let back = current.is_some() && outage.end();
            let Some(mut next) = outage.shows(current) else {
                continue;
            };
            self.enrich_screen_permissions(&mut next).await;
            let before = (!back).then_some(&previous);
            let frames = self.build_frames(before, &next, true, false);
            for frame in frames {
                if frame.encoded_len() > MAX_INBOX_FRAME_BYTES {
                    sink.reset();
                    return;
                }
                let sent = tokio::select! {
                    biased;
                    () = session_token.cancelled() => false,
                    res = sink.send(&frame) => res.is_ok(),
                };
                if !sent {
                    sink.reset();
                    return;
                }
            }
            previous = next;
        }
    }
}
