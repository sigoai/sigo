//! Pure sans-IO pane drag-and-drop hit-testing, 8px hysteresis, and drop-highlight rectangle
//! calculation (Decision 0082, SIGO-1110).
//!
//! Zero async runtime, zero I/O, and no `unsafe`.

use alloc::string::String;
use alloc::vec::Vec;

use serde::{Deserialize, Serialize};

use crate::geometry::{MIN_PANE_SIZE, SolvedLayoutGeometry, StageRect, hit_test_pane};
use crate::model::MovePaneZone;

/// Minimum pointer travel in logical points before a header press becomes a pane drag
/// (Decision 0082).
pub const PANE_DRAG_START_THRESHOLD: f64 = 4.0;

/// Width/height in logical points of the outer layout-edge drop strip that takes priority over
/// individual pane drop zones (Decision 0082).
pub const OUTER_DROP_EDGE_BAND: f64 = 24.0;

/// Fraction of a target pane's width or height allocated to each of the four edge split strips
/// (Decision 0082).
pub const PANE_EDGE_DROP_FRACTION: f64 = 0.25;

/// Hysteresis margin in logical points required past a zone boundary before switching from the
/// active drop zone to a different zone (Decision 0082).
pub const DROP_ZONE_HYSTERESIS_PX: f64 = 8.0;

/// Visual inset in logical points between a target pane's edges and the drop highlight overlay
/// (`PaneCard.dc.html`, Decision 0082).
pub const DROP_OVERLAY_INSET: f64 = 6.0;

/// Target resolved from a pane drag pointer position.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PaneDropTarget {
    /// Insert across the full outer edge of the active tab's root split container.
    Outer { zone: MovePaneZone },
    /// Split or swap against a specific target pane inside the active tab.
    Pane {
        #[serde(rename = "paneId")]
        pane_id: String,
        zone: MovePaneZone,
    },
    /// Move the dragged pane into another existing tab in the same Space.
    Tab {
        #[serde(rename = "tabId")]
        tab_id: String,
    },
    /// Detach the dragged pane into a new tab in the same Space.
    TabBarEmpty,
}

/// Resolved drop zone along with its stage-local highlight overlay rectangle.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedDropZone {
    pub target: PaneDropTarget,
    pub highlight_rect: StageRect,
    pub is_swap: bool,
    pub is_outer: bool,
}

/// Cached bounding rectangle of a single tab capsule measured once at drag start.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedTabRect {
    pub tab_id: String,
    pub rect: StageRect,
}

/// Cached TabBar drop hit-test rectangles measured once when a pane drag starts.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabBarDropRects {
    pub bar_rect: StageRect,
    pub tabs: Vec<CachedTabRect>,
}

/// JSON request payload for cross-bridge synchronous drop-zone hit-testing.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneDropQuery {
    pub geometry: SolvedLayoutGeometry,
    pub source_pane_id: String,
    #[serde(default = "default_root_child_count")]
    pub root_child_count: usize,
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub previous: Option<PaneDropTarget>,
}

const fn default_root_child_count() -> usize {
    2
}

/// Returns `true` when pointer movement from `(start_x, start_y)` to `(cur_x, cur_y)` meets or
/// exceeds [`PANE_DRAG_START_THRESHOLD`] (4px).
#[must_use]
pub fn drag_exceeds_threshold(start_x: f64, start_y: f64, cur_x: f64, cur_y: f64) -> bool {
    let dx = cur_x - start_x;
    let dy = cur_y - start_y;
    (dx * dx + dy * dy).sqrt() >= PANE_DRAG_START_THRESHOLD
}

