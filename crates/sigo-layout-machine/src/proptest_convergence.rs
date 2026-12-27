//! Property-based tests for concurrent scene-edit convergence, CAS conflict resolution,
//! divider-drag weight invariants, and rapid-close coalescing (ADR-0085, ADR-0087, SIGO-1053).

use std::collections::HashSet;

use proptest::prelude::*;
use serde_json::{Value, json};
use sigo_types::id::{LayoutIntentId, PaneId, SpaceId, SplitChildId, SplitId, TabId};

use crate::edit::{
    CloseCoalescer, CloseDisposition, CreateTerminalPlacement, LayoutIntent, PureEditOutcome,
    StartedTerminal, TerminalLaunch, apply_layout_intent, capture_closed_entry,
};
use crate::model::{
    SplitChildSize, SplitDirection, SplitNode, VersionedLayoutDocument, parse_layout_document,
};
use crate::scene::{MIN_SPLIT_FRACTION, WorkbenchSceneMachine};

#[derive(Clone, Debug)]
enum OpKind {
    Split {
        dir: SplitDirection,
        target_idx: usize,
    },
    ClosePane {
        target_idx: usize,
    },
    RenamePane {
        target_idx: usize,
        name: String,
    },
    RenameSpace {
        name: String,
    },
    ResizeFirstSplit {
        left_weight: f64,
        right_weight: f64,
    },
    CreateTab {
        name: String,
    },
    ReorderSpacesReverse,
}

fn arb_direction() -> impl Strategy<Value = SplitDirection> {
    prop_oneof![
        Just(SplitDirection::Right),
        Just(SplitDirection::Down),
        Just(SplitDirection::Left),
        Just(SplitDirection::Up),
    ]
}

fn arb_op() -> impl Strategy<Value = OpKind> {
    prop_oneof![
        (arb_direction(), 0usize..6)
            .prop_map(|(dir, target_idx)| OpKind::Split { dir, target_idx }),
        (0usize..6).prop_map(|target_idx| OpKind::ClosePane { target_idx }),
        (0usize..6, "[a-z]{1,8}")
            .prop_map(|(target_idx, name)| OpKind::RenamePane { target_idx, name }),
        "[A-Za-z]{1,8}".prop_map(|name| OpKind::RenameSpace { name }),
        (0.2f64..5.0, 0.2f64..5.0).prop_map(|(left_weight, right_weight)| {
            OpKind::ResizeFirstSplit {
                left_weight,
                right_weight,
            }
        }),
        "[a-z]{1,8}".prop_map(|name| OpKind::CreateTab { name }),
        Just(OpKind::ReorderSpacesReverse),
    ]
}

fn seed_layout() -> Value {
    json!({
        "unknownTopField": "preserve-me",
        "spaces": [
            {
                "id": "sp-main",
                "name": "Main",
                "folder": "/tmp/main",
                "customSpaceMeta": 42,
                "tabs": [
                    {
                        "id": "tb-main",
                        "name": "Tab1",
                        "root": {
                            "id": "row-root",
                            "type": "row",
                            "children": [
                                { "id": "p-a", "type": "block", "content": { "terminal": "t1" } },
                                { "id": "p-b", "type": "block", "content": { "terminal": "t2" } }
                            ]
                        }
                    }
                ]
            }
        ]
    })
}

fn first_split_in_node(node: &SplitNode) -> Option<(SplitId, Vec<SplitChildId>)> {
    match node {
        SplitNode::Split { id, children, .. } if children.len() >= 2 => {
            Some((id.clone(), children.iter().map(SplitNode::id).collect()))
        }
        SplitNode::Split { children, .. } => children.iter().find_map(first_split_in_node),
        SplitNode::Pane(_) | SplitNode::Unknown { .. } => None,
    }
}

