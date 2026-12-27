//! One module per rule; each `check` returns the violations it finds.

pub(crate) mod arithmetic;
pub(crate) mod assembly;
mod baseline;
pub(crate) mod boundaries;
pub(crate) mod browser;
pub(crate) mod clippy_config;
pub(crate) mod facade;
pub(crate) mod layers;
pub(crate) mod locks;
pub(crate) mod machine;
pub(crate) mod manifests;
pub(crate) mod no_std;
pub(crate) mod nsh;
pub(crate) mod panic_lints;
pub(crate) mod protocol;
pub(crate) mod sqlite;
pub(crate) mod string_errors;
pub(crate) mod structure;
pub(crate) mod unsafe_code;
