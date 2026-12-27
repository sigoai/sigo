//! Host daemon re-export of the `sigo-access` RPC authorizer (ADR-0082).
//!
//! The capability contexts and [`DaemonAuthorizer`] implementation live in the `sigo-access`
//! bounded-context crate. This module only keeps the daemon handler imports stable.

pub(crate) use sigo_access::DaemonAuthorizer;
#[cfg(test)]
pub(crate) use sigo_access::RuntimeInternalCtx;

#[cfg(test)]
mod tests;
