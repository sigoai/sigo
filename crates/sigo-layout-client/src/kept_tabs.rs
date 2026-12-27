//! Tabs whose panes stay mounted while another tab is in front, so going back to one shows views
//! that are already there instead of building them again.

use std::collections::VecDeque;
use std::time::Duration;

use sigo_layout_machine::{
    LayoutModel, SolvedPaneRect, SpaceModel, StageSize, TabModel,
    solve_layout_geometry_with_overrides,
};
use sigo_types::id::{SpaceId, TabId};
use tokio::time::Instant;

/// Most panes kept out of sight. A hidden pane draws nothing, but its views and its last frame
/// take memory.
const MAX_KEPT_PANES: usize = 24;

/// How long the tab in front stays the same before others are made ready, so that this never runs
/// while somebody goes through tabs.
const QUIET: Duration = Duration::from_millis(400);

/// A hidden pane and the place it comes back to.
#[derive(Debug, Clone, PartialEq)]
pub struct KeptPane {
    pub rect: SolvedPaneRect,
    /// Its tab has no other pane.
    pub alone: bool,
}

/// Tab IDs, the one in front first, then the ones that were, latest first.
#[derive(Debug, Default)]
pub struct KeptTabs {
    recent: VecDeque<TabId>,
    fronted_at: Option<Instant>,
}

impl KeptTabs {
    pub fn bring_to_front(&mut self, tab_id: &TabId) {
        if self.recent.front().is_some_and(|front| front == tab_id) {
            return;
        }
        self.recent.retain(|id| id != tab_id);
        self.recent.push_front(tab_id.clone());
        self.fronted_at = Some(Instant::now());
    }

    /// Makes one tab of the Space in front ready that was not opened yet. One at a time leaves room
    /// for a click between them, and it takes only free places: a tab somebody used stays.
    pub fn ready_one(&mut self, model: &LayoutModel, active_space_id: Option<&SpaceId>) {
        if self.fronted_at.is_none_or(|at| at.elapsed() < QUIET) {
            return;
        }
        let kept: usize = self
            .recent
            .iter()
            .skip(1)
            .filter_map(|id| find_tab(model, id))
            .map(|(_, tab)| tab.panes().len())
            .sum();
        let next = model
            .spaces
            .iter()
            .find(|space| active_space_id == Some(&space.id))
            .and_then(|space| {
                space.tabs.iter().find(|tab| {
                    !self.recent.contains(&tab.id) && kept + tab.panes().len() <= MAX_KEPT_PANES
                })
            });
        if let Some(tab) = next {
            self.recent.push_back(tab.id.clone());
        }
    }

    /// Forgets the tabs that `model` does not have any more.
    pub fn retain_in(&mut self, model: &LayoutModel) {
        self.recent.retain(|id| model.space_of_tab(id).is_some());
    }

    /// Hidden panes with the place they come back to. The tabs of the Space in front go first: they
    /// are one click away. A tab is kept whole or not at all.
    pub fn panes(
        &self,
        model: &LayoutModel,
        active_space_id: Option<&SpaceId>,
        active_tab_id: Option<&TabId>,
        stage: StageSize,
    ) -> Vec<KeptPane> {
        let hidden = || {
            self.recent
                .iter()
                .filter(|id| active_tab_id != Some(*id))
                .filter_map(|id| {
                    let (space, tab) = find_tab(model, id)?;
                    Some((active_space_id == Some(&space.id), tab))
                })
        };
        let here = hidden().filter(|(in_front, _)| *in_front);
        let elsewhere = hidden().filter(|(in_front, _)| !*in_front);

        let mut kept = Vec::new();
        for (_, tab) in here.chain(elsewhere) {
            let solved = solve_layout_geometry_with_overrides(&tab.root, stage, None, &[]);
            if kept.len() + solved.panes.len() > MAX_KEPT_PANES {
                break;
            }
            let alone = solved.panes.len() == 1;
            kept.extend(
                solved
                    .panes
                    .into_iter()
                    .map(|rect| KeptPane { rect, alone }),
            );
        }
        kept
    }
}

