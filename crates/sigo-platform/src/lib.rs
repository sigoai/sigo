//! Sole quarantine for production OS/FFI `unsafe` code (Layer 0b, ADR-0079 sections 1 and 2).
//!
//! Every other crate forbids `unsafe` and calls the safe functions and RAII guards exported here.
//! Public APIs never expose `RawFd` or `libc` types, and no module may statically link an Apple
//! framework. This crate may depend only on `sigo-types` and platform libraries.

#![cfg_attr(
    any(
        feature = "fd",
        feature = "fs-watch",
        feature = "host",
        feature = "keychain",
        feature = "local-time",
        all(feature = "memory", target_os = "macos"),
        feature = "net",
        feature = "process",
        feature = "service",
        feature = "tty"
    ),
    expect(
        unsafe_code,
        reason = "unsafe quarantine for production OS/FFI calls (ADR-0079 sections 1 and 2)"
    )
)]

#[cfg(all(
    target_os = "macos",
    any(feature = "fs-watch", feature = "host", feature = "keychain")
))]
mod apple;
#[cfg(all(target_os = "macos", feature = "service"))]
mod background_item;
#[cfg(feature = "digest")]
pub mod digest;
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
#[cfg(feature = "memory")]
pub mod memory;
#[cfg(all(unix, feature = "net"))]
pub mod net;
#[cfg(all(unix, feature = "peer-auth"))]
pub mod peer_auth;
#[cfg(feature = "private-file")]
pub mod private_file;
#[cfg(all(unix, feature = "process"))]
pub mod process;
#[cfg(all(unix, feature = "service"))]
pub mod service;
#[cfg(all(unix, feature = "tty"))]
pub mod tty;
#[cfg(feature = "worker")]
pub mod worker;
