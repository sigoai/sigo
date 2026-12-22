//! Pure sans-IO flat pane stage geometry solver (ADR-0087 section 4, SIGO-1117).
//!
//! Solves a `SplitNode` tree into flat, absolutely-positioned pane and divider rectangles with
//! canonical gaps (6px for <= 4 panes, 4px for > 4 panes; Decisions 0022 & 0084), minimum pane
//! sizes (96px; Decision 0082), and Zoom support (hiding siblings without unmounting them).
//!
//! Shared as the single source of truth by:
//! - flat pane stage rendering (TSX + native `sigo.divider` AppKit live-resize frames),
//! - PTY presize calculations,
//! - divider hit-testing, and
//! - pane drag drop-zone hit-testing (SIGO-1110).

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use serde::{Deserialize, Serialize};

use crate::model::{PaneNode, SplitAxis, SplitNode, normalize_weight};

/// Gap in points between adjacent panes when the active tab has `<= 4` panes (Decision 0022).
pub const STANDARD_PANE_GAP: f64 = 6.0;

/// Compact gap in points between adjacent panes when the active tab has `> 4` panes (Decision 0084).
pub const COMPACT_PANE_GAP: f64 = 4.0;

/// Active pane count above which [`COMPACT_PANE_GAP`] applies.
pub const COMPACT_GAP_PANE_THRESHOLD: usize = 4;

/// Minimum width and height in points for a visible pane whenever the stage can accommodate it
/// (Decision 0082).
pub const MIN_PANE_SIZE: f64 = 96.0;

/// Stage viewport dimensions in points.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StageSize {
    pub width: f64,
    pub height: f64,
}

impl StageSize {
    #[must_use]
    pub const fn new(width: f64, height: f64) -> Self {
        Self { width, height }
    }

    #[must_use]
    pub fn is_valid(self) -> bool {
        self.width.is_finite() && self.height.is_finite() && self.width > 0.0 && self.height > 0.0
    }
}

/// Axis-aligned rectangle in stage-local points (`(0, 0)` at top-left).
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StageRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl StageRect {
    #[must_use]
    pub const fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    #[must_use]
    pub fn right(self) -> f64 {
        self.x + self.width
    }

    #[must_use]
    pub fn bottom(self) -> f64 {
        self.y + self.height
    }

    #[must_use]
    pub fn area(self) -> f64 {
        self.width.max(0.0) * self.height.max(0.0)
    }

    #[must_use]
    pub fn contains(self, x: f64, y: f64) -> bool {
        x >= self.x && x <= self.right() && y >= self.y && y <= self.bottom()
    }
}

/// Solved flat-stage placement for one leaf pane.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SolvedPaneRect {
    pub pane_id: String,
    pub rect: StageRect,
    pub visible: bool,
    pub zoomed: bool,
}

/// Solved flat-stage placement for one split divider handle.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SolvedDividerRect {
    pub split_id: String,
    pub axis: SplitAxis,
    pub divider_index: usize,
    pub rect: StageRect,
    /// Usable extent in points of the parent split container along `axis` (excluding gaps).
    pub container_extent: f64,
}

/// Complete flat-stage geometry solved from a tab's `SplitNode` tree.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SolvedLayoutGeometry {
    pub stage: StageSize,
    pub gap: f64,
    pub panes: Vec<SolvedPaneRect>,
    pub dividers: Vec<SolvedDividerRect>,
}

impl SolvedLayoutGeometry {
    /// Looks up a solved pane rectangle by `pane_id`.
    #[must_use]
    pub fn pane(&self, pane_id: &str) -> Option<&SolvedPaneRect> {
        self.panes.iter().find(|entry| entry.pane_id == pane_id)
    }

    /// Looks up a solved divider rectangle by `(split_id, divider_index)`.
    #[must_use]
    pub fn divider(&self, split_id: &str, divider_index: usize) -> Option<&SolvedDividerRect> {
        self.dividers
            .iter()
            .find(|entry| entry.split_id == split_id && entry.divider_index == divider_index)
    }
}

/// Returns the canonical inter-pane gap for `pane_count`.
#[must_use]
pub const fn pane_gap_for_count(pane_count: usize) -> f64 {
    if pane_count > COMPACT_GAP_PANE_THRESHOLD {
        COMPACT_PANE_GAP
    } else {
        STANDARD_PANE_GAP
    }
}

