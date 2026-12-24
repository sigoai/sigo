//! The shared rules for mouse, wheel, selection, links and search, for JavaScript. Rows are numbered
//! from the oldest line the browser ever had, so a number stays with its line when older lines go.

#![expect(
    unreachable_pub,
    reason = "wasm-bindgen exports only `pub` functions, and nothing in Rust calls them"
)]

use js_sys::{Object, Reflect, Uint8Array};
use sigo_terminal_input::KeyMods;
use sigo_terminal_input::cells::PackedRow;
use sigo_terminal_input::links::{
    LinkTarget, detect_link, is_allowed_link_url, split_path_line_col,
};
use sigo_terminal_input::modes::{InputModes, TerminalModes};
use sigo_terminal_input::mouse::{
    MouseAction, MouseButton, MouseInput, MouseModes, MouseReporting,
};
use sigo_terminal_input::search::{MAX_LOADED_MATCHES, SearchController, SearchMatch};
use sigo_terminal_input::selection::{
    AbsCellPos, RowBlock, SelectionMode, SelectionState, line_span, word_span,
};
use sigo_terminal_input::wheel::{
    CellPoints, WheelAccumulator, WheelContext, WheelDelta, WheelInput, WheelMotion, WheelPhase,
    WheelRoute, cursor_key_bytes, wheel_buttons,
};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(typescript_custom_section)]
const TYPES: &str = r#"
/** What a wheel event does: scroll the history here, nothing, or tell the program. */
export type WheelOutcome =
  | { readonly kind: "scroll" }
  | { readonly kind: "none" }
  /** Report a press of each of these buttons, in order. */
  | { readonly kind: "buttons"; readonly data: Uint8Array<ArrayBuffer> }
  /** Send these cursor keys. */
  | { readonly kind: "keys"; readonly data: Uint8Array<ArrayBuffer> };

/** A link on one row; both columns belong to it. */
export interface TerminalLink {
  readonly target: { readonly kind: "url"; readonly url: string } | TerminalFile;
  readonly startCol: number;
  readonly endCol: number;
}

/** A file that a program named. Only its computer knows whether it exists. */
export type TerminalFile = {
  /** Without the line that follows it. */
  readonly value: string;
  /** As the terminal shows it: a file may really be named `a:12`. */
  readonly rawValue: string;
  readonly line?: number;
} & (
  | { readonly kind: "path" | "file-uri" }
  /** From the folder that the shell reported when it printed the row. */
  | { readonly kind: "relative"; readonly directoryUri: string }
);
"#;

fn object(fields: &[(&str, JsValue)]) -> JsValue {
    let out = Object::new();
    for (name, value) in fields {
        // Setting a plain property on a fresh object cannot fail.
        let _ = Reflect::set(&out, &(*name).into(), value);
    }
    out.into()
}

/// Who gets the mouse and the wheel in one terminal.
#[wasm_bindgen]
#[derive(Default)]
pub struct PointerRules {
    context: WheelContext,
    wheel: WheelAccumulator,
    reporting: MouseReporting,
}

#[wasm_bindgen]
impl PointerRules {
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// What the program asked for, from the last screen's header.
    #[wasm_bindgen(js_name = setProgram)]
    pub fn set_program(
        &mut self,
        modes: u32,
        #[wasm_bindgen(js_name = altScreen)] alt_screen: bool,
        #[wasm_bindgen(js_name = kittyFlags)] kitty_flags: u8,
        cols: u16,
        rows: u16,
    ) {
        self.context.input = InputModes {
            modes: TerminalModes::from_bits(modes),
            alt_screen,
            kitty_flags,
        };
        self.context.cols = cols;
        self.context.rows = rows;
    }

    /// Whether this page has control or is taking it. Without it the program gets no wheel.
    #[wasm_bindgen(js_name = setControlled)]
    pub fn set_controlled(&mut self, controlled: bool) {
        self.context.controlled = controlled;
    }

