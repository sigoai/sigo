//! Park idle panes and align frame requests to the appropriate display clock.

use super::{PACE_EPOCH, PaneRenderShared, UNFOCUSED_PERIOD_US};
use crate::appkit::pane::submitter::set_current_thread_qos;
use sigo_terminal_client::TerminalPane;
use sigo_terminal_renderer::color::Theme;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

fn effective_period_us(focused: bool, display_period_us: u32) -> u32 {
    if focused {
        display_period_us.max(1_000)
    } else {
        display_period_us.max(UNFOCUSED_PERIOD_US).max(1_000)
    }
}

fn aligned_pacing_deadline(
    now: Instant,
    last_present: Instant,
    period: Duration,
    epoch: Instant,
    focused: bool,
    has_pending_key: bool,
) -> Option<Instant> {
    if focused && has_pending_key {
        return None;
    }
    let min_next = last_present + period;
    if !focused {
        if min_next <= now {
            return None;
        }
        let period_ns = period.as_nanos().max(1);
        let soft_next = last_present
            + Duration::from_nanos(u64::try_from((period_ns * 3) / 4).unwrap_or(u64::MAX));
        let base = if now >= soft_next { now } else { soft_next };
        let since_epoch = base.saturating_duration_since(epoch).as_nanos();
        let slot = since_epoch.div_ceil(period_ns);
        let aligned =
            epoch + Duration::from_nanos(u64::try_from(slot * period_ns).unwrap_or(u64::MAX));
        return (aligned > now).then_some(aligned);
    }
    (min_next > now).then_some(min_next)
}

/// How long a hidden pane keeps the frames it is not showing, so going back and forth between two
/// tabs allocates nothing.
const KEEP_SPARE_FRAMES: Duration = Duration::from_secs(1);

pub(super) enum Next {
    Draw(FrameRequest),
    /// The pane has been out of sight for [`KEEP_SPARE_FRAMES`].
    ReleaseSpareFrames,
}

pub(super) struct FrameRequest {
    pub(super) focused: bool,
    pub(super) period: Duration,
}

pub(super) struct Pacing {
    last_qos_focused: bool,
    last_present: Option<Instant>,
    last_rendered_gen: u64,
    pub(super) last_preedit_gen: u64,
    pub(super) last_rendered_theme: Theme,
    pub(super) was_hidden: bool,
    hidden_since: Option<Instant>,
}

impl Pacing {
    pub(super) fn new(pane: &TerminalPane, shared: &PaneRenderShared) -> Self {
        let focused = pane.is_focused();
        set_current_thread_qos(focused);
        Self {
            last_qos_focused: focused,
            last_present: None,
            last_rendered_gen: 0,
            last_preedit_gen: u64::MAX,
            last_rendered_theme: shared.theme(),
            was_hidden: true,
            hidden_since: None,
        }
    }

    pub(super) fn presented(&mut self, generation: u64, theme: Theme) {
        self.last_present = Some(Instant::now());
        self.last_rendered_gen = generation;
        self.last_rendered_theme = theme;
        self.was_hidden = false;
    }