/// Computes the minimum stage width and height needed for every leaf pane in `root` to satisfy
/// [`MIN_PANE_SIZE`] along both axes with `gap` between split children.
#[must_use]
pub fn minimum_stage_size(root: &SplitNode, gap: f64) -> StageSize {
    let (w, h) = subtree_min_size(root, gap.max(0.0));
    StageSize::new(w, h)
}

/// Solves `root` into flat pane and divider rectangles for `stage`, respecting gaps, minimum pane
/// size, and optional `zoomed_pane_id`.
#[must_use]
pub fn solve_layout_geometry(
    root: &SplitNode,
    stage: StageSize,
    zoomed_pane_id: Option<&str>,
) -> SolvedLayoutGeometry {
    solve_layout_geometry_with_overrides(root, stage, zoomed_pane_id, None)
}

/// Like [`solve_layout_geometry`], with optional live divider-drag preview weights
/// `(split_id, &[(child_id, weight)])` applied without mutating `root`.
#[must_use]
pub fn solve_layout_geometry_with_overrides(
    root: &SplitNode,
    stage: StageSize,
    zoomed_pane_id: Option<&str>,
    live_drag: Option<(&str, &[(String, f64)])>,
) -> SolvedLayoutGeometry {
    let mut leaves: Vec<&PaneNode> = Vec::new();
    root.collect_panes(&mut leaves);
    let pane_count = leaves.len();
    let gap = pane_gap_for_count(pane_count);

    if pane_count == 0 || !stage.is_valid() {
        return SolvedLayoutGeometry {
            stage,
            gap,
            panes: Vec::new(),
            dividers: Vec::new(),
        };
    }

    let bounds = StageRect::new(0.0, 0.0, stage.width, stage.height);
    let mut panes = Vec::with_capacity(pane_count);
    let mut dividers = Vec::new();
    solve_node(root, bounds, gap, live_drag, &mut panes, &mut dividers);

    if let Some(zid) = zoomed_pane_id
        && panes.iter().any(|entry| entry.pane_id == zid)
    {
        for entry in &mut panes {
            if entry.pane_id == zid {
                entry.rect = bounds;
                entry.visible = true;
                entry.zoomed = true;
            } else {
                entry.visible = false;
                entry.zoomed = false;
            }
        }
        dividers.clear();
    }

    SolvedLayoutGeometry {
        stage,
        gap,
        panes,
        dividers,
    }
}

/// Finds the divider hit by stage-local `(x, y)` expanded by `hit_slop` points on all sides.
#[must_use]
pub fn hit_test_divider(
    geometry: &SolvedLayoutGeometry,
    x: f64,
    y: f64,
    hit_slop: f64,
) -> Option<&SolvedDividerRect> {
    let slop = hit_slop.max(0.0);
    geometry.dividers.iter().find(|div| {
        let expanded = StageRect::new(
            div.rect.x - slop,
            div.rect.y - slop,
            div.rect.width + slop * 2.0,
            div.rect.height + slop * 2.0,
        );
        expanded.contains(x, y)
    })
}

/// Finds the visible pane hit by stage-local `(x, y)`.
#[must_use]
pub fn hit_test_pane(geometry: &SolvedLayoutGeometry, x: f64, y: f64) -> Option<&SolvedPaneRect> {
    geometry
        .panes
        .iter()
        .find(|pane| pane.visible && pane.rect.contains(x, y))
}

/// Derives a pane's target PTY `(cols, rows)` from its solved stage rectangle relative to a
/// stage-wide grid budget `(total_cols, total_rows)`.
#[must_use]
pub fn presize_grid_from_rect(
    rect: StageRect,
    stage: StageSize,
    total_cols: u16,
    total_rows: u16,
) -> (u16, u16) {
    if !stage.is_valid() {
        return (total_cols.max(20), total_rows.max(8));
    }
    let width_frac = (rect.width / stage.width).clamp(0.0, 1.0);
    let height_frac = (rect.height / stage.height).clamp(0.0, 1.0);
    let cols = saturating_u16((f64::from(total_cols) * width_frac).round()).max(20);
    let rows = saturating_u16((f64::from(total_rows) * height_frac).round()).max(8);
    (cols, rows)
}

/// `value` as `u16`, saturating at the bounds; NaN becomes 0.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "float-to-int `as` saturates and maps NaN to 0; callers pass a grid size scaled by a fraction in [0, 1]"
)]
fn saturating_u16(value: f64) -> u16 {
    value as u16
}

