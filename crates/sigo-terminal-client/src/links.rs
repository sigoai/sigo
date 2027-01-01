//! Links on the screen of a Desktop pane: the shared rules of `sigo-terminal-input` over a capture.

use sigo_terminal_input::links::detect_link_in_line;
pub use sigo_terminal_input::links::{
    DetectedLink, LinkTarget, file_uri_to_path, is_allowed_link_url,
};
use sigo_vt::RenderState;

/// Hit-tests `(col, row)` in a captured `RenderState` for OSC 8 hyperlinks, plain URLs, or file
/// paths, also across the soft-wrapped rows on screen.
#[must_use]
pub(crate) fn detect_link_at(
    state: &RenderState<'_>,
    col: u16,
    row: u16,
    fallback_cwd: Option<&str>,
) -> Option<DetectedLink> {
    let wrapped = |row: u16| state.row(row).is_some_and(|row| row.wrapped());
    let mut first = row;
    while first > 0 && wrapped(first - 1) {
        first -= 1;
    }
    let mut last = row;
    while wrapped(last) && last + 1 < state.rows {
        last += 1;
    }
    let line: Vec<_> = (first..=last).filter_map(|row| state.row(row)).collect();
    detect_link_in_line(&line, usize::from(row - first), row, col, fallback_cwd)
}

#[cfg(test)]
mod tests {
    use sigo_vt::{ScrollbackConfig, Terminal};

    use super::*;

    #[test]
    fn detects_plain_urls_trims_punctuation_and_rejects_unsafe_osc8_schemes() {
        let mut vt = Terminal::new(80, 4, ScrollbackConfig::default()).expect("terminal init");
        vt.feed(b"go https://example.com/a, ok\r\n");
        vt.feed(b"\x1b]8;;https://example.com/docs\x07the docs\x1b]8;;\x07 ");
        vt.feed(b"\x1b]8;;javascript:alert(1)\x07evil\x1b]8;;\x07\r\n");

        let state = vt.capture(true).expect("capture");
        let plain = detect_link_at(&state, 10, 0, None).expect("plain url");
        assert_eq!(plain.start_col, 3);
        assert_eq!(plain.end_col, 23);
        assert_eq!(
            plain.target,
            LinkTarget::ExternalUrl(String::from("https://example.com/a"))
        );
        // Trailing comma is outside link span.
        assert!(detect_link_at(&state, 24, 0, None).is_none());

        // OSC 8 https link opens target URI.
        let osc8 = detect_link_at(&state, 2, 1, None).expect("osc8 https");
        assert_eq!(osc8.start_col, 0);
        assert_eq!(osc8.end_col, 7);
        assert_eq!(
            osc8.target,
            LinkTarget::ExternalUrl(String::from("https://example.com/docs"))
        );

        // OSC 8 javascript: link is rejected.
        assert!(detect_link_at(&state, 10, 1, None).is_none());
    }

    #[test]
    fn detects_mailto_links_in_osc8_and_plain_text() {
        let mut vt = Terminal::new(80, 4, ScrollbackConfig::default()).expect("terminal init");
        vt.feed(b"write <mailto:a@b.c>, or xmailto:a@b.c\r\n");
        vt.feed(b"\x1b]8;;MAILTO:a@b.c?subject=Hi\x07mail us\x1b]8;;\x07\r\n");
        vt.feed(b"mailto:a@b.c?body=https://example.com\r\n");

        let state = vt.capture(true).expect("capture");
        let plain = detect_link_at(&state, 10, 0, None).expect("plain mailto");
        assert_eq!((plain.start_col, plain.end_col), (7, 18));
        assert_eq!(
            plain.target,
            LinkTarget::ExternalUrl(String::from("mailto:a@b.c"))
        );
        // `mailto:` inside a longer word is not a scheme.
        assert!(!matches!(
            detect_link_at(&state, 30, 0, None).map(|link| link.target),
            Some(LinkTarget::ExternalUrl(_))
        ));

        let osc8 = detect_link_at(&state, 2, 1, None).expect("osc8 mailto");
        assert_eq!(
            osc8.target,
            LinkTarget::ExternalUrl(String::from("MAILTO:a@b.c?subject=Hi"))
        );

        let with_url = detect_link_at(&state, 3, 2, None).expect("mailto with a URL in its body");
        assert_eq!(
            with_url.target,
            LinkTarget::ExternalUrl(String::from("mailto:a@b.c?body=https://example.com"))
        );
    }

