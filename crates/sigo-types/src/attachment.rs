//! What a message to a Bot takes, from a client as from a chat app (ADR-0124).

/// Of one image or file. It is the most that Telegram lets a bot download.
pub const MAX_ATTACHMENT_BYTES: usize = 20 * 1024 * 1024;
/// With one message. It is an album.
pub const MAX_MESSAGE_ATTACHMENTS: usize = 10;
