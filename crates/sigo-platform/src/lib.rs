//! Sole quarantine for production OS/FFI `unsafe` code (Layer 0b, ADR-0079 sections 1 and 2).
//!
//! Every other crate forbids `unsafe` and calls the safe functions and RAII guards exported here.
//! Public APIs never expose `RawFd` or `libc` types, and no module may statically link an Apple
//! framework. This crate may depend only on `sigo-types` and platform libraries.

#![deny(clippy::undocumented_unsafe_blocks)]
#![deny(unsafe_op_in_unsafe_fn)]

#[cfg(all(target_os = "macos", any(feature = "fs-watch", feature = "keychain")))]
mod apple;
#[cfg(all(unix, feature = "fd"))]
pub mod fd;
#[cfg(all(unix, feature = "fs-watch"))]
pub mod fs_watch;
#[cfg(all(unix, feature = "handoff"))]
pub mod handoff;
#[cfg(all(unix, feature = "host"))]
pub mod host;
#[cfg(all(unix, feature = "keychain"))]
pub mod keychain;
#[cfg(all(unix, feature = "local-time"))]
pub mod local_time;
#[cfg(all(unix, feature = "net"))]
pub mod net;
#[cfg(all(unix, feature = "peer-auth"))]
pub mod peer_auth;
#[cfg(all(unix, feature = "process"))]
pub mod process;
#[cfg(all(unix, feature = "service"))]
pub mod service;
#[cfg(all(unix, feature = "tty"))]
pub mod tty;
