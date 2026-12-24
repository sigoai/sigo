//! OSC 8 hyperlinks, plain `http`/`https`/`mailto` URL detection, and output file-path hit-testing with
//! OSC 7 cell CWD resolution (SIGO-1068, NT-05, DP-083, DP-084).

use std::path::{Component, Path, PathBuf};

use sigo_vt::{DecodedCell, RenderState, RowSpan};

/// Classification of an interactive terminal link.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkTarget {
    /// External `http`, `https`, or `mailto` URL (opened via `ExternalUrlPort` only).
    ExternalUrl(String),
    /// Resolved local or remote file path (opened via File Peek, with optional line/col).
    FilePath {
        /// Original raw token displayed in the terminal.
        raw: String,
        /// Resolved path (joined against cell OSC 7 CWD or fallback CWD when relative).
        resolved_path: String,
        /// Optional 1-based line number (e.g. `src/lib.rs:42`).
        line: Option<u32>,
        /// Optional 1-based column number (e.g. `src/lib.rs:42:7`).
        column: Option<u32>,
    },
}

/// Hit-tested link span on one viewport row (inclusive columns).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetectedLink {
    pub row: u16,
    pub start_col: u16,
    pub end_col: u16,
    pub target: LinkTarget,
}

const LINK_SCHEMES: [&str; 3] = ["https://", "http://", "mailto:"];

/// Whether a link the user clicked may leave the app: `http`, `https`, or `mailto` (ADR-0087
/// section 5). Everything else, such as `javascript:` or `file:`, is refused.
#[must_use]
pub fn is_allowed_link_url(url: &str) -> bool {
    let trimmed = url.trim();
    LINK_SCHEMES.iter().any(|scheme| {
        trimmed
            .split_at_checked(scheme.len())
            .is_some_and(|(prefix, rest)| {
                prefix.eq_ignore_ascii_case(scheme)
                    && !rest.is_empty()
                    && !rest.chars().any(|c| c.is_whitespace() || c.is_control())
            })
    })
}