/// Resolves the active stage drop zone for a dragged pane at stage-local `(x, y)` with 8px
/// hysteresis relative to `previous`.
///
/// Priority order (Decision 0082):
/// 1. Outer 24px layout edge strip (Left, Right, Top, Bottom) — whole-row / whole-column insert.
/// 2. Target pane 25% four-edge split zones — degrades to `Center` (swap) if splitting would make
///    either half narrower/shorter than [`MIN_PANE_SIZE`] (96px).
/// 3. Target pane center — full-pane swap.
///
/// Returns `None` when `(x, y)` is outside the stage or over `source_pane_id` (outside the outer
/// edge strip).
#[must_use]
pub fn resolve_pane_drop_zone(
    geometry: &SolvedLayoutGeometry,
    source_pane_id: &str,
    root_child_count: usize,
    x: f64,
    y: f64,
    previous: Option<&PaneDropTarget>,
) -> Option<ResolvedDropZone> {
    if !geometry.stage.is_valid() {
        return None;
    }
    let stage_bounds = StageRect::new(0.0, 0.0, geometry.stage.width, geometry.stage.height);
    if !stage_bounds.contains(x, y) {
        return None;
    }

    // Need at least 2 visible panes to rearrange.
    let visible_count = geometry.panes.iter().filter(|p| p.visible).count();
    if visible_count < 2 {
        return None;
    }

    // Priority 1: outer 24px layout-edge band (with 8px hysteresis when already on an outer edge).
    if let Some(outer_zone) = resolve_outer_edge(geometry, x, y, previous) {
        let target = PaneDropTarget::Outer { zone: outer_zone };
        let highlight_rect = compute_drop_highlight_rect(geometry, root_child_count, &target)?;
        return Some(ResolvedDropZone {
            target,
            highlight_rect,
            is_swap: false,
            is_outer: true,
        });
    }

    // Priority 2 & 3: hit target pane.
    let target_pane = hit_test_pane(geometry, x, y)?;
    if target_pane.pane_id == source_pane_id {
        return None;
    }

    let zone = resolve_pane_zone(
        target_pane.rect,
        geometry.gap,
        x,
        y,
        previous.and_then(|prev| match prev {
            PaneDropTarget::Pane { pane_id, zone } if pane_id == &target_pane.pane_id => {
                Some(*zone)
            }
            _ => None,
        }),
    );

    let target = PaneDropTarget::Pane {
        pane_id: target_pane.pane_id.clone(),
        zone,
    };
    let highlight_rect = compute_drop_highlight_rect(geometry, root_child_count, &target)?;
    Some(ResolvedDropZone {
        target,
        highlight_rect,
        is_swap: zone == MovePaneZone::Center,
        is_outer: false,
    })
}

/// Resolves a pane drag target over the TabBar using rectangles measured once at drag start.
#[must_use]
pub fn resolve_tab_bar_drop_target(
    tab_bar: &TabBarDropRects,
    source_tab_id: &str,
    x: f64,
    y: f64,
) -> Option<PaneDropTarget> {
    for tab in &tab_bar.tabs {
        if tab.rect.contains(x, y) {
            if tab.tab_id == source_tab_id {
                return None;
            }
            return Some(PaneDropTarget::Tab {
                tab_id: tab.tab_id.clone(),
            });
        }
    }
    if tab_bar.bar_rect.contains(x, y) {
        return Some(PaneDropTarget::TabBarEmpty);
    }
    None
}

/// Computes the exact stage-local highlight rectangle for `target` matching `PaneCard.dc.html` and
/// Decision 0082.
#[must_use]
pub fn compute_drop_highlight_rect(
    geometry: &SolvedLayoutGeometry,
    root_child_count: usize,
    target: &PaneDropTarget,
) -> Option<StageRect> {
    match target {
        PaneDropTarget::Outer { zone } => {
            if !geometry.stage.is_valid() {
                return None;
            }
            let w = geometry.stage.width;
            let h = geometry.stage.height;
            let share =
                1.0 / f64::from(u32::try_from(root_child_count.max(1) + 1).unwrap_or(u32::MAX));
            match zone {
                MovePaneZone::Left => {
                    let band_w = (w * share).clamp(MIN_PANE_SIZE.min(w * 0.5), w * 0.5);
                    Some(StageRect::new(0.0, 0.0, band_w, h))
                }
                MovePaneZone::Right => {
                    let band_w = (w * share).clamp(MIN_PANE_SIZE.min(w * 0.5), w * 0.5);
                    Some(StageRect::new(w - band_w, 0.0, band_w, h))
                }
                MovePaneZone::Top => {
                    let band_h = (h * share).clamp(MIN_PANE_SIZE.min(h * 0.5), h * 0.5);
                    Some(StageRect::new(0.0, 0.0, w, band_h))
                }
                MovePaneZone::Bottom => {
                    let band_h = (h * share).clamp(MIN_PANE_SIZE.min(h * 0.5), h * 0.5);
                    Some(StageRect::new(0.0, h - band_h, w, band_h))
                }
                MovePaneZone::Center => None,
            }
        }
        PaneDropTarget::Pane { pane_id, zone } => {
            let pane = geometry.pane(pane_id)?;
            if !pane.visible {
                return None;
            }
            let r = pane.rect;
            let inset = DROP_OVERLAY_INSET;
            let inner_w = (r.width - inset * 2.0).max(0.0);
            let inner_h = (r.height - inset * 2.0).max(0.0);
            let half_w = (r.width * 0.5 - inset * 1.5).max(0.0);
            let half_h = (r.height * 0.5 - inset * 1.5).max(0.0);

            match zone {
                MovePaneZone::Center => {
                    Some(StageRect::new(r.x + inset, r.y + inset, inner_w, inner_h))
                }
                MovePaneZone::Left => {
                    Some(StageRect::new(r.x + inset, r.y + inset, half_w, inner_h))
                }
                MovePaneZone::Right => Some(StageRect::new(
                    r.right() - inset - half_w,
                    r.y + inset,
                    half_w,
                    inner_h,
                )),
                MovePaneZone::Top => {
                    Some(StageRect::new(r.x + inset, r.y + inset, inner_w, half_h))
                }
                MovePaneZone::Bottom => Some(StageRect::new(
                    r.x + inset,
                    r.bottom() - inset - half_h,
                    inner_w,
                    half_h,
                )),
            }
        }
        PaneDropTarget::Tab { .. } | PaneDropTarget::TabBarEmpty => None,
    }
}

