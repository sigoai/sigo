//! Gets the pictures and files of a stored message and hands them to the Bot, for every chat app
//! alike: only [`crate::platform::Platform::download`] differs. The chat app has its confirmation by
//! then, and may forget the message.
//!
//! Nothing of the bytes stays here. They are in memory for one file at a time, and after a restart
//! they are asked for again.

use std::time::Duration;

use sigo_types::{
    error::{DomainError, ErrorKind, codes},
    id::{AttachmentId, ConversationId, OperationId},
};
use tokio::time::Instant;

use super::{SentFile, SentFileKind};
#[cfg(feature = "test-support")]
use crate::test_support::Boundary;
use crate::{
    App, ArrivedFile, Attached, Connection, Context, Error, Result, SkipReason, Skipped,
    backoff::Backoff,
    platform::{DOWNLOAD_TIME, Download},
};

const TRIES: usize = 3;
const FIRST_RETRY: Duration = Duration::from_millis(500);
const LONGEST_RETRY: Duration = Duration::from_secs(5);

/// A file of a message, and whether it is of one that this message quotes or forwards.
pub(super) struct Wanted<'a> {
    pub file: &'a SentFile,
    pub quoted: bool,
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
    fn line(self, app: App) -> String {
        match self {
            Self::NotAccepted => {
                "I can read text and pictures. I cannot listen to voice messages or watch videos."
            }
            Self::TooLarge => "That one is over 20 MB. Send a smaller one.",
            Self::NotDownloaded => {
                return format!("I could not get that from {}. Send it again.", app.label());
            }
            Self::NotReadable => "I could not open that picture. Send it again.",
            Self::NotSaved => "I could not save that. My owner can see why in Sigo.",
        }
        .to_owned()
    }
}

impl Attached {
    /// What to tell the sender about the files that are missing, each reason once.
    pub(super) fn missing(&self, app: App) -> Option<String> {
        let mut lines = Vec::new();
        for skipped in &self.skipped {
            let line = skipped.reason.line(app);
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
        codes::ATTACHMENT_NOT_READABLE => Some(SkipReason::NotReadable),
        codes::ATTACHMENT_NO_ROOM | codes::ATTACHMENT_NOT_SAVED => Some(SkipReason::NotSaved),
        // The Bot will never take it, and it must not hold up what is said next.
        _ if matches!(error.kind, ErrorKind::InvalidArgument | ErrorKind::NotFound) => {
            Some(SkipReason::NotSaved)
        }
        _ => None,
    }
}

impl Context {
    /// Gives the Bot the files of a message that is sent to `conversation`, or to the Main one,
    /// after this. An error leaves the message stored, and all of it is done again.
    pub(super) async fn fetch(
        &self,
        connection: &Connection,
        conversation: Option<&ConversationId>,
        operation: &OperationId,
        files: impl IntoIterator<Item = Wanted<'_>> + Send,
    ) -> Result<Attached> {
        #[cfg(feature = "test-support")]
        connection.pause(Boundary::BeforeDownload).await;
        let mut attached = Attached::default();
        let mut time_left = DOWNLOAD_TIME;
        let files: Vec<_> = files.into_iter().collect();
        for (position, Wanted { file, quoted }) in (0_u32..).zip(files) {
            let started = Instant::now();
            let download = tokio::time::timeout(time_left, download(connection, file)).await;
            time_left = time_left.saturating_sub(started.elapsed());
            let kept = match download {
                Err(_) => Err(SkipReason::NotDownloaded),
                Ok(Err(error)) => return Err(error),
                Ok(Ok(Download::Never(reason))) => Err(reason),
                Ok(Ok(Download::Bytes(bytes))) => {
                    let arrived = ArrivedFile {
                        operation,
                        position,
                        name: file.name.as_deref().unwrap_or_default(),
                        bytes,
                        quoted,
                    };
                    self.keep(connection, conversation, arrived).await?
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

    async fn keep(
        &self,
        connection: &Connection,
        conversation: Option<&ConversationId>,
        file: ArrivedFile<'_>,
    ) -> Result<std::result::Result<AttachmentId, SkipReason>> {
        match self.host.keep(&connection.bot, conversation, file).await {
            Ok(id) => Ok(Ok(id)),
            Err(error) => refusal(&error).map(Err).ok_or(Error::Bot(error.kind)),
        }
    }
}

/// Asks for a file up to three times. An error says that the chat app cannot be asked now, which is
/// not the fault of the file: without a network, or with the account turned off.
async fn download(connection: &Connection, file: &SentFile) -> Result<Download> {
    if file.kind == SentFileKind::NotAccepted {
        return Ok(Download::Never(SkipReason::NotAccepted));
    }
    let mut retry = Backoff::new(FIRST_RETRY, LONGEST_RETRY);
    for tries_left in (0..TRIES).rev() {
        let error = match connection.platform.download(file).await {
            Ok(download) => return Ok(download),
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
    Ok(Download::Never(SkipReason::NotDownloaded))
}
