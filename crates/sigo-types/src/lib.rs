//! Pure domain primitives shared by every Sigo crate (Layer 0a, ADR-0079 section 3).
//!
//! Only primitives that cross at least two workspace crates belong here. This crate performs no
//! I/O and depends on no async runtime, SQLite, or Protobuf crate.

pub mod error;
pub mod id;
pub mod patch;
pub mod report_command;
pub mod reveal;
pub mod secret;
pub mod space_name;
pub mod sync;
#[cfg(feature = "test-support")]
pub mod test_support;
pub mod time;
pub mod version;
