use unicode_width::UnicodeWidthStr;

/// Compute terminal display width of a string, excluding ANSI CSI escape sequences.
pub fn display_width(text: &str) -> usize {
    let stripped = strip_ansi_csi(text);
    UnicodeWidthStr::width(stripped.as_str())
}

fn strip_ansi_csi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' && chars.peek() == Some(&'[') {
            chars.next();
            for next in chars.by_ref() {
                if ('@'..='~').contains(&next) {
                    break;
                }
            }
            continue;
        }
        out.push(ch);
    }
    out
}

/// Format rows into aligned lines matching the CLI table convention:
/// 2-space left indent, 2-space column gap, right-padded using Unicode display width,
/// with trailing whitespace trimmed per line.
pub fn format_table<R, S>(rows: &[R]) -> Vec<String>
where
    R: AsRef<[S]>,
    S: AsRef<str>,
{
    let mut widths: Vec<usize> = Vec::new();
    for row in rows {
        for (index, cell) in row.as_ref().iter().enumerate() {
            let width = display_width(cell.as_ref());
            if let Some(column_width) = widths.get_mut(index) {
                *column_width = (*column_width).max(width);
            } else {
                widths.push(width);
            }
        }
    }

    rows.iter()
        .map(|row| {
            let mut line = String::from("  ");
            for (index, cell) in row.as_ref().iter().enumerate() {
                if index > 0 {
                    line.push_str("  ");
                }
                let text = cell.as_ref();
                line.push_str(text);
                let pad = widths
                    .get(index)
                    .copied()
                    .unwrap_or_default()
                    .saturating_sub(display_width(text));
                for _ in 0..pad {
                    line.push(' ');
                }
            }
            let trimmed_len = line.trim_end().len();
            line.truncate(trimmed_len);
            line
        })
        .collect()
}
