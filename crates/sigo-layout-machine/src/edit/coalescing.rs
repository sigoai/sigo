//! Merge sibling closes into one atomic tab close.
use super::{CloseDisposition, LayoutIntent, collect_block_ids, find_tab_root};
use alloc::collections::{BTreeMap, BTreeSet};
use alloc::vec::Vec;
use serde_json::Value;
use sigo_types::id::{PaneId, SpaceId, TabId};

/// Rapid consecutive pane/tab close coalescer (`DP-062`).
///
/// Deduplicates repeated closes and collapses a burst of sibling pane closes that empty a whole
/// tab into a single `CloseTab` write so rapid consecutive closes emit at most one document write.
#[derive(Clone, Debug, Default)]
pub struct CloseCoalescer {
    pending: Vec<LayoutIntent>,
}

impl CloseCoalescer {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&mut self, intent: LayoutIntent) {
        if !self.pending.contains(&intent) {
            self.pending.push(intent);
        }
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.pending.is_empty()
    }

    /// Drains queued closes, collapsing bursts that close every pane of a tab into one `CloseTab`.
    pub fn drain_coalesced(&mut self, doc: Option<&Value>) -> Vec<LayoutIntent> {
        let queued = core::mem::take(&mut self.pending);
        if queued.len() <= 1 {
            return queued;
        }
        let Some(doc) = doc else {
            return queued;
        };

        // Group `ClosePane` intents by `(space_id, tab_id)` with identical disposition.
        let mut by_tab: BTreeMap<(SpaceId, TabId), Vec<(PaneId, CloseDisposition)>> =
            BTreeMap::new();
        for intent in &queued {
            if let LayoutIntent::ClosePane {
                space_id,
                tab_id,
                pane_id,
                disposition,
            } = intent
            {
                by_tab
                    .entry((space_id.clone(), tab_id.clone()))
                    .or_default()
                    .push((pane_id.clone(), *disposition));
            }
        }

        let mut collapse_tabs: BTreeMap<(SpaceId, TabId), CloseDisposition> = BTreeMap::new();
        for ((space_id, tab_id), panes) in &by_tab {
            let Some(first_disp) = panes.first().map(|(_, d)| *d) else {
                continue;
            };
            if !panes.iter().all(|(_, d)| *d == first_disp) {
                continue;
            }
            if let Some(root) = find_tab_root(doc, space_id, tab_id) {
                let mut all_ids = Vec::new();
                collect_block_ids(root, &mut all_ids);
                let closed_set: BTreeSet<&str> = panes.iter().map(|(id, _)| id.as_str()).collect();
                if !all_ids.is_empty() && all_ids.iter().all(|id| closed_set.contains(id.as_str()))
                {
                    collapse_tabs.insert((space_id.clone(), tab_id.clone()), first_disp);
                }
            }
        }

        let mut emitted_tabs: BTreeSet<(SpaceId, TabId)> = BTreeSet::new();
        let mut result = Vec::with_capacity(queued.len());
        for intent in queued {
            match intent {
                LayoutIntent::ClosePane {
                    space_id,
                    tab_id,
                    pane_id,
                    disposition,
                } => {
                    let key = (space_id.clone(), tab_id.clone());
                    if let Some(&tab_disp) = collapse_tabs.get(&key) {
                        if emitted_tabs.insert(key) {
                            result.push(LayoutIntent::CloseTab {
                                space_id,
                                tab_id,
                                disposition: tab_disp,
                            });
                        }
                    } else {
                        result.push(LayoutIntent::ClosePane {
                            space_id,
                            tab_id,
                            pane_id,
                            disposition,
                        });
                    }
                }
                other => result.push(other),
            }
        }
        result
    }
}