fn contains_leaf(node: &SplitNode) -> bool {
    match node {
        SplitNode::Pane(_) => true,
        SplitNode::Split { children, .. } => children.iter().any(contains_leaf),
        SplitNode::Unknown { .. } => false,
    }
}

fn subtree_min_size(node: &SplitNode, gap: f64) -> (f64, f64) {
    match node {
        SplitNode::Pane(_) => (MIN_PANE_SIZE, MIN_PANE_SIZE),
        SplitNode::Unknown { .. } => (0.0, 0.0),
        SplitNode::Split { axis, children, .. } => {
            let valid: Vec<&SplitNode> = children.iter().filter(|c| contains_leaf(c)).collect();
            if valid.is_empty() {
                return (0.0, 0.0);
            }
            if let [only] = valid.as_slice() {
                return subtree_min_size(only, gap);
            }
            let gap_total = gap * f64::from(u32::try_from(valid.len() - 1).unwrap_or(u32::MAX));
            match axis {
                SplitAxis::Row => {
                    let mut sum_w = gap_total;
                    let mut max_h: f64 = 0.0;
                    for child in valid {
                        let (cw, ch) = subtree_min_size(child, gap);
                        sum_w += cw;
                        max_h = max_h.max(ch);
                    }
                    (sum_w, max_h)
                }
                SplitAxis::Column => {
                    let mut max_w: f64 = 0.0;
                    let mut sum_h = gap_total;
                    for child in valid {
                        let (cw, ch) = subtree_min_size(child, gap);
                        max_w = max_w.max(cw);
                        sum_h += ch;
                    }
                    (max_w, sum_h)
                }
            }
        }
    }
}

fn child_weight(
    split_id: &str,
    child: &SplitNode,
    live_drag: Option<(&str, &[(String, f64)])>,
) -> f64 {
    if let Some((drag_split_id, overrides)) = live_drag
        && drag_split_id == split_id
        && let Some((_, w)) = overrides.iter().find(|(id, _)| id == child.id())
    {
        return normalize_weight(*w);
    }
    normalize_weight(child.weight())
}

/// Distributes `usable` across `weights.len()` children while honoring `min_extents[i]` whenever
/// `sum(min_extents) <= usable`. Guarantees `sum(out) == usable` (up to floating-point precision)
/// and every entry is non-negative.
fn distribute_extents(weights: &[f64], min_extents: &[f64], usable: f64) -> Vec<f64> {
    let n = weights.len();
    if n == 0 {
        return Vec::new();
    }
    if n == 1 {
        return vec![usable.max(0.0)];
    }

    let usable = usable.max(0.0);
    let min_sum: f64 = min_extents.iter().sum();

    let mut sizes = vec![0.0; n];
    if min_sum > usable + 1e-9 {
        // Container is smaller than the sum of minimum sizes: scale proportionally to minimums
        // (falling back to weights if minimums are zero) so children tile `usable` without overlap.
        let denom = if min_sum > f64::EPSILON {
            min_sum
        } else {
            weights.iter().sum::<f64>().max(f64::EPSILON)
        };
        let mut allocated = 0.0;
        for (i, (size, (&min_extent, &weight))) in sizes
            .iter_mut()
            .zip(min_extents.iter().zip(weights))
            .enumerate()
        {
            let extent = if i + 1 == n {
                (usable - allocated).max(0.0)
            } else {
                let basis = if min_sum > f64::EPSILON {
                    min_extent
                } else {
                    weight
                };
                usable * (basis / denom)
            };
            *size = extent;
            allocated += extent;
        }
        return sizes;
    }

    // Water-filling: lock any child whose proportional share falls below its minimum extent,
    // then redistribute remaining usable space among unlocked children.
    let mut locked = vec![false; n];
    let mut remaining = usable;
    let free_weight_of = |locked: &[bool]| -> f64 {
        locked
            .iter()
            .zip(weights)
            .filter(|(is_locked, _)| !**is_locked)
            .map(|(_, &weight)| weight)
            .sum::<f64>()
            .max(f64::EPSILON)
    };
    loop {
        let free_weight = free_weight_of(&locked);

        let mut newly_locked = false;
        for ((is_locked, size), (&weight, &min_extent)) in locked
            .iter_mut()
            .zip(sizes.iter_mut())
            .zip(weights.iter().zip(min_extents))
        {
            if *is_locked {
                continue;
            }
            let share = remaining * (weight / free_weight);
            if share < min_extent {
                *is_locked = true;
                *size = min_extent;
                remaining = (remaining - min_extent).max(0.0);
                newly_locked = true;
            }
        }
        if !newly_locked {
            let free_w = free_weight_of(&locked);
            let free_count = locked.iter().filter(|is_locked| !**is_locked).count();
            let mut allocated_free = 0.0;
            let free_slots = locked
                .iter()
                .zip(sizes.iter_mut().zip(weights))
                .filter(|(is_locked, _)| !**is_locked)
                .map(|(_, slot)| slot);
            for (pos, (size, &weight)) in free_slots.enumerate() {
                let extent = if pos + 1 == free_count {
                    (remaining - allocated_free).max(0.0)
                } else {
                    remaining * (weight / free_w)
                };
                *size = extent;
                allocated_free += extent;
            }
            break;
        }
    }

    // Reconcile any tiny floating-point residual on the last unlocked (or last) slot so total
    // equals `usable` cleanly.
    let total: f64 = sizes.iter().sum();
    let diff = usable - total;
    if diff.abs() > 0.0
        && let Some(last) = sizes.last_mut()
    {
        *last = (*last + diff).max(0.0);
    }
    sizes
}