/// Converts a `file://host/path` URI (as emitted by OSC 7 or OSC 8) into a filesystem path.
#[must_use]
pub fn file_uri_to_path(uri: &str) -> Option<String> {
    let rest = uri.strip_prefix("file://")?;
    let path_part = if let Some(after_slash) = rest.strip_prefix('/') {
        format!("/{after_slash}")
    } else {
        // Strip authority/hostname before first `/`.
        let slash_idx = rest.find('/')?;
        rest[slash_idx..].to_owned()
    };
    Some(percent_decode(&path_part))
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut idx = 0usize;
    while let Some(&byte) = bytes.get(idx) {
        if byte == b'%'
            && let (Some(hi), Some(lo)) = (
                bytes.get(idx + 1).copied().and_then(hex_val),
                bytes.get(idx + 2).copied().and_then(hex_val),
            )
        {
            out.push((hi << 4) | lo);
            idx += 3;
            continue;
        }
        out.push(byte);
        idx += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

const fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Hit-tests `(col, row)` in a captured `RenderState` for OSC 8 hyperlinks, plain URLs, or file paths.
#[must_use]
pub fn detect_link_at(
    state: &RenderState<'_>,
    col: u16,
    row: u16,
    fallback_cwd: Option<&str>,
) -> Option<DetectedLink> {
    if row >= state.rows || col >= state.cols {
        return None;
    }
    let osc8 = state.row_hyperlinks(row);
    let cell_cwd = state
        .output_cwd_at(col, row)
        .and_then(|uri| file_uri_to_path(&uri).or(Some(uri)))
        .or_else(|| fallback_cwd.map(str::to_owned));
    let cells = state.row_cells_decoded(row);
    detect_link_in_row(row, col, &cells, &osc8, cell_cwd.as_deref())
}

/// Pure row-level hit-test reusable across live viewport rows and scrollback history chunks.
#[must_use]
pub fn detect_link_in_row(
    row: u16,
    col: u16,
    cells: &[DecodedCell],
    osc8_spans: &[RowSpan],
    cell_cwd: Option<&str>,
) -> Option<DetectedLink> {
    // 1. Explicit OSC 8 hyperlink takes precedence.
    if let Some(span) = osc8_spans
        .iter()
        .find(|s| col >= s.start_col && col <= s.end_col)
    {
        if is_allowed_link_url(&span.value) {
            return Some(DetectedLink {
                row,
                start_col: span.start_col,
                end_col: span.end_col,
                target: LinkTarget::ExternalUrl(span.value.trim().to_owned()),
            });
        }
        // Reject disallowed schemes such as `javascript:` or `file:` for external open (NT-05).
        return None;
    }

    // Build column-mapped row text so byte offsets map accurately back to terminal columns.
    let (line_text, char_cols) = row_text_with_cols(cells);
    let target_char_idx = char_cols
        .iter()
        .position(|&(c0, c1)| col >= c0 && col <= c1)?;

    // 2. Plain `http`, `https`, or `mailto` URLs.
    if let Some(link) = detect_plain_url(row, &line_text, &char_cols, target_char_idx) {
        return Some(link);
    }

    // 3. File paths (absolute, `~/...`, relative with `/` or extension), resolved via cell CWD.
    detect_file_path(row, &line_text, &char_cols, target_char_idx, cell_cwd)
}

fn row_text_with_cols(cells: &[DecodedCell]) -> (String, Vec<(u16, u16)>) {
    let mut text = String::new();
    let mut cols = Vec::new();
    for cell in cells {
        if cell.width == 0 {
            continue;
        }
        let end_col = if cell.width == 2 {
            cell.col.saturating_add(1)
        } else {
            cell.col
        };
        if cell.text.is_empty() {
            text.push(' ');
            cols.push((cell.col, end_col));
        } else {
            for ch in cell.text.chars() {
                text.push(ch);
                cols.push((cell.col, end_col));
            }
        }
    }
    (text, cols)
}

fn detect_plain_url(
    row: u16,
    line: &str,
    char_cols: &[(u16, u16)],
    target_char_idx: usize,
) -> Option<DetectedLink> {
    let chars: Vec<char> = line.chars().collect();
    // Scan whitespace-delimited tokens containing target_char_idx.
    let (tok_start, tok_end) = token_bounds(&chars, target_char_idx)?;
    let raw_token: String = chars.get(tok_start..=tok_end)?.iter().collect();

    // Find the first link scheme inside the token (handles wrappers like `(https://...)`).
    let scheme_byte = first_link_scheme(&raw_token)?;
    let scheme_char_offset = raw_token[..scheme_byte].chars().count();
    let url_start = tok_start + scheme_char_offset;
    let mut url_end = tok_end;
    if target_char_idx < url_start {
        return None;
    }

    // Trim unbalanced trailing punctuation (`,`, `.`, `;`, `:`, `)`, `]`, `>`, `'`, `"`).
    while url_end > url_start {
        let last = *chars.get(url_end)?;
        let should_trim = match last {
            ',' | '.' | ';' | ':' | '!' | '?' | '\'' | '"' | '>' => true,
            ')' => {
                let slice = chars.get(url_start..=url_end)?;
                count_char(slice, ')') > count_char(slice, '(')
            }
            ']' => {
                let slice = chars.get(url_start..=url_end)?;
                count_char(slice, ']') > count_char(slice, '[')
            }
            _ => false,
        };
        if should_trim {
            url_end -= 1;
        } else {
            break;
        }
    }

    if target_char_idx > url_end {
        return None;
    }
    let candidate: String = chars.get(url_start..=url_end)?.iter().collect();
    if !is_allowed_link_url(&candidate) {
        return None;
    }
    let start_col = char_cols.get(url_start)?.0;
    let end_col = char_cols.get(url_end)?.1;
    Some(DetectedLink {
        row,
        start_col,
        end_col,
        target: LinkTarget::ExternalUrl(candidate),
    })
}

/// Byte offset of the first link scheme in `token`. `mailto:` must not continue a longer word.
fn first_link_scheme(token: &str) -> Option<usize> {
    let mail = token
        .match_indices("mailto:")
        .map(|(at, _)| at)
        .find(|&at| !token[..at].ends_with(char::is_alphanumeric));
    ["https://", "http://"]
        .into_iter()
        .filter_map(|scheme| token.find(scheme))
        .chain(mail)
        .min()
}

fn detect_file_path(
    row: u16,
    line: &str,
    char_cols: &[(u16, u16)],
    target_char_idx: usize,
    cell_cwd: Option<&str>,
) -> Option<DetectedLink> {
    let chars: Vec<char> = line.chars().collect();
    let (mut tok_start, mut tok_end) = token_bounds(&chars, target_char_idx)?;

    // Strip surrounding quotes/brackets.
    while tok_start < tok_end && matches!(chars.get(tok_start), Some('\'' | '"' | '(' | '[' | '<'))
    {
        tok_start += 1;
    }
    while tok_end > tok_start
        && matches!(
            chars.get(tok_end),
            Some('\'' | '"' | ')' | ']' | '>' | ',' | ';' | '.')
        )
    {
        // Keep trailing dot only if token is `.` or `..` (never file).
        tok_end -= 1;
    }
    if target_char_idx < tok_start || target_char_idx > tok_end {
        return None;
    }
    let raw: String = chars.get(tok_start..=tok_end)?.iter().collect();
    if raw.is_empty() || raw.contains("://") {
        return None;
    }

    let (path_part, line_num, col_num) = split_path_line_col(&raw);
    if !looks_like_file_path(path_part) {
        return None;
    }
    let resolved_path = resolve_file_path(path_part, cell_cwd);
    let start_col = char_cols.get(tok_start)?.0;
    let end_col = char_cols.get(tok_end)?.1;
    Some(DetectedLink {
        row,
        start_col,
        end_col,
        target: LinkTarget::FilePath {
            raw,
            resolved_path,
            line: line_num,
            column: col_num,
        },
    })
}

fn split_path_line_col(token: &str) -> (&str, Option<u32>, Option<u32>) {
    let parts: Vec<&str> = token.rsplitn(3, ':').collect();
    if let &[col, line, path] = parts.as_slice()
        && let (Ok(col), Ok(line)) = (col.parse::<u32>(), line.parse::<u32>())
    {
        return (path, Some(line), Some(col));
    }
    if let &[last, _, ..] = parts.as_slice()
        && let Ok(line) = last.parse::<u32>()
    {
        let prefix_len = token.len() - last.len() - 1;
        return (&token[..prefix_len], Some(line), None);
    }
    (token, None, None)
}

fn looks_like_file_path(candidate: &str) -> bool {
    if candidate.is_empty() || candidate == "/" || candidate == "." || candidate == ".." {
        return false;
    }
    if candidate.starts_with('/')
        || candidate.starts_with("~/")
        || candidate.starts_with("./")
        || candidate.starts_with("../")
    {
        return true;
    }
    // Relative path with directory separator (e.g. `src/lib.rs`, `docs/adr/0087.md`).
    if candidate.contains('/') {
        let first = candidate.split('/').next().unwrap_or("");
        return !first.is_empty()
            && first
                .chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.' | '@'));
    }
    // Single filename with plausible extension (e.g. `artifact.txt`, `Cargo.toml`).
    if let Some((stem, ext)) = candidate.rsplit_once('.') {
        return !stem.is_empty()
            && !ext.is_empty()
            && ext.len() <= 10
            && ext.chars().all(|c| c.is_ascii_alphanumeric());
    }
    false
}

/// Resolves a relative path against `cell_cwd` and normalizes `.` / `..` components lexically.
#[must_use]
pub fn resolve_file_path(path: &str, cell_cwd: Option<&str>) -> String {
    if path.starts_with('/') || path.starts_with("~/") {
        return normalize_lexical(Path::new(path));
    }
    if let Some(cwd) = cell_cwd.filter(|c| !c.trim().is_empty()) {
        let joined = Path::new(cwd).join(path);
        normalize_lexical(&joined)
    } else {
        path.to_owned()
    }
}

fn normalize_lexical(path: &Path) -> String {
    let mut stack: Vec<Component<'_>> = Vec::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if matches!(stack.last(), Some(Component::Normal(_))) {
                    stack.pop();
                } else if !matches!(stack.last(), Some(Component::RootDir)) {
                    stack.push(comp);
                }
            }
            other => stack.push(other),
        }
    }
    let out: PathBuf = stack.into_iter().collect();
    out.to_string_lossy().into_owned()
}

fn token_bounds(chars: &[char], idx: usize) -> Option<(usize, usize)> {
    if chars.get(idx).is_none_or(|ch| ch.is_whitespace()) {
        return None;
    }
    let mut start = idx;
    while start
        .checked_sub(1)
        .and_then(|prev| chars.get(prev))
        .is_some_and(|ch| !ch.is_whitespace())
    {
        start -= 1;
    }
    let mut end = idx;
    while chars.get(end + 1).is_some_and(|ch| !ch.is_whitespace()) {
        end += 1;
    }
    Some((start, end))
}

fn count_char(chars: &[char], needle: char) -> usize {
    chars.iter().filter(|&&c| c == needle).count()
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
    fn link_urls_allow_web_and_mail_only() {
        for url in ["https://sigo.sh", "http://sigo.sh", "mailto:a@b.c"] {
            assert!(is_allowed_link_url(url), "{url}");
        }
        for url in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,hi",
            "tel:123",
            "mailto:",
            "mailto:a@b.c\nx",
            "mailto:a\u{0}@b.c",
            "",
        ] {
            assert!(!is_allowed_link_url(url), "{url:?}");
        }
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
