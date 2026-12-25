//! Moving a pane out of its tab: into another tab of its Space, or into a new one.
//!
//! The layout contract has no single intent for this. The pane is first shown at its new place and
//! then closed at the old one with its program kept, so a failure in between never hides a terminal.

use alloc::borrow::ToOwned;
use alloc::string::{String, ToString as _};
use alloc::vec;
use alloc::vec::Vec;

use serde_json::json;

use crate::edit::{CloseDisposition, ClosedEntry, LayoutIntent};
use crate::model::{LayoutModel, PaneNode, SplitDirection, layout_ids};

/// The edits that move a pane, to apply in order.
#[derive(Clone, Debug, PartialEq)]
pub struct PaneTransfer {
    /// The tab that has the pane afterwards.
    pub tab_id: String,
    /// The pane that shows the terminal there.
    pub pane_id: String,
    pub intents: Vec<LayoutIntent>,
}

/// Why a pane cannot leave its tab.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum PaneTransferError {
    #[error("the pane is no longer in the layout")]
    UnknownPane,
    #[error("the target tab is no longer in the layout")]
    UnknownTarget,
    #[error("the pane is in the target tab already")]
    SameTab,
    /// Its tab would close; the tab can be moved instead.
    #[error("the pane is the only one of its tab")]
    OnlyPane,
    #[error("the pane shows no terminal")]
    NoTerminal,
}

/// Where a pane is now.
#[derive(Clone, Copy, Debug)]
pub struct PaneSource<'a> {
    pub space_id: &'a str,
    pub tab_id: &'a str,
    pub pane_id: &'a str,
}

impl PaneSource<'_> {
    fn find<'m>(
        &self,
        model: &'m LayoutModel,
    ) -> Result<(&'m PaneNode, String), PaneTransferError> {
        let tab = model
            .tab(self.space_id, self.tab_id)
            .ok_or(PaneTransferError::UnknownPane)?;
        let pane = tab
            .root
            .find_pane(self.pane_id)
            .ok_or(PaneTransferError::UnknownPane)?;
        if tab.panes().len() < 2 {
            return Err(PaneTransferError::OnlyPane);
        }
        let terminal = pane.terminal_id().ok_or(PaneTransferError::NoTerminal)?;
        Ok((pane, terminal.to_owned()))
    }

    fn close(&self) -> LayoutIntent {
        LayoutIntent::ClosePane {
            space_id: self.space_id.to_owned(),
            tab_id: self.tab_id.to_owned(),
            pane_id: self.pane_id.to_owned(),
            disposition: CloseDisposition::Keep,
        }
    }
}

/// Moves a pane to the right of the first pane of `target_tab_id`. `id` is a new UUID.
pub fn plan_pane_to_tab(
    model: &LayoutModel,
    source: PaneSource<'_>,
    target_tab_id: &str,
    id: &str,
) -> Result<PaneTransfer, PaneTransferError> {
    if source.tab_id == target_tab_id {
        return Err(PaneTransferError::SameTab);
    }
    let (pane, terminal) = source.find(model)?;
    let beside = model
        .tab(source.space_id, target_tab_id)
        .and_then(|tab| tab.panes().first().map(|pane| pane.id.clone()))
        .ok_or(PaneTransferError::UnknownTarget)?;
    let pane_id = layout_ids(id).pane_id;
    let mut intents = vec![LayoutIntent::SplitPane {
        id: id.to_owned(),
        space_id: source.space_id.to_owned(),
        tab_id: target_tab_id.to_owned(),
        pane_id: beside,
        terminal,
        direction: SplitDirection::Right,
        title: pane.title.clone(),
    }];
    // The computer does not take a name with a split.
    if let Some(name) = &pane.title {
        intents.push(LayoutIntent::RenamePane {
            space_id: source.space_id.to_owned(),
            tab_id: target_tab_id.to_owned(),
            pane_id: pane_id.clone(),
            name: name.clone(),
        });
    }
    intents.push(source.close());
    Ok(PaneTransfer {
        tab_id: target_tab_id.to_owned(),
        pane_id,
        intents,
    })
}