fn build_intent_for_client(
    doc: &VersionedLayoutDocument,
    op: &OpKind,
    client_id: usize,
    seq: usize,
) -> Option<(LayoutIntent, Option<StartedTerminal>)> {
    let model = &doc.model;
    let space = model.spaces.first()?;
    let tab = space.tabs.first()?;
    let panes = tab.panes();
    let uuid = format!("00000000-0000-4000-{client_id:04x}-{seq:012x}");

    match op {
        OpKind::Split { dir, target_idx } => {
            let pane = panes.get(target_idx % panes.len().max(1))?;
            Some((
                LayoutIntent::SplitPane {
                    id: uuid.parse().unwrap(),
                    space_id: space.id.clone(),
                    tab_id: tab.id.clone(),
                    pane_id: pane.id.clone(),
                    terminal: format!("t-{client_id}-{seq}").parse().unwrap(),
                    direction: *dir,
                    title: None,
                },
                None,
            ))
        }
        OpKind::ClosePane { target_idx } => {
            if panes.len() <= 1 && space.tabs.len() <= 1 && model.spaces.len() <= 1 {
                return None;
            }
            let pane = panes.get(target_idx % panes.len().max(1))?;
            Some((
                LayoutIntent::ClosePane {
                    space_id: space.id.clone(),
                    tab_id: tab.id.clone(),
                    pane_id: pane.id.clone(),
                    disposition: CloseDisposition::Keep,
                },
                None,
            ))
        }
        OpKind::RenamePane { target_idx, name } => {
            let pane = panes.get(target_idx % panes.len().max(1))?;
            Some((
                LayoutIntent::RenamePane {
                    space_id: space.id.clone(),
                    tab_id: tab.id.clone(),
                    pane_id: pane.id.clone(),
                    name: name.clone(),
                },
                None,
            ))
        }
        OpKind::RenameSpace { name } => Some((
            LayoutIntent::Rename {
                space_id: space.id.clone(),
                tab_id: None,
                name: name.clone(),
            },
            None,
        )),
        OpKind::ResizeFirstSplit {
            left_weight,
            right_weight,
        } => {
            let (split_id, child_ids) = first_split_in_node(&tab.root)?;
            let mut sizes = Vec::new();
            for (i, cid) in child_ids.into_iter().enumerate() {
                let w = if i == 0 {
                    *left_weight
                } else if i == 1 {
                    *right_weight
                } else {
                    1.0
                };
                sizes.push(SplitChildSize { id: cid, weight: w });
            }
            Some((
                LayoutIntent::ResizeSplit {
                    space_id: space.id.clone(),
                    tab_id: tab.id.clone(),
                    split_id,
                    sizes,
                },
                None,
            ))
        }
        OpKind::CreateTab { name } => Some((
            LayoutIntent::CreateTerminal {
                id: uuid.parse().unwrap(),
                placement: CreateTerminalPlacement::Tab {
                    space_id: space.id.clone(),
                },
                run: TerminalLaunch::Shell,
                worktree: None,
                new_worktree: None,
                name: Some(name.clone()),
            },
            Some(StartedTerminal {
                address: format!("tc-{client_id}-{seq}").parse().unwrap(),
                cwd: Some(String::from("/tmp/main")),
            }),
        )),
        OpKind::ReorderSpacesReverse => {
            let mut order: Vec<SpaceId> = model.spaces.iter().map(|s| s.id.clone()).collect();
            order.reverse();
            Some((LayoutIntent::ReorderSpaces { order }, None))
        }
    }
}

