//! Puts a closed pane or tab back into the shared layout (undo for `Close ... (keep running)`).
//!
//! The client sends the Space as it was before the close, holding only the affected Tab. Restoring
//! keeps every original ID, weight, title, and unknown field. It never shows a terminal twice unless
//! that was already so at the close, and never brings back a terminal that has exited.

use sigo_types::id::{LayoutIntentId, PaneId, SpaceId, TabId, TerminalId};
use std::collections::HashSet;

use serde_json::Value;

use super::{
    collect_node_terminals, collect_space_terminals, empty_layout_document, find_tab_mut,
    is_file_pane_node, is_split_type, is_terminal_pane_node, layout_ids, node_id, node_type,
};

/// One closed pane or tab to put back.
#[derive(Clone, Debug)]
pub struct RestoreClosed<'a> {
    pub id: &'a LayoutIntentId,
    pub closed_space: &'a Value,
    /// The closed pane; `None` when the whole Tab was closed.
    pub pane_id: Option<&'a PaneId>,
    pub space_index: usize,
    pub tab_index: usize,
    /// Closed terminals that other panes were already showing.
    pub shared_terminals: &'a [TerminalId],
    /// Closed terminals that are no longer live.
    pub exited: &'a HashSet<TerminalId>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RestoredPlace {
    pub space_id: SpaceId,
    pub tab_id: TabId,
    pub pane_id: PaneId,
}

#[derive(Clone, Debug, PartialEq)]
pub enum RestoreOutcome {
    Restored {
        document: Value,
        place: RestoredPlace,
        /// The original position was gone, so the pane went into a new Tab.
        moved: bool,
        exited: usize,
        terminals: Vec<TerminalId>,
    },
    /// The content is already shown here; nothing to write.
    AlreadyOpen { place: RestoredPlace, exited: usize },
    /// Nothing that was closed can be shown any more.
    Gone { exited: usize },
}

pub fn restore_closed(
    current: Option<&Value>,
    request: &RestoreClosed<'_>,
) -> Option<RestoreOutcome> {
    let mut document = current.cloned().unwrap_or_else(empty_layout_document);
    let space_id: SpaceId = node_id(request.closed_space)?.parse().ok()?;
    let closed_tab = children_of(request.closed_space, "tabs")?.first()?;
    let tab_id: TabId = node_id(closed_tab)?.parse().ok()?;
    let closed_root = closed_tab.get("root")?;

    let replayed = match request.pane_id {
        Some(pane_id) => find_place(&document, |node| node_id(node) == Some(pane_id.as_str())),
        None => tab_place(&document, &space_id, &tab_id),
    };
    if let Some(place) = replayed {
        return Some(RestoreOutcome::AlreadyOpen { place, exited: 0 });
    }

    let shared: HashSet<&str> = request
        .shared_terminals
        .iter()
        .map(TerminalId::as_str)
        .collect();
    let mut shown = Vec::new();
    for space in children_of(&document, "spaces")? {
        collect_space_terminals(space, &mut shown);
    }
    let shown: HashSet<TerminalId> = shown
        .into_iter()
        .filter(|address| !shared.contains(address.as_str()))
        .collect();

    let mut exited = 0;
    let mut duplicate = None;
    let kept = filter_tree(closed_root, &mut |node| {
        if request
            .pane_id
            .is_some_and(|pane_id| node_id(node) != Some(pane_id.as_str()))
        {
            return false;
        }
        let Some(address) = terminal_of(node) else {
            return true;
        };
        if request.exited.contains(address) {
            exited += 1;
            return false;
        }
        if shown.contains(address) {
            duplicate.get_or_insert_with(|| address.to_owned());
            return false;
        }
        true
    });
    let first = kept
        .as_ref()
        .and_then(first_pane)
        .and_then(|id| id.parse().ok());
    let (Some(kept), Some(pane_id)) = (kept, first) else {
        let place = duplicate
            .and_then(|address| find_place(&document, |node| terminal_of(node) == Some(&address)));
        return Some(match place {
            Some(place) => RestoreOutcome::AlreadyOpen { place, exited },
            None => RestoreOutcome::Gone { exited },
        });
    };
    let mut terminals = Vec::new();
    collect_node_terminals(&kept, &mut terminals);

    let mut place = RestoredPlace {
        space_id,
        tab_id,
        pane_id,
    };
    let mut moved = false;
    if let Some(tab) = find_tab_mut(&mut document, &place.space_id, &place.tab_id) {
        // Only a closed pane gets here: a Tab that still exists was answered above.
        let root = tab.get_mut("root")?;
        if !graft(root, closed_root, &place.pane_id) {
            let tab_id = layout_ids(request.id)?.tab_id;
            let tab = new_tab(&tab_id, find_node(&kept, place.pane_id.as_str())?);
            let space = find_by_id_mut(
                children_of_mut(&mut document, "spaces")?,
                place.space_id.as_str(),
            )?;
            children_of_mut(space, "tabs")?.push(tab);
            place.tab_id = tab_id;
            moved = true;
        }
    } else {
        let mut tab = closed_tab.clone();
        tab.as_object_mut()?.insert("root".into(), kept);
        let spaces = children_of_mut(&mut document, "spaces")?;
        if let Some(space) = find_by_id_mut(spaces, place.space_id.as_str()) {
            let tabs = children_of_mut(space, "tabs")?;
            tabs.insert(request.tab_index.min(tabs.len()), tab);
        } else {
            let mut space = request.closed_space.clone();
            space
                .as_object_mut()?
                .insert("tabs".into(), Value::Array(vec![tab]));
            spaces.insert(request.space_index.min(spaces.len()), space);
        }
    }
    Some(RestoreOutcome::Restored {
        document,
        place,
        moved,
        exited,
        terminals,
    })
}

