//! Interactive overlay layer (SIGO-185): selection highlight, hovered link underline, scrollbar,
//! cursor blink, IME preedit, and scrollback history.
//!
//! This state belongs to the main-thread terminal view (pointer layer, input layer, scroll
//! position) and is pushed in full by the view on each change; the renderer only draws it.
//! Rendering matches the existing CanvasRenderer (ghostty-web 0.4.0) and terminal-view's preedit
//! overlay:
//!
//! - Selection: selected cells replace their background with the selection background and text
//!   with the selection foreground (ignoring the cell's own colors).
//! - Link: draws a 1px line 2px below the baseline across hovered link columns, in #4A90E2.
//! - Scrollbar: erases a vertical strip using the pane background, then overlays semi-transparent
//!   gray track and thumb (thumb is brighter while scrolled back).
//! - Cursor: hidden while reading scrollback history and during the blink-off phase.
//! - Preedit: covers cells grapheme-by-grapheme starting from the cursor cell, with foreground text
//!   + 2px bottom underline; IME-selected clauses use inverted colors.
//! - Scrollback history: the top `history_rows` viewport rows come from the main-thread mirror's
//!   history rows (already resolved to RGB), shifting screen rows down.
//! - Predicted echo (SIGO-191): locally predicted characters not yet echoed by the program, drawn
//!   with foreground text + 1px bottom thin line (prediction style), moving the cursor after the
//!   last predicted character; hidden while reading history, and drawn below preedit.
//!
//! - Sub-row scrolling (SIGO-192): while reading history, the viewport can rest between two rows.
//!   `scroll` is the extra upward scroll in CSS pixels (less than one row), in which case history
//!   pushes one extra row above (the row above viewport row 0), shifting cells and glyphs down by
//!   `scroll` (translated in the shader; scrollbar stays put).
//! - Selection can be rectangular (SIGO-192, Ghostty Option-drag); search matches use Ghostty's
//!   default highlight colors, with a distinct color for the active match.
//!
//! Overlay instances are placed after cells and the cursor (later instances draw over earlier
//! ones); see [`crate::scene::Scene`].

use crate::color::{Paint, Rgb, Theme};
use crate::grid::{Cell, Color, Grid, TextKey};
use crate::numeric::saturating_u8;
use crate::scene::{Instance, Metrics, flags, pack};

/// Selection span (viewport coordinates, inclusive; start precedes end). For `rectangle`, endpoints are top-left and bottom-right corners (SIGO-192).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Span {
    pub start_row: u16,
    pub start_col: u16,
    pub end_row: u16,
    pub end_col: u16,
    pub rectangle: bool,
}

impl Span {
    /// Matches CanvasRenderer.isInSelection: first row from start_col to row end, last row from
    /// row start to end_col, full middle rows. Rectangular selection uses the same column range on
    /// every row.
    pub fn contains(&self, col: u16, row: u16) -> bool {
        if row < self.start_row || row > self.end_row {
            return false;
        }
        if self.rectangle {
            let (left, right) = if self.start_col <= self.end_col {
                (self.start_col, self.end_col)
            } else {
                (self.end_col, self.start_col)
            };
            return col >= left && col <= right;
        }
        if self.start_row == self.end_row {
            return col >= self.start_col && col <= self.end_col;
        }
        if row == self.start_row {
            return col >= self.start_col;
        }
        if row == self.end_row {
            return col <= self.end_col;
        }
        true
    }
}

/// Hovered link: a column range on one viewport row (inclusive).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LinkSpan {
    pub row: u16,
    pub start_col: u16,
    pub end_col: u16,
}

/// Scrollbar geometry (CSS pixels, matching terminal-view `scrollbarGeometry`) and opacity.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Scrollbar {
    pub left: f32,
    pub track_top: f32,
    pub track_height: f32,
    pub thumb_top: f32,
    pub thumb_height: f32,
    pub opacity: f32,
    /// Currently scrolled back (draws the thumb brighter).
    pub scrolled: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SelectionColors {
    pub background: Rgb,
    pub foreground: Rgb,
}

impl Default for SelectionColors {
    /// Default selection colors from ghostty-web CanvasRenderer.
    fn default() -> Self {
        Self {
            background: Rgb(0xd4, 0xd4, 0xd4),
            foreground: Rgb(0x1e, 0x1e, 0x1e),
        }
    }
}

