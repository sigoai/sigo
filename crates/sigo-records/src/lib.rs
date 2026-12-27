//! Binary terminal records (revision 10, ADR-0028) and ADR-0063 reference parsing/resolution.

use std::marker::PhantomData;
use std::sync::Arc;

/// Four zero bytes prefixing JSON control notices on the AttachTerminal record stream.
pub const ATTACH_NOTICE_SENTINEL: [u8; 4] = [0, 0, 0, 0];

/// A resource identifier on the record or reference wire. The wire accepts arbitrary UTF-8,
/// including control characters and IDs longer than Sigo's domain IDs. Validate at admission.
#[derive(Debug, Clone, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(transparent, bound = "")]
pub struct WireId<T> {
    value: Arc<str>,
    kind: PhantomData<T>,
}

impl<T> WireId<T> {
    pub fn as_str(&self) -> &str {
        &self.value
    }

    pub fn try_id(&self) -> Result<T, sigo_types::id::IdError>
    where
        T: for<'a> TryFrom<&'a str, Error = sigo_types::id::IdError>,
    {
        T::try_from(self.as_str())
    }

    pub fn into_inner(self) -> String {
        self.value.to_string()
    }
}

impl<T> From<&str> for WireId<T> {
    fn from(value: &str) -> Self {
        Self {
            value: value.into(),
            kind: PhantomData,
        }
    }
}

impl<T> From<String> for WireId<T> {
    fn from(value: String) -> Self {
        Self {
            value: value.into(),
            kind: PhantomData,
        }
    }
}

impl<T> std::fmt::Display for WireId<T> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

pub mod records;
pub mod reference;

pub use records::*;
pub use reference::*;
