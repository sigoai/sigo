//! Gets the pictures and files of a stored message and hands them to the Bot, for every chat app
//! alike: only [`crate::platform::Platform::download`] differs. The chat app has its confirmation by
//! then, and may forget the message.
//!
//! Nothing of the bytes stays here. They are in memory for one file at a time, and after a restart
//! they are asked for again.

use std::time::Duration;

use sigo_types::{
    attachment::{MAX_ATTACHMENT_BYTES, MAX_MESSAGE_ATTACHMENTS},
    error::{DomainError, ErrorKind, codes},
    id::{ConversationId, OperationId},
};
use tokio::time::Instant;

use super::{SentFile, SentFileKind};
#[cfg(feature = "test-support")]
use crate::test_support::Boundary;
use crate::{
    App, ArrivedFile, Attached, Connection, Context, Error, NothingArrived, Result, SkipReason,
    Skipped,
    backoff::Backoff,
    ids::{ChatId, MessageId},
    platform::{DOWNLOAD_TIME, Download},
};

const _: () = assert!(
    MAX_ATTACHMENT_BYTES == 20 << 20 && MAX_MESSAGE_ATTACHMENTS == 10,
    "the lines name the numbers"
);

const TRIES: usize = 3;
const FIRST_RETRY: Duration = Duration::from_millis(500);
const LONGEST_RETRY: Duration = Duration::from_secs(5);
/// How long the words wait to learn what the message that they quote brings.
const QUOTE_TIME: Duration = Duration::from_secs(15);

/// Everything that a message of this chat brings beside its words.
pub(crate) struct Brought<'a> {
    pub chat: &'a ChatId,
    pub own: &'a [SentFile],
    /// The message was forwarded, so its files are somebody else's.
    pub forwarded: bool,
    /// Those of the quoted message, where the event has them.
    pub quoted: &'a [SentFile],
    /// The quoted message, where the chat app may have to be asked what it holds.
    pub quotes: Option<&'a MessageId>,
}

/// A file of a message, and whether it is of one that this message quotes or forwards.
struct Wanted<'a> {
    file: &'a SentFile,
    quoted: bool,
}

/// Who reads why something is missing.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Reader {
    Owner,
    /// Anybody, who can neither change a permission nor open Sigo.
    Group,
}

impl SentFile {
    /// What people call it when it did not arrive.
    fn spoken(&self) -> String {
        self.name.clone().unwrap_or_else(|| {
            let kind = match self.kind {
                SentFileKind::Image => "Image",
                SentFileKind::File | SentFileKind::NotAccepted => "File",
            };
            kind.to_owned()
        })
    }
}

impl SkipReason {
    /// What the sender reads about it, with the next step.
    pub(crate) fn line(self, app: App, reader: Reader) -> String {
        match self {
            Self::NotAccepted => {
                "I can read text, pictures and files. I cannot listen to voice messages or watch videos."
            }
            Self::TooLarge => "That one is over 20 MB. Send a smaller one.",
            Self::TooMany => "I took the first 10. Send the rest in another message.",
            Self::NotPermitted { .. } if reader == Reader::Group => {
                "I cannot read pictures and files here yet. My owner can see why in Sigo."
            }
            Self::NotPermitted { permission } => {
                return format!(
                    "{} does not let me read pictures and files yet. Allow {permission} for this app, then send it again.",
                    app.label()
                );
            }
            Self::QuoteNotPermitted { .. } if reader == Reader::Group => {
                "I cannot read quoted messages here yet. My owner can see why in Sigo."
            }
            Self::QuoteNotPermitted { permission } => {
                return format!(
                    "{} does not let me read the message you quote. Allow {permission} for this app, then send it again.",
                    app.label()
                );
            }
            Self::NotDownloaded => {
                return format!("I could not get that from {}. Send it again.", app.label());
            }
            Self::NotSaved | Self::NoRoom => "I could not save that. My owner can see why in Sigo.",
        }
        .to_owned()
    }
}

impl Attached {
    /// Whether the sender is told that Sigo says why.
    fn is_explained_in_sigo(&self, reader: Reader) -> bool {
        self.skipped.iter().any(|skipped| match skipped.reason {
            SkipReason::NotSaved | SkipReason::NoRoom => true,
            SkipReason::NotPermitted { .. } | SkipReason::QuoteNotPermitted { .. } => {
                reader == Reader::Group
            }
            _ => false,
        })
    }

    /// How many files the chat app was asked for, whatever came of it.
    pub(crate) fn asked_for(&self) -> usize {
        let never = |skipped: &&Skipped| {
            matches!(
                skipped.reason,
                SkipReason::NotAccepted
                    | SkipReason::TooMany
                    | SkipReason::QuoteNotPermitted { .. }
            )
        };
        self.kept.len() + self.skipped.len() - self.skipped.iter().filter(never).count()
    }

    /// What to tell the sender about the files that are missing, each reason once.
    pub(crate) fn missing(&self, app: App, reader: Reader) -> Option<String> {
        let mut lines = Vec::new();
        for skipped in &self.skipped {
            let line = skipped.reason.line(app, reader);
            if !lines.contains(&line) {
                lines.push(line);
            }
        }
        (!lines.is_empty()).then(|| lines.join("\n"))
    }
}

/// Why the Bot did not keep a file. `None` when another try can go better.
fn refusal(error: &DomainError) -> Option<SkipReason> {
    match &*error.code {
        codes::ATTACHMENT_TOO_LARGE => Some(SkipReason::TooLarge),
        codes::ATTACHMENT_NO_ROOM => Some(SkipReason::NoRoom),
        codes::ATTACHMENT_NOT_SAVED => Some(SkipReason::NotSaved),
        // The Bot will never take it, and it must not hold up what is said next.
        _ if matches!(error.kind, ErrorKind::InvalidArgument | ErrorKind::NotFound) => {
            Some(SkipReason::NotSaved)
        }
        _ => None,
    }
}

