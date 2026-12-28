//! A terminal's screen as the core paints it for a new viewer: text in styles, and the cursor.
//!
//! What `terminal.attach` sends first is one whole paint, in as many pieces as it needs: from the top left, one row after the
//! other with `\r\n` between them, styled with SGR only, then the cursor's place. Anything else in
//! it is about modes and titles and is skipped.

/// Text in one style. Colors are `0xRRGGBB`; none means the terminal's own.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct Span {
    pub text: String,
    pub style: Style,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "a terminal switches each of these on its own"
)]
pub(crate) struct Style {
    pub color: Option<u32>,
    pub background: Option<u32>,
    pub bold: bool,
    pub dim: bool,
    pub underline: bool,
    pub inverse: bool,
}

impl Style {
    /// Drawn to stand back: dim, or in the middle gray that a light theme has in its place. What a person types has
    /// the terminal's own color or a bright one.
    pub(crate) fn is_quiet(self) -> bool {
        self.dim
            || self.color.is_some_and(|color| {
                let [_, red, green, blue] = color.to_be_bytes();
                red == green && green == blue && (0x40..=0xC0).contains(&red)
            })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct Screen {
    pub(crate) rows: Vec<Vec<Span>>,
    /// Row and column, from 0.
    pub(crate) cursor: Option<(usize, usize)>,
    /// The program does not show it.
    pub(crate) cursor_hidden: bool,
}

impl Screen {
    /// Reads one whole paint. Plain text, as in a test, is a paint without styles or a cursor.
    pub(crate) fn parse(paint: &str) -> Self {
        let mut rows: Vec<Vec<Span>> = vec![Vec::new()];
        let mut style = Style::default();
        let mut cursor = None;
        let mut rest = paint;
        while let Some(ch) = rest.chars().next() {
            match ch {
                '\x1b' => {
                    let (sequence, after) = escape(rest);
                    rest = after;
                    match sequence {
                        Escape::Style(params) => apply_style(&mut style, params),
                        Escape::Cursor(row, column) => cursor = Some((row, column)),
                        Escape::Other => {}
                    }
                    continue;
                }
                '\n' => rows.push(Vec::new()),
                ch if ch.is_control() => {}
                ch => {
                    if let Some(row) = rows.last_mut() {
                        match row.last_mut() {
                            Some(span) if span.style == style => span.text.push(ch),
                            _ => row.push(Span {
                                text: ch.to_string(),
                                style,
                            }),
                        }
                    }
                }
            }
            rest = rest.get(ch.len_utf8()..).unwrap_or_default();
        }
        for row in &mut rows {
            trim_end(row);
        }
        let used = rows
            .iter()
            .rposition(|row| !row.is_empty())
            .map_or(0, |last| last + 1);
        rows.truncate(used);
        // A paint starts by going home; that is not where the cursor stays.
        Self {
            rows,
            cursor: cursor.filter(|_| paint.contains('\x1b')),
            cursor_hidden: paint.rfind("\x1b[?25l") > paint.rfind("\x1b[?25h"),
        }
    }

    pub(crate) fn text(&self, row: usize) -> String {
        self.rows
            .get(row)
            .map(|spans| spans.iter().map(|span| span.text.as_str()).collect())
            .unwrap_or_default()
    }

    pub(crate) fn texts(&self) -> Vec<String> {
        (0..self.rows.len()).map(|row| self.text(row)).collect()
    }
}

/// Blank cells at the end say nothing unless they are colored.
fn trim_end(row: &mut Vec<Span>) {
    while let Some(last) = row.last_mut() {
        if last.style.background.is_none() && !last.style.inverse {
            last.text.truncate(last.text.trim_end_matches(' ').len());
        }
        if !last.text.is_empty() {
            break;
        }
        row.pop();
    }
}

enum Escape<'a> {
    Style(&'a str),
    Cursor(usize, usize),
    Other,
}

fn escape(text: &str) -> (Escape<'_>, &str) {
    let after = text.get(1..).unwrap_or_default();
    if let Some(body) = after.strip_prefix('[') {
        let Some(end) = body.find(|ch: char| ('@'..='~').contains(&ch)) else {
            return (Escape::Other, "");
        };
        let params = body.get(..end).unwrap_or_default();
        let rest = body.get(end + 1..).unwrap_or_default();
        let plain = params
            .bytes()
            .all(|b| b.is_ascii_digit() || b == b';' || b == b':');
        let sequence = match body.as_bytes().get(end) {
            Some(b'm') if plain => Escape::Style(params),
            Some(b'H') if plain => {
                let mut at = params
                    .split(';')
                    .map(|n| n.parse::<usize>().unwrap_or(1).saturating_sub(1));
                Escape::Cursor(at.next().unwrap_or(0), at.next().unwrap_or(0))
            }
            _ => Escape::Other,
        };
        return (sequence, rest);
    }
    if let Some(body) = after.strip_prefix([']', 'P', '_', '^']) {
        // Up to BEL or `ESC \`.
        let bell = body.find('\x07').map(|at| (at, 1));
        let string_end = body.find("\x1b\\").map(|at| (at, 2));
        let end = match (bell, string_end) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        let rest = end.map_or("", |(at, len)| body.get(at + len..).unwrap_or_default());
        return (Escape::Other, rest);
    }
    // `ESC ( B` and other short ones.
    let skip = usize::from(after.starts_with(['(', ')', '#', '%', ' ']));
    let rest = after
        .char_indices()
        .nth(skip + 1)
        .and_then(|(at, _)| after.get(at..))
        .unwrap_or_default();
    (Escape::Other, rest)
}

fn apply_style(style: &mut Style, params: &str) {
    let mut codes = params
        .split([';', ':'])
        .map(|code| code.parse::<u32>().unwrap_or(0));
    while let Some(code) = codes.next() {
        match code {
            0 => *style = Style::default(),
            1 => style.bold = true,
            2 => style.dim = true,
            4 => style.underline = true,
            7 => style.inverse = true,
            22 => {
                style.bold = false;
                style.dim = false;
            }
            24 => style.underline = false,
            27 => style.inverse = false,
            30..=37 => set_indexed(style, code - 30),
            38 => match codes.next() {
                Some(5) => set_indexed(style, codes.next().unwrap_or(0)),
                Some(2) => style.color = Some(rgb(&mut codes)),
                _ => {}
            },
            39 => style.color = None,
            40..=47 => style.background = indexed(code - 40),
            48 => match codes.next() {
                Some(5) => style.background = indexed(codes.next().unwrap_or(0)),
                Some(2) => style.background = Some(rgb(&mut codes)),
                _ => {}
            },
            49 => style.background = None,
            90..=97 => set_indexed(style, code - 90 + 8),
            100..=107 => style.background = indexed(code - 100 + 8),
            _ => {}
        }
    }
}

fn rgb(codes: &mut impl Iterator<Item = u32>) -> u32 {
    let mut channel = || codes.next().unwrap_or(0).min(255);
    (channel() << 16) | (channel() << 8) | channel()
}

fn set_indexed(style: &mut Style, index: u32) {
    // Bright black is how programs write quiet text.
    if index == 8 {
        style.dim = true;
        style.color = None;
    } else {
        style.color = indexed(index);
    }
}

/// shortcut: the 16 named colors are one set that reads on light and on dark; a client that knows
/// its terminal theme needs the index instead once these look wrong in one.
fn indexed(index: u32) -> Option<u32> {
    match index {
        1 | 9 => Some(0x00D7_4E4E),
        2 | 10 => Some(0x003F_A266),
        3 | 11 => Some(0x00B8_8A2A),
        4 | 12 => Some(0x004A_86D8),
        5 | 13 => Some(0x00A8_6AC9),
        6 | 14 => Some(0x002F_9DA8),
        16..=231 => {
            let level = |n: u32| if n == 0 { 0 } else { 55 + n * 40 };
            let n = index - 16;
            Some((level(n / 36) << 16) | (level(n / 6 % 6) << 8) | level(n % 6))
        }
        232..=255 => {
            let gray = 8 + (index - 232) * 10;
            Some((gray << 16) | (gray << 8) | gray)
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_text_styles_and_the_cursor_of_one_paint() {
        let screen = Screen::parse(
            "\x1b[!p\x1b[?25h\x1b[H\x1b[2J \x1b[0m\x1b[38;2;177;185;249m\u{276f} No\x1b[0m\r\n\
             \x1b[2mquiet\x1b[0m \x1b[38;5;8malso\x1b[0m   \r\n   \r\n\
             \x1b[>4;2m\x1b[1;2H\x1b[0m\x1b(B\x1b]2;a title\x1b\\\x1b]7501;state=idle\x07",
        );
        assert_eq!(screen.texts(), [" \u{276f} No", "quiet also"]);
        assert_eq!(screen.cursor, Some((0, 1)));
        assert_eq!(screen.rows[0][1].style.color, Some(0x00B1_B9F9));
        assert!(screen.rows[1][0].style.dim);
        assert!(!screen.rows[1][1].style.dim);
        assert!(screen.rows[1][2].style.dim);
    }

    #[test]
    fn keeps_colored_blank_cells() {
        let screen = Screen::parse("\x1b[48;2;1;2;3mfile   \x1b[0m   ");
        assert_eq!(screen.text(0), "file   ");
        assert_eq!(screen.rows[0][0].style.background, Some(0x0001_0203));
    }
}
