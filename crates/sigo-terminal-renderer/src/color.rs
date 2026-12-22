//! Color resolution: matches the terminal view's screen model (main thread resolves cell colors per theme).
//!
//! - Default fg -> theme foreground; 0-15 -> theme palette; 16-255 -> xterm color cube and grayscale ramp; truecolor verbatim.
//! - Default bg resolves to 0,0,0, and a 0,0,0 bg is not drawn so the theme background (pane surface) shows through. Explicit pure black bg also shows through --
//!   this matches the existing renderer (ghostty-web treats 0,0,0 as unset); the new renderer keeps parity first, and changing it requires a separate ticket.
//! - Inverse swaps the resolved colors, including the actual default surface.
//! - Text on an explicit or inverse background is adjusted when its contrast is too low; faint halves text coverage.

use std::sync::OnceLock;

use crate::grid::{Cell, Color, Grid, attrs};

/// Unpacked 0xRRGGBB color.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rgb(pub u8, pub u8, pub u8);

impl Rgb {
    pub const BLACK: Rgb = Rgb(0, 0, 0);

    pub fn from_u32(value: u32) -> Self {
        let [_, red, green, blue] = value.to_be_bytes();
        Rgb(red, green, blue)
    }
}

/// Slots omitted by the theme use the xterm default 16 colors (matching the renderer-side mirror `mirror.ts` fallback).
const DEFAULT_PALETTE: [u32; 16] = [
    0x0000_0000,
    0x00cd_0000,
    0x0000_cd00,
    0x00cd_cd00,
    0x0000_00ee,
    0x00cd_00cd,
    0x0000_cdcd,
    0x00e5_e5e5,
    0x007f_7f7f,
    0x00ff_0000,
    0x0000_ff00,
    0x00ff_ff00,
    0x005c_5cff,
    0x00ff_00ff,
    0x0000_ffff,
    0x00ff_ffff,
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Theme {
    pub foreground: Rgb,
    pub background: Rgb,
    pub cursor: Rgb,
    pub palette: [Rgb; 16],
}

impl Default for Theme {
    fn default() -> Self {
        Self {
            foreground: Rgb::from_u32(0x00cc_cccc),
            background: Rgb::from_u32(0x001e_1e1e),
            cursor: Rgb::from_u32(0x00ff_ffff),
            palette: DEFAULT_PALETTE.map(Rgb::from_u32),
        }
    }
}

fn cube_step(value: u8) -> u8 {
    if value == 0 { 0 } else { 55 + value * 40 }
}

/// 256-color indices 16-255: 6x6x6 color cube plus 24-step grayscale (xterm standard).
fn extended(index: u8) -> Rgb {
    if index >= 232 {
        let level = 8 + (index - 232) * 10;
        return Rgb(level, level, level);
    }
    let cube = index - 16;
    Rgb(
        cube_step(cube / 36),
        cube_step((cube / 6) % 6),
        cube_step(cube % 6),
    )
}

/// Relative luminance lookup avoids repeated gamma conversion during cell painting.
fn luminance(color: Rgb) -> f64 {
    static LINEAR: OnceLock<[f64; 256]> = OnceLock::new();
    let values = LINEAR.get_or_init(|| {
        std::array::from_fn(|index| {
            let value = f64::from(u8::try_from(index).unwrap_or(u8::MAX)) / 255.0;
            if value <= 0.04045 {
                value / 12.92
            } else {
                ((value + 0.055) / 1.055).powf(2.4)
            }
        })
    });
    // A `u8` index always fits the 256-entry table, so the compiler drops the bounds check.
    let channel = |value: u8| values.get(usize::from(value)).copied().unwrap_or(0.0);
    0.2126 * channel(color.0) + 0.7152 * channel(color.1) + 0.0722 * channel(color.2)
}

fn contrast(a: Rgb, b: Rgb) -> f64 {
    let (a, b) = (luminance(a), luminance(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

/// Preserve the original hue where possible, moving toward the better contrasting endpoint.
fn readable_text(text: Rgb, background: Rgb) -> Rgb {
    const MINIMUM: f64 = 4.5;
    if contrast(text, background) >= MINIMUM {
        return text;
    }
    let white = Rgb(255, 255, 255);
    let target = if contrast(white, background) >= contrast(Rgb::BLACK, background) {
        white
    } else {
        Rgb::BLACK
    };
    let blend = |step: u16| {
        let channel = |from: u8, to: u8| {
            u8::try_from((u16::from(from) * (255 - step) + u16::from(to) * step) / 255)
                .unwrap_or(u8::MAX)
        };
        Rgb(
            channel(text.0, target.0),
            channel(text.1, target.1),
            channel(text.2, target.2),
        )
    };
    let (mut low, mut high) = (0, 255);
    while low + 1 < high {
        let middle = u16::midpoint(low, high);
        if contrast(blend(middle), background) >= MINIMUM {
            high = middle;
        } else {
            low = middle;
        }
    }
    blend(high)
}

impl Theme {
    fn resolve(&self, color: Color, fallback: Rgb) -> Rgb {
        match color {
            Color::Default => fallback,
            Color::Palette(index) if index < 16 => self
                .palette
                .get(usize::from(index))
                .copied()
                .unwrap_or(fallback),
            Color::Palette(index) => extended(index),
            Color::Rgb(r, g, b) => Rgb(r, g, b),
        }
    }

    fn background_on_surface(&self, background: Rgb) -> Rgb {
        if background == Rgb::BLACK {
            self.background
        } else {
            background
        }
    }

    /// Extend a background only when it covers at least two thirds of the perimeter.
    pub fn alternate_screen_background(&self, grid: &Grid) -> Rgb {
        let rows = grid.rows();
        if rows == 0 || grid.cols() == 0 {
            return self.background;
        }
        let bottom = (rows > 1).then(|| grid.row(rows - 1));
        let sides = (1..rows - 1).flat_map(|y| {
            let row = grid.row(y);
            row.first()
                .into_iter()
                .chain(row.last().filter(|_| row.len() > 1))
        });
        let colors = grid
            .row(0)
            .iter()
            .chain(bottom.into_iter().flatten())
            .chain(sides)
            .map(|cell| {
                // Inverse highlights count as the pane surface.
                if cell.attrs & attrs::INVERSE != 0 {
                    self.background
                } else {
                    self.background_on_surface(self.resolve(cell.bg, self.background))
                }
            });
        // Cancel pairs of different colors to find the only possible majority without a color table.
        let mut candidate = self.background;
        let mut votes = 0;
        let mut total = 0;
        for color in colors.clone() {
            if votes == 0 {
                candidate = color;
            }
            if color == candidate {
                votes += 1;
            } else {
                votes -= 1;
            }
            total += 1;
        }
        if candidate != self.background
            && colors.filter(|&color| color == candidate).count() * 3 >= total * 2
        {
            return candidate;
        }
        self.background
    }

    /// Resolved colors actually painted for a cell.
    pub fn paint(&self, cell: &Cell) -> Paint {
        let fg = self.resolve(cell.fg, self.foreground);
        let inverse = cell.attrs & attrs::INVERSE != 0;
        let bg = self.resolve(cell.bg, if inverse { self.background } else { Rgb::BLACK });
        let (background, text) = if inverse { (fg, bg) } else { (bg, fg) };
        let background = self.background_on_surface(background);
        // Box, block and Powerline glyphs draw colored shapes, not text (the same exclusions as xterm.js minimum contrast).
        let graphic = matches!(cell.text.0, 0x2500..=0x259f | 0xe0a4..=0xe0d6);
        let text = if (inverse || cell.bg != Color::Default) && !graphic && cell.text.0 > 32 {
            readable_text(text, background)
        } else {
            text
        };
        let faint = cell.attrs & attrs::FAINT != 0;
        let mixed = |foreground: u8, background: u8| {
            u8::try_from(u16::midpoint(u16::from(foreground), u16::from(background)))
                .unwrap_or(u8::MAX)
        };
        let faint_text = Rgb(
            mixed(text.0, background.0),
            mixed(text.1, background.1),
            mixed(text.2, background.2),
        );
        let coverage = if faint
            && (graphic
                || (!inverse && cell.bg == Color::Default)
                || contrast(faint_text, background) >= 3.0)
        {
            128
        } else {
            255
        };
        Paint {
            background,
            text,
            coverage,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Paint {
    pub background: Rgb,
    pub text: Rgb,
    /// Glyph coverage multiplier (255 = unchanged).
    pub coverage: u8,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::grid::TextKey;

    fn cell(fg: Color, bg: Color, attrs: u8) -> Cell {
        Cell {
            text: TextKey(u32::from('a')),
            width: 1,
            attrs,
            fg,
            bg,
            ..Cell::BLANK
        }
    }

    fn theme() -> Theme {
        let mut theme = Theme {
            foreground: Rgb::from_u32(0x00f0_f0f0),
            background: Rgb::from_u32(0x0010_1010),
            ..Theme::default()
        };
        theme.palette[1] = Rgb::from_u32(0x00ff_0000);
        theme
    }

    #[test]
    fn alternate_background_weights_each_perimeter_cell_equally() {
        let theme = theme();
        let mut grid = Grid::new(120, 30);
        let blue = cell(Color::Default, Color::Rgb(40, 44, 52), 0);
        for x in 0..120 {
            grid.set_cell(0, x, blue);
            grid.set_cell(29, x, blue);
        }
        assert_eq!(theme.alternate_screen_background(&grid), Rgb(40, 44, 52));
    }

    #[test]
    fn resolves_default_palette_cube_gray_and_truecolor() {
        let theme = theme();
        let text = |fg| theme.paint(&cell(fg, Color::Default, 0)).text;
        assert_eq!(text(Color::Default), Rgb::from_u32(0x00f0_f0f0));
        assert_eq!(text(Color::Palette(1)), Rgb::from_u32(0x00ff_0000));
        assert_eq!(text(Color::Palette(4)), Rgb::from_u32(0x0000_00ee));
        // Known values from the xterm 256-color table.
        assert_eq!(text(Color::Palette(16)), Rgb::from_u32(0x0000_0000));
        assert_eq!(text(Color::Palette(21)), Rgb::from_u32(0x0000_00ff));
        assert_eq!(text(Color::Palette(196)), Rgb::from_u32(0x00ff_0000));
        assert_eq!(text(Color::Palette(173)), Rgb::from_u32(0x00d7_875f));
        assert_eq!(text(Color::Palette(231)), Rgb::from_u32(0x00ff_ffff));
        assert_eq!(text(Color::Palette(232)), Rgb::from_u32(0x0008_0808));
        assert_eq!(text(Color::Palette(244)), Rgb::from_u32(0x0080_8080));
        assert_eq!(text(Color::Rgb(1, 2, 3)), Rgb(1, 2, 3));
    }

    #[test]
    fn default_and_black_backgrounds_show_the_theme_surface() {
        let theme = theme();
        let surface = Rgb::from_u32(0x0010_1010);
        assert_eq!(
            theme
                .paint(&cell(Color::Default, Color::Default, 0))
                .background,
            surface
        );
        assert_eq!(
            theme
                .paint(&cell(Color::Default, Color::Rgb(0, 0, 0), 0))
                .background,
            surface
        );
        assert_eq!(
            theme
                .paint(&cell(Color::Default, Color::Palette(1), 0))
                .background,
            Rgb(255, 0, 0)
        );
    }

    #[test]
    fn inverse_swaps_and_faint_halves_coverage() {
        let theme = theme();
        let inverse = theme.paint(&cell(Color::Palette(1), Color::Default, attrs::INVERSE));
        assert_eq!(inverse.background, Rgb(255, 0, 0));
        assert!(contrast(inverse.text, inverse.background) >= 4.5);
        assert_eq!(
            theme
                .paint(&cell(Color::Default, Color::Default, attrs::FAINT))
                .coverage,
            128
        );
        assert_eq!(
            theme
                .paint(&cell(Color::Default, Color::Default, 0))
                .coverage,
            255
        );
    }
    #[test]
    fn light_theme_inverse_uses_the_actual_surface() {
        let theme = Theme {
            foreground: Rgb(39, 39, 42),
            background: Rgb(252, 252, 253),
            ..Theme::default()
        };
        let paint = theme.paint(&cell(Color::Default, Color::Default, attrs::INVERSE));
        assert_eq!(paint.background, theme.foreground);
        assert_eq!(paint.text, theme.background);
    }

    #[test]
    fn explicit_backgrounds_keep_text_readable_without_recoloring_graphics() {
        let theme = Theme {
            foreground: Rgb(39, 39, 42),
            background: Rgb(252, 252, 253),
            ..Theme::default()
        };
        let background = Color::Rgb(56, 60, 68);
        for foreground in [Color::Default, Color::Rgb(180, 83, 9)] {
            let paint = theme.paint(&cell(foreground, background, 0));
            assert_eq!(paint.background, Rgb(56, 60, 68));
            assert!(contrast(paint.text, paint.background) >= 4.5);
        }
        let faint = theme.paint(&cell(Color::Default, background, attrs::FAINT));
        assert_eq!(faint.coverage, 255);
        let legible = theme.paint(&cell(Color::Rgb(255, 255, 255), background, 0));
        assert_eq!(legible.text, Rgb(255, 255, 255));
        for glyph in [0x2588, 0xe0b0] {
            let mut graphic = cell(Color::Rgb(56, 60, 68), background, 0);
            graphic.text = TextKey(glyph);
            assert_eq!(theme.paint(&graphic).text, Rgb(56, 60, 68));
        }
        assert_eq!(
            theme.paint(&cell(Color::Default, Color::Default, 0)).text,
            theme.foreground
        );
    }
}
