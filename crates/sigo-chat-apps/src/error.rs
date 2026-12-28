//! What can go wrong, and what the owner reads about it.

use std::time::Duration;

use sigo_types::error::{DomainError, ErrorKind, codes};

#[derive(Debug)]
pub enum Error {
    Storage,
    Bot(ErrorKind),
    Transport(&'static str),
    Http(u16),
    Unavailable,
    RateLimited(Duration),
    /// The chat app will never take this message where it was sent.
    Refused,
    /// The chat app did not take what a message was to say. Another try or other words may do.
    NotTaken,
    ModelNotIsolated,
    Paused,
    Rejected,
    /// The chat app does not let the account in, and its credential is not the reason.
    TurnedOff,
    /// Another Bot has this account.
    Duplicate,
    /// The Bot has another account of the same chat app.
    OtherAccount,
    /// The chat app does not know the account, or no longer.
    UnknownAccount,
    Missing,
}

pub(crate) type Result<T> = std::result::Result<T, Error>;

impl Error {
    /// Whether the chat app said that this account cannot go on as it is.
    pub(crate) fn ends_connection(&self) -> bool {
        matches!(
            self,
            Self::Rejected | Self::TurnedOff | Self::UnknownAccount
        )
    }
}

impl From<sigo_store::StoreError> for Error {
    fn from(error: sigo_store::StoreError) -> Self {
        if error.is_sqlite_busy() {
            Self::Unavailable
        } else {
            Self::Storage
        }
    }
}

const UNAVAILABLE: &str = "The chat app is unavailable. Try again.";

impl From<Error> for DomainError {
    fn from(error: Error) -> Self {
        let (kind, message) = match error {
            Error::Storage => (
                ErrorKind::Internal,
                "Check the computer's chat account storage.",
            ),
            Error::Bot(kind) => (kind, "Check the Bot on this computer."),
            Error::Transport(cause) => {
                return Self::new(ErrorKind::Unavailable, "", UNAVAILABLE)
                    .with_detail("transport", cause);
            }
            Error::Http(status) => {
                return Self::new(ErrorKind::Unavailable, "", UNAVAILABLE)
                    .with_detail("http_status", status.to_string());
            }
            Error::Unavailable | Error::RateLimited(_) | Error::Refused | Error::NotTaken => {
                (ErrorKind::Unavailable, UNAVAILABLE)
            }
            Error::Paused | Error::ModelNotIsolated => (
                ErrorKind::FailedPrecondition,
                "Check the Bot's model and status.",
            ),
            Error::Rejected | Error::UnknownAccount => (
                ErrorKind::InvalidArgument,
                "The chat app refused this credential. Copy it again.",
            ),
            Error::TurnedOff => (
                ErrorKind::PermissionDenied,
                "The chat app does not let this account in. Check there that it is turned on.",
            ),
            Error::Duplicate => (
                ErrorKind::AlreadyExists,
                "Remove the existing chat account first.",
            ),
            Error::OtherAccount => {
                return Self::new(
                    ErrorKind::AlreadyExists,
                    codes::ACCOUNT_MISMATCH,
                    "This credential belongs to another account of the chat app. Enter the one of the connected account.",
                );
            }
            Error::Missing => (
                ErrorKind::FailedPrecondition,
                "Check the Bot and its pairing status.",
            ),
        };
        Self::new(kind, "", message)
    }
}
