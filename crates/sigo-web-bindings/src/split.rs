//! Splits of a tab for JavaScript: where panes and dividers are, dividers that move, and where a
//! dragged pane lands. Everything is computed from the tree of the tab, so the page keeps no copy.

#![expect(
    unreachable_pub,
    clippy::needless_pass_by_value,
    reason = "wasm-bindgen exports only `pub` functions, and passes optional strings by value"
)]

use serde_json::{Value, json};
use sigo_layout_machine::{
    DividerDragSession, PaneDropTarget, SplitNode, StageSize, parse_layout_document,
    resolve_pane_drop_zone, solve_layout_geometry,
};
use sigo_types::id::{SpaceId, SplitChildId, SplitId, TabId};
use wasm_bindgen::prelude::*;

use crate::layout::data;

#[wasm_bindgen(typescript_custom_section)]
const TYPES: &str = r#"
/** In CSS pixels from the corner of the space that the tab has. */
export interface SplitRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SplitDivider {
  readonly splitId: string;
  /** Counts the dividers of its split. */
  readonly dividerIndex: number;
  /** `row` has its panes side by side, so its dividers stand upright. */
  readonly axis: "row" | "column";
  readonly rect: SplitRect;
  /** The length that the children of its split share. */
  readonly containerExtent: number;
  /** The part of its two sides that is before it, from 0 to 1. */
  readonly share: number;
}

export interface SplitGeometry {
  readonly panes: readonly { readonly paneId: string; readonly rect: SplitRect }[];
  readonly dividers: readonly SplitDivider[];
}

/** New sizes for the children of one split, as the `resize-split` layout intent has them. */
export interface SplitSizes {
  readonly splitId: string;
  readonly sizes: { id: string; weight: number }[];
}

export type PaneDropZone = "left" | "right" | "top" | "bottom" | "center";

/** Beside a pane or, with `center`, in its place; or along a whole edge of the tab. */
export type PaneDropTarget =
  | { readonly kind: "outer"; readonly zone: PaneDropZone }
  | { readonly kind: "pane"; readonly paneId: string; readonly zone: PaneDropZone };

export interface PaneDrop {
  readonly target: PaneDropTarget;
  readonly highlightRect: SplitRect;
}
"#;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(typescript_type = "SplitGeometry")]
    pub type SplitGeometry;
    #[wasm_bindgen(typescript_type = "SplitSizes | undefined")]
    pub type OptionalSplitSizes;
    #[wasm_bindgen(typescript_type = "PaneDrop | undefined")]
    pub type OptionalPaneDrop;
}

/// The tree of one tab. The machine reads whole documents, so this is one with a single tab.
fn tree(root_json: &str) -> Result<SplitNode, JsError> {
    let root: Value = serde_json::from_str(root_json)?;
    let document =
        json!({ "spaces": [{ "id": "space", "tabs": [{ "id": "tab", "root": root }] }] });
    let mut model = parse_layout_document(0, &document)?;
    let tab = model.spaces.pop().and_then(|mut space| space.tabs.pop());
    tab.map(|tab| tab.root)
        .ok_or_else(|| JsError::new("the tab has no panes"))
}

fn sizes_json(split_id: &SplitId, weights: &[(SplitChildId, f64)]) -> Value {
    let sizes: Vec<Value> = weights
        .iter()
        .map(|(id, weight)| json!({ "id": id, "weight": weight }))
        .collect();
    json!({ "splitId": split_id, "sizes": sizes })
}

fn session(
    root: &SplitNode,
    split_id: &SplitId,
    divider_index: usize,
) -> Option<DividerDragSession> {
    DividerDragSession::for_split(
        &SpaceId::from_static("space"),
        &TabId::from_static("tab"),
        root,
        split_id,
        divider_index,
        true,
    )
}