fn children_of<'a>(value: &'a Value, key: &str) -> Option<&'a Vec<Value>> {
    value.get(key)?.as_array()
}

fn children_of_mut<'a>(value: &'a mut Value, key: &str) -> Option<&'a mut Vec<Value>> {
    value.get_mut(key)?.as_array_mut()
}

fn find_by_id_mut<'a>(items: &'a mut [Value], id: &str) -> Option<&'a mut Value> {
    items.iter_mut().find(|item| node_id(item) == Some(id))
}

fn terminal_of(node: &Value) -> Option<&str> {
    is_terminal_pane_node(node)
        .then(|| node.get("content")?.get("terminal")?.as_str())
        .flatten()
}

/// Copy of the tree without the leaves `keep` rejects; splits left empty go with them.
fn filter_tree(node: &Value, keep: &mut impl FnMut(&Value) -> bool) -> Option<Value> {
    if !is_split_type(node_type(node)) {
        return keep(node).then(|| node.clone());
    }
    let children: Vec<Value> = children_of(node, "children")?
        .iter()
        .filter_map(|child| filter_tree(child, keep))
        .collect();
    if children.is_empty() {
        return None;
    }
    let mut next = node.clone();
    next.as_object_mut()?
        .insert("children".into(), Value::Array(children));
    Some(next)
}

fn first_pane(node: &Value) -> Option<&str> {
    if is_split_type(node_type(node)) {
        return children_of(node, "children")?.iter().find_map(first_pane);
    }
    (is_terminal_pane_node(node) || is_file_pane_node(node))
        .then(|| node_id(node))
        .flatten()
}

fn find_node<'a>(node: &'a Value, id: &str) -> Option<&'a Value> {
    if node_id(node) == Some(id) {
        return Some(node);
    }
    children_of(node, "children")?
        .iter()
        .find_map(|child| find_node(child, id))
}

fn find_split_mut<'a>(node: &'a mut Value, id: &str, split: &str) -> Option<&'a mut Value> {
    if node_type(node) == Some(split) && node_id(node) == Some(id) {
        return Some(node);
    }
    children_of_mut(node, "children")?
        .iter_mut()
        .find_map(|child| find_split_mut(child, id, split))
}