    /// Routes one wheel event. `x` and `y` are positive to the right and down, like `WheelEvent`, in
    /// notches of a mouse wheel or in pixels. `starts` is true for the first event of a gesture.
    #[wasm_bindgen(unchecked_return_type = "WheelOutcome")]
    #[expect(
        clippy::too_many_arguments,
        reason = "one call per event, without an object on the JavaScript side"
    )]
    pub fn wheel(
        &mut self,
        x: f64,
        y: f64,
        notches: bool,
        starts: bool,
        mods: u16,
        #[wasm_bindgen(js_name = cellWidth)] cell_width: f32,
        #[wasm_bindgen(js_name = cellHeight)] cell_height: f32,
    ) -> JsValue {
        let mods = KeyMods::from_bits(mods);
        let (x, y) = (-x, -y);
        let input = WheelInput {
            delta: if notches {
                WheelDelta::Lines { x, y }
            } else {
                WheelDelta::Pixels { x, y }
            },
            phase: match (notches, starts) {
                (true, _) => WheelPhase::Discrete,
                (false, true) => WheelPhase::Began,
                (false, false) => WheelPhase::Changed,
            },
            mods,
        };
        let route = self.context.route(mods);
        if route == WheelRoute::Scrollback {
            // The browser scrolls the history itself. The accumulator still sees the change of route.
            self.wheel = WheelAccumulator::default();
            return object(&[("kind", "scroll".into())]);
        }
        let cell = CellPoints {
            width: cell_width,
            height: cell_height,
        };
        let (kind, data) = match self.wheel.push(&input, route, cell, self.context.rows) {
            WheelMotion::None | WheelMotion::Scroll { .. } => {
                return object(&[("kind", "none".into())]);
            }
            WheelMotion::Report { cols, rows } => (
                "buttons",
                wheel_buttons(cols, rows).map(button_number).collect(),
            ),
            WheelMotion::CursorKeys { rows } => {
                let InputModes {
                    modes, kitty_flags, ..
                } = self.context.input;
                (
                    "keys",
                    cursor_key_bytes(rows, modes.cursor_keys(), kitty_flags),
                )
            }
        };
        object(&[
            ("kind", kind.into()),
            ("data", Uint8Array::from(data.as_slice()).into()),
        ])
    }

    /// The button to report to the program with this event, 0 for none, or `undefined` when the event
    /// is for selecting text and links here. `action` is 0 for a press, 1 for a release, 2 for a move;
    /// `button` is 1 left, 2 right, 3 middle, or 0.
    pub fn mouse(&mut self, action: u8, button: u8, mods: u16) -> Option<u8> {
        let InputModes { modes, .. } = self.context.input;
        let routed = self.reporting.route(
            &MouseInput {
                action: match action {
                    0 => MouseAction::Press,
                    1 => MouseAction::Release,
                    _ => MouseAction::Motion,
                },
                button: match button {
                    1 => Some(MouseButton::Left),
                    2 => Some(MouseButton::Right),
                    3 => Some(MouseButton::Middle),
                    _ => None,
                },
                mods: KeyMods::from_bits(mods),
                x: 0.0,
                y: 0.0,
                cell_width: 1.0,
                cell_height: 1.0,
                track_last_cell: true,
            },
            &MouseModes {
                tracking: modes.mouse_tracking(),
                format: modes.mouse_format(),
                cols: self.context.cols,
                rows: self.context.rows,
            },
        )?;
        Some(routed.button.map_or(0, button_number))
    }

    /// Forgets the pressed button, for example when the pointer was taken away.
    pub fn reset(&mut self) {
        self.reporting.reset();
    }
}

fn button_number(button: MouseButton) -> u8 {
    u8::try_from(button as i32).unwrap_or(0)
}

/// How much a press selects.
#[wasm_bindgen]
#[derive(Clone, Copy)]
pub enum SelectionUnit {
    Character = "character",
    Word = "word",
    Line = "line",
    /// A block of columns.
    Rectangle = "rectangle",
}

/// The selected text of one terminal.
#[wasm_bindgen]
#[derive(Default)]
pub struct TerminalSelection(SelectionState);

#[wasm_bindgen]
impl TerminalSelection {
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Starts to select at a cell. A word or a line needs `selectAround` with its rows.
    pub fn begin(&mut self, row: u32, col: u16, rectangle: bool) {
        let mode = if rectangle {
            SelectionMode::Rectangle
        } else {
            SelectionMode::Char
        };
        self.0.begin(position(row, col), mode);
    }

