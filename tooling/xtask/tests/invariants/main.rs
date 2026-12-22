//! `cargo xtask` rules against fixture workspaces and the repository (ADR-0096 section 4).

mod facade;
mod layers;
mod locks;
mod machine;
mod macos;
mod manifest;
mod nsh;
mod panic_lints;
mod protocol;
mod repository;
mod string_errors;
mod support;
mod unsafe_code;