impl Context {
    /// Gives the Bot the files of a message that is sent to `conversation`, or to the Main one, after
    /// this: its own, and after them those of the message that it quotes. An error leaves the message
    /// stored, and all of it is done again.
    ///
    /// It can take more than a minute, so nothing may be locked that another chat needs.
    pub(crate) async fn fetch(
        &self,
        connection: &Connection,
        conversation: Option<&ConversationId>,
        operation: &OperationId,
        brought: Brought<'_>,
    ) -> Result<Attached> {
        let asked_for = match brought.quotes {
            Some(message) => {
                let get = || connection.platform.files_of(brought.chat, message);
                match tokio::time::timeout(QUOTE_TIME, try_to_get(connection, get)).await {
                    Ok(files) => files?,
                    Err(_) => None,
                }
                .unwrap_or(Err(SkipReason::NotDownloaded))
            }
            None => Ok(Vec::new()),
        };
        let own = brought.own.iter().map(|file| Wanted {
            file,
            quoted: brought.forwarded,
        });
        let quoted = brought.quoted.iter().chain(asked_for.iter().flatten());
        let quoted = quoted.map(|file| Wanted { file, quoted: true });
        let files: Vec<_> = own.chain(quoted).collect();
        let mut attached = if files.is_empty() {
            Attached::default()
        } else {
            self.download(connection, conversation, operation, files)
                .await?
        };
        if let Err(reason) = asked_for {
            // Nobody knows whether it had any.
            attached.skipped.push(Skipped {
                name: "Quoted message".to_owned(),
                reason,
            });
        }
        Ok(attached)
    }

    /// Nothing of a message is left that a turn could answer. When the sender is told that Sigo says
    /// why, it does. This is given up when it does not work: the disk may be full.
    pub(crate) async fn show_in_sigo(
        &self,
        connection: &Connection,
        conversation: Option<&ConversationId>,
        operation: &OperationId,
        speaker: Option<&str>,
        attached: Attached,
    ) {
        let reader = speaker.map_or(Reader::Owner, |_| Reader::Group);
        if !attached.is_explained_in_sigo(reader) {
            return;
        }
        let message = NothingArrived {
            bot: &connection.bot,
            app: connection.app,
            conversation,
            operation: operation.clone(),
            speaker,
            skipped: attached.skipped,
        };
        if let Err(error) = self.host.show_nothing_arrived(message).await {
            tracing::warn!(kind = ?error.kind, "Sigo cannot show why a file did not arrive");
        }
    }

    async fn download(
        &self,
        connection: &Connection,
        conversation: Option<&ConversationId>,
        operation: &OperationId,
        files: Vec<Wanted<'_>>,
    ) -> Result<Attached> {
        #[cfg(feature = "test-support")]
        connection.pause(Boundary::BeforeDownload).await;
        let mut attached = Attached::default();
        let mut time_left = DOWNLOAD_TIME;
        let mut left = MAX_MESSAGE_ATTACHMENTS;
        for (position, Wanted { file, quoted }) in (0_u32..).zip(files) {
            let started = Instant::now();
            let download = if file.kind == SentFileKind::NotAccepted {
                Download::Never(SkipReason::NotAccepted)
            } else if left == 0 {
                Download::Never(SkipReason::TooMany)
            } else {
                left -= 1;
                let get = try_to_get(connection, || connection.platform.download(file));
                match tokio::time::timeout(time_left, get).await {
                    Ok(download) => download?,
                    Err(_) => None,
                }
                .unwrap_or(Download::Never(SkipReason::NotDownloaded))
            };
            time_left = time_left.saturating_sub(started.elapsed());
            let kept = match download {
                Download::Never(reason) => Err(reason),
                Download::Bytes(bytes) => {
                    let arrived = ArrivedFile {
                        operation,
                        position,
                        name: file.name.as_deref().unwrap_or_default(),
                        bytes,
                        quoted,
                    };
                    match self.host.keep(&connection.bot, conversation, arrived).await {
                        Ok(id) => Ok(id),
                        Err(error) => Err(refusal(&error).ok_or(Error::Bot(error.kind))?),
                    }
                }
            };
            match kept {
                Ok(id) => attached.kept.push(id),
                Err(reason) => attached.skipped.push(Skipped {
                    name: file.spoken(),
                    reason,
                }),
            }
        }
        Ok(attached)
    }
}

/// Asks the chat app up to three times. `None` when no try went well. An error says that it cannot be
/// asked now, which is not the fault of the file: without a network, or with the account turned off.
async fn try_to_get<T, F>(connection: &Connection, ask: impl Fn() -> F) -> Result<Option<T>>
where
    F: Future<Output = Result<T>>,
{
    let mut retry = Backoff::new(FIRST_RETRY, LONGEST_RETRY);
    for tries_left in (0..TRIES).rev() {
        let error = match ask().await {
            Ok(got) => return Ok(Some(got)),
            Err(error) if error.ends_connection() || error.is_offline() => return Err(error),
            Err(error) => error,
        };
        // The error has a kind at most, and nothing of the file or its address.
        tracing::warn!(
            app = connection.app.label(),
            ?error,
            "A file of a message did not arrive"
        );
        if tries_left > 0 {
            let wait = match error {
                Error::RateLimited(wait) => wait,
                _ => retry.wait(),
            };
            tokio::time::sleep(wait).await;
        }
    }
    Ok(None)
}
