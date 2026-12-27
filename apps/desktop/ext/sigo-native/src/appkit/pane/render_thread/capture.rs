//! Read one consistent VT frame while the pane owns its buffers.

use super::{GridPadding, PaneViewport};
use crate::numeric::{f32_from_u32, f32_from_u64};
use sigo_terminal_client::{KittyImageUpload, TerminalPane};
use sigo_terminal_renderer::gpu::GpuRenderer;
use sigo_terminal_renderer::gpu_kitty::ImageStamp;
use sigo_terminal_renderer::grid::Grid;
use sigo_terminal_renderer::overlay::{LinkSpan, Overlay, Scrollbar, Span};
use sigo_terminal_renderer::packed;
use sigo_terminal_renderer::scene::Metrics;

struct KittyFrame {
    placements: Vec<u32>,
    uploads: Vec<KittyImageUpload>,
    cleared: bool,
    offset: i32,
}

pub(super) struct Frame {
    pub(super) sync_active: bool,
    pub(super) alternate_screen: bool,
    pub(super) captured_cursor: (u16, u16, u16, u16),
    kitty: KittyFrame,
    pub(super) captured_sub_row_px: f32,
    pub(super) captured_password_input: bool,
}

pub(super) fn capture(
    pane: &TerminalPane,
    grid: &mut Grid,
    overlay: &mut Overlay,
    force_full: bool,
    viewport: PaneViewport,
    padding: GridPadding,
    cell_height: f32,
) -> Option<Frame> {
    let mut sync_active = false;
    let mut alternate_screen = false;
    let mut captured_cursor = (0_u16, 0_u16, grid.cols(), grid.rows());
    let mut captured_kitty_placements: Vec<u32> = Vec::new();
    let mut captured_kitty_uploads = Vec::new();
    let mut captured_kitty_cleared = false;
    let mut captured_kitty_offset = 0_i32;
    let mut captured_sub_row_px = 0.0_f32;
    let mut captured_password_input = false;
    let prev_overlay = overlay.clone();
    let capture_ok = pane.with_render_frame(force_full, |state, extras| {
        sync_active = state.modes.synchronized_output();
        alternate_screen = state.screen.is_alternate();
        captured_cursor = (state.cursor.x, state.cursor.y, state.cols, state.rows);
        captured_password_input = extras.password_input;
        let visibility = state.cursor.visibility;
        let cursor_flags =
            u32::from(visibility.in_viewport()) | (u32::from(visibility.is_visible()) << 1);
        let raw_cursor_style = match state.cursor.style {
            sigo_terminal_client::CursorStyle::Bar => 0,
            sigo_terminal_client::CursorStyle::Block => 1,
            sigo_terminal_client::CursorStyle::Underline => 2,
            sigo_terminal_client::CursorStyle::BlockHollow => 3,
        };
        let screen = packed::Screen {
            cols: state.cols,
            rows: state.rows,
            cursor_x: state.cursor.x,
            cursor_y: state.cursor.y,
            cursor_flags,
            cursor_style: raw_cursor_style,
            modes: state.modes.bits(),
        };
        let grid_resized = state.cols.max(1) != grid.cols() || state.rows.max(1) != grid.rows();
        packed::set_screen(grid, &screen);
        if force_full || state.full || grid_resized {
            for row in 0..state.rows {
                if let Some(cells) = state.row_cells(row) {
                    let extras_row = state.row_extras(row).unwrap_or(&[]);
                    let _ = packed::apply_packed_row(grid, row, cells, extras_row);
                }
            }
        } else {
            for &row in &state.dirty_rows {
                if let Some(cells) = state.row_cells(row) {
                    let extras_row = state.row_extras(row).unwrap_or(&[]);
                    let _ = packed::apply_packed_row(grid, row, cells, extras_row);
                }
            }
        }

        // Populate interactive overlay (selection, hovered link, search matches, scrollbar,
        // and native fractional sub-row scrollback).
        overlay.selection = extras.selection.map(|s| Span {
            start_row: s.start_row,
            start_col: s.start_col,
            end_row: s.end_row,
            end_col: s.end_col,
            rectangle: s.rectangle,
        });
        overlay.link = extras.hovered_link.as_ref().map(|link| LinkSpan {
            row: link.row,
            start_col: link.start_col,
            end_col: link.end_col,
        });
        overlay.set_match_spans(
            extras
                .search_matches
                .iter()
                .map(|m| Span {
                    start_row: m.start_row,
                    start_col: m.start_col,
                    end_row: m.end_row,
                    end_col: m.end_col,
                    rectangle: false,
                })
                .collect(),
            extras.active_search_match,
        );
        let (origin_x, origin_y) = (f32::from(padding.x), f32::from(padding.top));
        let viewport_w_css = f32_from_u32(viewport.width) / viewport.dpr;
        let viewport_h_css = f32_from_u32(viewport.height) / viewport.dpr;
        let total = extras.scrollback.total_rows;
        let len = extras.scrollback.visible_rows;
        overlay.scrollbar = if total > len && len > 0 {
            let max_offset = total - len;
            let track_top = 4.0_f32;
            let track_height = (viewport_h_css - 8.0).max(16.0);
            let ratio = (f32_from_u64(len) / f32_from_u64(total)).clamp(0.05, 1.0);
            let thumb_height = (track_height * ratio).max(24.0).min(track_height);
            let progress = (f32_from_u64(extras.scrollback.viewport_offset)
                / f32_from_u64(max_offset))
            .clamp(0.0, 1.0);
            let thumb_top = track_top + progress * (track_height - thumb_height);
            Some(Scrollbar {
                left: (viewport_w_css - 10.0).max(0.0) - origin_x,
                track_top: track_top - origin_y,
                track_height,
                thumb_top: thumb_top - origin_y,
                thumb_height,
                opacity: if extras.scrollback.at_bottom {
                    0.35
                } else {
                    1.0
                },
                scrolled: !extras.scrollback.at_bottom,
            })
        } else {
            None
        };
        let decoded_above = extras.above_row.as_ref().and_then(|above| {
            packed::decode_packed_cells(grid, above.cols, &above.cells, &above.extras).ok()
        });
        overlay.set_native_above_row(
            state.cols,
            decoded_above,
            extras.scrollback.sub_row * cell_height,
            cell_height,
        );
        captured_sub_row_px = overlay.scroll();
        if !overlay.same_cells(&prev_overlay) {
            grid.invalidate();
        }

        captured_kitty_placements = state.raw_placements.to_vec();
        captured_kitty_uploads.clone_from(&extras.kitty_uploads);
        captured_kitty_cleared = extras.kitty_cleared;
        captured_kitty_offset = extras.kitty_scroll_offset;
    });
    if capture_ok.is_err() {
        return None;
    }
    Some(Frame {
        sync_active,
        alternate_screen,
        captured_cursor,
        kitty: KittyFrame {
            placements: captured_kitty_placements,
            uploads: captured_kitty_uploads,
            cleared: captured_kitty_cleared,
            offset: captured_kitty_offset,
        },
        captured_sub_row_px,
        captured_password_input,
    })
}

impl Frame {
    pub(super) fn upload(
        &self,
        renderer: &mut GpuRenderer,
        kitty_frame: u32,
        cell_metrics: &Metrics,
        metrics_changed: bool,
    ) {
        if self.kitty.cleared {
            renderer.clear_kitty();
        }
        for upload in &self.kitty.uploads {
            renderer.set_kitty_image(
                upload.image_id,
                ImageStamp {
                    generation: upload.generation,
                    frame: kitty_frame,
                },
                upload.data.width,
                upload.data.height,
                &upload.data.rgba,
            );
        }
        renderer.set_kitty_placements(&self.kitty.placements, kitty_frame);
        renderer.set_kitty_offset(self.kitty.offset);
        renderer.upload_kitty(cell_metrics, metrics_changed);
        renderer.set_scroll(self.captured_sub_row_px);
    }
}