fn solve_node(
    node: &SplitNode,
    bounds: StageRect,
    gap: f64,
    live_drag: Option<(&str, &[(String, f64)])>,
    panes_out: &mut Vec<SolvedPaneRect>,
    dividers_out: &mut Vec<SolvedDividerRect>,
) {
    match node {
        SplitNode::Pane(pane) => {
            panes_out.push(SolvedPaneRect {
                pane_id: pane.id.clone(),
                rect: bounds,
                visible: true,
                zoomed: false,
            });
        }
        SplitNode::Unknown { .. } => {}
        SplitNode::Split {
            id, axis, children, ..
        } => {
            let valid: Vec<&SplitNode> = children.iter().filter(|c| contains_leaf(c)).collect();
            if valid.is_empty() {
                return;
            }
            if let [only] = valid.as_slice() {
                solve_node(only, bounds, gap, live_drag, panes_out, dividers_out);
                return;
            }

            let n = valid.len();
            let total_extent = match axis {
                SplitAxis::Row => bounds.width,
                SplitAxis::Column => bounds.height,
            };
            let gap_count = f64::from(u32::try_from(n - 1).unwrap_or(u32::MAX));
            let eff_gap = if total_extent > gap * gap_count {
                gap
            } else {
                0.0
            };
            let usable = (total_extent - eff_gap * gap_count).max(0.0);

            let weights: Vec<f64> = valid
                .iter()
                .map(|child| child_weight(id, child, live_drag))
                .collect();
            let min_extents: Vec<f64> = valid
                .iter()
                .map(|child| {
                    let (mw, mh) = subtree_min_size(child, eff_gap);
                    match axis {
                        SplitAxis::Row => mw,
                        SplitAxis::Column => mh,
                    }
                })
                .collect();

            let extents = distribute_extents(&weights, &min_extents, usable);
            let mut cursor = match axis {
                SplitAxis::Row => bounds.x,
                SplitAxis::Column => bounds.y,
            };

            for (i, (child, &ext)) in valid.iter().zip(&extents).enumerate() {
                let child_rect = match axis {
                    SplitAxis::Row => StageRect::new(cursor, bounds.y, ext, bounds.height),
                    SplitAxis::Column => StageRect::new(bounds.x, cursor, bounds.width, ext),
                };
                solve_node(child, child_rect, gap, live_drag, panes_out, dividers_out);
                cursor += ext;

                if i + 1 < n {
                    let divider_rect = match axis {
                        SplitAxis::Row => StageRect::new(cursor, bounds.y, eff_gap, bounds.height),
                        SplitAxis::Column => {
                            StageRect::new(bounds.x, cursor, bounds.width, eff_gap)
                        }
                    };
                    dividers_out.push(SolvedDividerRect {
                        split_id: id.clone(),
                        axis: *axis,
                        divider_index: i,
                        rect: divider_rect,
                        container_extent: usable,
                    });
                    cursor += eff_gap;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::PaneContent;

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

    fn split(id: &str, axis: SplitAxis, weight: f64, children: Vec<SplitNode>) -> SplitNode {
        SplitNode::Split {
            id: id.to_owned(),
            axis,
            title: None,
            weight,
            children,
        }
    }

    #[test]
    fn single_pane_fills_stage_with_zero_dividers() {
        let root = leaf("p1", 1.0);
        let solved = solve_layout_geometry(&root, StageSize::new(1000.0, 600.0), None);
        assert_eq!(solved.gap, STANDARD_PANE_GAP);
        assert_eq!(solved.panes.len(), 1);
        assert_eq!(solved.dividers, Vec::<SolvedDividerRect>::new());
        assert_eq!(
            solved.panes[0].rect,
            StageRect::new(0.0, 0.0, 1000.0, 600.0)
        );
        assert!(solved.panes[0].visible);
        assert!(!solved.panes[0].zoomed);
    }

    #[test]
    fn two_pane_row_uses_6px_gap_and_places_divider_between_panes() {
        let root = split(
            "row-0",
            SplitAxis::Row,
            1.0,
            vec![leaf("p1", 1.0), leaf("p2", 1.0)],
        );
        let solved = solve_layout_geometry(&root, StageSize::new(1006.0, 600.0), None);
        assert_eq!(solved.gap, 6.0);
        assert_eq!(solved.panes.len(), 2);
        assert_eq!(solved.dividers.len(), 1);
        assert_eq!(solved.panes[0].rect, StageRect::new(0.0, 0.0, 500.0, 600.0));
        assert_eq!(
            solved.dividers[0].rect,
            StageRect::new(500.0, 0.0, 6.0, 600.0)
        );
        assert_eq!(solved.dividers[0].container_extent, 1000.0);
        assert_eq!(
            solved.panes[1].rect,
            StageRect::new(506.0, 0.0, 500.0, 600.0)
        );
    }

    #[test]
    fn more_than_four_panes_switches_gap_to_4px() {
        let root = split(
            "row-0",
            SplitAxis::Row,
            1.0,
            (0..5).map(|i| leaf(&format!("p{i}"), 1.0)).collect(),
        );
        let solved = solve_layout_geometry(&root, StageSize::new(1016.0, 600.0), None);
        assert_eq!(solved.gap, COMPACT_PANE_GAP);
        assert_eq!(solved.dividers.len(), 4);
        assert_eq!(solved.dividers[0].rect.width, 4.0);
    }

    #[test]
    fn minimum_pane_size_clamps_extreme_weights() {
        let root = split(
            "row-0",
            SplitAxis::Row,
            1.0,
            vec![leaf("p1", 0.001), leaf("p2", 100.0)],
        );
        let solved = solve_layout_geometry(&root, StageSize::new(1006.0, 600.0), None);
        assert!(solved.panes[0].rect.width >= MIN_PANE_SIZE - 1e-6);
        assert!(
            (solved.panes[0].rect.width + solved.panes[1].rect.width + 6.0 - 1006.0).abs() < 1e-6
        );
    }

    #[test]
    fn zoom_fills_stage_and_hides_siblings_without_dropping_them() {
        let root = split(
            "row-0",
            SplitAxis::Row,
            1.0,
            vec![leaf("p1", 1.0), leaf("p2", 1.0)],
        );
        let solved = solve_layout_geometry(&root, StageSize::new(1000.0, 600.0), Some("p2"));
        assert_eq!(solved.panes.len(), 2);
        assert_eq!(solved.dividers, Vec::<SolvedDividerRect>::new());
        let p1 = solved.pane("p1").expect("p1 preserved");
        let p2 = solved.pane("p2").expect("p2 preserved");
        assert!(!p1.visible);
        assert!(!p1.zoomed);
        assert!(p2.visible);
        assert!(p2.zoomed);
        assert_eq!(p2.rect, StageRect::new(0.0, 0.0, 1000.0, 600.0));
    }

    #[test]
    fn hit_test_divider_and_pane_match_solved_rects() {
        let root = split(
            "row-0",
            SplitAxis::Row,
            1.0,
            vec![leaf("p1", 1.0), leaf("p2", 1.0)],
        );
        let solved = solve_layout_geometry(&root, StageSize::new(1006.0, 600.0), None);
        assert_eq!(
            hit_test_pane(&solved, 100.0, 200.0).map(|p| p.pane_id.as_str()),
            Some("p1")
        );
        assert_eq!(
            hit_test_pane(&solved, 800.0, 200.0).map(|p| p.pane_id.as_str()),
            Some("p2")
        );
        assert_eq!(
            hit_test_divider(&solved, 503.0, 300.0, 2.0)
                .map(|d| (d.split_id.as_str(), d.divider_index)),
            Some(("row-0", 0))
        );
    }
}
