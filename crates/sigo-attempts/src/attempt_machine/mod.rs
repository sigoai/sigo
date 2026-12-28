//! Zero-I/O pure state machine for the Attempts on one Task (ADR-0104).
//!
//! [`step_attempt`] maps `(TaskWork, EventId, AttemptInput)` to the next state plus the
//! [`AttemptEffect`] list to carry out once both are stored. The module performs no I/O, reads no
//! clock and makes up no ID: a new Attempt's ID arrives with the input that starts it.
//!
//! It sees one Task. What spans Tasks is a fact in the input (whether a terminal can be lent) or
//! belongs to whoever stores the state (the unique index on a terminal's unfinished Attempt) or
//! carries out the effects (how many dispatched Attempts a computer runs).

mod decide;
mod types;
mod views;

pub use types::*;

/// Pure state transition. A repeated `id` changes nothing and has no effects, also after the Task
/// closed; a refused input changes nothing and its `id` is not remembered.
pub fn step_attempt(
    work: &TaskWork,
    id: EventId,
    input: AttemptInput,
    supervision: Supervision,
) -> Result<(TaskWork, Vec<AttemptEffect>), AttemptRefused> {
    if work.applied.contains(&id) {
        return Ok((work.clone(), Vec::new()));
    }
    let mut next = work.clone();
    let effects = decide::decide(&mut next, input, supervision)?;
    next.applied.insert(id);
    Ok((next, effects))
}
