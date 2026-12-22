//! Shared Layer 2 Relay v2 + Noise NK initiator, carrier adapter, channel-key refresh, and
//! device enrollment (ADR-0066, ADR-0082, ADR-0087).
//!
//! Consumed by both `sigo-peer-environment` (daemon cross-Environment forwarding) and
//! `sigo-environment-client` (native Desktop cross-Computer access) so the repository maintains a
//! single Relay v2 + Noise NK initiator implementation.

// Integer overflow on untrusted lengths and offsets must be handled, not wrapped (ADR-0096
// section 5). Unit tests run with overflow checks, so an overflow there already fails the test.
#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

mod carrier;
mod error;
mod noise;

pub use carrier::{
    BoxFuture, RelayCarrierOpener, WebsocketRelayCarrierOpener, relay_data_channel_to_carrier,
};
pub use error::RelayInitiatorError;
pub use noise::{
    ApprovalPollOutcome, BootstrapGrantProvider, CHANNEL_ENROLLMENT_INTENT,
    DESKTOP_WORKBENCH_ORIGIN, EnvironmentDeviceSigner, InitiatorOutcome, InitiatorTarget,
    ServiceBootstrapGrantProvider, classify_relay_close_reason, classify_relay_service_error,
    commitment_for, connect_and_enroll, decode_p256_point_b64u, format_verification_code,
    open_noise_with_refresh, poll_approval_status, sanitize_computer_label, verification_code,
    verify_channel_certificate,
};