    #[test]
    fn resolves_relative_output_file_paths_against_cell_osc7_cwd() {
        let mut vt = Terminal::new(80, 4, ScrollbackConfig::default()).expect("terminal init");
        vt.feed(b"\x1b]7;file://mac/Users/dev/repo\x07src/lib.rs:42:7\r\n");
        vt.feed(b"~/remote-artifact.txt\r\n");

        let state = vt.capture(true).expect("capture");
        let rel = detect_link_at(&state, 4, 0, Some("/fallback")).expect("relative path");
        assert_eq!(
            rel.target,
            LinkTarget::FilePath {
                raw: String::from("src/lib.rs:42:7"),
                resolved_path: String::from("/Users/dev/repo/src/lib.rs"),
                line: Some(42),
                column: Some(7),
            }
        );

        let tilde = detect_link_at(&state, 3, 1, None).expect("tilde path");
        assert_eq!(
            tilde.target,
            LinkTarget::FilePath {
                raw: String::from("~/remote-artifact.txt"),
                resolved_path: String::from("~/remote-artifact.txt"),
                line: None,
                column: None,
            }
        );
    }

    #[test]
    fn opens_osc8_file_uris_as_files() {
        let mut vt = Terminal::new(80, 4, ScrollbackConfig::default()).expect("terminal init");
        vt.feed(b"\x1b]8;;file:///tmp/a%20b.png\x07shot\x1b]8;;\x07\r\n");

        let state = vt.capture(true).expect("capture");
        let link = detect_link_at(&state, 1, 0, None).expect("file link");
        assert_eq!((link.start_col, link.end_col), (0, 3));
        assert_eq!(
            link.target,
            LinkTarget::FilePath {
                raw: String::from("file:///tmp/a%20b.png"),
                resolved_path: String::from("/tmp/a b.png"),
                line: None,
                column: None,
            }
        );
    }

    #[test]
    fn cjk_punctuation_ends_a_path_and_a_url() {
        let mut vt = Terminal::new(80, 4, ScrollbackConfig::default()).expect("terminal init");
        vt.feed("图：/tmp/shot.png。这是真\r\n".as_bytes());
        vt.feed("见（https://sigo.ai/docs），好\r\n".as_bytes());

        let state = vt.capture(true).expect("capture");
        let path = detect_link_at(&state, 8, 0, None).expect("path");
        assert_eq!((path.start_col, path.end_col), (4, 16));
        assert!(
            matches!(path.target, LinkTarget::FilePath { resolved_path, .. } if resolved_path == "/tmp/shot.png")
        );
        let url = detect_link_at(&state, 8, 1, None).expect("url");
        assert_eq!(
            url.target,
            LinkTarget::ExternalUrl(String::from("https://sigo.ai/docs"))
        );
    }

    #[test]
    fn joins_a_path_across_soft_wrapped_rows() {
        let mut vt = Terminal::new(10, 4, ScrollbackConfig::default()).expect("terminal init");
        vt.feed(b"at /tmp/project/src/main.rs:7 ok");

        let state = vt.capture(true).expect("capture");
        for (col, row, columns) in [(4, 0, (3, 9)), (0, 1, (0, 9)), (3, 2, (0, 8))] {
            let link = detect_link_at(&state, col, row, None).expect("wrapped path");
            assert_eq!((link.start_col, link.end_col), columns, "row {row}");
            assert!(matches!(
                link.target,
                LinkTarget::FilePath { resolved_path, line: Some(7), .. }
                    if resolved_path == "/tmp/project/src/main.rs"
            ));
        }
    }
}
