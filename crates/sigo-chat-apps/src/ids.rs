//! What a chat app calls its accounts, chats, threads, messages, people and events.
//!
//! Each is opaque text. Only the module of a chat app makes one or looks inside.

use rusqlite::types::{Assign, FromSql, FromSqlResult, ToSql, ValueRef};
use serde::{Deserialize, Serialize};

macro_rules! ids {
    ($($(#[$doc:meta])* $name:ident;)+) => {$(
        $(#[$doc])*
        #[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
        #[serde(transparent)]
        pub(crate) struct $name(String);

        impl $name {
            pub(crate) fn new(value: impl Into<String>) -> Self {
                Self(value.into())
            }
        }

        impl AsRef<str> for $name {
            fn as_ref(&self) -> &str {
                &self.0
            }
        }

        impl ToSql for $name {
            fn to_sql(&self, target: Assign<'_>) -> rusqlite::Result<()> {
                self.0.to_sql(target)
            }
        }

        impl FromSql for $name {
            fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
                String::column_result(value).map(Self)
            }
        }
    )+};
}

ids! {
    /// The Bot's own account: a Telegram bot, or a Lark app.
    AppAccountId;
    /// A direct chat or a group.
    ChatId;
    /// A thread that the chat app keeps, such as a forum topic.
    ThreadId;
    MessageId;
    PersonId;
    /// The key by which a repeated delivery is recognized.
    EventId;
}