/// Where the panes and dividers of a tab are in `width` x `height`.
#[wasm_bindgen(js_name = solveSplits)]
pub fn solve_splits(
    #[wasm_bindgen(js_name = rootJson)] root_json: &str,
    width: f64,
    height: f64,
) -> Result<SplitGeometry, JsError> {
    let root = tree(root_json)?;
    let solved = solve_layout_geometry(&root, StageSize::new(width, height), None);
    let share = |split_id: &SplitId, index| session(&root, split_id, index)?.first_share();
    let panes: Vec<Value> = solved
        .panes
        .iter()
        .map(|pane| json!({ "paneId": pane.pane_id, "rect": pane.rect }))
        .collect();
    let dividers: Vec<Value> = solved
        .dividers
        .iter()
        .map(|divider| {
            json!({
                "splitId": divider.split_id,
                "dividerIndex": divider.divider_index,
                "axis": divider.axis,
                "rect": divider.rect,
                "containerExtent": divider.container_extent,
                "share": share(&divider.split_id, divider.divider_index).unwrap_or(0.5),
            })
        })
        .collect();
    Ok(data(&json!({ "panes": panes, "dividers": dividers })).unchecked_into())
}

/// One divider on its way, by the pointer or the arrow keys.
#[wasm_bindgen]
pub struct DividerMove {
    inner: DividerDragSession,
}

#[wasm_bindgen]
impl DividerMove {
    /// Undefined when another device removed the split.
    pub fn start(
        #[wasm_bindgen(js_name = rootJson)] root_json: &str,
        #[wasm_bindgen(js_name = splitId)] raw_split: &str,
        #[wasm_bindgen(js_name = dividerIndex)] divider_index: usize,
    ) -> Result<Option<DividerMove>, JsError> {
        let root = tree(root_json)?;
        Ok(raw_split
            .parse()
            .ok()
            .and_then(|split| session(&root, &split, divider_index))
            .map(|inner| Self { inner }))
    }

    /// Moves it to `fraction` of the split's length away from where it started.
    #[wasm_bindgen(js_name = moveBy)]
    pub fn move_by(&mut self, fraction: f64) {
        self.inner.apply_delta(fraction);
    }

    /// Moves it one key press on, or back.
    pub fn step(&mut self, forward: bool) {
        let step = sigo_layout_machine::RESIZE_STEP;
        self.inner.nudge(if forward { step } else { -step });
    }

    /// Undefined while it is where it started.
    #[wasm_bindgen(getter)]
    pub fn sizes(&self) -> OptionalSplitSizes {
        let drag = &self.inner;
        let sizes = if drag.dirty {
            data(&sizes_json(&drag.split_id, &drag.preview_weights))
        } else {
            JsValue::UNDEFINED
        };
        sizes.unchecked_into()
    }
}

/// Where the pane `source` lands when it is let go at `(x, y)`, if anywhere. `previousJson` is the
/// target so far: near an edge it stays, so that the mark does not flicker.
#[wasm_bindgen(js_name = paneDrop)]
pub fn pane_drop(
    #[wasm_bindgen(js_name = rootJson)] root_json: &str,
    width: f64,
    height: f64,
    source: &str,
    x: f64,
    y: f64,
    #[wasm_bindgen(js_name = previousJson)] previous_json: Option<String>,
) -> Result<OptionalPaneDrop, JsError> {
    let root = tree(root_json)?;
    let previous: Option<PaneDropTarget> = previous_json
        .as_deref()
        .map(serde_json::from_str)
        .transpose()?;
    let solved = solve_layout_geometry(&root, StageSize::new(width, height), None);
    let children = match &root {
        SplitNode::Split { children, .. } => children.len(),
        _ => 1,
    };
    let drop = source
        .parse()
        .ok()
        .and_then(|pane| resolve_pane_drop_zone(&solved, &pane, children, x, y, previous.as_ref()));
    let drop = drop.map_or(JsValue::UNDEFINED, |drop| {
        data(&json!({ "target": drop.target, "highlightRect": drop.highlight_rect }))
    });
    Ok(drop.unchecked_into())
}