fn find_tab<'a>(model: &'a LayoutModel, id: &TabId) -> Option<(&'a SpaceModel, &'a TabModel)> {
    let space = model.space_of_tab(id)?;
    let tab = space.tabs.iter().find(|tab| tab.id == *id)?;
    Some((space, tab))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{KeptTabs, LayoutModel, MAX_KEPT_PANES, QUIET, SpaceId, StageSize, TabId};

    const STAGE: StageSize = StageSize {
        width: 1000.0,
        height: 600.0,
    };

    fn space_id(id: &str) -> SpaceId {
        id.parse().unwrap()
    }

    fn tab_id(id: &str) -> TabId {
        id.parse().unwrap()
    }

    /// Spaces with their tabs, each as an ID and how many panes it has.
    fn model(spaces: &[(&str, &[(&str, usize)])]) -> LayoutModel {
        let spaces: Vec<_> = spaces
            .iter()
            .map(|(space, tabs)| {
                let tabs: Vec<_> = tabs
                    .iter()
                    .map(|(tab, panes)| {
                        let children: Vec<_> = (1..=*panes)
                            .map(|n| {
                                json!({
                                    "type": "block",
                                    "id": format!("{tab}-p{n}"),
                                    "content": { "type": "terminal", "terminalId": format!("{tab}-t{n}") },
                                })
                            })
                            .collect();
                        let root = json!({
                            "type": "row", "id": format!("{tab}-root"),
                            "children": children,
                        });
                        json!({ "id": tab, "root": root })
                    })
                    .collect();
                json!({ "id": space, "tabs": tabs })
            })
            .collect();
        sigo_layout_machine::parse_layout_document(1, &json!({ "version": 1, "spaces": spaces }))
            .unwrap()
    }

    fn kept(tabs: &KeptTabs, model: &LayoutModel, space: &str, tab: &str) -> Vec<String> {
        tabs.panes(model, Some(&space_id(space)), Some(&tab_id(tab)), STAGE)
            .into_iter()
            .map(|pane| pane.rect.pane_id.into_inner())
            .collect()
    }

    #[test]
    fn keeps_tabs_that_were_in_front_and_the_space_in_front_first() {
        let model = model(&[
            ("s1", &[("a", 1), ("b", 2), ("never", 1)]),
            ("s2", &[("c", 1)]),
        ]);
        let mut tabs = KeptTabs::default();
        for tab in ["a", "c", "b"] {
            tabs.bring_to_front(&tab_id(tab));
        }
        assert_eq!(kept(&tabs, &model, "s1", "b"), ["a-p1", "c-p1"]);
        tabs.bring_to_front(&tab_id("c"));
        assert_eq!(kept(&tabs, &model, "s2", "c"), ["b-p1", "b-p2", "a-p1"]);
    }

    #[test]
    fn a_kept_pane_waits_where_it_comes_back_to() {
        let model = model(&[("s1", &[("a", 1), ("b", 2)])]);
        let mut tabs = KeptTabs::default();
        tabs.bring_to_front(&tab_id("b"));
        tabs.bring_to_front(&tab_id("a"));
        let panes = tabs.panes(&model, Some(&space_id("s1")), Some(&tab_id("a")), STAGE);
        assert_eq!(panes.len(), 2);
        assert!(
            panes
                .iter()
                .all(|pane| !pane.alone && pane.rect.rect.width < STAGE.width)
        );
        tabs.bring_to_front(&tab_id("b"));
        let panes = tabs.panes(&model, Some(&space_id("s1")), Some(&tab_id("b")), STAGE);
        assert!(
            panes
                .iter()
                .all(|pane| pane.alone && pane.rect.rect.width >= STAGE.width)
        );
    }

    #[test]
    fn drops_the_tab_that_was_away_longest_and_closed_tabs() {
        let half = MAX_KEPT_PANES / 2;
        let before = model(&[("s1", &[("a", half), ("b", half), ("c", half), ("d", 1)])]);
        let mut tabs = KeptTabs::default();
        for tab in ["a", "b", "c", "d"] {
            tabs.bring_to_front(&tab_id(tab));
        }
        let panes = kept(&tabs, &before, "s1", "d");
        assert_eq!(panes.len(), MAX_KEPT_PANES);
        assert!(!panes.iter().any(|pane| pane.starts_with("a-")));

        let after = model(&[("s1", &[("a", 1), ("d", 1)])]);
        tabs.retain_in(&after);
        assert_eq!(kept(&tabs, &after, "s1", "d"), ["a-p1"]);
    }

    #[tokio::test(start_paused = true)]
    async fn readies_the_other_tabs_of_the_space_one_by_one_once_it_is_quiet() {
        let model = model(&[
            ("s1", &[("a", 1), ("b", 2), ("c", 1)]),
            ("s2", &[("other", 1)]),
        ]);
        let mut tabs = KeptTabs::default();
        tabs.bring_to_front(&tab_id("a"));
        tabs.ready_one(&model, Some(&space_id("s1")));
        assert_eq!(kept(&tabs, &model, "s1", "a"), Vec::<String>::new());

        tokio::time::advance(QUIET).await;
        tabs.ready_one(&model, Some(&space_id("s1")));
        assert_eq!(kept(&tabs, &model, "s1", "a"), ["b-p1", "b-p2"]);
        for _ in 0..3 {
            tabs.ready_one(&model, Some(&space_id("s1")));
        }
        assert_eq!(kept(&tabs, &model, "s1", "a"), ["b-p1", "b-p2", "c-p1"]);
    }

    #[tokio::test(start_paused = true)]
    async fn readying_a_tab_never_drops_one_that_was_used() {
        let model = model(&[
            ("s1", &[("a", 1), ("wide", 2), ("slim", 1)]),
            ("s2", &[("used", MAX_KEPT_PANES - 1)]),
        ]);
        let mut tabs = KeptTabs::default();
        tabs.bring_to_front(&tab_id("used"));
        tabs.bring_to_front(&tab_id("a"));
        tokio::time::advance(QUIET).await;
        for _ in 0..3 {
            tabs.ready_one(&model, Some(&space_id("s1")));
        }
        let panes = kept(&tabs, &model, "s1", "a");
        assert_eq!(panes.len(), MAX_KEPT_PANES);
        assert!(panes.contains(&String::from("slim-p1")));
        assert!(panes.contains(&String::from("used-p1")));
    }
}