/// One grapheme in the preedit string: viewport cell coordinates, column width, and whether it is an IME-selected clause.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PreeditCell {
    pub col: u16,
    pub row: u16,
    pub width: u8,
    pub selected: bool,
    pub text: TextKey,
}

/// One predicted-echo character: screen cell coordinates and column width.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PredictedCell {
    pub col: u16,
    pub row: u16,
    pub width: u8,
    pub text: TextKey,
}

/// Invalid overlay payload (from the main thread, validated as external input).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OverlayError(pub String);

impl std::fmt::Display for OverlayError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

fn error(message: impl Into<String>) -> OverlayError {
    OverlayError(message.into())
}

/// Link underline color (hardcoded #4A90E2 in CanvasRenderer).
const LINK_COLOR: Rgb = Rgb(0x4a, 0x90, 0xe2);
/// Scrollbar (shared with the Web `.thin-scroll` style): a 6px capsule thumb, no track, rgb(128,128,128) at the thumb
/// alpha over the pane background. The erase strip clears 2px either side of the bar so glyphs never touch it.
const BAR_WIDTH: f32 = 6.0;
const STRIP_LEFT: f32 = 2.0;
const STRIP_WIDTH: f32 = BAR_WIDTH + 4.0;
const BAR_GRAY: f32 = 128.0;
const THUMB_ALPHA: f32 = 0.3;
const THUMB_ALPHA_SCROLLED: f32 = 0.5;
/// Preedit underline: 2px at the bottom of the cell (matches the overlay's `inset 0 -2px 0`).
const PREEDIT_UNDERLINE: f32 = 2.0;
/// Predicted-echo thin line: 1px at the cell bottom (thinner than preedit's 2px to tell them apart).
const PREDICTION_UNDERLINE: f32 = 1.0;

/// Search match highlight (Ghostty defaults `search-background` / `search-foreground`) and active
/// match (`search-selected-background` / `search-selected-foreground`).
const MATCH_COLORS: SelectionColors = SelectionColors {
    background: Rgb(0xff, 0xe0, 0x82),
    foreground: Rgb(0, 0, 0),
};
const ACTIVE_MATCH_COLORS: SelectionColors = SelectionColors {
    background: Rgb(0xf2, 0xa5, 0x7e),
    foreground: Rgb(0, 0, 0),
};
/// Maximum search matches drawn at once (a search returns at most 1000 results; only those in the viewport are shown).
const MAX_MATCHES: usize = 4096;

/// Fixed overlay instances: 1 for link, 2 for scrollbar (erase strip, thumb). Predicted echo and preedit each take 2 more per cell (cell background, underline).
pub const FIXED_LAYER_INSTANCES: usize = 3;

/// Composites gray with `alpha` over `under`, rounded to 8-bit (layer-by-layer Canvas compositing).
fn over_gray(under: Rgb, alpha: f32) -> Rgb {
    let mix =
        |value: u8| saturating_u8((f32::from(value) * (1.0 - alpha) + BAR_GRAY * alpha).round());
    Rgb(mix(under.0), mix(under.1), mix(under.2))
}

fn solid(rect: [f32; 4], color: Rgb, dpr: f32) -> Instance {
    let color = pack(color, 255);
    Instance {
        rect: rect.map(|value| value * dpr),
        fg: color,
        bg: color,
        flags: flags::SOLID,
        pad: 0,
    }
}

/// Solid quad that does not shift with content translation (scrollbar).
fn pinned(rect: [f32; 4], color: Rgb, dpr: f32) -> Instance {
    Instance {
        flags: flags::SOLID | flags::PINNED,
        ..solid(rect, color, dpr)
    }
}

/// Pinned capsule (radius half the shorter side) in `color`, antialiased over `under` (scrollbar thumb).
fn pinned_capsule(rect: [f32; 4], color: Rgb, under: Rgb, dpr: f32) -> Instance {
    Instance {
        bg: pack(under, 255),
        flags: flags::PINNED | flags::CAPSULE,
        ..solid(rect, color, dpr)
    }
}

/// Reads fixed-length records (e.g., `[u32; 3]`) cell by cell and slices graphemes from text by each cell's declared char count.
struct Records<'a> {
    words: &'a [u32],
    chars: std::str::Chars<'a>,
}

