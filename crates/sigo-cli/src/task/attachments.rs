//! `sigo task comment --attach`: files become the last lines of the comment, one link or image each,
//! in the form that every Sigo app reads as a file (ADR-0112).

use std::path::{Path, PathBuf};
use std::time::Duration;

use sigo_service_client::{
    ServiceClient, ServiceError, WORKSPACE_ATTACHMENT_MAX_BYTES, WorkspaceAttachment,
};
use sigo_types::id::WorkspaceId;

use crate::account::resolve_account;
use crate::codes::ErrorCode;
use crate::failure::{FailureContext, service_failure};
use crate::output::CliError;
use crate::workspace::sanitize_display;

/// A file of 25 MB needs more time than the reads of a command.
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug)]
pub(crate) struct AttachedFile {
    pub(crate) name: String,
    pub(crate) content: Vec<u8>,
}

/// Reads every file before the first one is sent, so that a wrong path uploads nothing. `help` is the
/// command that a wrong path leads to.
pub(crate) fn read_attached_files(
    paths: &[PathBuf],
    help: &'static str,
) -> Result<Vec<AttachedFile>, CliError> {
    paths.iter().map(|path| read_file(path, help)).collect()
}

fn read_file(path: &Path, help: &'static str) -> Result<AttachedFile, CliError> {
    let refuse = |why: &str| {
        CliError::new(
            ErrorCode::Usage,
            format!("{} {why}", sanitize_display(&path.display().to_string())),
            help,
        )
    };
    let metadata = std::fs::metadata(path).map_err(|_| refuse("could not be read."))?;
    if !metadata.is_file() {
        return Err(refuse("is not a file."));
    }
    if metadata.len() == 0 {
        return Err(refuse("is empty."));
    }
    if metadata.len() > WORKSPACE_ATTACHMENT_MAX_BYTES {
        return Err(refuse("is over 25 MB. Attach a smaller file."));
    }
    let name = path
        .file_name()
        .ok_or_else(|| refuse("is not a file."))?
        .to_string_lossy()
        .into_owned();
    let content = std::fs::read(path).map_err(|_| refuse("could not be read."))?;
    Ok(AttachedFile { name, content })
}

/// Uploads the files in order and returns the lines that carry them.
pub(super) async fn upload_comment_files(
    state_dir: &Path,
    workspace_id: &WorkspaceId,
    files: Vec<AttachedFile>,
) -> Result<Vec<String>, CliError> {
    if files.is_empty() {
        return Ok(Vec::new());
    }
    let account = resolve_account(state_dir, true).await?;
    let client = ServiceClient::with_timeout(account.service, UPLOAD_TIMEOUT).map_err(|error| {
        CliError::from_domain(service_failure(error), FailureContext::WorkspaceRead)
    })?;
    let bearer = account.credential.bearer;
    let mut lines = Vec::with_capacity(files.len());
    for AttachedFile { name, content } in files {
        let size = content.len() as u64;
        let uploaded = client
            .upload_workspace_attachment(
                bearer.expose_secret(),
                workspace_id,
                &name,
                content_type(&name),
                content,
            )
            .await
            .map_err(|error| upload_failure(&name, error))?;
        lines.push(attachment_line(&uploaded, size));
    }
    Ok(lines)
}

fn upload_failure(name: &str, error: ServiceError) -> CliError {
    let refused = match &error {
        ServiceError::Status {
            message: Some(message),
            ..
        } => Some(sanitize_display(message)),
        _ => None,
    };
    let failure = CliError::from_domain(service_failure(error), FailureContext::WorkspaceRead);
    if failure.code == ErrorCode::SignInRequired {
        return failure;
    }
    let why = refused.unwrap_or_else(|| "The Service could not be reached.".to_owned());
    CliError {
        message: format!(
            "Could not attach {}, so the comment was not posted. {why}",
            sanitize_display(name)
        ),
        next: "Try again, or post the comment without the file.".to_owned(),
        ..failure
    }
}

/// The types that Sigo shows as pictures or plays. The Service itself shows pictures only and offers
/// everything else as a download.
pub(crate) fn content_type(name: &str) -> &'static str {
    let extension = Path::new(name)
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase);
    match extension.as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        _ => "application/octet-stream",
    }
}

fn attachment_line(file: &WorkspaceAttachment, size: u64) -> String {
    let words = file.filename.split_whitespace().collect::<Vec<_>>();
    let mut label = String::new();
    for character in words.join(" ").chars() {
        if r"\[]*_`<>~&!".contains(character) {
            label.push('\\');
        }
        label.push(character);
    }
    if file.content_type.starts_with("image/") {
        format!("![{label}]({})", file.url)
    } else {
        format!("[{label}]({} \"{}\")", file.url, format_file_size(size))
    }
}

fn format_file_size(bytes: u64) -> String {
    const KB: u64 = 1024;
    if bytes < KB {
        return format!("{bytes} B");
    }
    let kilobytes = (bytes + KB / 2) / KB;
    if kilobytes < KB {
        return format!("{kilobytes} KB");
    }
    let tenths = (bytes * 10 + KB * KB / 2) / (KB * KB);
    if tenths.is_multiple_of(10) {
        format!("{} MB", tenths / 10)
    } else {
        format!("{}.{} MB", tenths / 10, tenths % 10)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(filename: &str, content_type: &str) -> WorkspaceAttachment {
        WorkspaceAttachment {
            url: "/v1/workspaces/ws/attachments/a1b2c3d4".to_owned(),
            content_type: content_type.to_owned(),
            filename: filename.to_owned(),
        }
    }

    #[test]
    fn a_line_is_what_the_apps_read_as_a_file() {
        assert_eq!(
            attachment_line(&file("Safari [17].png", "image/png"), 9),
            r"![Safari \[17\].png](/v1/workspaces/ws/attachments/a1b2c3d4)"
        );
        assert_eq!(
            attachment_line(
                &file("web_kit  trace.log", "application/octet-stream"),
                2_516_582
            ),
            r#"[web\_kit trace.log](/v1/workspaces/ws/attachments/a1b2c3d4 "2.4 MB")"#
        );
    }

    #[test]
    fn sizes_are_counted_like_the_limit() {
        for (bytes, text) in [
            (1023, "1023 B"),
            (1024, "1 KB"),
            (1_048_575, "1 MB"),
            (WORKSPACE_ATTACHMENT_MAX_BYTES, "25 MB"),
        ] {
            assert_eq!(format_file_size(bytes), text);
        }
    }

    #[test]
    fn only_the_shown_image_types_are_images() {
        assert_eq!(content_type("Shot.PNG"), "image/png");
        assert_eq!(content_type("drawing.svg"), "application/octet-stream");
        assert_eq!(content_type("Makefile"), "application/octet-stream");
    }

    #[test]
    fn a_path_that_is_no_file_is_refused_before_anything_is_sent() {
        let folder = std::env::temp_dir();
        let error =
            read_attached_files(&[folder], "sigo task comment --help").expect_err("a folder");
        assert_eq!(error.code, ErrorCode::Usage);
        assert!(error.message.contains("is not a file"), "{}", error.message);
    }
}