fn find_leaf<'a>(node: &'a Value, matches: &impl Fn(&Value) -> bool) -> Option<&'a str> {
    if is_split_type(node_type(node)) {
        return children_of(node, "children")?
            .iter()
            .find_map(|child| find_leaf(child, matches));
    }
    matches(node).then(|| node_id(node)).flatten()
}

fn find_place(document: &Value, matches: impl Fn(&Value) -> bool) -> Option<RestoredPlace> {
    for space in children_of(document, "spaces")? {
        for tab in children_of(space, "tabs").into_iter().flatten() {
            if let Some(pane_id) = tab.get("root").and_then(|root| find_leaf(root, &matches)) {
                return Some(RestoredPlace {
                    space_id: node_id(space)?.parse().ok()?,
                    tab_id: node_id(tab)?.parse().ok()?,
                    pane_id: pane_id.parse().ok()?,
                });
            }
        }
    }
    None
}

fn tab_place(document: &Value, space_id: &SpaceId, tab_id: &TabId) -> Option<RestoredPlace> {
    let root = super::find_tab_root(document, space_id, tab_id)?;
    Some(RestoredPlace {
        space_id: space_id.clone(),
        tab_id: tab_id.clone(),
        pane_id: first_pane(root)?.parse().ok()?,
    })
}

/// Splits from the root down to the pane, ending with the pane itself.
fn path_to<'a>(node: &'a Value, pane_id: &PaneId, path: &mut Vec<&'a Value>) -> bool {
    path.push(node);
    if node_id(node) == Some(pane_id.as_str()) && !is_split_type(node_type(node)) {
        return true;
    }
    let found = children_of(node, "children")
        .is_some_and(|children| children.iter().any(|child| path_to(child, pane_id, path)));
    if !found {
        path.pop();
    }
    found
}

/// Put the pane back under its deepest surviving split, beside the neighbours it had. Splits that
/// closed with the pane come back with it. Returns false when none of its splits survives.
fn graft(root: &mut Value, closed_root: &Value, pane_id: &PaneId) -> bool {
    let mut path = Vec::new();
    if !path_to(closed_root, pane_id, &mut path) {
        return false;
    }
    for step in path.windows(2).rev() {
        let [split, child] = step else { continue };
        let (Some(split_id), Some(kind)) = (node_id(split), node_type(split)) else {
            continue;
        };
        let Some(siblings) =
            find_split_mut(root, split_id, kind).and_then(|node| children_of_mut(node, "children"))
        else {
            continue;
        };
        let Some(restored) =
            filter_tree(child, &mut |node| node_id(node) == Some(pane_id.as_str()))
        else {
            return false;
        };
        let before: Vec<Option<&str>> = children_of(split, "children")
            .into_iter()
            .flatten()
            .map(node_id)
            .collect();
        let slot = before.iter().position(|id| *id == node_id(child));
        let (left, right) = before.split_at(slot.unwrap_or(before.len()));
        let position = |id: Option<&str>| siblings.iter().position(|node| node_id(node) == id);
        let index = left
            .iter()
            .rev()
            .copied()
            .find_map(position)
            .map(|index| index + 1)
            .or_else(|| right.iter().copied().find_map(position))
            .unwrap_or(siblings.len());
        siblings.insert(index, restored);
        return true;
    }
    false
}

