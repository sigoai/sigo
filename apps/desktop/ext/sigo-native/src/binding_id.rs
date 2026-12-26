//! Identifier conversions for the NSH string ABI.

use std::fmt::Display;
use std::str::FromStr;

use nsh_core::element::{JsHost, JsIn, JsOwned, JsValue, PropError, TsTypes};
use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// A required domain identifier represented by one JS string.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct JsId<T>(T);

/// The existing snapshot ABI uses an empty string for a missing selection.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct OptionalJsId<T>(Option<T>);

impl<T> Default for OptionalJsId<T> {
    fn default() -> Self {
        Self(None)
    }
}

impl<T> From<T> for JsId<T> {
    fn from(id: T) -> Self {
        Self(id)
    }
}

impl<T> AsRef<T> for JsId<T> {
    fn as_ref(&self) -> &T {
        &self.0
    }
}

impl<T> JsId<T> {
    pub fn into_inner(self) -> T {
        self.0
    }
}

impl<T: AsRef<str>> JsId<T> {
    pub fn as_str(&self) -> &str {
        self.0.as_ref()
    }
}

impl<T> From<T> for OptionalJsId<T> {
    fn from(id: T) -> Self {
        Self(Some(id))
    }
}

impl<T> From<Option<T>> for OptionalJsId<T> {
    fn from(id: Option<T>) -> Self {
        Self(id)
    }
}

impl<T> OptionalJsId<T> {
    pub fn as_ref(&self) -> Option<&T> {
        self.0.as_ref()
    }

    pub fn into_inner(self) -> Option<T> {
        self.0
    }

    pub fn into_option(self) -> Option<T> {
        self.0
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_none()
    }
}

impl<T: AsRef<str>> OptionalJsId<T> {
    pub fn as_str(&self) -> &str {
        self.0.as_ref().map_or("", AsRef::as_ref)
    }
}

impl<T: FromStr> FromStr for JsId<T> {
    type Err = T::Err;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        value.parse().map(Self)
    }
}

impl<T: FromStr> FromStr for OptionalJsId<T> {
    type Err = T::Err;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        if value.is_empty() {
            return Ok(Self(None));
        }
        value.parse::<T>().map(Self::from)
    }
}

macro_rules! string_binding {
    ($name:ident) => {
        impl<T: AsRef<str>> Serialize for $name<T> {
            fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.as_str())
            }
        }

        impl<'de, T: FromStr> Deserialize<'de> for $name<T>
        where
            T::Err: Display,
        {
            fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                String::deserialize(deserializer)?
                    .parse()
                    .map_err(serde::de::Error::custom)
            }
        }

        impl<T: FromStr + AsRef<str>> JsValue for $name<T> {
            fn ts_type(types: &mut TsTypes) -> String {
                String::ts_type(types)
            }

            fn from_js(value: JsIn<'_>) -> Result<Self, PropError> {
                String::from_js(value)?.parse().map_err(|_| {
                    PropError("Invalid identifier. Refresh the view and try again.".to_owned())
                })
            }

            fn to_js<'a>(&self, host: &'a dyn JsHost) -> Result<JsOwned<'a>, PropError> {
                Ok(JsOwned::new(host, host.new_string(self.as_str())?))
            }
        }
    };
}
string_binding!(JsId);
string_binding!(OptionalJsId);

#[cfg(test)]
mod tests {
    use super::{JsId, OptionalJsId};
    use sigo_types::id::{DeviceId, PaneId};

    #[test]
    fn snapshot_ids_preserve_wire_strings_and_the_empty_selection() {
        let selected = OptionalJsId::from(PaneId::from_static("pane-1"));
        assert_eq!(serde_json::to_string(&selected).unwrap(), r#""pane-1""#);
        let empty = OptionalJsId::<PaneId>::default();
        assert_eq!(serde_json::to_string(&empty).unwrap(), r#""""#);
        assert!(
            serde_json::from_str::<OptionalJsId<PaneId>>(r#""""#)
                .unwrap()
                .is_empty()
        );
        assert!(serde_json::from_str::<JsId<PaneId>>(r#""""#).is_err());
        assert!(serde_json::from_str::<JsId<DeviceId>>(r#""not-a-device""#).is_err());
    }
}
