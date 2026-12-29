//! Gets the bytes of a picture or a file. They belong to the message that they came with.

use reqwest::Method;

use super::{
    Failure, Session,
    api::{Call, TOO_LARGE},
    message::MESSAGES,
    setup::FILES,
};
use crate::{
    Result, SkipReason,
    inbox::{SentFile, SentFileKind},
    platform::Download,
};

impl Session {
    pub(crate) async fn download(&self, file: &SentFile) -> Result<Download> {
        let path = format!(
            "{MESSAGES}/{}/resources/{}",
            file.message.as_ref(),
            file.key
        );
        let kind = if file.kind == SentFileKind::Image {
            "image"
        } else {
            "file"
        };
        let query = [("type", kind)];
        let call = Call::new(Method::GET, &path).query(&query).file();
        match self.call(call).await {
            Ok(bytes) => Ok(Download::Bytes(bytes)),
            Err(Failure::Refused(TOO_LARGE)) => Ok(Download::Never(SkipReason::TooLarge)),
            Err(Failure::NotPermitted) => Ok(Download::Never(SkipReason::NotPermitted {
                permission: FILES,
            })),
            Err(failure) => Err(failure.into()),
        }
    }
}