    /// Selects the word or the line at a cell. The packed rows hold the whole line, from row `top`.
    #[wasm_bindgen(js_name = selectAround)]
    #[expect(
        clippy::too_many_arguments,
        reason = "the packed rows are borrowed from JavaScript without a copy into an object"
    )]
    pub fn select_around(
        &mut self,
        unit: SelectionUnit,
        row: u32,
        col: u16,
        top: u32,
        cols: u16,
        cells: &[u32],
        extras: &[u32],
    ) {
        let mut rows = RowBlock::from_packed(u64::from(top), cols, cells, extras);
        let pos = position(row, col);
        let ((start, end), mode) = if matches!(unit, SelectionUnit::Line) {
            let last_col = cols.saturating_sub(1);
            (
                line_span(&mut rows, pos.abs_row, last_col),
                SelectionMode::Line,
            )
        } else {
            (word_span(&mut rows, pos), SelectionMode::Word)
        };
        self.0.begin_span(start, end, mode);
    }

    /// Extends the selection to a cell while the button is down.
    pub fn extend(&mut self, row: u32, col: u16) {
        self.0.update(position(row, col));
    }

    /// Ends the drag. Returns `false`, and selects nothing, when it was only a click.
    pub fn finish(&mut self) -> bool {
        self.0.finish() || {
            self.0.clear();
            false
        }
    }

    /// Selects nothing. Returns whether something was selected.
    pub fn clear(&mut self) -> bool {
        self.0.clear()
    }

    /// The first and the last selected row, or `undefined`.
    #[must_use]
    pub fn rows(&self) -> Option<Vec<u32>> {
        let (start, end) = self.0.range()?.ordered();
        Some(vec![
            u32::try_from(start.abs_row).ok()?,
            u32::try_from(end.abs_row).ok()?,
        ])
    }

    /// The selected text in these packed rows, which start at row `top`.
    #[must_use]
    pub fn text(&self, top: u32, cols: u16, cells: &[u32], extras: &[u32]) -> String {
        self.0.range().map_or_else(String::new, |range| {
            RowBlock::from_packed(u64::from(top), cols, cells, extras).text(range)
        })
    }

    /// The visible part for `TerminalRenderer.setSelection`: start row and column, end row and
    /// column, and 1 for a rectangle. Empty when nothing is visible.
    #[must_use]
    pub fn visible(&self, top: u32, rows: u16, cols: u16) -> Vec<u16> {
        self.0
            .viewport_span(u64::from(top), rows, cols)
            .map_or_else(Vec::new, |span| {
                vec![
                    span.start_row,
                    span.start_col,
                    span.end_row,
                    span.end_col,
                    u16::from(span.rectangle),
                ]
            })
    }
}

fn position(row: u32, col: u16) -> AbsCellPos {
    AbsCellPos {
        abs_row: u64::from(row),
        col,
    }
}

/// The web page or the file that is named at column `col` of one packed row.
#[must_use]
#[wasm_bindgen(js_name = linkAt, unchecked_return_type = "TerminalLink | undefined")]
pub fn link_at(col: u16, cols: u16, cells: &[u32], extras: &[u32]) -> JsValue {
    PackedRow::at(cells, extras, cols, 0)
        .and_then(|row| file_uri_at(&row, col).or_else(|| named_at(&row, col)))
        .unwrap_or(JsValue::UNDEFINED)
}

fn link(target: &JsValue, start_col: u16, end_col: u16) -> JsValue {
    object(&[
        ("target", target.clone()),
        ("startCol", start_col.into()),
        ("endCol", end_col.into()),
    ])
}

/// A hyperlink to a file, such as `ls --hyperlink` prints.
fn file_uri_at(row: &PackedRow<'_>, col: u16) -> Option<JsValue> {
    let span = row.hyperlinks().into_iter().find(|span| {
        (span.start_col..=span.end_col).contains(&col) && span.value.starts_with("file://")
    })?;
    let uri = JsValue::from(span.value);
    let target = object(&[
        ("kind", "file-uri".into()),
        ("value", uri.clone()),
        ("rawValue", uri),
    ]);
    Some(link(&target, span.start_col, span.end_col))
}

