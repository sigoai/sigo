//! Property-based tests (`proptest`) for the pure `sigo-layout-machine` geometry solver
//! (ADR-0085, ADR-0087 section 4, SIGO-1117).
//!
//! Verifies across arbitrary split trees, weights, stage dimensions, and zoom targets:
//! - zero overlap between visible panes (and between panes and dividers),
//! - complete containment within `[0, stage.width] x [0, stage.height]`,
//! - exact area tiling (panes + dividers fill the stage),
//! - minimum pane size (`>= 96px`) whenever the stage fits the tree's minimum dimensions,
//! - canonical gap selection (`6px` for `<= 4` panes, `4px` for `> 4` panes), and
//! - Zoom correctness (zoomed pane fills stage, siblings stay in the flat list hidden, 0 dividers).

use proptest::prelude::*;

use crate::geometry::{
    COMPACT_GAP_PANE_THRESHOLD, COMPACT_PANE_GAP, MIN_PANE_SIZE, STANDARD_PANE_GAP, StageRect,
    StageSize, minimum_stage_size, solve_layout_geometry,
};
use crate::model::{PaneContent, PaneNode, SplitAxis, SplitNode};

const EPS: f64 = 1e-4;

#[derive(Clone, Debug)]
enum TreeShape {
    Leaf {
        weight: f64,
    },
    Split {
        axis: SplitAxis,
        weight: f64,
        children: Vec<TreeShape>,
    },
}

fn arb_weight() -> impl Strategy<Value = f64> {
    0.05_f64..25.0_f64
}

fn arb_axis() -> impl Strategy<Value = SplitAxis> {
    prop_oneof![Just(SplitAxis::Row), Just(SplitAxis::Column)]
}

fn arb_tree_shape() -> impl Strategy<Value = TreeShape> {
    let leaf = arb_weight().prop_map(|weight| TreeShape::Leaf { weight });
    leaf.prop_recursive(
        3,  // max depth
        12, // max nodes
        4,  // max children per split
        |inner| {
            (
                arb_axis(),
                arb_weight(),
                prop::collection::vec(inner, 2..=4),
            )
                .prop_map(|(axis, weight, children)| TreeShape::Split {
                    axis,
                    weight,
                    children,
                })
        },
    )
}

fn materialize(shape: &TreeShape, next_pane: &mut usize, next_split: &mut usize) -> SplitNode {
    match shape {
        TreeShape::Leaf { weight } => {
            let id = format!("p-{}", *next_pane);
            *next_pane += 1;
            SplitNode::Pane(PaneNode {
                id: id.clone(),
                title: None,
                weight: *weight,
                content: PaneContent::Terminal {
                    terminal_id: format!("t-{id}"),
                },
            })
        }
        TreeShape::Split {
            axis,
            weight,
            children,
        } => {
            let id = format!("s-{}", *next_split);
            *next_split += 1;
            let built = children
                .iter()
                .map(|c| materialize(c, next_pane, next_split))
                .collect();
            SplitNode::Split {
                id,
                axis: *axis,
                title: None,
                weight: *weight,
                children: built,
            }
        }
    }
}

