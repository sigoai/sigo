// Integer overflow on untrusted lengths and offsets must be handled, not wrapped (ADR-0096
// section 5). Unit tests run with overflow checks, so an overflow there already fails the test.
#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

pub mod carrier;
pub mod compression;
pub mod crypto;
pub mod device_signature;
pub mod error;
pub mod handshake;
pub mod limits;
pub mod mux_frames;
pub mod noise;
mod numeric;
pub mod session;
pub mod transport;

#[cfg(unix)]
pub use carrier::unix_stream_carrier;
pub use carrier::{
    CarrierCloser, CarrierParts, CarrierReceiver, CarrierSender, framed_stream_carrier,
    memory_carrier_pair,
};
pub use crypto::{AwsLcCryptoProvider, AwsLcDeviceSigner, CryptoProvider, DeviceSigner};
pub use device_signature::{
    der_to_device_signature, device_signature_to_der, is_low_s_device_signature,
    normalize_device_signature,
};
pub use error::{DeviceSignatureError, HandshakeError, MuxError};
pub use handshake::{
    DeviceAdmission, EarlyIntent, EarlyRequest, EnvironmentKey, InitiatorConfig, KeySelection,
    NegotiatedChannel, PeerAdmission, PeerDevice, ResponderConfig, ResponderKeySelector,
    StaticEnvironmentKey, negotiate_initiator, negotiate_responder,
};
pub use mux_frames::{StreamOptions, StreamPriority};
pub use session::{KeepaliveConfig, MuxSession, MuxStream, SessionOptions, SessionRole};
pub use transport::RekeyConfig;