fn named_at(row: &PackedRow<'_>, col: u16) -> Option<JsValue> {
    let found = detect_link(row, 0, col, None)?;
    let target = match found.target {
        LinkTarget::ExternalUrl(url) if is_allowed_link_url(&url) => {
            object(&[("kind", "url".into()), ("url", url.into())])
        }
        LinkTarget::ExternalUrl(_) => return None,
        LinkTarget::FilePath { raw, line, .. } => {
            let (path, ..) = split_path_line_col(&raw);
            let mut fields = vec![("value", path.into()), ("rawValue", raw.as_str().into())];
            if let Some(line) = line {
                fields.push(("line", line.into()));
            }
            if path.starts_with('/') || path.starts_with("~/") {
                fields.push(("kind", "path".into()));
            } else {
                // Without its folder, a name could be any file.
                fields.push(("kind", "relative".into()));
                fields.push(("directoryUri", row.output_cwd_at(col)?.into()));
            }
            object(&fields)
        }
    };
    Some(link(&target, found.start_col, found.end_col))
}

/// Most matches a search loads; `total` counts all of them.
#[must_use]
#[wasm_bindgen(js_name = maxLoadedMatches)]
pub fn max_loaded_matches() -> u32 {
    MAX_LOADED_MATCHES
}

/// The matches of one search and the active one. Matches come as four numbers each: start row and
/// column, then end row and column.
#[wasm_bindgen]
#[derive(Default)]
pub struct SearchMatches(SearchController);

#[wasm_bindgen]
impl SearchMatches {
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Starts a search. Its matches come with `found`.
    #[wasm_bindgen(js_name = setQuery)]
    pub fn set_query(
        &mut self,
        query: String,
        #[wasm_bindgen(js_name = caseSensitive)] case: bool,
    ) {
        self.0.set_query(query, case);
    }

    /// The matches of a new search. Returns the row to show, or `undefined`.
    pub fn found(&mut self, matches: &[u32], total: u32) -> Option<u32> {
        shown(self.0.found(unpack(matches), count(total)))
    }

    /// The matches of the same search after new output; the active match stays the active one.
    pub fn refreshed(&mut self, matches: &[u32], total: u32) {
        self.0.refreshed(unpack(matches), count(total));
    }

    /// Goes to the next match and returns its row, or `undefined`.
    pub fn next(&mut self) -> Option<u32> {
        shown(self.0.next_match())
    }

    /// Goes to the match before and returns its row, or `undefined`.
    pub fn previous(&mut self) -> Option<u32> {
        shown(self.0.prev_match())
    }

    /// How many matches there are, also the ones that were not loaded.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn total(&self) -> u32 {
        u32::try_from(self.0.snapshot().total_matches).unwrap_or(u32::MAX)
    }

    /// The number of the active match, from 1; 0 when there is none.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn active(&self) -> u32 {
        u32::try_from(self.0.snapshot().active_index_1based).unwrap_or(u32::MAX)
    }

    /// The visible matches for `TerminalRenderer.setMatches`, four numbers each, after the position
    /// of the active one among them (or 65535).
    #[must_use]
    pub fn visible(&self, top: u32, rows: u16, cols: u16) -> Vec<u16> {
        let (spans, active) = self.0.viewport_matches(u64::from(top), rows, cols);
        let active = active
            .and_then(|index| u16::try_from(index).ok())
            .unwrap_or(u16::MAX);
        std::iter::once(active)
            .chain(
                spans
                    .iter()
                    .flat_map(|span| [span.start_row, span.start_col, span.end_row, span.end_col]),
            )
            .collect()
    }
}

fn shown(row: Option<u64>) -> Option<u32> {
    row.and_then(|row| u32::try_from(row).ok())
}

fn count(total: u32) -> usize {
    usize::try_from(total).unwrap_or(usize::MAX)
}

fn unpack(matches: &[u32]) -> Vec<SearchMatch> {
    let (matches, _) = matches.as_chunks::<4>();
    matches
        .iter()
        .map(|&[start_row, start_col, end_row, end_col]| SearchMatch {
            start_row,
            start_col,
            end_row,
            end_col,
        })
        .collect()
}
