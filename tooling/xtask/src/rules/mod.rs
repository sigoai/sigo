//! One module per rule; each `check` returns the violations it finds.

pub(crate) mod clippy_config;
pub(crate) mod layers;
pub(crate) mod locks;
pub(crate) mod machine;
pub(crate) mod manifests;
pub(crate) mod no_std;
pub(crate) mod nsh;
