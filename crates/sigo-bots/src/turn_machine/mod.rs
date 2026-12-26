//! Zero-I/O pure state machine for durable Bot turns (ADR-0085 section 3.1,
//! `docs/bot-durable-turn-state-machine.md` sections 3-7).
//!
//! [`step`] maps `(TurnSnapshot, TurnEvent, UnixMs)` to the next snapshot plus the atomic
//! [`TurnEffect`] list the production store applies to SQLite WAL. [`reconcile_on_startup`] maps a
//! post-crash [`BotDurableState`] to the startup-recovery effects. The module performs no I/O,
//! reads no clock, and uses no randomness or UUIDs, so simulations are fully deterministic.

mod apply;
mod decide;
mod helpers;
mod lifecycle;
mod reconcile;
mod types;
mod views;

pub use apply::apply_effect;
pub(crate) use decide::decide_expire_card_effect;
pub use reconcile::reconcile_on_startup;
pub use types::*;
pub use views::{pending_intent_counts, sorted_cards, sorted_tool_calls, sorted_turns};

use sigo_types::time::UnixMs;

/// Pure state transition: `(TurnSnapshot, TurnEvent, UnixMs) -> next snapshot + TurnEffects`.
pub fn step(
    state: TurnSnapshot,
    event: TurnEvent,
    now: UnixMs,
) -> Result<(TurnSnapshot, Vec<TurnEffect>), TurnError> {
    let effects = decide::decide(&state, event, now.0)?;
    let mut next: BotDurableState = state;
    for effect in &effects {
        apply_effect(&mut next, effect);
    }
    Ok((next, effects))
}