fn resolve_outer_edge(
    geometry: &SolvedLayoutGeometry,
    x: f64,
    y: f64,
    previous: Option<&PaneDropTarget>,
) -> Option<MovePaneZone> {
    let w = geometry.stage.width;
    let h = geometry.stage.height;
    let distances = [
        (MovePaneZone::Left, x),
        (MovePaneZone::Right, w - x),
        (MovePaneZone::Top, y),
        (MovePaneZone::Bottom, h - y),
    ];

    // If pointer is strictly inside another outer edge's base 24px band and closer than the
    // previous outer edge, allow corner transition; otherwise hold the previous outer edge while
    // within 24px + 8px = 32px.
    if let Some(PaneDropTarget::Outer { zone: prev_zone }) = previous {
        let prev_dist = distances
            .iter()
            .find(|(z, _)| z == prev_zone)
            .map_or(f64::INFINITY, |(_, d)| *d);

        let strictly_closer_fresh = distances
            .iter()
            .filter(|(z, d)| {
                z != prev_zone
                    && *d <= OUTER_DROP_EDGE_BAND
                    && *d + DROP_ZONE_HYSTERESIS_PX < prev_dist
            })
            .min_by(|a, b| a.1.total_cmp(&b.1));

        if let Some((zone, _)) = strictly_closer_fresh {
            return Some(*zone);
        }

        if prev_dist <= OUTER_DROP_EDGE_BAND + DROP_ZONE_HYSTERESIS_PX {
            return Some(*prev_zone);
        }
    }

    distances
        .into_iter()
        .filter(|(_, d)| *d <= OUTER_DROP_EDGE_BAND)
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(zone, _)| zone)
}