/// Moves a pane into a new tab at the end of its Space. `id` is a new UUID.
pub fn plan_pane_to_new_tab(
    model: &LayoutModel,
    source: PaneSource<'_>,
    id: &str,
) -> Result<PaneTransfer, PaneTransferError> {
    let (pane, terminal) = source.find(model)?;
    let (space_index, space) = model
        .spaces
        .iter()
        .enumerate()
        .find(|(_, space)| space.id == source.space_id)
        .ok_or(PaneTransferError::UnknownPane)?;
    let ids = layout_ids(id);
    let mut root = json!({
        "id": ids.pane_id,
        "type": "block",
        "content": { "terminal": terminal },
    });
    if let (Some(fields), Some(title)) = (root.as_object_mut(), &pane.title) {
        fields.insert("title".to_owned(), json!(title));
    }
    let closed_space = json!({
        "id": source.space_id,
        "tabs": [{ "id": ids.tab_id, "root": root }],
    });
    let entry = ClosedEntry {
        id: id.to_owned(),
        label: pane.title.clone().unwrap_or_default(),
        is_tab: true,
        closed_space_json: closed_space.to_string(),
        pane_id: None,
        focused_pane_id: None,
        space_index,
        tab_index: space.tabs.len(),
        shared_terminals: vec![terminal],
    };
    Ok(PaneTransfer {
        tab_id: ids.tab_id,
        pane_id: ids.pane_id,
        intents: vec![LayoutIntent::RestoreClosed { entry }, source.close()],
    })
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;
    use crate::edit::{PureEditOutcome, apply_layout_intent};
    use crate::model::parse_layout_document;

    const ID: &str = "3f2b8a52-6f0e-4d53-9f0e-0d6c2f1f7a11";

    fn document() -> Value {
        json!({ "spaces": [{ "id": "s", "tabs": [
            { "id": "one", "root": { "id": "g", "type": "row", "children": [
                { "id": "a", "type": "block", "content": { "terminal": "t-a" } },
                { "id": "b", "type": "block", "content": { "terminal": "t-b" }, "title": "Build" },
                { "id": "f", "type": "block", "content": { "file": { "path": "/x" } } },
            ] } },
            { "id": "two", "root": { "id": "c", "type": "block", "content": { "terminal": "t-c" } } },
        ] }] })
    }

    fn model(document: &Value) -> LayoutModel {
        parse_layout_document(1, document).unwrap()
    }

    fn source(pane_id: &str) -> PaneSource<'_> {
        PaneSource {
            space_id: "s",
            tab_id: "one",
            pane_id,
        }
    }

    /// The terminals of each tab after every edit of the plan.
    fn steps(plan: &PaneTransfer) -> (Vec<Vec<Vec<String>>>, LayoutModel) {
        let mut document = document();
        let mut steps = Vec::new();
        for intent in &plan.intents {
            let outcome = apply_layout_intent(1, Some(&document), 1, intent, None);
            let PureEditOutcome::Settled {
                obsolete: false,
                after,
                ..
            } = outcome
            else {
                panic!("{intent:?} gave {outcome:?}");
            };
            if let Some(after) = after {
                document = after;
            }
            let tabs = &model(&document).spaces[0].tabs;
            steps.push(
                tabs.iter()
                    .map(|tab| {
                        let panes = tab.panes();
                        let shown = panes.iter().filter_map(|pane| pane.terminal_id());
                        shown.map(ToOwned::to_owned).collect()
                    })
                    .collect(),
            );
        }
        let after = model(&document);
        (steps, after)
    }

    #[test]
    fn a_pane_goes_beside_the_first_pane_of_the_other_tab_and_keeps_its_name() {
        let plan = plan_pane_to_tab(&model(&document()), source("b"), "two", ID).unwrap();
        let (steps, after) = steps(&plan);
        for step in &steps {
            assert!(step.iter().flatten().any(|id| id == "t-b"), "{step:?}");
        }
        assert_eq!(
            steps.last().unwrap(),
            &vec![
                vec!["t-a".to_owned()],
                vec!["t-c".to_owned(), "t-b".to_owned()]
            ]
        );
        let moved = after.tab("s", &plan.tab_id).unwrap();
        let moved = moved.root.find_pane(&plan.pane_id).unwrap();
        assert_eq!(moved.title.as_deref(), Some("Build"));
        assert!(plan.intents.iter().any(
            |intent| matches!(intent, LayoutIntent::RenamePane { name, .. } if name == "Build")
        ));
    }

    #[test]
    fn a_pane_goes_into_a_new_tab_at_the_end_and_keeps_its_name() {
        let plan = plan_pane_to_new_tab(&model(&document()), source("b"), ID).unwrap();
        let (steps, after) = steps(&plan);
        for step in &steps {
            assert!(step.iter().flatten().any(|id| id == "t-b"), "{step:?}");
        }
        assert_eq!(after.spaces[0].tabs.len(), 3);
        let last = &after.spaces[0].tabs[2];
        assert_eq!(last.id, plan.tab_id);
        let moved = last.root.find_pane(&plan.pane_id).unwrap();
        assert_eq!(moved.terminal_id(), Some("t-b"));
        assert_eq!(moved.title.as_deref(), Some("Build"));
    }

    #[test]
    fn what_cannot_move_says_why() {
        let model = model(&document());
        let to_two = |pane| plan_pane_to_tab(&model, source(pane), "two", ID).unwrap_err();
        assert_eq!(to_two("gone"), PaneTransferError::UnknownPane);
        assert_eq!(to_two("f"), PaneTransferError::NoTerminal);
        assert_eq!(
            plan_pane_to_tab(&model, source("a"), "one", ID),
            Err(PaneTransferError::SameTab)
        );
        assert_eq!(
            plan_pane_to_tab(&model, source("a"), "gone", ID),
            Err(PaneTransferError::UnknownTarget)
        );
        let only = PaneSource {
            space_id: "s",
            tab_id: "two",
            pane_id: "c",
        };
        assert_eq!(
            plan_pane_to_new_tab(&model, only, ID),
            Err(PaneTransferError::OnlyPane)
        );
    }
}
