//! Links inside a file that `FilePeek` or a file pane shows.

use url::Url;

/// Where a link in a file goes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileLink {
    /// A web page or an email address.
    External(String),
    /// The absolute path of another file on the computer that holds this one.
    File(String),
}

/// Resolves `href` as written in the file at the absolute path `from`. `None` for a place in the
/// same file and for every other scheme: file content is not trusted.
#[must_use]
pub fn parse_file_link(from: &str, href: &str) -> Option<FileLink> {
    let base = Url::from_file_path(from).ok();
    let url = Url::options().base_url(base.as_ref()).parse(href).ok()?;
    match url.scheme() {
        "http" | "https" | "mailto" => Some(FileLink::External(url.into())),
        "file" => {
            let path = url
                .to_file_path()
                .ok()?
                .into_os_string()
                .into_string()
                .ok()?;
            (path != from).then_some(FileLink::File(path))
        }
        _ => None,
    }
}