impl<'a> Records<'a> {
    fn new(words: &'a [u32], text: &'a str, stride: usize) -> Result<Self, OverlayError> {
        if !words.len().is_multiple_of(stride) {
            return Err(error(format!(
                "记录长度 {} 不是 {stride} 的倍数",
                words.len()
            )));
        }
        Ok(Self {
            words,
            chars: text.chars(),
        })
    }

    fn take_text(&mut self, count: u32) -> Result<String, OverlayError> {
        let mut out = String::new();
        for _ in 0..count {
            out.push(
                self.chars
                    .next()
                    .ok_or_else(|| error("文字比声明的字数短"))?,
            );
        }
        Ok(out)
    }

    fn finish(mut self) -> Result<(), OverlayError> {
        if self.chars.next().is_some() {
            return Err(error("文字比声明的字数长"));
        }
        Ok(())
    }
}

fn width_of(value: u32) -> Result<u8, OverlayError> {
    match u8::try_from(value) {
        Ok(width @ 0..=2) => Ok(width),
        _ => Err(error(format!("未知格子宽度 {value}"))),
    }
}

#[derive(Clone, Debug)]
pub struct Overlay {
    pub selection: Option<Span>,
    pub link: Option<LinkSpan>,
    pub scrollbar: Option<Scrollbar>,
    pub selection_colors: SelectionColors,
    /// Cursor blink-on phase (always true when not blinking).
    pub cursor_on: bool,
    history_rows: u16,
    history_cols: u16,
    history: Vec<Cell>,
    preedit: Vec<PreeditCell>,
    preedit_caret: Option<(u16, u16)>,
    prediction: Vec<PredictedCell>,
    predicted_cursor: Option<(u16, u16)>,
    /// Sub-row scroll offset (CSS pixels, less than one row; SIGO-192).
    scroll: f32,
    /// Search matches (viewport coordinates) and active match index (SIGO-192).
    matches: Vec<Span>,
    active_match: Option<usize>,
}

impl Default for Overlay {
    fn default() -> Self {
        Self {
            selection: None,
            link: None,
            scrollbar: None,
            selection_colors: SelectionColors::default(),
            cursor_on: true,
            history_rows: 0,
            history_cols: 0,
            history: Vec::new(),
            preedit: Vec::new(),
            preedit_caret: None,
            prediction: Vec::new(),
            predicted_cursor: None,
            scroll: 0.0,
            matches: Vec::new(),
            active_match: None,
        }
    }
}

impl Overlay {
    /// Number of history rows drawn at the top of the viewport (0 = at bottom, not reading history).
    pub fn history_rows(&self) -> u16 {
        self.history_rows
    }

    pub fn preedit(&self) -> &[PreeditCell] {
        &self.preedit
    }

    /// Optional caret cell `(col, row)` inside active IME preedit when the IME selection is collapsed.
    pub fn preedit_caret(&self) -> Option<(u16, u16)> {
        self.preedit_caret
    }

    /// Replaces the laid-out IME preedit cells and optional collapsed caret cell directly.
    pub fn set_preedit_cells(&mut self, cells: Vec<PreeditCell>, caret: Option<(u16, u16)>) {
        self.preedit = cells;
        self.preedit_caret = caret;
    }

