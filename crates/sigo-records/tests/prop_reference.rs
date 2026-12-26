//! Property tests for terminal reference parsing and resolution (ADR-0063, ADR-0085 section 2).

use std::collections::BTreeMap;

use proptest::collection::{btree_map, vec};
use proptest::option;
use proptest::prelude::*;
use proptest::sample::select;
use sigo_records::reference::*;
use sigo_types::id::{CoreId, PaneId, SpaceId, TabId};
use sigo_types::test_support::PropTier;

/// IDs rich in level delimiters, escapes, control characters, and CJK. Blank IDs are not valid.
fn resource_id() -> impl Strategy<Value = String> {
    let ch = prop_oneof![
        4 => select(vec!['%', ':', '/', '.', ' ', '\u{7f}', '\u{85}', '\n']),
        3 => proptest::char::range('a', 'f'),
        2 => proptest::char::range('\u{4e00}', '\u{9fff}'),
        1 => any::<char>(),
    ];
    vec(ch, 1..12)
        .prop_map(String::from_iter)
        .prop_filter("blank ID", |id| !id.trim().is_empty())
}

/// A location that is complete down to its resource kind. Only the target may be left out.
fn location() -> impl Strategy<Value = (ReferenceLocation, ResourceKind)> {
    (
        select(RESOURCE_KINDS.to_vec()),
        proptest::array::uniform5(resource_id()),
        any::<bool>(),
    )
        .prop_map(
            |(kind, [computer, target, space, tab, pane], with_target)| {
                let has_target =
                    kind == ResourceKind::Target || (with_target && kind != ResourceKind::Computer);
                let location = ReferenceLocation {
                    computer_id: computer.into(),
                    target_id: has_target.then_some(target.into()),
                    space_id: (kind >= ResourceKind::Space).then_some(space.into()),
                    tab_id: (kind >= ResourceKind::Tab).then_some(tab.into()),
                    pane_id: (kind >= ResourceKind::Pane).then_some(pane.into()),
                    terminal_address: None,
                };
                (location, kind)
            },
        )
}

/// Arbitrary text, and delimiter soup with broken percent escapes.
fn selector() -> impl Strategy<Value = String> {
    let token = select(vec![
        "%",
        "%A",
        "%ZZ",
        "%FF",
        "%C3%28",
        "%00",
        "%2F",
        "%E7%95%8C",
        ":",
        "/",
        ".",
        " ",
        "\0",
        "\u{9f}",
        "a",
        "b",
        "\u{754c}",
    ]);
    prop_oneof![
        any::<String>(),
        vec(token, 0..12).prop_map(|tokens| tokens.concat()),
    ]
}

/// Short IDs and names over a tiny alphabet, so exact, prefix, and ambiguous matches all occur.
fn short_name() -> impl Strategy<Value = String> {
    vec(select(vec!['a', 'A', 'b', '.', '/', '\u{754c}']), 1..4).prop_map(String::from_iter)
}

/// Siblings with unique IDs, in an order unrelated to the ID order.
fn siblings<T: Clone + std::fmt::Debug + 'static>(
    item: impl Strategy<Value = T> + 'static,
) -> BoxedStrategy<Vec<(String, T)>> {
    btree_map(short_name(), item, 0..4)
        .prop_map(|items: BTreeMap<String, T>| Vec::from_iter(items))
        .prop_shuffle()
        .boxed()
}

fn catalog() -> impl Strategy<Value = Vec<ReferenceComputer>> {
    let name = || option::of(short_name());
    let path = || option::of(select(vec!["/one".to_owned(), "/two".to_owned()]));
    let panes = siblings((name(), path())).prop_map(|panes| {
        panes
            .into_iter()
            .map(|(id, (name, terminal_address))| ReferencePane {
                id: id.into(),
                name,
                terminal_address: terminal_address.map(Into::into),
            })
            .collect::<Vec<_>>()
    });
    let tabs = siblings((name(), panes)).prop_map(|tabs| {
        tabs.into_iter()
            .map(|(id, (name, panes))| ReferenceTab {
                id: id.into(),
                name,
                panes,
            })
            .collect::<Vec<_>>()
    });
    let spaces = siblings((name(), path(), tabs)).prop_map(|spaces| {
        spaces
            .into_iter()
            .map(|(id, (name, checkout_directory, tabs))| ReferenceSpace {
                id: id.into(),
                name,
                checkout_directory,
                tabs,
            })
            .collect::<Vec<_>>()
    });
    let targets = siblings((name(), any::<bool>(), path(), spaces)).prop_map(|targets| {
        targets
            .into_iter()
            .map(
                |(id, (name, default, socket_path, spaces))| ReferenceTarget {
                    id: id.into(),
                    name,
                    default,
                    socket_path,
                    spaces,
                },
            )
            .collect::<Vec<_>>()
    });
    siblings((name(), targets)).prop_map(|computers| {
        computers
            .into_iter()
            .map(|(id, (name, targets))| ReferenceComputer {
                id: id.into(),
                name,
                targets,
            })
            .collect()
    })
}

