//! The part of a pane that holds the cell grid, as the render thread measured it.

use sigo_terminal_client::GridSize;

use crate::numeric::{f32_from_u32, saturating_u16, saturating_u32};

/// Smallest grid that a program can draw in.
const MIN_COLS: u16 = 2;
const MIN_ROWS: u16 = 1;

/// One measured surface in device pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct PaneViewport {
    pub(crate) width: u32,
    pub(crate) height: u32,
    /// Padding at both ends of an axis together.
    pub(crate) insets: (u32, u32),
    pub(crate) cell: (f32, f32),
    /// The cell size that core and programs hear.
    pub(crate) cell_px: (u16, u16),
    pub(crate) dpr: f32,
}

impl PaneViewport {
    pub(crate) fn grid(&self) -> GridSize {
        GridSize::new(
            fitting_cells(self.width, self.insets.0, self.cell.0, MIN_COLS),
            fitting_cells(self.height, self.insets.1, self.cell.1, MIN_ROWS),
        )
    }

    /// Size of the surface in points.
    pub(crate) fn points(&self) -> (f64, f64) {
        let points = |pixels: u32| f64::from(pixels) / f64::from(self.dpr);
        (points(self.width), points(self.height))
    }

    /// The same font, padding and screen on a surface of another size in points.
    pub(crate) fn with_points(self, width: f64, height: f64) -> Self {
        let pixels = |points: f64| saturating_u32((points * f64::from(self.dpr)).round());
        Self {
            width: pixels(width),
            height: pixels(height),
            ..self
        }
    }
}

/// Cells that fit in `extent` after `insets`.
fn fitting_cells(extent: u32, insets: u32, cell: f32, minimum: u16) -> u16 {
    // The renderer rounds grid edges after multiplying by the cell index.
    let available = extent.saturating_sub(insets);
    saturating_u16((f32_from_u32(available) / cell.max(1.0)).floor()).max(minimum)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_grid_follows_the_surface_and_never_fits_a_cut_cell() {
        let whole = PaneViewport {
            width: 1_600,
            height: 1_200,
            insets: (32, 24),
            cell: (16.0, 34.0),
            cell_px: (16, 34),
            dpr: 2.0,
        };
        assert_eq!(whole.points(), (800.0, 600.0));
        assert_eq!(whole.grid(), GridSize::new(98, 34));
        // Half of the stage, as a pane of a split in another Tab has it.
        assert_eq!(
            whole.with_points(399.0, 600.0).grid(),
            GridSize::new(47, 34)
        );
        // Too small for one cell.
        assert_eq!(whole.with_points(4.0, -1.0).grid(), GridSize::new(2, 1));
    }
}
