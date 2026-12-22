//! Binary terminal records (revision 8, ADR-0028) and ADR-0063 reference parsing/resolution.

#![forbid(unsafe_code)]

pub mod records;
pub mod reference;

pub use records::*;
pub use reference::*;
