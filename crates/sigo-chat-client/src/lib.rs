//! Layer 3 desktop client of `ChatService` (ADR-0102).
//!
//! The Host daemon computes one Chat state for each agent terminal. This crate keeps that state up
//! to date and hands it on as JSON in the shape of `sigo.chat.v1`, so views read the contract and
//! no second model. Generated types stay inside the crate.

mod desktop;
pub use desktop::*;
mod state;
mod terminal;
#[cfg(test)]
mod terminal_tests;

pub use state::ChatRow;
pub use terminal::{
    ChatAnswer, ChatConnect, ChatPort, ChatPress, ChatTarget, ChatTerminal, ChatTerminals,
    ChatWatch,
};
