//! Pane viewport measurement and the PTY grid resize boundary.

use super::{FrameMetrics, GlyphFontMetrics, GridPadding, PaneRenderShared, PaneViewport};
use crate::numeric::saturating_u32;
use sigo_terminal_client::{GridSize, TerminalPane};
use sigo_terminal_renderer::scene::Metrics;
use sigo_terminal_renderer::shared_atlas::{GlyphAtlasKey, measure_cell_metrics};
use std::sync::atomic::Ordering;

pub(super) struct FrameGeometry {
    pub(super) viewport: PaneViewport,
    pub(super) padding: GridPadding,
    pub(super) cell_metrics: Metrics,
    pub(super) metrics_changed: bool,
    pub(super) viewport_changed: bool,
    pub(super) viewport_generation: u64,
    pub(super) atlas_key: GlyphAtlasKey,
    pub(super) glyph_metrics: GlyphFontMetrics,
    pub(super) inset_top: u32,
}

pub(super) fn measure(
    shared: &PaneRenderShared,
    pane: &TerminalPane,
    metrics_sink: &dyn FrameMetrics,
    last_metrics: &mut Option<Metrics>,
    last_target: &mut Option<(GridSize, u16, u16)>,
) -> Option<FrameGeometry> {
    let viewport_generation = shared.viewport_generation.load(Ordering::Acquire);
    let viewport_changed =
        viewport_generation != shared.rendered_viewport_generation.load(Ordering::Acquire);
    let width = shared.width.load(Ordering::Acquire);
    let height = shared.height.load(Ordering::Acquire);
    if width == 0 || height == 0 {
        return None;
    }
    let dpr = f32::from_bits(shared.scale_bits.load(Ordering::Acquire)).max(1.0);
    let live_font = pane.font();
    let cell_metrics = measure_cell_metrics(&live_font.family, live_font.size_px, dpr);
    shared.set_cell_metrics(cell_metrics.cell_width, cell_metrics.cell_height);
    let metrics_changed = *last_metrics != Some(cell_metrics);
    *last_metrics = Some(cell_metrics);

    let (cell_w_px, cell_h_px) = cell_metrics.slot();
    let glyph_metrics = GlyphFontMetrics {
        size_px: live_font.size_px * cell_metrics.dpr,
        baseline_px: cell_metrics.baseline * cell_metrics.dpr,
        cell_w_px,
        row_h_px: cell_h_px,
    };
    let (cell_width, cell_height) = cell_metrics.device_cell();
    let padding = shared.padding();
    let device = |points: u16| saturating_u32(f64::from((f32::from(points) * dpr).round()));
    let (inset_x, inset_top) = (device(padding.x), device(padding.top));
    let viewport = PaneViewport {
        width,
        height,
        insets: (
            inset_x.saturating_mul(2),
            inset_top.saturating_add(device(padding.bottom)),
        ),
        cell: (cell_width, cell_height),
        cell_px: (cell_w_px, cell_h_px),
        dpr,
    };
    metrics_sink.record_viewport(viewport);
    let grid_target = viewport.grid();
    let divider_locked = shared.ports.pane().is_some_and(|port| port.fit_locked());
    let target = (grid_target, cell_w_px, cell_h_px);
    // A divider preview owns the viewport until it commits.
    if !divider_locked && *last_target != Some(target) {
        // The first grid mounts the pane; while it observes, a grid only sizes its next take.
        pane.resize(grid_target.cols, grid_target.rows, cell_w_px, cell_h_px);
        *last_target = Some(target);
    }

    Some(FrameGeometry {
        viewport,
        padding,
        cell_metrics,
        metrics_changed,
        viewport_changed,
        viewport_generation,
        atlas_key: GlyphAtlasKey::new(&live_font.family, live_font.size_px, cell_metrics),
        glyph_metrics,
        inset_top,
    })
}
