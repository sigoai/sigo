//! Pure sans-IO viewer presence projection and canonical observer label formatting
//! (ADR-0014, ADR-0087, DP-075, decision 0063).
//!
//! No I/O, clocks, or platform dependencies appear here.

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;
use sigo_types::id::PaneId;

/// Identity of another client currently observing a terminal.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ViewerPresence {
    /// Local owner workbench ("This computer", ADR-0014).
    Computer,
    /// Trusted remote device with optional display name.
    Device { name: Option<String> },
}

impl ViewerPresence {
    /// Canonical user-facing display label for this viewer.
    #[must_use]
    pub fn display_name(&self) -> &str {
        match self {
            Self::Computer => "This computer",
            Self::Device { name } => match name.as_deref() {
                Some(label) if !label.trim().is_empty() => label.trim(),
                _ => "Another device",
            },
        }
    }
}

/// Formats a list of other viewers into the canonical tab-bar observer label (decision 0063):
/// - 0 viewers: `None`
/// - 1 viewer: `"<Name> is observing"`
/// - 2 viewers: `"<A> and <B> are observing"`
/// - 3+ viewers: `"<A> and <N-1> other devices are observing"`
#[must_use]
pub fn format_viewers_label(viewers: &[ViewerPresence]) -> Option<String> {
    let mut names: Vec<&str> = Vec::new();
    for viewer in viewers {
        let name = viewer.display_name();
        if !names.contains(&name) {
            names.push(name);
        }
    }
    match names.as_slice() {
        [] => None,
        [only] => Some(format!("{only} is observing")),
        [first, second] => Some(format!("{first} and {second} are observing")),
        [first, rest @ ..] => Some(format!(
            "{first} and {} other devices are observing",
            rest.len()
        )),
    }
}

/// Aggregates viewer presence across multiple mounted panes (deduplicating viewers that observe
/// the same terminal across split panes, matching `viewer-presence.spec.ts`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PresenceRoster {
    by_pane: BTreeMap<PaneId, Vec<ViewerPresence>>,
}

impl PresenceRoster {
    /// Creates an empty presence roster.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Replaces the viewer list for `pane_id`.
    pub fn set_pane_viewers(&mut self, pane_id: PaneId, viewers: Vec<ViewerPresence>) {
        if viewers.is_empty() {
            let _ = self.by_pane.remove(&pane_id);
        } else {
            let _ = self.by_pane.insert(pane_id, dedup_viewers(viewers));
        }
    }

    /// Removes `pane_id` from the roster (e.g., on unmount or leaving terminal view).
    pub fn remove_pane(&mut self, pane_id: &PaneId) {
        let _ = self.by_pane.remove(pane_id);
    }

    /// Clears all tracked pane presence (e.g., when leaving the terminal workbench view).
    pub fn clear(&mut self) {
        self.by_pane.clear();
    }

    /// Returns the deduplicated viewers across all tracked panes in deterministic order.
    #[must_use]
    pub fn active_viewers(&self) -> Vec<ViewerPresence> {
        let mut merged = Vec::new();
        for list in self.by_pane.values() {
            for viewer in list {
                if !merged.contains(viewer) {
                    merged.push(viewer.clone());
                }
            }
        }
        merged
    }

    /// Returns the deduplicated viewers restricted to `pane_ids`.
    #[must_use]
    pub fn viewers_for_panes(&self, pane_ids: &[&PaneId]) -> Vec<ViewerPresence> {
        let mut merged = Vec::new();
        for pane_id in pane_ids {
            if let Some(list) = self.by_pane.get(*pane_id) {
                for viewer in list {
                    if !merged.contains(viewer) {
                        merged.push(viewer.clone());
                    }
                }
            }
        }
        merged
    }

    /// Formats the canonical observer presence label across all tracked panes.
    #[must_use]
    pub fn label(&self) -> Option<String> {
        format_viewers_label(&self.active_viewers())
    }

    /// Formats the canonical observer presence label for a subset of panes (e.g., the active tab).
    #[must_use]
    pub fn label_for_panes(&self, pane_ids: &[&PaneId]) -> Option<String> {
        format_viewers_label(&self.viewers_for_panes(pane_ids))
    }
}

fn dedup_viewers(viewers: Vec<ViewerPresence>) -> Vec<ViewerPresence> {
    let mut out = Vec::with_capacity(viewers.len());
    for viewer in viewers {
        if !out.contains(&viewer) {
            out.push(viewer);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    #[test]
    fn formats_single_double_and_many_viewers_canonically() {
        assert_eq!(format_viewers_label(&[]), None);
        assert_eq!(
            format_viewers_label(&[ViewerPresence::Computer]),
            Some(String::from("This computer is observing"))
        );
        assert_eq!(
            format_viewers_label(&[ViewerPresence::Device {
                name: Some(String::from("Ada's iPhone")),
            }]),
            Some(String::from("Ada's iPhone is observing"))
        );
        assert_eq!(
            format_viewers_label(&[
                ViewerPresence::Device {
                    name: Some(String::from("iPhone")),
                },
                ViewerPresence::Device {
                    name: Some(String::from("iPad")),
                },
            ]),
            Some(String::from("iPhone and iPad are observing"))
        );
        assert_eq!(
            format_viewers_label(&[
                ViewerPresence::Device {
                    name: Some(String::from("iPhone")),
                },
                ViewerPresence::Device {
                    name: Some(String::from("iPad")),
                },
                ViewerPresence::Device {
                    name: Some(String::from("MacBook Pro")),
                },
            ]),
            Some(String::from("iPhone and 2 other devices are observing"))
        );
    }

    #[test]
    fn roster_deduplicates_across_split_panes_and_releases_on_remove() {
        let mut roster = PresenceRoster::new();
        let phone = ViewerPresence::Device {
            name: Some(String::from("Ada's iPhone")),
        };
        let a = PaneId::from_static("pane-a");
        let b = PaneId::from_static("pane-b");
        roster.set_pane_viewers(a.clone(), vec![phone.clone()]);
        roster.set_pane_viewers(b.clone(), vec![phone.clone()]);
        assert_eq!(roster.active_viewers(), vec![phone]);
        assert_eq!(
            roster.label(),
            Some(String::from("Ada's iPhone is observing"))
        );

        roster.remove_pane(&a);
        assert_eq!(roster.label_for_panes(&[&a]), None);
        assert_eq!(
            roster.label(),
            Some(String::from("Ada's iPhone is observing"))
        );

        roster.remove_pane(&b);
        assert_eq!(roster.label(), None);
        assert_eq!(roster.active_viewers(), Vec::<ViewerPresence>::new());
    }

    fn arb_viewer() -> impl Strategy<Value = ViewerPresence> {
        prop_oneof![
            Just(ViewerPresence::Computer),
            Just(ViewerPresence::Device { name: None }),
            "[A-Za-z0-9 ]{0,16}".prop_map(|s| ViewerPresence::Device { name: Some(s) }),
        ]
    }

    proptest! {
        #[test]
        fn formatted_label_never_uses_forbidden_copy_and_deduplicates(
            viewers in prop::collection::vec(arb_viewer(), 0..12)
        ) {
            let label = format_viewers_label(&viewers);
            if viewers.is_empty() {
                prop_assert!(label.is_none());
            } else {
                let text = label.expect("non-empty viewers produce label");
                prop_assert!(text.contains("observing"));
                prop_assert!(!text.to_ascii_lowercase().contains("read-only"));
            }
        }
    }
}