fn resolve_pane_zone(
    rect: StageRect,
    gap: f64,
    x: f64,
    y: f64,
    previous_zone: Option<MovePaneZone>,
) -> MovePaneZone {
    let local_x = (x - rect.x).clamp(0.0, rect.width);
    let local_y = (y - rect.y).clamp(0.0, rect.height);

    let can_split_h = (rect.width - gap) * 0.5 >= MIN_PANE_SIZE;
    let can_split_v = (rect.height - gap) * 0.5 >= MIN_PANE_SIZE;

    let edge_w = rect.width * PANE_EDGE_DROP_FRACTION;
    let edge_h = rect.height * PANE_EDGE_DROP_FRACTION;

    // 8px hysteresis: keep previous zone if pointer has not crossed more than 8px past its edge.
    if let Some(prev) = previous_zone {
        let holds = match prev {
            MovePaneZone::Left => can_split_h && local_x <= edge_w + DROP_ZONE_HYSTERESIS_PX,
            MovePaneZone::Right => {
                can_split_h && local_x >= rect.width - edge_w - DROP_ZONE_HYSTERESIS_PX
            }
            MovePaneZone::Top => can_split_v && local_y <= edge_h + DROP_ZONE_HYSTERESIS_PX,
            MovePaneZone::Bottom => {
                can_split_v && local_y >= rect.height - edge_h - DROP_ZONE_HYSTERESIS_PX
            }
            MovePaneZone::Center => {
                let h_ok = !can_split_h
                    || (local_x >= edge_w - DROP_ZONE_HYSTERESIS_PX
                        && local_x <= rect.width - edge_w + DROP_ZONE_HYSTERESIS_PX);
                let v_ok = !can_split_v
                    || (local_y >= edge_h - DROP_ZONE_HYSTERESIS_PX
                        && local_y <= rect.height - edge_h + DROP_ZONE_HYSTERESIS_PX);
                h_ok && v_ok
            }
        };
        if holds {
            return prev;
        }
    }

    // Fresh zone evaluation: pick the deepest allowed edge within its 25% strip, else Center.
    let mut best: Option<(MovePaneZone, f64)> = None;
    let mut consider = |zone: MovePaneZone, norm_dist: f64| {
        if best.is_none_or(|(_, d)| norm_dist < d) {
            best = Some((zone, norm_dist));
        }
    };

    if can_split_h && edge_w > 0.0 {
        if local_x < edge_w {
            consider(MovePaneZone::Left, local_x / edge_w);
        } else if local_x > rect.width - edge_w {
            consider(MovePaneZone::Right, (rect.width - local_x) / edge_w);
        }
    }

    if can_split_v && edge_h > 0.0 {
        if local_y < edge_h {
            consider(MovePaneZone::Top, local_y / edge_h);
        } else if local_y > rect.height - edge_h {
            consider(MovePaneZone::Bottom, (rect.height - local_y) / edge_h);
        }
    }

    best.map_or(MovePaneZone::Center, |(zone, _)| zone)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::{StageSize, solve_layout_geometry};
    use crate::model::{PaneContent, PaneNode, SplitAxis, SplitNode};

    fn leaf(id: &str, weight: f64) -> SplitNode {
        SplitNode::Pane(PaneNode {
            id: id.to_owned(),
            title: None,
            weight,
            content: PaneContent::Terminal {
                terminal_id: format!("t-{id}"),
            },
        })
    }

    fn two_pane_row(stage_w: f64, stage_h: f64) -> SolvedLayoutGeometry {
        let root = SplitNode::Split {
            id: "row-0".to_owned(),
            axis: SplitAxis::Row,
            title: None,
            weight: 1.0,
            children: vec![leaf("p1", 1.0), leaf("p2", 1.0)],
        };
        solve_layout_geometry(&root, StageSize::new(stage_w, stage_h), None)
    }

    #[test]
    fn drag_threshold_requires_4px_movement() {
        assert!(!drag_exceeds_threshold(10.0, 10.0, 13.9, 10.0));
        assert!(!drag_exceeds_threshold(10.0, 10.0, 12.0, 12.0)); // ~2.83px
        assert!(drag_exceeds_threshold(10.0, 10.0, 14.0, 10.0));
        assert!(drag_exceeds_threshold(10.0, 10.0, 13.0, 13.0)); // ~4.24px
    }

    #[test]
    fn outer_24px_edges_take_priority_over_pane_zones_on_all_four_sides() {
        let geom = two_pane_row(1006.0, 600.0);

        let left = resolve_pane_drop_zone(&geom, "p1", 2, 12.0, 300.0, None).unwrap();
        assert_eq!(
            left.target,
            PaneDropTarget::Outer {
                zone: MovePaneZone::Left
            }
        );
        assert!(left.is_outer);
        assert!(!left.is_swap);
        assert!((left.highlight_rect.x - 0.0).abs() < 1e-6);
        assert!((left.highlight_rect.width - 1006.0 / 3.0).abs() < 1e-6);

        let right = resolve_pane_drop_zone(&geom, "p1", 2, 995.0, 300.0, None).unwrap();
        assert_eq!(
            right.target,
            PaneDropTarget::Outer {
                zone: MovePaneZone::Right
            }
        );
        assert!(right.is_outer);

        let top = resolve_pane_drop_zone(&geom, "p1", 2, 700.0, 10.0, None).unwrap();
        assert_eq!(
            top.target,
            PaneDropTarget::Outer {
                zone: MovePaneZone::Top
            }
        );
        assert!((top.highlight_rect.height - 200.0).abs() < 1e-6);

        let bottom = resolve_pane_drop_zone(&geom, "p1", 2, 700.0, 585.0, None).unwrap();
        assert_eq!(
            bottom.target,
            PaneDropTarget::Outer {
                zone: MovePaneZone::Bottom
            }
        );
        assert!((bottom.highlight_rect.y - 400.0).abs() < 1e-6);
    }

    #[test]
    fn target_pane_25_percent_edges_and_center_swap() {
        let geom = two_pane_row(1006.0, 600.0);
        // p2 rect is x=506..1006 (w=500, 25%=125), y=0..600 (h=600, 25%=150).

        let left = resolve_pane_drop_zone(&geom, "p1", 2, 506.0 + 40.0, 300.0, None).unwrap();
        assert_eq!(
            left.target,
            PaneDropTarget::Pane {
                pane_id: "p2".to_owned(),
                zone: MovePaneZone::Left
            }
        );
        assert!(!left.is_swap);
        assert!((left.highlight_rect.width - (250.0 - 9.0)).abs() < 1e-6);

        let right = resolve_pane_drop_zone(&geom, "p1", 2, 1006.0 - 40.0, 300.0, None).unwrap();
        assert_eq!(
            right.target,
            PaneDropTarget::Pane {
                pane_id: "p2".to_owned(),
                zone: MovePaneZone::Right
            }
        );

        let top = resolve_pane_drop_zone(&geom, "p1", 2, 756.0, 60.0, None).unwrap();
        assert_eq!(
            top.target,
            PaneDropTarget::Pane {
                pane_id: "p2".to_owned(),
                zone: MovePaneZone::Top
            }
        );

        let bottom = resolve_pane_drop_zone(&geom, "p1", 2, 756.0, 540.0, None).unwrap();
        assert_eq!(
            bottom.target,
            PaneDropTarget::Pane {
                pane_id: "p2".to_owned(),
                zone: MovePaneZone::Bottom
            }
        );

        let center = resolve_pane_drop_zone(&geom, "p1", 2, 756.0, 300.0, None).unwrap();
        assert_eq!(
            center.target,
            PaneDropTarget::Pane {
                pane_id: "p2".to_owned(),
                zone: MovePaneZone::Center
            }
        );
        assert!(center.is_swap);
        assert_eq!(
            center.highlight_rect,
            StageRect::new(512.0, 6.0, 488.0, 588.0)
        );
    }

    #[test]
    fn splits_smaller_than_96px_degrade_to_center_swap() {
        // Stage width 366 => each pane is 180px wide. (180 - 6)/2 = 87px < 96px -> no H split.
        // Stage height 180 => (180 - 6)/2 = 87px < 96px -> no V split.
        let geom = two_pane_row(366.0, 180.0);
        // p2 rect is x=186..366 (w=180), y=0..180 (h=180).
        // Point near p2's left edge (outside outer 24px band): x=200, y=90.
        let res = resolve_pane_drop_zone(&geom, "p1", 2, 200.0, 90.0, None).unwrap();
        assert_eq!(
            res.target,
            PaneDropTarget::Pane {
                pane_id: "p2".to_owned(),
                zone: MovePaneZone::Center
            }
        );
        assert!(res.is_swap);

        // Point near p2's top edge (outside outer 24px band): x=276, y=30.
        let res_top = resolve_pane_drop_zone(&geom, "p1", 2, 276.0, 30.0, None).unwrap();
        assert_eq!(
            res_top.target,
            PaneDropTarget::Pane {
                pane_id: "p2".to_owned(),
                zone: MovePaneZone::Center
            }
        );
    }

    #[test]
    fn hysteresis_8px_prevents_flicker_across_pane_zone_boundary() {
        let geom = two_pane_row(1006.0, 600.0);
        // p2 rect: x=506..1006 (w=500), left 25% boundary is at x = 506 + 125 = 631.
        let initial = resolve_pane_drop_zone(&geom, "p1", 2, 620.0, 300.0, None).unwrap();
        assert_eq!(
            initial.target,
            PaneDropTarget::Pane {
                pane_id: "p2".to_owned(),
                zone: MovePaneZone::Left
            }
        );

        // Move 7px past boundary (x=638) -> stays Left due to 8px hysteresis.
        let sticky =
            resolve_pane_drop_zone(&geom, "p1", 2, 638.0, 300.0, Some(&initial.target)).unwrap();
        assert_eq!(sticky.target, initial.target);

        // Move 9px past boundary (x=640) -> transitions to Center.
        let switched =
            resolve_pane_drop_zone(&geom, "p1", 2, 640.0, 300.0, Some(&initial.target)).unwrap();
        assert_eq!(
            switched.target,
            PaneDropTarget::Pane {
                pane_id: "p2".to_owned(),
                zone: MovePaneZone::Center
            }
        );

        // Moving back 7px into Left strip (x=624) -> stays Center due to 8px hysteresis.
        let sticky_center =
            resolve_pane_drop_zone(&geom, "p1", 2, 624.0, 300.0, Some(&switched.target)).unwrap();
        assert_eq!(sticky_center.target, switched.target);

        // Moving back 9px into Left strip (x=622) -> transitions back to Left.
        let back_left =
            resolve_pane_drop_zone(&geom, "p1", 2, 622.0, 300.0, Some(&switched.target)).unwrap();
        assert_eq!(back_left.target, initial.target);
    }

    #[test]
    fn hysteresis_8px_holds_outer_edge_until_past_32px() {
        let geom = two_pane_row(1006.0, 600.0);
        let initial = resolve_pane_drop_zone(&geom, "p1", 2, 750.0, 20.0, None).unwrap();
        assert_eq!(
            initial.target,
            PaneDropTarget::Outer {
                zone: MovePaneZone::Top
            }
        );

        // y=31 is within 24 + 8 = 32px -> stays Outer Top.
        let sticky =
            resolve_pane_drop_zone(&geom, "p1", 2, 750.0, 31.0, Some(&initial.target)).unwrap();
        assert_eq!(sticky.target, initial.target);

        // y=33 exceeds 32px -> switches to p2 Top.
        let switched =
            resolve_pane_drop_zone(&geom, "p1", 2, 750.0, 33.0, Some(&initial.target)).unwrap();
        assert_eq!(
            switched.target,
            PaneDropTarget::Pane {
                pane_id: "p2".to_owned(),
                zone: MovePaneZone::Top
            }
        );
    }

    #[test]
    fn dropping_on_source_pane_or_single_pane_returns_none() {
        let geom = two_pane_row(1006.0, 600.0);
        // Inside p1 (source pane), outside outer 24px edges.
        assert!(resolve_pane_drop_zone(&geom, "p1", 2, 250.0, 300.0, None).is_none());

        // Single-pane layout disables drag drop.
        let single = solve_layout_geometry(&leaf("p1", 1.0), StageSize::new(1000.0, 600.0), None);
        assert!(resolve_pane_drop_zone(&single, "p1", 1, 10.0, 300.0, None).is_none());
    }

    #[test]
    fn tab_bar_cached_rects_hit_target_tab_and_empty_area() {
        let tab_bar = TabBarDropRects {
            bar_rect: StageRect::new(0.0, 0.0, 800.0, 32.0),
            tabs: vec![
                CachedTabRect {
                    tab_id: "t1".to_owned(),
                    rect: StageRect::new(0.0, 0.0, 180.0, 32.0),
                },
                CachedTabRect {
                    tab_id: "t2".to_owned(),
                    rect: StageRect::new(184.0, 0.0, 180.0, 32.0),
                },
            ],
        };

        // Hitting source tab returns None.
        assert_eq!(
            resolve_tab_bar_drop_target(&tab_bar, "t1", 80.0, 16.0),
            None
        );

        // Hitting another tab moves pane to that tab.
        assert_eq!(
            resolve_tab_bar_drop_target(&tab_bar, "t1", 240.0, 16.0),
            Some(PaneDropTarget::Tab {
                tab_id: "t2".to_owned()
            })
        );

        // Hitting blank area after tabs detaches pane to a new tab.
        assert_eq!(
            resolve_tab_bar_drop_target(&tab_bar, "t1", 500.0, 16.0),
            Some(PaneDropTarget::TabBarEmpty)
        );

        // Outside TabBar returns None.
        assert_eq!(
            resolve_tab_bar_drop_target(&tab_bar, "t1", 500.0, 50.0),
            None
        );
    }
}