fn context() -> impl Strategy<Value = Option<ReferenceContext>> {
    let path = || select(vec!["/one".to_owned(), "/two".to_owned()]);
    let pane = (path(), path()).prop_map(|(socket_path, terminal_address)| ReferenceContextPane {
        socket_path,
        terminal_address: terminal_address.into(),
    });
    option::of(
        (option::of(pane), option::of(path())).prop_map(|(pane, checkout_directory)| {
            ReferenceContext {
                pane,
                checkout_directory,
            }
        }),
    )
}

/// The same catalog with every list of siblings reversed.
fn reversed(catalog: &[ReferenceComputer]) -> Vec<ReferenceComputer> {
    let mut catalog = catalog.to_vec();
    catalog.reverse();
    for computer in &mut catalog {
        computer.targets.reverse();
        for target in &mut computer.targets {
            target.spaces.reverse();
            for space in &mut target.spaces {
                space.tabs.reverse();
                for tab in &mut space.tabs {
                    tab.panes.reverse();
                }
            }
        }
    }
    catalog
}

fn pane_locations(catalog: &[ReferenceComputer]) -> Vec<ReferenceLocation> {
    let mut out = Vec::new();
    for computer in catalog {
        for target in &computer.targets {
            for space in &target.spaces {
                for tab in &space.tabs {
                    for pane in &tab.panes {
                        out.push(ReferenceLocation {
                            computer_id: computer.id.clone(),
                            target_id: Some(target.id.clone()),
                            space_id: Some(space.id.clone()),
                            tab_id: Some(tab.id.clone()),
                            pane_id: Some(pane.id.clone()),
                            terminal_address: pane.terminal_address.clone(),
                        });
                    }
                }
            }
        }
    }
    out
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

    #[test]
    fn prop_selector_round_trip((location, kind) in location()) {
        let parts = parse_reference(&reference_selector(&location), kind);
        prop_assert_eq!(
            parts,
            Some(ReferenceParts {
                computer: Some(location.computer_id.into_inner()),
                target: location.target_id.map(CoreId::into_inner),
                space: location.space_id.map(SpaceId::into_inner),
                tab: location.tab_id.map(TabId::into_inner),
                pane: location.pane_id.map(PaneId::into_inner),
            })
        );
    }

    #[test]
    fn prop_arbitrary_selectors_parse_without_panicking(selector in selector()) {
        for kind in RESOURCE_KINDS {
            let Some(parts) = parse_reference(&selector, kind) else { continue };
            for part in [parts.computer, parts.target, parts.space, parts.tab, parts.pane] {
                prop_assert!(part.is_none_or(|part| !part.trim().is_empty()));
            }
        }
    }

    #[test]
    fn prop_resolution_is_deterministic_with_sorted_candidates(
        catalog in catalog(),
        kind in select(RESOURCE_KINDS.to_vec()),
        selector in option::of(prop_oneof![
            selector(),
            vec(short_name(), 1..4).prop_map(|parts| parts.join("/")),
        ]),
        context in context(),
    ) {
        let resolve = |catalog: &[ReferenceComputer]| {
            resolve_reference(catalog, kind, selector.as_deref(), context.as_ref())
        };
        let resolution = resolve(&catalog);
        // Catalog order is an accident of discovery and must not change the answer.
        prop_assert_eq!(&resolution, &resolve(&reversed(&catalog)));
        if let ReferenceResolution::Missing { candidates }
        | ReferenceResolution::Ambiguous { candidates } = resolution
        {
            prop_assert!(candidates.is_sorted_by(|a, b| a.selector < b.selector));
        }
    }

    #[test]
    fn prop_every_pane_resolves_from_its_own_selector(
        catalog in catalog(),
        context in context(),
    ) {
        for location in pane_locations(&catalog) {
            let selector = reference_selector(&location);
            prop_assert_eq!(
                resolve_reference(&catalog, ResourceKind::Pane, Some(&selector), context.as_ref()),
                ReferenceResolution::Resolved { location }
            );
        }
    }
}