    /// Replaces scrollback history: `rows` rows of `cols` cells each, 3 words per cell
    /// `[fg 0xRRGGBB, bg 0xRRGGBB, style_bits | width << 8 | char_count << 16]`, with text
    /// concatenated per cell in `text`. `cols` is carried explicitly so transient dimension
    /// mismatches during resize races between the screen SAB and main-thread view are stored safely
    /// (rendered blank by [`Self::row`] / [`Self::above_row`] until dimensions converge) instead of
    /// failing the overlay. Colors are already theme-resolved by the main-thread mirror; bg 0 means
    /// default background like screen cells (showing the pane surface). Keeps existing state and
    /// returns an error on invalid input.
    pub fn set_history(
        &mut self,
        grid: &mut Grid,
        rows: u16,
        cols: u16,
        words: &[u32],
        text: &str,
    ) -> Result<(), OverlayError> {
        if rows > 0 && cols == 0 {
            return Err(error(format!("History {rows} rows requires non-zero cols")));
        }
        let expected = usize::from(rows) * usize::from(cols) * 3;
        if words.len() != expected {
            return Err(error(format!(
                "History {rows} rows x {cols} cols expected {expected} words, received {}",
                words.len()
            )));
        }
        let mut records = Records::new(words, text, 3)?;
        let mut cells = Vec::with_capacity(usize::from(rows) * usize::from(cols));
        for &[fg, bg, meta] in records.words.as_chunks::<3>().0 {
            let text = records.take_text(meta >> 16)?;
            cells.push(Cell {
                text: grid.intern_text(&text),
                width: width_of((meta >> 8) & 0xff)?,
                attrs: (meta & 0xff) as u8,
                fg: rgb(fg),
                bg: rgb(bg),
                ..Cell::BLANK
            });
        }
        records.finish()?;
        self.history = cells;
        // Retain the full packed row count instead of clamping to `grid.rows() + 1` so height-growth
        // races self-heal once the screen SAB catches up without requiring another overlay push.
        self.history_rows = rows;
        self.history_cols = if rows == 0 { 0 } else { cols };
        if self.history_rows == 0 {
            self.scroll = 0.0;
        }
        Ok(())
    }

    /// Sub-row scroll (SIGO-192): scrolls viewport up by `pixels` CSS pixels (clamped to [0, one row)).
    /// Does not scroll without history (the row above). Call [`Self::set_history`] first.
    pub fn set_scroll(&mut self, pixels: f32, cell_height: f32) {
        self.scroll = if self.history_rows == 0 || !pixels.is_finite() || pixels <= 0.0 {
            0.0
        } else {
            pixels.min(cell_height * 0.999)
        };
    }

    /// Current sub-row scroll (CSS pixels): cells and glyphs shift down by this amount.
    pub fn scroll(&self) -> f32 {
        self.scroll
    }

    /// Currently resting between two rows (sub-row scroll active; first history row is the row above the viewport).
    pub fn between_rows(&self) -> bool {
        self.above() == 1
    }

    /// First history row is the row above the viewport (sub-row scroll active).
    fn above(&self) -> u16 {
        u16::from(self.scroll > 0.0 && self.history_rows > 0)
    }

