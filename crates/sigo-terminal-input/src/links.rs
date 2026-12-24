//! OSC 8 hyperlinks, plain `http`/`https`/`mailto` URL detection, and output file-path hit-testing with
//! OSC 7 cell CWD resolution (SIGO-1068, NT-05, DP-083, DP-084).

use alloc::borrow::ToOwned;
use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::cells::{DecodedCell, PackedRow, RowSpan};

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

/// Hit-tests column `col` of packed row `row`.
#[must_use]
pub fn detect_link(
    packed: &PackedRow<'_>,
    row: u16,
    col: u16,
    fallback_cwd: Option<&str>,
) -> Option<DetectedLink> {
    let cwd = packed
        .output_cwd_at(col)
        .and_then(|uri| file_uri_to_path(&uri).or(Some(uri)))
        .or_else(|| fallback_cwd.map(str::to_owned));
    detect_link_in_row(
        row,
        col,
        &packed.decoded(),
        &packed.hyperlinks(),
        cwd.as_deref(),
    )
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

/// Splits `path:line` and `path:line:column` into the path and its numbers.
#[must_use]
pub fn split_path_line_col(token: &str) -> (&str, Option<u32>, Option<u32>) {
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
        return normalize_lexical(path);
    }
    match cell_cwd.filter(|cwd| !cwd.trim().is_empty()) {
        Some(cwd) => normalize_lexical(&[cwd, path].join("/")),
        None => path.to_owned(),
    }
}

/// Computers that run terminals use POSIX paths, also when the browser runs on Windows.
fn normalize_lexical(path: &str) -> String {
    let absolute = path.starts_with('/');
    let mut stack: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." if stack.last().is_some_and(|last| *last != "..") => {
                stack.pop();
            }
            ".." if absolute && stack.is_empty() => {}
            other => stack.push(other),
        }
    }
    let joined = stack.join("/");
    if absolute {
        ["/", &joined].concat()
    } else {
        joined
    }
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
    use super::*;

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
    fn file_paths_resolve_lexically() {
        for (path, cwd, resolved) in [
            ("../b/./c.rs", "/work/a", "/work/b/c.rs"),
            ("../../../etc", "/a", "/etc"),
            ("/a//b/", "/ignored", "/a/b"),
            ("~/x/../y", "/ignored", "~/y"),
            ("src/lib.rs", "", "src/lib.rs"),
        ] {
            assert_eq!(resolve_file_path(path, Some(cwd)), resolved, "{path}");
        }
    }
}
