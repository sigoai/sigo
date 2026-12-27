//! Notification identities retain their exact wire spelling, including UUID case.

use std::str::FromStr;

use rusqlite::types::{Assign, FromSql, FromSqlError, FromSqlResult, ToSql, ValueRef};
use serde::Serialize;
use sigo_types::id::IdError;
use uuid::Uuid;

use crate::crypto::is_valid_uuid;

macro_rules! uuid_ids {
    ($($name:ident),+) => {$(
        #[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
        #[serde(transparent)]
        pub struct $name(String);

        impl $name {
            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl FromStr for $name {
            type Err = IdError;

            fn from_str(raw: &str) -> Result<Self, Self::Err> {
                if !is_valid_uuid(raw) {
                    return Err(IdError::InvalidFormat { id_type: stringify!($name) });
                }
                Ok(Self(raw.to_owned()))
            }
        }

        impl ToSql for $name {
            fn to_sql(&self, assign: Assign<'_>) -> rusqlite::Result<()> {
                self.0.to_sql(assign)
            }
        }

        impl FromSql for $name {
            fn column_result(raw: ValueRef<'_>) -> FromSqlResult<Self> {
                raw.as_str()?.parse().map_err(|err| FromSqlError::Other(Box::new(err)))
            }
        }
    )+};
}

uuid_ids!(DeliveryId, RegistrationId, InstallationId);

impl DeliveryId {
    pub(crate) fn generate() -> Self {
        Self(Uuid::new_v4().to_string())
    }
}

/// Initial sends reuse the delivery UUID. Each withdrawal gets a fresh gateway deduplication ID.
#[derive(Serialize)]
#[serde(transparent)]
pub(crate) struct ForwardId(String);

impl ForwardId {
    pub(crate) fn for_delivery(delivery: &DeliveryId) -> Self {
        Self(delivery.0.clone())
    }

    pub(crate) fn withdrawal() -> Self {
        Self(Uuid::new_v4().to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct AlertKey(pub(crate) String);

impl FromStr for AlertKey {
    type Err = IdError;

    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        if raw.is_empty() {
            return Err(IdError::Empty {
                id_type: "AlertKey",
            });
        }
        Ok(Self(raw.to_owned()))
    }
}

impl ToSql for AlertKey {
    fn to_sql(&self, assign: Assign<'_>) -> rusqlite::Result<()> {
        self.0.to_sql(assign)
    }
}

impl FromSql for AlertKey {
    fn column_result(raw: ValueRef<'_>) -> FromSqlResult<Self> {
        Ok(Self(raw.as_str()?.to_owned()))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub(crate) struct ProviderTicket(pub(crate) String);

impl ToSql for ProviderTicket {
    fn to_sql(&self, assign: Assign<'_>) -> rusqlite::Result<()> {
        self.0.to_sql(assign)
    }
}

impl FromSql for ProviderTicket {
    fn column_result(raw: ValueRef<'_>) -> FromSqlResult<Self> {
        Ok(Self(raw.as_str()?.to_owned()))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct DoneTurnKey(pub(crate) String);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(transparent)]
pub struct BotOptionKey(String);

impl From<String> for BotOptionKey {
    fn from(raw: String) -> Self {
        Self(raw)
    }
}

impl From<&str> for BotOptionKey {
    fn from(raw: &str) -> Self {
        Self(raw.to_owned())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub(crate) struct ThreadId(pub(crate) String);

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(transparent)]
pub(crate) struct CollapseId(pub(crate) String);