fn assert_layout_invariants(doc: &Value, version: u64) {
    // Unknown top-level fields must survive every edit untouched.
    assert_eq!(
        doc.get("unknownTopField").and_then(Value::as_str),
        Some("preserve-me")
    );
    let model = parse_layout_document(version, doc).expect("layout document must stay valid");
    let mut pane_ids = HashSet::new();
    for space in &model.spaces {
        for tab in &space.tabs {
            for pane in tab.panes() {
                assert!(pane.weight.is_finite() && pane.weight > 0.0);
                assert!(
                    pane_ids.insert(pane.id.clone()),
                    "duplicate pane id {}",
                    pane.id
                );
            }
        }
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    /// ADR-0085: Two concurrent clients with interleaved stale CAS reads, retries, and watch
    /// broadcasts always converge to the exact same valid layout version and scene invariants.
    #[test]
    fn concurrent_scene_edits_converge_under_cas(
        ops_a in prop::collection::vec(arb_op(), 1..12),
        ops_b in prop::collection::vec(arb_op(), 1..12),
        interleave in prop::collection::vec(any::<bool>(), 24..48),
    ) {
        let mut server_version: u64 = 1;
        let mut server_doc: Value = seed_layout();

        let mut client_a = WorkbenchSceneMachine::new();
        let mut client_b = WorkbenchSceneMachine::new();
        client_a.apply_document(VersionedLayoutDocument::from_value(server_version, Some(server_doc.clone())).unwrap());
        client_b.apply_document(VersionedLayoutDocument::from_value(server_version, Some(server_doc.clone())).unwrap());

        let mut idx_a = 0usize;
        let mut idx_b = 0usize;
        for step in interleave {
            let use_a = if step && idx_a < ops_a.len() {
                true
            } else if idx_b < ops_b.len() {
                false
            } else if idx_a < ops_a.len() {
                true
            } else {
                break;
            };

            let (client_id, seq, op, client) = if use_a {
                let s = idx_a;
                idx_a += 1;
                (1usize, s, &ops_a[s], &mut client_a)
            } else {
                let s = idx_b;
                idx_b += 1;
                (2usize, s, &ops_b[s], &mut client_b)
            };

            // Client builds intent against its potentially stale local snapshot (simulating concurrency).
            let Some((intent, started)) = build_intent_for_client(client.document(), op, client_id, seq) else {
                continue;
            };

            // CAS loop: retry against latest server snapshot on version conflict.
            let mut expected = client.document().version;
            for _attempt in 0..3 {
                match apply_layout_intent(
                    server_version,
                    Some(&server_doc),
                    expected,
                    &intent,
                    started.as_ref(),
                ) {
                    PureEditOutcome::Conflict { current_version } => {
                        // Simulate receiving latest server snapshot after conflict and retrying.
                        client.apply_document(
                            VersionedLayoutDocument::from_value(current_version, Some(server_doc.clone())).unwrap(),
                        );
                        expected = current_version;
                    }
                    PureEditOutcome::Settled { after: Some(next_doc), .. } => {
                        server_version += 1;
                        server_doc = next_doc;
                        assert_layout_invariants(&server_doc, server_version);
                        client.apply_document(
                            VersionedLayoutDocument::from_value(server_version, Some(server_doc.clone())).unwrap(),
                        );
                        break;
                    }
                    PureEditOutcome::Settled { after: None, .. } => {
                        break;
                    }
                }
            }
        }

        // Final watch-stream catch-up: both clients receive the authoritative server snapshot.
        let final_doc = VersionedLayoutDocument::from_value(server_version, Some(server_doc.clone())).unwrap();
        client_a.apply_document(final_doc.clone());
        client_b.apply_document(final_doc);

        prop_assert_eq!(client_a.document().version, client_b.document().version);
        prop_assert_eq!(client_a.document().raw.as_ref(), client_b.document().raw.as_ref());
        prop_assert_eq!(client_a.model(), client_b.model());
        assert_layout_invariants(&server_doc, server_version);
    }

    /// Live divider drag always preserves total pair weight and clamps both children within bounds.
    #[test]
    fn divider_drag_preserves_weight_sum_and_bounds(
        deltas in prop::collection::vec(-2.0f64..2.0f64, 1..20),
        writer_mode in any::<bool>(),
    ) {
        let mut machine = WorkbenchSceneMachine::new();
        let doc = VersionedLayoutDocument::from_value(1, Some(seed_layout())).unwrap();
        machine.apply_document(doc);
        prop_assert!(machine.begin_divider_drag(&SplitId::from_static("row-root"), 0, writer_mode));

        for d in deltas {
            let drag = machine.update_divider_drag(d).unwrap();
            let w0 = drag.preview_weights[0].1;
            let w1 = drag.preview_weights[1].1;
            prop_assert!(w0.is_finite() && w1.is_finite());
            prop_assert!((w0 + w1 - 2.0).abs() < 1e-6);
            prop_assert!(w0 >= 2.0 * MIN_SPLIT_FRACTION - 1e-6);
            prop_assert!(w1 >= 2.0 * MIN_SPLIT_FRACTION - 1e-6);
            prop_assert_eq!(drag.should_resize_pty(), writer_mode);
        }
    }

    /// Rapidly closing all panes of a tab coalesces into a single `CloseTab` write (`DP-062`).
    #[test]
    fn rapid_close_of_all_tab_panes_coalesces_to_one_write(disposition_end in any::<bool>()) {
        let doc = seed_layout();
        let disp = if disposition_end {
            CloseDisposition::End
        } else {
            CloseDisposition::Keep
        };
        let mut coalescer = CloseCoalescer::new();
        coalescer.push(LayoutIntent::ClosePane {
            space_id: SpaceId::from_static("sp-main"),
            tab_id: TabId::from_static("tb-main"),
            pane_id: PaneId::from_static("p-a"),
            disposition: disp,
        });
        coalescer.push(LayoutIntent::ClosePane {
            space_id: SpaceId::from_static("sp-main"),
            tab_id: TabId::from_static("tb-main"),
            pane_id: PaneId::from_static("p-b"),
            disposition: disp,
        });
        let drained = coalescer.drain_coalesced(Some(&doc));
        prop_assert_eq!(drained.len(), 1);
        let is_close_tab = matches!(
            &drained[0],
            LayoutIntent::CloseTab { space_id, tab_id, disposition }
            if space_id.as_str() == "sp-main" && tab_id.as_str() == "tb-main" && *disposition == disp
        );
        prop_assert!(is_close_tab);

        // Capture + close + restore roundtrip preserves exact pane count.
        let entry = capture_closed_entry(
            &doc,
            LayoutIntentId::from_static("00000000-0000-4000-8000-000000000001"),
            &SpaceId::from_static("sp-main"),
            &TabId::from_static("tb-main"),
            None,
            |_| None,
        ).unwrap();
        let PureEditOutcome::Settled { after: Some(closed), .. } =
            apply_layout_intent(1, Some(&doc), 1, &drained[0], None) else {
            return Err(TestCaseError::fail("close tab did not settle"));
        };
        let PureEditOutcome::Settled { after: Some(restored), .. } =
            apply_layout_intent(2, Some(&closed), 2, &LayoutIntent::RestoreClosed { entry }, None) else {
            return Err(TestCaseError::fail("restore tab did not settle"));
        };
        let parsed = parse_layout_document(3, &restored).unwrap();
        prop_assert_eq!(parsed.spaces.len(), 1);
        prop_assert_eq!(parsed.spaces[0].tabs[0].panes().len(), 2);
    }
}
