//! Color resolution: matches the terminal view's screen model (main thread resolves cell colors per theme).
//!
//! - Default fg -> theme foreground; 0-15 -> theme palette; 16-255 -> xterm color cube and grayscale ramp; truecolor verbatim.
//! - Default bg resolves to 0,0,0, and a 0,0,0 bg is not drawn so the theme background (pane surface) shows through. Explicit pure black bg also shows through --
//!   this matches the existing renderer (ghostty-web treats 0,0,0 as unset); the new renderer keeps parity first, and changing it requires a separate ticket.
//! - Inverse: bg takes fg and text takes (resolved) bg; faint: halves text coverage.

use crate::grid::{Cell, Color, attrs};

/// Unpacked 0xRRGGBB color.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rgb(pub u8, pub u8, pub u8);

impl Rgb {
    pub const BLACK: Rgb = Rgb(0, 0, 0);

    pub fn from_u32(value: u32) -> Self {
        Rgb((value >> 16) as u8, (value >> 8) as u8, value as u8)
    }
}

/// Slots omitted by the theme use the xterm default 16 colors (matching the renderer-side mirror `mirror.ts` fallback).
const DEFAULT_PALETTE: [u32; 16] = [
    0x000000, 0xcd0000, 0x00cd00, 0xcdcd00, 0x0000ee, 0xcd00cd, 0x00cdcd, 0xe5e5e5, 0x7f7f7f,
    0xff0000, 0x00ff00, 0xffff00, 0x5c5cff, 0xff00ff, 0x00ffff, 0xffffff,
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
            foreground: Rgb::from_u32(0xcccccc),
            background: Rgb::from_u32(0x1e1e1e),
            cursor: Rgb::from_u32(0xffffff),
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

impl Theme {
    fn resolve(&self, color: Color, fallback: Rgb) -> Rgb {
        match color {
            Color::Default => fallback,
            Color::Palette(index) if index < 16 => self.palette[usize::from(index)],
            Color::Palette(index) => extended(index),
            Color::Rgb(r, g, b) => Rgb(r, g, b),
        }
    }

    /// Resolved colors actually painted for a cell.
    pub fn paint(&self, cell: &Cell) -> Paint {
        let fg = self.resolve(cell.fg, self.foreground);
        let bg = self.resolve(cell.bg, Rgb::BLACK);
        let (background, text) = if cell.attrs & attrs::INVERSE != 0 {
            (fg, bg)
        } else {
            (bg, fg)
        };
        Paint {
            background: if background == Rgb::BLACK {
                self.background
            } else {
                background
            },
            text,
            coverage: if cell.attrs & attrs::FAINT != 0 {
                128
            } else {
                255
            },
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
            foreground: Rgb::from_u32(0xf0f0f0),
            background: Rgb::from_u32(0x101010),
            ..Theme::default()
        };
        theme.palette[1] = Rgb::from_u32(0xff0000);
        theme
    }

    #[test]
    fn resolves_default_palette_cube_gray_and_truecolor() {
        let theme = theme();
        let text = |fg| theme.paint(&cell(fg, Color::Default, 0)).text;
        assert_eq!(text(Color::Default), Rgb::from_u32(0xf0f0f0));
        assert_eq!(text(Color::Palette(1)), Rgb::from_u32(0xff0000));
        assert_eq!(text(Color::Palette(4)), Rgb::from_u32(0x0000ee));
        // Known values from the xterm 256-color table.
        assert_eq!(text(Color::Palette(16)), Rgb::from_u32(0x000000));
        assert_eq!(text(Color::Palette(21)), Rgb::from_u32(0x0000ff));
        assert_eq!(text(Color::Palette(196)), Rgb::from_u32(0xff0000));
        assert_eq!(text(Color::Palette(173)), Rgb::from_u32(0xd7875f));
        assert_eq!(text(Color::Palette(231)), Rgb::from_u32(0xffffff));
        assert_eq!(text(Color::Palette(232)), Rgb::from_u32(0x080808));
        assert_eq!(text(Color::Palette(244)), Rgb::from_u32(0x808080));
        assert_eq!(text(Color::Rgb(1, 2, 3)), Rgb(1, 2, 3));
    }

    #[test]
    fn default_and_black_backgrounds_show_the_theme_surface() {
        let theme = theme();
        let surface = Rgb::from_u32(0x101010);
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
        // Existing renderer: default bg resolves to black, so inverse video produces black text.
        assert_eq!(inverse.text, Rgb::BLACK);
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
}