    /// Waits for the next thing to do. `None` ends the thread.
    pub(super) fn next(
        &mut self,
        shared: &PaneRenderShared,
        pane: &TerminalPane,
        has_spare_frames: bool,
    ) -> Option<Next> {
        loop {
            // Park cleanly when idle or hidden so idle panes run at 0 FPS and hidden panes do 0 renders.
            {
                let mut wake = shared
                    .wake
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                while !shared.quit.load(Ordering::Acquire) {
                    let visible = shared.effective_visible(pane);
                    let glyphs_batch_ready = shared.glyphs_ready.load(Ordering::Acquire)
                        && shared.glyphs_pending.load(Ordering::Acquire) == 0;
                    let dirty = pane.dirty_generation() != self.last_rendered_gen
                        || shared.preedit_generation() != self.last_preedit_gen
                        || shared.theme() != self.last_rendered_theme
                        || glyphs_batch_ready
                        || shared.viewport_frame_pending()
                        || self.was_hidden;
                    if *wake && visible && dirty {
                        break;
                    }
                    if visible {
                        self.hidden_since = None;
                    } else {
                        self.was_hidden = true;
                        if has_spare_frames {
                            let since = *self.hidden_since.get_or_insert_with(Instant::now);
                            let left = KEEP_SPARE_FRAMES.saturating_sub(since.elapsed());
                            if left.is_zero() {
                                self.hidden_since = None;
                                return Some(Next::ReleaseSpareFrames);
                            }
                            *wake = false;
                            (wake, _) = shared
                                .cv
                                .wait_timeout(wake, left)
                                .unwrap_or_else(std::sync::PoisonError::into_inner);
                            continue;
                        }
                    }
                    *wake = false;
                    wake = shared
                        .cv
                        .wait(wake)
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                }
                *wake = false;
            }
            if shared.quit.load(Ordering::Acquire) {
                return None;
            }
            if !shared.effective_visible(pane) {
                self.was_hidden = true;
                continue;
            }

            let mut focused = pane.is_focused();
            if focused != self.last_qos_focused {
                self.last_qos_focused = focused;
                set_current_thread_qos(focused);
            }

            let display_us = shared.period_us.load(Ordering::Acquire);
            let period = Duration::from_micros(u64::from(effective_period_us(focused, display_us)));
            let batch_ready = shared.glyphs_ready.load(Ordering::Acquire)
                && shared.glyphs_pending.load(Ordering::Acquire) == 0;
            let has_key = pane.has_pending_key_echo()
                || shared.preedit_generation() != self.last_preedit_gen
                || batch_ready;
            if !self.was_hidden
                && !shared.viewport_frame_pending()
                && !has_key
                && shared.vsync_active()
            {
                // Scrolling: draw on the next display refresh after this frame became due, focused or
                // not, so every scrolled frame lands on the same display phase.
                let due_tick = shared.vsync_seq();
                let timed_out = shared.wait_until(Instant::now() + period * 2, || {
                    shared.vsync_seq() != due_tick
                        || !shared.vsync_active()
                        || shared.viewport_frame_pending()
                        || shared.quit.load(Ordering::Acquire)
                        || !shared.effective_visible(pane)
                        || pane.has_pending_key_echo()
                });
                shared.clear_wake();
                if timed_out {
                    // The link stopped ticking without pausing (window covered, screen asleep).
                    shared.set_vsync_active(false);
                }
                if shared.quit.load(Ordering::Acquire) {
                    return None;
                }
                if !shared.effective_visible(pane) {
                    self.was_hidden = true;
                    continue;
                }
            } else if !self.was_hidden
                && !shared.viewport_frame_pending()
                && let Some(last) = self.last_present
                && let Some(deadline) = aligned_pacing_deadline(
                    Instant::now(),
                    last,
                    period,
                    *PACE_EPOCH,
                    focused,
                    has_key,
                )
            {
                let _ = shared.wait_until(deadline, || {
                    let ready_now = shared.glyphs_ready.load(Ordering::Acquire)
                        && shared.glyphs_pending.load(Ordering::Acquire) == 0;
                    shared.viewport_frame_pending()
                        || shared.vsync_active()
                        || shared.quit.load(Ordering::Acquire)
                        || !shared.effective_visible(pane)
                        || (!focused && pane.is_focused())
                        || (focused
                            && (pane.has_pending_key_echo()
                                || shared.preedit_generation() != self.last_preedit_gen
                                || ready_now))
                });
                shared.clear_wake();
                if shared.quit.load(Ordering::Acquire) {
                    return None;
                }
                if !shared.effective_visible(pane) {
                    self.was_hidden = true;
                    continue;
                }
                focused = pane.is_focused();
                if focused != self.last_qos_focused {
                    self.last_qos_focused = focused;
                    set_current_thread_qos(focused);
                }
            }

            return Some(Next::Draw(FrameRequest { focused, period }));
        }
    }
}
