use super::{FocusTarget, PendingEdits};
use crate::{
    CreateTerminalPlacement, LayoutIntent, SplitDirection, TerminalLaunch, VersionedLayoutDocument,
    WorkbenchSceneMachine,
};
use proptest::prelude::*;
use serde_json::json;
use sigo_types::id::{PaneId, SpaceId, TabId, TerminalId};

fn scene(version: u64, source: &str) -> WorkbenchSceneMachine {
    let raw = json!({"spaces": [{"id":"sp", "tabs": [{"id":"tab","root":{
        "id":"row", "type":"row", "children":[
            {"id":"left", "type":"block", "size":{"weight":3}, "content":{"terminal":source}},
            {"id":"right", "type":"block", "content":{"terminal":"stable"}}
        ]
    }}]}]});
    let mut scene = WorkbenchSceneMachine::new();
    scene.apply_document(VersionedLayoutDocument::from_value(version, Some(raw)).unwrap());
    scene
}

fn split(id: &str, target: &PaneId, terminal: Option<TerminalId>) -> LayoutIntent {
    LayoutIntent::CreateTerminal {
        id: id.parse().unwrap(),
        placement: CreateTerminalPlacement::SplitCurrentDirectory {
            space_id: SpaceId::from_static("sp"),
            tab_id: TabId::from_static("tab"),
            pane_id: target.clone(),
            direction: SplitDirection::Right,
            terminal,
        },
        run: TerminalLaunch::Shell,
        worktree: None,
        new_worktree: None,
        name: None,
    }
}

proptest! {
    #[test]
    fn cancelling_a_split_withdraws_its_descendants_only(depth in 1..10usize) {
        let confirmed = scene(8, "original");
        let mut edits = PendingEdits::default();
        let mut target = PaneId::from_static("left");
        let mut source = Some(TerminalId::from_static("original"));
        let mut first = None;
        for n in 0..depth {
            let intent = split(&format!("operation{n}"), &target, source.take());
            let key = edits.preview(&confirmed, &intent).unwrap();
            first.get_or_insert(key);
            let projected = edits.project(&confirmed).unwrap();
            target = projected.scene.focused_pane_id().unwrap().clone();
            prop_assert_eq!(projected.waiting.len(), n + 1);
            prop_assert!(projected.scene.model().locate_pane(&target).unwrap().2.terminal_id().is_none());
        }
        let right = PaneId::from_static("right");
        let intent = split("independent", &right, Some(TerminalId::from_static("stable")));
        let independent = edits.preview(&confirmed, &intent).unwrap();
        prop_assert!(edits.cancel(&first.unwrap()));
        let projected = edits.project(&confirmed).unwrap();
        prop_assert_eq!(projected.waiting, vec![PaneId::from_static("pindependent")]);
        prop_assert!(edits.can_dispatch(&independent, confirmed.model()));
        prop_assert_eq!(confirmed.visible_pane_ids().len(), 2);
        prop_assert_eq!(confirmed.document().version, 8);
    }
}

proptest! {
    #[test]
    fn a_late_receipt_cannot_rebind_a_child_or_move_the_later_selection(
        newer_version in prop_oneof![Just(9u64), 10..1000u64], changed_selection in any::<bool>()
    ) {
        let mut confirmed = scene(8, "original");
        let mut edits = PendingEdits::default();
        let left = PaneId::from_static("left");
        let parent = edits.preview(&confirmed, &split("parent", &left, Some(TerminalId::from_static("original")))).unwrap();
        let predicted = PaneId::from_static("pparent");
        let mut committed = edits.project(&confirmed).unwrap().scene.document().raw.clone().unwrap();
        let child = edits.preview(&confirmed, &split("child", &predicted, None)).unwrap();
        let submitted = edits.focus();
        let predicted_block = committed.pointer_mut("/spaces/0/tabs/0/root/children/0/children/1").unwrap();
        predicted_block["content"] = json!({"terminal":"issued"});
        let receipt = VersionedLayoutDocument::from_value(9, Some(committed.clone())).unwrap();
        if newer_version > 9 {
            committed.pointer_mut("/spaces/0/tabs/0/root/children/0/children/1/content").unwrap().clone_from(&json!({"terminal":"replacement"}));
            confirmed.apply_document(VersionedLayoutDocument::from_value(newer_version, Some(committed)).unwrap());
        }
        let right = PaneId::from_static("right");
        if changed_selection {
            confirmed.focus_pane(&right);
            edits.selection_changed();
        }
        edits.reconcile(&mut confirmed, &receipt, Some(&parent), submitted, Some(FocusTarget::Pane(&predicted)));
        prop_assert_eq!(confirmed.document().version, newer_version);
        prop_assert_eq!(edits.can_dispatch(&child, confirmed.model()), newer_version == 9);
        if changed_selection {
            prop_assert_eq!(confirmed.focused_pane_id(), Some(&right));
        } else if newer_version == 9 {
            prop_assert_eq!(confirmed.focused_pane_id(), Some(&predicted));
        }
        prop_assert!(!edits.cancel(&parent));
    }
}