fn rects_overlap_interior(a: StageRect, b: StageRect) -> bool {
    let x_overlap = a.x + a.width > b.x + EPS && b.x + b.width > a.x + EPS;
    let y_overlap = a.y + a.height > b.y + EPS && b.y + b.height > a.y + EPS;
    x_overlap && y_overlap
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    #[test]
    fn solved_geometry_tiles_stage_without_overlap_and_respects_min_size(
        shape in arb_tree_shape(),
        stage_w in 120.0_f64..2400.0_f64,
        stage_h in 120.0_f64..1600.0_f64,
    ) {
        let mut next_pane = 0;
        let mut next_split = 0;
        let root = materialize(&shape, &mut next_pane, &mut next_split);
        let stage = StageSize::new(stage_w, stage_h);
        let solved = solve_layout_geometry(&root, stage, None);

        // 1. Canonical gap rule.
        let expected_gap = if next_pane > COMPACT_GAP_PANE_THRESHOLD {
            COMPACT_PANE_GAP
        } else {
            STANDARD_PANE_GAP
        };
        prop_assert!((solved.gap - expected_gap).abs() < EPS);
        prop_assert_eq!(solved.panes.len(), next_pane);

        // 2. Containment within [0, stage.width] x [0, stage.height] and non-negative dimensions.
        for pane in &solved.panes {
            prop_assert!(pane.visible);
            prop_assert!(!pane.zoomed);
            prop_assert!(pane.rect.x >= -EPS);
            prop_assert!(pane.rect.y >= -EPS);
            prop_assert!(pane.rect.width >= -EPS);
            prop_assert!(pane.rect.height >= -EPS);
            prop_assert!(pane.rect.right() <= stage.width + EPS);
            prop_assert!(pane.rect.bottom() <= stage.height + EPS);
        }
        for div in &solved.dividers {
            prop_assert!(div.rect.x >= -EPS);
            prop_assert!(div.rect.y >= -EPS);
            prop_assert!(div.rect.width >= -EPS);
            prop_assert!(div.rect.height >= -EPS);
            prop_assert!(div.rect.right() <= stage.width + EPS);
            prop_assert!(div.rect.bottom() <= stage.height + EPS);
        }

        // 3. Pairwise zero interior overlap across all visible panes and dividers.
        let all_rects: Vec<StageRect> = solved
            .panes
            .iter()
            .map(|p| p.rect)
            .chain(solved.dividers.iter().map(|d| d.rect))
            .collect();
        for i in 0..all_rects.len() {
            for j in (i + 1)..all_rects.len() {
                prop_assert!(
                    !rects_overlap_interior(all_rects[i], all_rects[j]),
                    "rects {:?} and {:?} overlapped",
                    all_rects[i],
                    all_rects[j]
                );
            }
        }

        // 4. Exact area tiling: sum of pane areas + divider areas == stage area.
        let covered_area: f64 = all_rects.iter().map(|r| r.area()).sum();
        let stage_area = stage.width * stage.height;
        prop_assert!(
            (covered_area - stage_area).abs() <= stage_area * 1e-6 + 1e-2,
            "covered_area={covered_area} != stage_area={stage_area}"
        );

        // 5. Minimum pane size honored whenever the stage can fit the tree's minimum dimensions.
        let min_stage = minimum_stage_size(&root, solved.gap);
        if stage.width >= min_stage.width + EPS && stage.height >= min_stage.height + EPS {
            for pane in &solved.panes {
                prop_assert!(
                    pane.rect.width >= MIN_PANE_SIZE - EPS,
                    "pane {} width {} < {}",
                    pane.pane_id,
                    pane.rect.width,
                    MIN_PANE_SIZE
                );
                prop_assert!(
                    pane.rect.height >= MIN_PANE_SIZE - EPS,
                    "pane {} height {} < {}",
                    pane.pane_id,
                    pane.rect.height,
                    MIN_PANE_SIZE
                );
            }
        }
    }

    #[test]
    fn zoomed_geometry_fills_stage_and_preserves_hidden_siblings(
        shape in arb_tree_shape(),
        stage_w in 200.0_f64..2000.0_f64,
        stage_h in 200.0_f64..1400.0_f64,
        zoom_selector in 0usize..32usize,
    ) {
        let mut next_pane = 0;
        let mut next_split = 0;
        let root = materialize(&shape, &mut next_pane, &mut next_split);
        let target_id = format!("p-{}", zoom_selector % next_pane);
        let stage = StageSize::new(stage_w, stage_h);
        let solved = solve_layout_geometry(&root, stage, Some(&target_id));

        prop_assert_eq!(solved.panes.len(), next_pane);
        prop_assert!(solved.dividers.is_empty());

        let mut visible_count = 0usize;
        for pane in &solved.panes {
            if pane.pane_id == target_id {
                visible_count += 1;
                prop_assert!(pane.visible);
                prop_assert!(pane.zoomed);
                prop_assert!((pane.rect.x).abs() < EPS);
                prop_assert!((pane.rect.y).abs() < EPS);
                prop_assert!((pane.rect.width - stage.width).abs() < EPS);
                prop_assert!((pane.rect.height - stage.height).abs() < EPS);
            } else {
                prop_assert!(!pane.visible);
                prop_assert!(!pane.zoomed);
            }
        }
        prop_assert_eq!(visible_count, 1);
    }
}
