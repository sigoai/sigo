//! Links on the screen of a Desktop pane: the shared rules of `sigo-terminal-input` over a capture.

use sigo_terminal_input::links::detect_link;
pub use sigo_terminal_input::links::{DetectedLink, LinkTarget, is_allowed_link_url};
use sigo_vt::RenderState;

/// Hit-tests `(col, row)` in a captured `RenderState` for OSC 8 hyperlinks, plain URLs, or file paths.
#[must_use]
pub(crate) fn detect_link_at(
    state: &RenderState<'_>,
    col: u16,
    row: u16,
    fallback_cwd: Option<&str>,
) -> Option<DetectedLink> {
    detect_link(&state.row(row)?, row, col, fallback_cwd)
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
}
