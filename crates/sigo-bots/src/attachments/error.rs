use std::io::ErrorKind as IoErrorKind;

use sigo_store::StoreError;
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use thiserror::Error;

use super::{MAX_ATTACHMENT_BYTES, MAX_MESSAGE_ATTACHMENTS, PictureRefusal};

const _: () = assert!(
    MAX_ATTACHMENT_BYTES == 20 << 20 && MAX_MESSAGE_ATTACHMENTS == 10,
    "the texts name the numbers"
);

/// Why an Attachment was not stored, named or read. The texts are for the sender.
#[derive(Debug, Error)]
pub(crate) enum AttachmentError {
    /// Also for one of another conversation: the two must not read differently.
    #[error("This attachment is not in this conversation.")]
    NotFound,
    #[error("This attachment is no longer on this computer.")]
    NotKept,
    #[error("Only an image has a preview.")]
    NoPreview,
    #[error("This is over 20 MB. Choose a smaller one.")]
    TooLarge,
    #[error("A message takes up to 10 attachments.")]
    TooMany,
    #[error("{0}")]
    NotReadable(#[from] PictureRefusal),
    #[error("This operation already stored something else.")]
    OperationReused,
    #[error("This computer is out of space.")]
    NoRoom(#[source] std::io::Error),
    #[error("This computer could not save it.")]
    NotSaved(#[source] std::io::Error),
    #[error("This computer could not delete it. Try again.")]
    NotDeleted(#[source] std::io::Error),
    #[error("{0}")]
    Store(#[from] StoreError),
    #[error("{0}")]
    Id(#[from] sigo_types::id::IdError),
}

impl AttachmentError {
    /// Why the bytes could not be written. Only a full disk is something the owner can end.
    pub(super) fn from_write(error: std::io::Error) -> Self {
        match error.kind() {
            IoErrorKind::StorageFull | IoErrorKind::QuotaExceeded => Self::NoRoom(error),
            _ => Self::NotSaved(error),
        }
    }
}

impl IntoDomainError for AttachmentError {
    fn into_domain_error(self) -> DomainError {
        let (kind, code) = match &self {
            Self::NotFound => (ErrorKind::NotFound, codes::ATTACHMENT_NOT_FOUND),
            Self::NotKept => (ErrorKind::FailedPrecondition, codes::ATTACHMENT_NOT_KEPT),
            Self::NoPreview | Self::OperationReused => {
                (ErrorKind::InvalidArgument, codes::INVALID_REQUEST)
            }
            Self::TooLarge => (ErrorKind::InvalidArgument, codes::ATTACHMENT_TOO_LARGE),
            Self::TooMany => (ErrorKind::InvalidArgument, codes::TOO_MANY_ATTACHMENTS),
            Self::NotReadable(_) => (ErrorKind::InvalidArgument, codes::ATTACHMENT_NOT_READABLE),
            Self::NoRoom(_) => (ErrorKind::Internal, codes::ATTACHMENT_NO_ROOM),
            Self::NotSaved(_) => (ErrorKind::Internal, codes::ATTACHMENT_NOT_SAVED),
            Self::NotDeleted(_) | Self::Store(_) | Self::Id(_) => (ErrorKind::Internal, ""),
        };
        DomainError::new(kind, code, self.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_disk_has_a_code_of_its_own() {
        let code = |kind: IoErrorKind| {
            AttachmentError::from_write(kind.into())
                .into_domain_error()
                .code
                .to_string()
        };
        assert_eq!(code(IoErrorKind::StorageFull), "attachment_no_room");
        assert_eq!(code(IoErrorKind::QuotaExceeded), "attachment_no_room");
        assert_eq!(code(IoErrorKind::PermissionDenied), "attachment_not_saved");
    }
}