fn new_tab(tab_id: &TabId, pane: &Value) -> Value {
    let mut pane = pane.clone();
    if let Some(pane) = pane.as_object_mut() {
        pane.shift_remove("size");
    }
    serde_json::json!({
        "id": tab_id,
        "root": { "id": tab_id, "type": "row", "children": [pane] },
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::{LayoutIntent, edit_layout_document};
    use super::*;

    const ID: &str = "00000000-0000-4000-8000-000000000001";

    fn document() -> Value {
        json!({
            "x-root": 1,
            "spaces": [
                { "id": "sp1", "name": "sigo", "x-color": "teal", "tabs": [
                    { "id": "tb1", "name": "main", "root": { "id": "r1", "type": "row", "children": [
                        { "id": "p1", "type": "block", "size": { "weight": 3 }, "content": { "terminal": "t1" } },
                        { "id": "c1", "type": "column", "size": { "weight": 1 }, "children": [
                            { "id": "p2", "type": "block", "title": "dev", "content": { "terminal": "t2" } },
                            { "id": "p3", "type": "block", "x-note": "keep", "content": { "terminal": "t3" } }
                        ] }
                    ] } },
                    { "id": "tb2", "root": { "id": "tb2", "type": "row", "children": [
                        { "id": "p4", "type": "block", "content": { "file": { "path": "/a.md" } } }
                    ] } }
                ] },
                { "id": "sp2", "tabs": [
                    { "id": "tb3", "root": { "id": "tb3", "type": "row", "children": [
                        { "id": "p5", "type": "block", "content": { "terminal": "t5" } }
                    ] } }
                ] }
            ]
        })
    }

    struct Closed {
        space: Value,
        pane_id: Option<String>,
        space_index: usize,
        tab_index: usize,
        after: Value,
    }

    fn close(document: &Value, space: usize, tab: usize, pane: Option<&str>) -> Closed {
        let mut closed = document["spaces"][space].clone();
        let closed_tab = closed["tabs"][tab].clone();
        closed["tabs"] = json!([closed_tab]);
        let space_id = node_id(&closed).unwrap().parse().unwrap();
        let tab_id = node_id(&closed["tabs"][0]).unwrap().parse().unwrap();
        let intent = match pane {
            Some(pane_id) => LayoutIntent::ClosePane {
                space_id,
                tab_id,
                pane_id: pane_id.parse().unwrap(),
                disposition: None,
            },
            None => LayoutIntent::CloseTab {
                space_id,
                tab_id,
                disposition: None,
            },
        };
        let after = edit_layout_document(1, Some(document), 1, &intent, None)
            .after
            .expect("close writes");
        Closed {
            space: closed,
            pane_id: pane.map(ToOwned::to_owned),
            space_index: space,
            tab_index: tab,
            after,
        }
    }

    fn undo(closed: &Closed, current: &Value, exited: &[&str], shared: &[&str]) -> RestoreOutcome {
        let exited = exited.iter().map(|s| s.parse().unwrap()).collect();
        let shared: Vec<TerminalId> = shared.iter().map(|s| s.parse().unwrap()).collect();
        restore_closed(
            Some(current),
            &RestoreClosed {
                id: &ID.parse().unwrap(),
                closed_space: &closed.space,
                pane_id: closed
                    .pane_id
                    .as_ref()
                    .map(|id| id.parse().unwrap())
                    .as_ref(),
                space_index: closed.space_index,
                tab_index: closed.tab_index,
                shared_terminals: &shared,
                exited: &exited,
            },
        )
        .expect("valid request")
    }

    fn restored(outcome: RestoreOutcome) -> Value {
        match outcome {
            RestoreOutcome::Restored { document, .. } => document,
            other => panic!("expected restored, got {other:?}"),
        }
    }

    #[test]
    fn restores_every_kind_of_close_exactly() {
        let original = document();
        for (space, tab, pane) in [
            (0, 0, Some("p1")),
            (0, 0, Some("p2")),
            (0, 0, Some("p3")),
            (0, 0, None),
            (0, 1, Some("p4")),
            (0, 1, None),
            (1, 0, Some("p5")),
            (1, 0, None),
        ] {
            let closed = close(&original, space, tab, pane);
            let document = restored(undo(&closed, &closed.after, &[], &[]));
            assert_eq!(document, original, "{space}/{tab}/{pane:?}");
        }
    }

    #[test]
    fn repeated_undo_rebuilds_a_split_that_closed_with_its_last_pane() {
        let original = document();
        let first = close(&original, 0, 0, Some("p2"));
        let second = close(&first.after, 0, 0, Some("p3"));
        let third = close(&second.after, 0, 0, Some("p1"));
        let after = restored(undo(&third, &third.after, &[], &[]));
        assert_eq!(after, second.after);
        let after = restored(undo(&second, &after, &[], &[]));
        assert_eq!(after, first.after);
        assert_eq!(restored(undo(&first, &after, &[], &[])), original);
    }

    #[test]
    fn falls_back_to_a_new_tab_when_the_original_splits_are_gone() {
        let original = document();
        let closed = close(&original, 0, 0, Some("p3"));
        let mut current = closed.after.clone();
        current["spaces"][0]["tabs"][0]["root"] =
            json!({ "id": "p9", "type": "block", "content": { "terminal": "t9" } });
        let RestoreOutcome::Restored {
            document,
            place,
            moved,
            terminals,
            ..
        } = undo(&closed, &current, &[], &[])
        else {
            panic!("expected restored");
        };
        assert!(moved);
        assert_eq!(place.pane_id.as_str(), "p3");
        assert_eq!(terminals, ["t3".parse::<TerminalId>().unwrap()]);
        let tabs = document["spaces"][0]["tabs"].as_array().unwrap();
        assert_eq!(tabs.len(), 3);
        assert_eq!(tabs[0], current["spaces"][0]["tabs"][0]);
        assert_eq!(node_id(&tabs[2]), Some(place.tab_id.as_str()));
        assert_eq!(tabs[2]["root"]["children"][0]["x-note"], "keep");
    }

    #[test]
    fn leaves_out_exited_terminals_and_reports_when_nothing_is_left() {
        let original = document();
        let closed = close(&original, 0, 0, None);
        let RestoreOutcome::Restored {
            document, exited, ..
        } = undo(&closed, &closed.after, &["t2", "t3"], &[])
        else {
            panic!("expected restored");
        };
        assert_eq!(exited, 2);
        let children = document["spaces"][0]["tabs"][0]["root"]["children"]
            .as_array()
            .unwrap();
        assert_eq!(children.len(), 1);
        assert_eq!(
            undo(&closed, &closed.after, &["t1", "t2", "t3"], &[]),
            RestoreOutcome::Gone { exited: 3 }
        );
    }

    #[test]
    fn goes_to_a_terminal_opened_elsewhere_instead_of_showing_it_twice() {
        let original = document();
        let closed = close(&original, 0, 0, Some("p3"));
        let mut current = closed.after.clone();
        current["spaces"][1]["tabs"][0]["root"]["children"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "id": "p8", "type": "block", "content": { "terminal": "t3" } }));
        let place = RestoredPlace {
            space_id: "sp2".parse().unwrap(),
            tab_id: "tb3".parse().unwrap(),
            pane_id: "p8".parse().unwrap(),
        };
        assert_eq!(
            undo(&closed, &current, &[], &[]),
            RestoreOutcome::AlreadyOpen { place, exited: 0 }
        );
        // Both panes existed before the close, so the second one comes back.
        restored(undo(&closed, &current, &[], &["t3"]));
    }

    #[test]
    fn replaying_the_same_undo_writes_nothing() {
        let original = document();
        for pane in [Some("p3"), None] {
            let closed = close(&original, 0, 0, pane);
            assert!(matches!(
                undo(&closed, &original, &[], &[]),
                RestoreOutcome::AlreadyOpen { exited: 0, .. }
            ));
        }
    }

    #[test]
    fn splits_put_the_new_pane_on_the_named_side() {
        use super::super::SplitDirection::{Down, Left, Right, Up};
        for (direction, kind, first) in [
            (Right, "row", "t2"),
            (Down, "column", "t2"),
            (Left, "row", "new"),
            (Up, "column", "new"),
        ] {
            let intent = LayoutIntent::SplitPane {
                id: ID.parse().unwrap(),
                space_id: "sp1".parse().unwrap(),
                tab_id: "tb1".parse().unwrap(),
                pane_id: "p2".parse().unwrap(),
                terminal: "new".parse().unwrap(),
                direction,
                title: None,
            };
            let after = edit_layout_document(1, Some(&document()), 1, &intent, None)
                .after
                .expect("split writes");
            let group = &after["spaces"][0]["tabs"][0]["root"]["children"][1]["children"][0];
            assert_eq!(group["type"], kind);
            assert_eq!(group["children"][0]["content"]["terminal"], first);
        }
    }
}