    /// Cells of the row above the viewport (only during sub-row scroll); `None` on column mismatch (draws blank row).
    pub fn above_row<'a>(&'a self, grid: &Grid) -> Option<&'a [Cell]> {
        if self.above() == 0 || self.history_cols != grid.cols() {
            return None;
        }
        self.history.get(..usize::from(grid.cols()))
    }

    /// Sets a single above-viewport row for native sub-row scrolling (`sigo-vt` already renders
    /// scrolled rows `0..rows` directly into `Grid`, so only the one row above viewport row 0 is
    /// needed during fractional-pixel scroll). Passing `None` or `pixels <= 0.0` clears it.
    pub fn set_native_above_row(
        &mut self,
        cols: u16,
        row: Option<Vec<Cell>>,
        pixels: f32,
        cell_height: f32,
    ) {
        if let Some(cells) = row
            && pixels.is_finite()
            && pixels > 0.0
            && cols > 0
            && cells.len() == usize::from(cols)
        {
            self.history = cells;
            self.history_rows = 1;
            self.history_cols = cols;
            self.scroll = pixels.min(cell_height * 0.999);
        } else {
            self.history.clear();
            self.history_rows = 0;
            self.history_cols = 0;
            self.scroll = 0.0;
        }
    }

    /// Replaces search matches directly from typed viewport [`Span`]s (native Rust caller).
    pub fn set_match_spans(&mut self, spans: Vec<Span>, active: Option<usize>) {
        let mut bounded = spans;
        bounded.truncate(MAX_MATCHES);
        self.active_match = active.filter(|index| *index < bounded.len());
        self.matches = bounded;
    }

    /// Replaces search matches (SIGO-192): 4 words per match `[start_row, start_col, end_row, end_col]`
    /// (viewport coordinates, inclusive); `active` is the active match index. Keeps existing state
    /// and returns an error on invalid input.
    pub fn set_matches(
        &mut self,
        words: &[u32],
        active: Option<usize>,
    ) -> Result<(), OverlayError> {
        if !words.len().is_multiple_of(4) {
            return Err(error(format!("匹配长度 {} 不是 4 的倍数", words.len())));
        }
        let clamp = |value: u32| u16::try_from(value).unwrap_or(u16::MAX);
        self.matches = words
            .as_chunks::<4>()
            .0
            .iter()
            .take(MAX_MATCHES)
            .map(|&[start_row, start_col, end_row, end_col]| Span {
                start_row: clamp(start_row),
                start_col: clamp(start_col),
                end_row: clamp(end_row),
                end_col: clamp(end_col),
                rectangle: false,
            })
            .collect();
        self.active_match = active.filter(|index| *index < self.matches.len());
        Ok(())
    }

    /// History, selection, and matches match (only per-frame fields like sub-row scroll, link, or scrollbar differ): cells do not need rebuilding.
    pub fn same_cells(&self, other: &Overlay) -> bool {
        self.history_rows == other.history_rows
            && self.history_cols == other.history_cols
            && self.above() == other.above()
            && self.history == other.history
            && self.selection == other.selection
            && self.matches == other.matches
            && self.active_match == other.active_match
    }

    /// Replaces preedit string: 3 words per grapheme `[col, row, width | selected << 8 | char_count << 16]`
    /// (viewport cell coordinates, laid out by the main thread per preedit overlay rules), with text
    /// concatenated in `text`. Empty array = not composing.
    pub fn set_preedit(
        &mut self,
        grid: &mut Grid,
        words: &[u32],
        text: &str,
    ) -> Result<(), OverlayError> {
        let mut records = Records::new(words, text, 3)?;
        let mut cells = Vec::with_capacity(words.len() / 3);
        for &[col, row, meta] in records.words.as_chunks::<3>().0 {
            let text = records.take_text(meta >> 16)?;
            let width = width_of(meta & 0xff)?.max(1);
            cells.push(PreeditCell {
                col: u16::try_from(col).map_err(|_| error("预编辑列号越界"))?,
                row: u16::try_from(row).map_err(|_| error("预编辑行号越界"))?,
                width,
                selected: (meta >> 8) & 1 == 1,
                text: grid.intern_text(&text),
            });
        }
        records.finish()?;
        self.preedit = cells;
        self.preedit_caret = None;
        Ok(())
    }

    /// Replaces predicted echo (SIGO-191): 3 words per char `[col, row, width | char_count << 16]`
    /// (screen cell coordinates), with text concatenated in `text`; `cursor` is the predicted
    /// cursor `(col, row)`. Empty array = no prediction. Keeps state and returns an error on invalid input.
    pub fn set_prediction(
        &mut self,
        grid: &mut Grid,
        words: &[u32],
        text: &str,
        cursor: Option<(u16, u16)>,
    ) -> Result<(), OverlayError> {
        let mut records = Records::new(words, text, 3)?;
        let mut cells = Vec::with_capacity(words.len() / 3);
        for &[col, row, meta] in records.words.as_chunks::<3>().0 {
            let text = records.take_text(meta >> 16)?;
            cells.push(PredictedCell {
                col: u16::try_from(col).map_err(|_| error("预测列号越界"))?,
                row: u16::try_from(row).map_err(|_| error("预测行号越界"))?,
                width: width_of(meta & 0xff)?.max(1),
                text: grid.intern_text(&text),
            });
        }
        records.finish()?;
        self.prediction = cells;
        self.predicted_cursor = cursor;
        Ok(())
    }

    /// Predicted cells to draw (when at bottom and within the grid).
    pub fn prediction<'s>(&'s self, grid: &Grid) -> impl Iterator<Item = &'s PredictedCell> + 's {
        let (rows, cols) = (grid.rows(), grid.cols());
        let shown = self.history_rows == 0;
        self.prediction
            .iter()
            .filter(move |cell| shown && cell.row < rows && cell.col < cols)
    }

    /// Where the cursor is drawn: at the predicted cursor when predictions are present (if within the grid), otherwise at the grid cursor.
    pub fn cursor_position(&self, grid: &Grid) -> (u16, u16) {
        let cursor = grid.cursor();
        match self.predicted_cursor {
            Some((x, y))
                if self.prediction(grid).next().is_some() && x < grid.cols() && y < grid.rows() =>
            {
                (x, y)
            }
            _ => (cursor.x, cursor.y),
        }
    }

    /// Cells for viewport row `y`: top `history_rows` come from history, remaining rows come from
    /// screen row `y - history_rows`. Returns `None` (draws a blank row) when history was pushed
    /// with a different column count (between resize and overlay update) until the next update.
    pub fn row<'a>(&'a self, grid: &'a Grid, y: u16) -> Option<&'a [Cell]> {
        let above = self.above();
        let visible = self.history_rows - above;
        if y >= visible {
            return Some(grid.row(y - visible));
        }
        if self.history_cols != grid.cols() {
            return None;
        }
        let cols = usize::from(grid.cols());
        let start = usize::from(y + above) * cols;
        self.history.get(start..start + cols)
    }

    /// Text drawn in the viewport (history rows at the top when scrolled back), formatted like
    /// [`Grid::screen_text`]: used by acceptance tests to read what is drawn (SIGO-187).
    /// Overlays predicted echo characters when at the bottom (they are also drawn on screen).
    pub fn viewport_text(&self, grid: &Grid) -> String {
        let mut rows: Vec<Vec<Cell>> = (0..grid.rows())
            .map(|y| self.row(grid, y).unwrap_or(&[]).to_vec())
            .collect();
        for cell in self.prediction(grid) {
            if let Some(slot) = rows
                .get_mut(usize::from(cell.row))
                .and_then(|row| row.get_mut(usize::from(cell.col)))
            {
                *slot = Cell {
                    text: cell.text,
                    width: cell.width,
                    ..Cell::BLANK
                };
            }
        }
        grid.text_of(rows.iter().map(Vec::as_slice))
    }

    /// Cursor is hidden while reading history (matching CanvasRenderer: only drawn at bottom) and during the blink-off phase.
    pub fn cursor_shown(&self) -> bool {
        self.history_rows == 0 && self.cursor_on
    }

    /// Whether selection or search matches exist (when both are empty, the hot path can skip per-cell restyling).
    #[inline]
    pub fn has_restyle(&self) -> bool {
        self.selection.is_some() || !self.matches.is_empty()
    }

    /// Whether predicted echo or preedit glyphs exist.
    #[inline]
    pub fn has_overlay_glyphs(&self) -> bool {
        !self.prediction.is_empty() || !self.preedit.is_empty()
    }

    /// Selected cells use selection colors; search matches use match colors (active match uses a distinct pair); others stay unchanged. Selection overrides matches.
    pub fn restyle(&self, paint: Paint, col: u16, row: u16) -> Paint {
        let colors = match self.selection {
            Some(span) if span.contains(col, row) => Some(self.selection_colors),
            _ => self
                .matches
                .iter()
                .position(|span| span.contains(col, row))
                .map(|index| {
                    if Some(index) == self.active_match {
                        ACTIVE_MATCH_COLORS
                    } else {
                        MATCH_COLORS
                    }
                }),
        };
        match colors {
            Some(colors) => Paint {
                background: colors.background,
                text: colors.foreground,
                coverage: paint.coverage,
            },
            None => paint,
        }
    }

    /// Number of slots needed for overlay instances.
    pub fn layer_len(&self) -> usize {
        FIXED_LAYER_INSTANCES
            + (self.prediction.len() + self.preedit.len()) * 2
            + usize::from(self.preedit_caret.is_some())
    }

    /// Text colors for a preedit cell (selected clauses use inverted colors).
    fn preedit_colors(cell: &PreeditCell, theme: &Theme) -> (Rgb, Rgb) {
        if cell.selected {
            (theme.background, theme.foreground)
        } else {
            (theme.foreground, theme.background)
        }
    }

    /// Preedit cells and text colors to draw (within the grid). Glyphs are drawn over the overlay layer via the font stack by the scene (SIGO-184).
    pub fn preedit_glyphs<'s>(
        &'s self,
        grid: &Grid,
        theme: &'s Theme,
    ) -> impl Iterator<Item = (&'s PreeditCell, Rgb)> + 's {
        let (rows, cols) = (grid.rows(), grid.cols());
        self.preedit
            .iter()
            .filter(move |cell| cell.row < rows && cell.col < cols)
            .map(move |cell| (cell, Self::preedit_colors(cell, theme).0))
    }

    /// Writes overlay instances into `slots` (length >= [`Self::layer_len`]; extras are cleared). For preedit glyphs, see [`Self::preedit_glyphs`].
    pub fn build(&self, slots: &mut [Instance], grid: &Grid, theme: &Theme, metrics: Metrics) {
        slots.fill(Instance::default());
        let Metrics {
            cell_width,
            cell_height,
            baseline,
            dpr,
        } = metrics;
        let Some((fixed, tail)) = slots.split_first_chunk_mut::<FIXED_LAYER_INSTANCES>() else {
            return;
        };
        if let Some(link) = self.link
            && link.end_col >= link.start_col
        {
            fixed[0] = solid(
                [
                    f32::from(link.start_col) * cell_width,
                    f32::from(link.row) * cell_height + baseline + 1.5,
                    f32::from(link.end_col - link.start_col + 1) * cell_width,
                    1.0,
                ],
                LINK_COLOR,
                dpr,
            );
        }
        if let Some(bar) = self.scrollbar
            && bar.opacity > 0.0
        {
            let height = f32::from(grid.rows()) * cell_height;
            let thumb_alpha = if bar.scrolled {
                THUMB_ALPHA_SCROLLED
            } else {
                THUMB_ALPHA
            };
            // Scrollbar does not shift with sub-row scrolling (PINNED).
            fixed[1] = pinned(
                [bar.left - STRIP_LEFT, 0.0, STRIP_WIDTH, height],
                theme.background,
                dpr,
            );
            fixed[2] = pinned_capsule(
                [bar.left, bar.thumb_top, BAR_WIDTH, bar.thumb_height],
                over_gray(theme.background, thumb_alpha * bar.opacity),
                theme.background,
                dpr,
            );
        }
        let rows = grid.rows();
        let cols = grid.cols();
        let Some((predicted, rest)) = tail.split_at_mut_checked(self.prediction.len() * 2) else {
            return;
        };
        // Predicted echo: cell background covers underlying cells and original cursor; thin bottom underline marks prediction; see [`Self::prediction`].
        for (cell, pair) in self
            .prediction(grid)
            .zip(predicted.as_chunks_mut::<2>().0.iter_mut())
        {
            let x = f32::from(cell.col) * cell_width;
            let y = f32::from(cell.row) * cell_height;
            let width = cell_width * f32::from(cell.width);
            pair[0] = solid([x, y, width, cell_height], theme.background, dpr);
            pair[1] = solid(
                [
                    x,
                    y + cell_height - PREDICTION_UNDERLINE,
                    width,
                    PREDICTION_UNDERLINE,
                ],
                theme.foreground,
                dpr,
            );
        }
        let Some((preedit_slots, caret_slots)) = rest.split_at_mut_checked(self.preedit.len() * 2)
        else {
            return;
        };
        let pairs = preedit_slots.as_chunks_mut::<2>().0;
        for (cell, pair) in self.preedit.iter().zip(pairs) {
            if cell.row >= rows || cell.col >= cols {
                continue;
            }
            let (text, background) = Self::preedit_colors(cell, theme);
            let x = f32::from(cell.col) * cell_width;
            let y = f32::from(cell.row) * cell_height;
            let width = cell_width * f32::from(cell.width);
            // Cell background: covers underlying cells and cursor; glyphs draw after the overlay layer (glyph instances).
            pair[0] = solid([x, y, width, cell_height], background, dpr);
            pair[1] = solid(
                [
                    x,
                    y + cell_height - PREEDIT_UNDERLINE,
                    width,
                    PREEDIT_UNDERLINE,
                ],
                text,
                dpr,
            );
        }
        if let Some((col, row)) = self.preedit_caret
            && row < rows
            && col < cols
            && let Some(slot) = caret_slots.first_mut()
        {
            let x = f32::from(col) * cell_width;
            let y = f32::from(row) * cell_height;
            let thickness = (cell_width * 0.15).floor().max(2.0);
            *slot = solid([x, y, thickness, cell_height], theme.cursor, dpr);
        }
    }
}

fn rgb(value: u32) -> Color {
    let Rgb(r, g, b) = Rgb::from_u32(value);
    Color::Rgb(r, g, b)
}

#[cfg(test)]
#[path = "overlay_tests.rs"]
mod tests;
