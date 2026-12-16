//! Secret values that zeroize on drop and never render their contents.
//!
//! These types intentionally implement neither `Serialize` nor `PartialEq`: callers must write
//! `.expose_secret()` to persist a secret, and must choose a constant-time comparison themselves.

use std::array::TryFromSliceError;
use std::fmt;

use zeroize::{ZeroizeOnDrop, Zeroizing};

const REDACTED: &str = "[REDACTED]";

macro_rules! define_secrets {
    ($($(#[$doc:meta])* $name:ident($inner:ty) exposes $exposed:ty;)+) => {$(
        $(#[$doc])*
        #[derive(Clone)]
        pub struct $name(Zeroizing<$inner>);

        impl $name {
            pub fn new(value: $inner) -> Self {
                Self(Zeroizing::new(value))
            }

            /// Returns the plaintext. Do not log it or copy it into a non-zeroizing buffer.
            pub fn expose_secret(&self) -> &$exposed {
                &self.0
            }
        }

        impl From<$inner> for $name {
            fn from(value: $inner) -> Self {
                Self::new(value)
            }
        }

        impl fmt::Debug for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(REDACTED)
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(REDACTED)
            }
        }

        // Upheld by the `Zeroizing` field, which wipes the value when it drops.
        impl ZeroizeOnDrop for $name {}
    )+};
}

define_secrets! {
    /// A UTF-8 secret such as a token or password.
    SecretString(String) exposes str;
    /// A variable-length binary secret.
    SecretBytes(Vec<u8>) exposes [u8];
    /// A 256-bit key.
    SecretKey32([u8; 32]) exposes [u8; 32];
}

impl TryFrom<&[u8]> for SecretKey32 {
    type Error = TryFromSliceError;

    fn try_from(value: &[u8]) -> Result<Self, Self::Error> {
        value.try_into().map(Self::new)
    }
}

#[cfg(feature = "serde")]
impl<'de> serde::Deserialize<'de> for SecretString {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        <String as serde::Deserialize>::deserialize(deserializer).map(Self::new)
    }
}
