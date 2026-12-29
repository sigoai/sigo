//! Gets the bytes of a picture or a file. Telegram gives a path for the id of a file, and the address
//! made of it holds the token, so it is made in [`super::api`] and never leaves it.

use sigo_types::attachment::MAX_ATTACHMENT_BYTES;

use super::{Session, api::Failure};
use crate::{Result, SkipReason, inbox::SentFile, platform::Download};

impl Session {
    pub(crate) async fn download(&self, file: &SentFile) -> Result<Download> {
        let known = file.size.map(usize::try_from);
        if known.is_some_and(|size| size.map_or(true, |size| size > MAX_ATTACHMENT_BYTES)) {
            return Ok(Download::Never(SkipReason::TooLarge));
        }
        let path = match self.api.file_path(&self.token, &file.key).await {
            Ok(path) => path,
            Err(Failure::TooLarge) => return Ok(Download::Never(SkipReason::TooLarge)),
            Err(failure) => return Err(failure.into()),
        };
        let bytes = self.api.file(&self.token, &path).await?;
        Ok(bytes.map_or(Download::Never(SkipReason::TooLarge), Download::Bytes))
    }
}
