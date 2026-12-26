use super::{
    CaptureTarget, ClipboardPayload, Error, GuardedPasteOutcome, Owner, PasteOutcome,
    PendingHeldPaste, Phase, ScratchPhase, is_paste_enabled_for_focus, is_scratch_pane_id,
};

impl Owner {
    /// Configures test-mode held async paste so `DP-091` can verify stale async pastes are
    /// discarded when focus changes mid-read.
    pub(super) fn set_hold_paste(&mut self, hold: bool) {
        let _ = self.update_core(|core| {
            core.held_paste_enabled = hold;
            if !hold {
                core.pending_held_paste = None;
            }
        });
    }

    /// Returns whether a held async paste is currently awaiting resolution.
    /// Resolves a held async paste with `text` and discards it if focus/generation changed (`DP-091`).
    pub(super) fn finish_held_paste(&mut self, text: String) -> Result<GuardedPasteOutcome, Error> {
        let (pending, current_gen, current_focus, current_generation, phase) = {
            let pending = self.core.pending_held_paste.take().ok_or_else(|| {
                Error::InvalidIntent(String::from("no held paste is currently pending"))
            })?;
            (
                pending,
                self.core.paste_generation,
                self.core.focus_target.clone(),
                self.core.generation,
                self.core.phase.clone(),
            )
        };

        let scratch_invalid = pending.scratch_generation != current_generation
            || (is_scratch_pane_id(&pending.target_pane_id)
                && (current_focus != "scratch-input" || !matches!(phase, Phase::Ready { .. })));
        if pending.generation != current_gen
            || scratch_invalid
            || !is_paste_enabled_for_focus(&current_focus, &phase)
        {
            return Ok(GuardedPasteOutcome {
                target: pending.target_pane_id.into_inner(),
                status: String::from("discarded_stale"),
                bytes_sent: 0,
                generation_at_start: pending.generation,
                generation_at_commit: current_gen,
                paste: None,
            });
        }

        let pane = self
            .port
            .terminal(&pending.target_pane_id)
            .ok_or_else(|| Error::PaneNotFound(pending.target_pane_id.to_string()))?;
        let outcome = self
            .port
            .paste(&pane, Some(text))
            .map_err(Error::Workbench)?;
        Ok(GuardedPasteOutcome {
            target: pending.target_pane_id.into_inner(),
            status: String::from("pasted"),
            bytes_sent: outcome.bytes_sent,
            generation_at_start: pending.generation,
            generation_at_commit: current_gen,
            paste: Some(outcome),
        })
    }

    /// Performs a focus-guarded paste (`Cmd+V` or Edit -> Paste) into whichever terminal owns
    /// focus. While `opening`, pastes aimed at Scratch are queued instead of falling through to
    /// the previous pane (`SIGO-1189`, `DP-091`).
    pub(super) fn paste_active(
        &mut self,
        expected_generation: Option<CaptureTarget>,
    ) -> Result<GuardedPasteOutcome, Error> {
        let snap = self.snapshot();
        let paste_gen = snap.paste_generation;
        if expected_generation.is_some_and(|target| !target.matches(&self.core)) {
            return Ok(GuardedPasteOutcome {
                target: snap.focus_target,
                status: String::from("discarded_stale"),
                bytes_sent: 0,
                generation_at_start: paste_gen,
                generation_at_commit: paste_gen,
                paste: None,
            });
        }
        if snap.focus_target == "scratch-input" && snap.phase == ScratchPhase::Opening {
            let payload = self.port.clipboard();
            return match payload {
                ClipboardPayload::Text(text) => {
                    let bytes = text.len();
                    self.update_core(|core| core.queue_input(&text));
                    Ok(GuardedPasteOutcome {
                        target: snap.pane_id.as_str().to_owned(),
                        status: String::from("queued"),
                        bytes_sent: 0,
                        generation_at_start: paste_gen,
                        generation_at_commit: paste_gen,
                        paste: Some(PasteOutcome {
                            kind: String::from("text"),
                            bytes_sent: bytes,
                            paste_id: None,
                            alert: None,
                        }),
                    })
                }
                ClipboardPayload::Empty => Ok(GuardedPasteOutcome {
                    target: snap.pane_id.as_str().to_owned(),
                    status: String::from("empty"),
                    bytes_sent: 0,
                    generation_at_start: paste_gen,
                    generation_at_commit: paste_gen,
                    paste: Some(PasteOutcome {
                        kind: String::from("empty"),
                        bytes_sent: 0,
                        paste_id: None,
                        alert: None,
                    }),
                }),
                _ => Ok(GuardedPasteOutcome {
                    target: snap.pane_id.as_str().to_owned(),
                    status: String::from("discarded_unavailable"),
                    bytes_sent: 0,
                    generation_at_start: paste_gen,
                    generation_at_commit: paste_gen,
                    paste: None,
                }),
            };
        }

        let phase = self.core.phase.clone();
        if !is_paste_enabled_for_focus(&snap.focus_target, &phase) {
            return Ok(GuardedPasteOutcome {
                target: snap.focus_target,
                status: String::from("ignored_disabled"),
                bytes_sent: 0,
                generation_at_start: paste_gen,
                generation_at_commit: paste_gen,
                paste: None,
            });
        }

        let target_pane_id = if snap.focus_target == "scratch-input" {
            Some(snap.pane_id)
        } else {
            self.port.active_pane()
        }
        .ok_or_else(|| Error::PaneNotFound(String::from("active")))?;

        let hold_enabled = self.core.held_paste_enabled;
        if hold_enabled {
            let _ = self.update_core(|core| {
                core.pending_held_paste = Some(PendingHeldPaste {
                    generation: paste_gen,
                    scratch_generation: snap.generation,
                    target_pane_id: target_pane_id.clone(),
                });
            });
            return Ok(GuardedPasteOutcome {
                target: target_pane_id.into_inner(),
                status: String::from("held"),
                bytes_sent: 0,
                generation_at_start: paste_gen,
                generation_at_commit: paste_gen,
                paste: None,
            });
        }

        let pane = self
            .port
            .terminal(&target_pane_id)
            .ok_or_else(|| Error::PaneNotFound(target_pane_id.to_string()))?;
        let outcome = self.port.paste(&pane, None).map_err(Error::Workbench)?;
        Ok(GuardedPasteOutcome {
            target: target_pane_id.into_inner(),
            status: String::from("pasted"),
            bytes_sent: outcome.bytes_sent,
            generation_at_start: paste_gen,
            generation_at_commit: paste_gen,
            paste: Some(outcome),
        })
    }
}
