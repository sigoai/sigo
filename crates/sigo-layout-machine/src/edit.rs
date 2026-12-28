//! Pure, order-preserving in-place layout edits, CAS convergence helpers, topic JSON patch
//! application, and rapid-close coalescing (`sigo-layout-machine`, ADR-0087).

use alloc::borrow::ToOwned;
use alloc::collections::{BTreeMap, BTreeSet};
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sigo_types::id::{LayoutIntentId, PaneId, SpaceId, SplitId, TabId, TerminalId};

mod blocks;
mod operations;
use operations::{move_pane, move_tab, rename, rename_pane, reorder_spaces, resize_split};
mod coalescing;
mod patch;
mod tree;
use blocks::{make_file_block, make_split_node, make_terminal_block};
pub use coalescing::CloseCoalescer;
pub use patch::apply_topic_patch;
use tree::{
    find_file_pane_id, find_node_by_id, find_node_by_id_mut, find_tab_root, find_tab_root_mut,
    remove_node_from_tree, split_pane_in_tree, swap_panes,
};
pub(crate) use tree::{preview_close, preview_split};

use crate::model::{
    MovePaneTarget, SplitChildSize, SplitDirection, empty_layout_value, layout_ids,
};

/// Agent launch preset matching `LayoutService` (`sigo.layout.v1.AgentPreset`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AgentPreset {
    Claude,
    Codex,
    OpenCode,
    Antigravity,
    Pi,
}

impl AgentPreset {
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            Self::OpenCode => "OpenCode",
            Self::Antigravity => "Antigravity",
            Self::Pi => "Pi",
        }
    }
}

/// Terminal launch mode for `CreateTerminal`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TerminalLaunch {
    Shell,
    Command {
        command: String,
    },
    AgentPreset {
        preset: AgentPreset,
        /// First message for the agent; empty starts it with none.
        #[serde(default, skip_serializing_if = "String::is_empty")]
        prompt: String,
    },
}

/// Placement target for `CreateTerminal`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum CreateTerminalPlacement {
    Space {
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        folder: Option<String>,
    },
    Tab {
        #[serde(rename = "spaceId")]
        space_id: SpaceId,
    },
    TabCurrentDirectory {
        #[serde(rename = "spaceId")]
        space_id: SpaceId,
        #[serde(default)]
        terminal: Option<TerminalId>,
    },
    Split {
        #[serde(rename = "spaceId")]
        space_id: SpaceId,
        #[serde(rename = "tabId")]
        tab_id: TabId,
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        direction: SplitDirection,
    },
    SplitCurrentDirectory {
        #[serde(rename = "spaceId")]
        space_id: SpaceId,
        #[serde(rename = "tabId")]
        tab_id: TabId,
        #[serde(rename = "paneId")]
        pane_id: PaneId,
        direction: SplitDirection,
        #[serde(default)]
        terminal: Option<TerminalId>,
    },
}

/// Disposition when closing a pane or tab.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CloseDisposition {
    #[default]
    Keep,
    End,
    EndIfIdle,
}

/// Persisted snapshot of a closed pane or tab for Reopen Closed (`DP-060`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosedEntry {
    /// Unique restore intent UUID for idempotent replay.
    pub id: LayoutIntentId,
    /// Display label for the undo toast (e.g. `"zsh"` or `"Main"`).
    pub label: String,
    /// `true` when an entire tab was closed; `false` when a single pane was closed.
    pub is_tab: bool,
    /// JSON string of the Space containing only the affected Tab before close.
    pub closed_space_json: String,
    /// Closed pane ID, or `None` when the whole Tab was closed.
    pub pane_id: Option<PaneId>,
    /// Window-local focus of a Tab before it closed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focused_pane_id: Option<PaneId>,
    /// Original zero-based index of the Space.
    pub space_index: usize,
    /// Original zero-based index of the Tab within the Space.
    pub tab_index: usize,
    /// Terminals in the closed subtree that were already shown elsewhere at close time.
    pub shared_terminals: Vec<TerminalId>,
}

impl ClosedEntry {
    /// Terminals this close took off the screen: 1 for a pane, all of its panes for a Tab.
    #[must_use]
    pub fn terminal_count(&self) -> usize {
        if !self.is_tab {
            return 1;
        }
        self.closed_terminals().len().max(1)
    }

    /// Terminals that no pane shows any more because of this close.
    #[must_use]
    pub fn hidden_terminals(&self) -> Vec<TerminalId> {
        let mut terminals = self.closed_terminals();
        terminals.retain(|id| !self.shared_terminals.contains(id));
        terminals
    }

    fn closed_terminals(&self) -> Vec<TerminalId> {
        let mut terminals = Vec::new();
        if let Ok(space) = serde_json::from_str::<Value>(&self.closed_space_json)
            && let Some(root) = space.pointer("/tabs/0/root")
            && let Some(closed) = match &self.pane_id {
                Some(pane_id) => find_node_by_id(root, pane_id),
                None => Some(root),
            }
        {
            collect_terminals_in_value(closed, &mut terminals);
        }
        terminals
    }
}

/// Parameters for creating a new Git worktree alongside a new terminal (`CreateTerminalIntent`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewWorktreeSpec {
    pub name: String,
    pub branch: String,
}

/// Pure domain layout edit intents mirrored 1:1 onto `LayoutService/EditLayout`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum LayoutIntent {
    #[serde(rename_all = "camelCase")]
    CreateTerminal {
        id: LayoutIntentId,
        placement: CreateTerminalPlacement,
        run: TerminalLaunch,
        #[serde(default)]
        worktree: Option<String>,
        #[serde(default)]
        new_worktree: Option<NewWorktreeSpec>,
        #[serde(default)]
        name: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    SplitPane {
        id: LayoutIntentId,
        space_id: SpaceId,
        tab_id: TabId,
        pane_id: PaneId,
        terminal: TerminalId,
        direction: SplitDirection,
        #[serde(default)]
        title: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    OpenFilePane {
        id: LayoutIntentId,
        space_id: SpaceId,
        tab_id: TabId,
        pane_id: PaneId,
        path: String,
        direction: SplitDirection,
    },
    #[serde(rename_all = "camelCase")]
    ClosePane {
        space_id: SpaceId,
        tab_id: TabId,
        pane_id: PaneId,
        #[serde(default)]
        disposition: CloseDisposition,
    },
    #[serde(rename_all = "camelCase")]
    CollapseFinishedShell {
        space_id: SpaceId,
        tab_id: TabId,
        pane_id: PaneId,
        terminal: TerminalId,
        created_ms: u64,
        finished_ms: u64,
    },
    #[serde(rename_all = "camelCase")]
    CloseTab {
        space_id: SpaceId,
        tab_id: TabId,
        #[serde(default)]
        disposition: CloseDisposition,
    },
    #[serde(rename_all = "camelCase")]
    Rename {
        space_id: SpaceId,
        #[serde(default)]
        tab_id: Option<TabId>,
        name: String,
    },
    #[serde(rename_all = "camelCase")]
    RenamePane {
        space_id: SpaceId,
        tab_id: TabId,
        pane_id: PaneId,
        name: String,
    },
    #[serde(rename_all = "camelCase")]
    MoveTab {
        space_id: SpaceId,
        tab_id: TabId,
        index: usize,
    },
    #[serde(rename_all = "camelCase")]
    ResizeSplit {
        space_id: SpaceId,
        tab_id: TabId,
        split_id: SplitId,
        sizes: Vec<SplitChildSize>,
    },
    #[serde(rename_all = "camelCase")]
    ReorderSpaces { order: Vec<SpaceId> },
    #[serde(rename_all = "camelCase")]
    MovePane {
        #[serde(default)]
        id: Option<LayoutIntentId>,
        space_id: SpaceId,
        tab_id: TabId,
        pane_id: PaneId,
        target: MovePaneTarget,
    },
    #[serde(rename_all = "camelCase")]
    RestoreClosed { entry: ClosedEntry },
}

/// Started terminal info needed when applying `CreateTerminal` purely in-memory.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StartedTerminal {
    pub address: TerminalId,
    pub cwd: Option<String>,
}

/// Result of applying a single [`LayoutIntent`] against a versioned JSON document.
#[derive(Clone, Debug, PartialEq)]
pub enum PureEditOutcome {
    Conflict {
        current_version: u64,
    },
    Settled {
        obsolete: bool,
        created_space_id: Option<SpaceId>,
        created_tab_id: Option<TabId>,
        created_pane_id: Option<PaneId>,
        focused_pane_id: Option<PaneId>,
        after: Option<Value>,
    },
}

/// Applies `intent` at `expected_version` against `(current_version, current_doc)` in place on an
/// order-preserving JSON clone so unknown keys and unknown node types survive untouched.
#[must_use]
pub fn apply_layout_intent(
    current_version: u64,
    current_doc: Option<&Value>,
    expected_version: u64,
    intent: &LayoutIntent,
    started: Option<&StartedTerminal>,
) -> PureEditOutcome {
    if current_version != expected_version {
        return PureEditOutcome::Conflict { current_version };
    }

    let mut doc = current_doc.cloned().unwrap_or_else(empty_layout_value);

    match intent {
        LayoutIntent::CreateTerminal {
            id,
            placement,
            name,
            ..
        } => {
            if already_placed(&doc, id) {
                return settled_noop(false);
            }
            let Some(started) = started else {
                return settled_noop(true);
            };
            if let Some((space_id, tab_id, pane_id)) =
                apply_create_terminal(&mut doc, id, placement, name.as_deref(), started)
            {
                PureEditOutcome::Settled {
                    obsolete: false,
                    created_space_id: space_id,
                    created_tab_id: tab_id,
                    created_pane_id: Some(pane_id.clone()),
                    focused_pane_id: Some(pane_id),
                    after: Some(doc),
                }
            } else {
                settled_noop(true)
            }
        }
        LayoutIntent::SplitPane {
            id,
            space_id,
            tab_id,
            pane_id,
            terminal,
            direction,
            title,
        } => {
            let Some(ids) = layout_ids(id) else {
                return settled_noop(true);
            };
            let Some(tab_root) = find_tab_root_mut(&mut doc, space_id, tab_id) else {
                return settled_noop(true);
            };
            if find_node_by_id(tab_root, &ids.pane_id).is_some() {
                return settled_noop(false);
            }
            let new_block = make_terminal_block(&ids.pane_id, terminal, title.as_deref());
            if !split_pane_in_tree(tab_root, pane_id, new_block, *direction, &ids.group_id) {
                return settled_noop(true);
            }
            PureEditOutcome::Settled {
                obsolete: false,
                created_space_id: None,
                created_tab_id: None,
                created_pane_id: Some(ids.pane_id.clone()),
                focused_pane_id: Some(ids.pane_id),
                after: Some(doc),
            }
        }
        LayoutIntent::OpenFilePane {
            id,
            space_id,
            tab_id,
            pane_id,
            path,
            direction,
        } => {
            let Some(ids) = layout_ids(id) else {
                return settled_noop(true);
            };
            let Some(tab_root) = find_tab_root_mut(&mut doc, space_id, tab_id) else {
                return settled_noop(true);
            };
            if let Some(existing) = find_file_pane_id(tab_root, path) {
                return PureEditOutcome::Settled {
                    obsolete: false,
                    created_space_id: None,
                    created_tab_id: None,
                    created_pane_id: None,
                    focused_pane_id: Some(existing),
                    after: None,
                };
            }
            let new_block = make_file_block(&ids.pane_id, path);
            if !split_pane_in_tree(tab_root, pane_id, new_block, *direction, &ids.group_id) {
                return settled_noop(true);
            }
            PureEditOutcome::Settled {
                obsolete: false,
                created_space_id: None,
                created_tab_id: None,
                created_pane_id: Some(ids.pane_id.clone()),
                focused_pane_id: Some(ids.pane_id),
                after: Some(doc),
            }
        }
        LayoutIntent::ClosePane {
            space_id,
            tab_id,
            pane_id,
            ..
        }
        | LayoutIntent::CollapseFinishedShell {
            space_id,
            tab_id,
            pane_id,
            ..
        } => {
            if let LayoutIntent::CollapseFinishedShell { terminal, .. } = intent {
                let bound = find_tab_root(&doc, space_id, tab_id)
                    .and_then(|root| find_node_by_id(root, pane_id))
                    .and_then(|pane| pane.pointer("/content/terminal"))
                    .and_then(Value::as_str);
                if bound != Some(terminal.as_str()) {
                    return settled_noop(true);
                }
            }
            if !close_pane_in_doc(&mut doc, space_id, tab_id, pane_id) {
                return settled_noop(true);
            }
            PureEditOutcome::Settled {
                obsolete: false,
                created_space_id: None,
                created_tab_id: None,
                created_pane_id: None,
                focused_pane_id: None,
                after: Some(doc),
            }
        }
        LayoutIntent::CloseTab {
            space_id, tab_id, ..
        } => {
            if !close_tab_in_doc(&mut doc, space_id, tab_id) {
                return settled_noop(true);
            }
            PureEditOutcome::Settled {
                obsolete: false,
                created_space_id: None,
                created_tab_id: None,
                created_pane_id: None,
                focused_pane_id: None,
                after: Some(doc),
            }
        }
        LayoutIntent::Rename {
            space_id,
            tab_id,
            name,
        } => rename(doc, space_id, tab_id.as_ref(), name),
        LayoutIntent::RenamePane {
            space_id,
            tab_id,
            pane_id,
            name,
        } => rename_pane(doc, space_id, tab_id, pane_id, name),
        LayoutIntent::MoveTab {
            space_id,
            tab_id,
            index,
        } => move_tab(doc, space_id, tab_id, *index),
        LayoutIntent::ResizeSplit {
            space_id,
            tab_id,
            split_id,
            sizes,
        } => resize_split(doc, space_id, tab_id, split_id, sizes),
        LayoutIntent::ReorderSpaces { order } => reorder_spaces(doc, order),
        LayoutIntent::MovePane {
            id,
            space_id,
            tab_id,
            pane_id,
            target,
        } => move_pane(doc, id.as_ref(), space_id, tab_id, pane_id, target),
        LayoutIntent::RestoreClosed { entry } => {
            let Ok(closed_space) = serde_json::from_str::<Value>(&entry.closed_space_json) else {
                return settled_noop(true);
            };
            match restore_closed_in_doc(&mut doc, entry, &closed_space, &BTreeSet::new()) {
                Some(restored_pane) => PureEditOutcome::Settled {
                    obsolete: false,
                    created_space_id: None,
                    created_tab_id: None,
                    created_pane_id: None,
                    focused_pane_id: Some(restored_pane),
                    after: Some(doc),
                },
                None => settled_noop(true),
            }
        }
    }
}

/// Captures a [`ClosedEntry`] snapshot before closing a pane or tab so Reopen Closed (`DP-060`)
/// can restore the exact Space/Tab/Pane structure and detect shared terminals.
///
/// What nobody named is called as `title_of` says its terminal is.
#[must_use]
pub fn capture_closed_entry(
    doc: &Value,
    restore_id: LayoutIntentId,
    space_id: &SpaceId,
    tab_id: &TabId,
    pane_id: Option<&PaneId>,
    title_of: impl Fn(&TerminalId) -> Option<String>,
) -> Option<ClosedEntry> {
    let spaces = doc.get("spaces")?.as_array()?;
    let (space_index, space) = spaces
        .iter()
        .enumerate()
        .find(|(_, s)| s.get("id").and_then(Value::as_str) == Some(space_id.as_str()))?;
    let tabs = space.get("tabs")?.as_array()?;
    let (tab_index, tab) = tabs
        .iter()
        .enumerate()
        .find(|(_, t)| t.get("id").and_then(Value::as_str) == Some(tab_id.as_str()))?;

    let mut closed_terminals = Vec::new();
    let name = if let Some(pid) = pane_id {
        let pane = find_node_by_id(tab.get("root")?, pid)?;
        collect_terminals_in_value(pane, &mut closed_terminals);
        pane.get("title")
    } else {
        collect_terminals_in_value(tab.get("root")?, &mut closed_terminals);
        tab.get("name")
    };
    let label = name
        .and_then(Value::as_str)
        .filter(|name| !name.trim().is_empty())
        .map(str::to_owned)
        .or_else(|| closed_terminals.iter().find_map(title_of))
        .unwrap_or_else(|| String::from(if pane_id.is_some() { "pane" } else { "tab" }));

    // Count all terminal occurrences across the entire document to identify shared terminals.
    let mut counts: BTreeMap<TerminalId, usize> = BTreeMap::new();
    for sp in spaces {
        if let Some(sp_tabs) = sp.get("tabs").and_then(Value::as_array) {
            for tb in sp_tabs {
                if let Some(root) = tb.get("root") {
                    let mut ts = Vec::new();
                    collect_terminals_in_value(root, &mut ts);
                    for t in ts {
                        *counts.entry(t).or_insert(0) += 1;
                    }
                }
            }
        }
    }
    let mut closed_counts: BTreeMap<TerminalId, usize> = BTreeMap::new();
    for t in &closed_terminals {
        *closed_counts.entry(t.clone()).or_insert(0) += 1;
    }
    let shared_terminals: Vec<TerminalId> = closed_counts
        .into_iter()
        .filter(|(t, c)| counts.get(t).copied().unwrap_or(0) > *c)
        .map(|(t, _)| t)
        .collect();

    let mut single_tab_space = space.clone();
    if let Some(obj) = single_tab_space.as_object_mut() {
        obj.insert(String::from("tabs"), Value::Array(vec![tab.clone()]));
    }
    let closed_space_json = serde_json::to_string(&single_tab_space).ok()?;

    Some(ClosedEntry {
        id: restore_id,
        label,
        is_tab: pane_id.is_none(),
        closed_space_json,
        pane_id: pane_id.cloned(),
        focused_pane_id: None,
        space_index,
        tab_index,
        shared_terminals,
    })
}

fn settled_noop(obsolete: bool) -> PureEditOutcome {
    PureEditOutcome::Settled {
        obsolete,
        created_space_id: None,
        created_tab_id: None,
        created_pane_id: None,
        focused_pane_id: None,
        after: None,
    }
}

fn already_placed(doc: &Value, intent_id: &LayoutIntentId) -> bool {
    let Some(ids) = layout_ids(intent_id) else {
        return false;
    };
    let Some(spaces) = doc.get("spaces").and_then(Value::as_array) else {
        return false;
    };
    for space in spaces {
        if space.get("id").and_then(Value::as_str) == Some(ids.space_id.as_str()) {
            return true;
        }
        if let Some(tabs) = space.get("tabs").and_then(Value::as_array) {
            for tab in tabs {
                if tab.get("id").and_then(Value::as_str) == Some(ids.tab_id.as_str()) {
                    return true;
                }
                if let Some(root) = tab.get("root")
                    && find_node_by_id(root, &ids.pane_id).is_some()
                {
                    return true;
                }
            }
        }
    }
    false
}

fn apply_create_terminal(
    doc: &mut Value,
    intent_id: &LayoutIntentId,
    placement: &CreateTerminalPlacement,
    name: Option<&str>,
    started: &StartedTerminal,
) -> Option<(Option<SpaceId>, Option<TabId>, PaneId)> {
    let ids = layout_ids(intent_id)?;
    let block = make_terminal_block(&ids.pane_id, &started.address, name);
    match placement {
        CreateTerminalPlacement::Space {
            name: sp_name,
            folder,
        } => {
            let spaces = doc.get_mut("spaces")?.as_array_mut()?;
            let mut tab = Map::new();
            tab.insert(String::from("id"), Value::String(ids.tab_id.to_string()));
            tab.insert(
                String::from("name"),
                Value::String(name.unwrap_or("Main").to_owned()),
            );
            tab.insert(String::from("root"), block);

            let resolved_folder = folder.as_deref().or(started.cwd.as_deref()).unwrap_or("");
            let resolved_name = sp_name
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned)
                .or_else(|| {
                    resolved_folder
                        .rsplit('/')
                        .find(|seg| !seg.is_empty())
                        .map(str::to_owned)
                })
                .unwrap_or_else(|| String::from("Space"));

            let mut space = Map::new();
            space.insert(String::from("id"), Value::String(ids.space_id.to_string()));
            space.insert(String::from("name"), Value::String(resolved_name));
            space.insert(
                String::from("folder"),
                Value::String(resolved_folder.to_owned()),
            );
            space.insert(String::from("tabs"), Value::Array(vec![Value::Object(tab)]));
            spaces.push(Value::Object(space));
            Some((Some(ids.space_id), Some(ids.tab_id), ids.pane_id))
        }
        CreateTerminalPlacement::Tab { space_id }
        | CreateTerminalPlacement::TabCurrentDirectory { space_id, .. } => {
            let spaces = doc.get_mut("spaces")?.as_array_mut()?;
            let space = spaces
                .iter_mut()
                .find(|s| s.get("id").and_then(Value::as_str) == Some(space_id.as_str()))?;
            let tabs = space.get_mut("tabs")?.as_array_mut()?;
            let mut tab = Map::new();
            tab.insert(String::from("id"), Value::String(ids.tab_id.to_string()));
            if let Some(label) = name {
                tab.insert(String::from("name"), Value::String(label.to_owned()));
            }
            tab.insert(String::from("root"), block);
            tabs.push(Value::Object(tab));
            Some((None, Some(ids.tab_id), ids.pane_id))
        }
        CreateTerminalPlacement::Split {
            space_id,
            tab_id,
            pane_id,
            direction,
        }
        | CreateTerminalPlacement::SplitCurrentDirectory {
            space_id,
            tab_id,
            pane_id,
            direction,
            ..
        } => {
            let root = find_tab_root_mut(doc, space_id, tab_id)?;
            if !split_pane_in_tree(root, pane_id, block, *direction, &ids.group_id) {
                return None;
            }
            Some((None, None, ids.pane_id))
        }
    }
}

fn close_pane_in_doc(
    doc: &mut Value,
    space_id: &SpaceId,
    tab_id: &TabId,
    pane_id: &PaneId,
) -> bool {
    let Some(root) = find_tab_root_mut(doc, space_id, tab_id) else {
        return false;
    };
    if root.get("id").and_then(Value::as_str) == Some(pane_id.as_str()) {
        // Closing the sole root pane closes the tab (and space if last tab).
        return close_tab_in_doc(doc, space_id, tab_id);
    }
    remove_node_from_tree(root, pane_id).is_some()
}

fn close_tab_in_doc(doc: &mut Value, space_id: &SpaceId, tab_id: &TabId) -> bool {
    let Some(spaces) = doc.get_mut("spaces").and_then(Value::as_array_mut) else {
        return false;
    };
    let Some(space_idx) = spaces
        .iter()
        .position(|s| s.get("id").and_then(Value::as_str) == Some(space_id.as_str()))
    else {
        return false;
    };
    let Some(tabs) = spaces
        .get_mut(space_idx)
        .and_then(|space| space.get_mut("tabs"))
        .and_then(Value::as_array_mut)
    else {
        return false;
    };
    let Some(tab_idx) = tabs
        .iter()
        .position(|t| t.get("id").and_then(Value::as_str) == Some(tab_id.as_str()))
    else {
        return false;
    };
    tabs.remove(tab_idx);
    if tabs.is_empty() {
        spaces.remove(space_idx);
    }
    true
}

fn restore_closed_in_doc(
    doc: &mut Value,
    entry: &ClosedEntry,
    closed_space: &Value,
    exited: &BTreeSet<TerminalId>,
) -> Option<PaneId> {
    let space_id: SpaceId = closed_space.get("id")?.as_str()?.parse().ok()?;
    let closed_tab = closed_space.get("tabs")?.as_array()?.first()?;
    let tab_id: TabId = closed_tab.get("id")?.as_str()?.parse().ok()?;
    let closed_root = closed_tab.get("root")?;

    let target_pane_val = match entry.pane_id.as_ref() {
        Some(pid) => find_node_by_id(closed_root, pid)?.clone(),
        None => closed_root.clone(),
    };
    let mut terms = Vec::new();
    collect_terminals_in_value(&target_pane_val, &mut terms);
    if !terms.is_empty() && terms.iter().all(|t| exited.contains(t)) {
        return None;
    }

    let spaces = doc.get_mut("spaces")?.as_array_mut()?;
    if let Some(space) = spaces
        .iter_mut()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(space_id.as_str()))
    {
        let tabs = space.get_mut("tabs")?.as_array_mut()?;
        if let Some(pid) = entry.pane_id.as_ref()
            && let Some(tab) = tabs
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(tab_id.as_str()))
            && let Some(root) = tab.get_mut("root")
        {
            if find_node_by_id(root, pid).is_some() {
                return Some(pid.to_owned());
            }
            if let Some(first_id) = first_block_id(root) {
                let ids = layout_ids(&entry.id)?;
                if split_pane_in_tree(
                    root,
                    &first_id,
                    target_pane_val.clone(),
                    SplitDirection::Right,
                    &ids.group_id,
                ) {
                    return Some(pid.to_owned());
                }
            }
        }
        // Tab was closed or original pane container gone -> insert tab back at clamped index.
        let insert_at = entry.tab_index.min(tabs.len());
        let mut restored_tab = closed_tab.clone();
        if entry.pane_id.is_some()
            && let Some(tobj) = restored_tab.as_object_mut()
        {
            tobj.insert(String::from("root"), target_pane_val);
        }
        let focus = restored_tab.get("root").and_then(first_block_id);
        tabs.insert(insert_at, restored_tab);
        return focus;
    }

    let insert_at = entry.space_index.min(spaces.len());
    let mut restored_space = closed_space.clone();
    if entry.pane_id.is_some()
        && let Some(tab) = restored_space
            .get_mut("tabs")
            .and_then(Value::as_array_mut)
            .and_then(|ts| ts.first_mut())
        && let Some(tobj) = tab.as_object_mut()
    {
        tobj.insert(String::from("root"), target_pane_val);
    }
    let focus = restored_space
        .get("tabs")
        .and_then(Value::as_array)
        .and_then(|ts| ts.first())
        .and_then(|t| t.get("root"))
        .and_then(first_block_id);
    spaces.insert(insert_at, restored_space);
    focus
}

fn first_block_id(node: &Value) -> Option<PaneId> {
    if node.get("type").and_then(Value::as_str) == Some("block") {
        return node.get("id")?.as_str()?.parse().ok();
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            if let Some(found) = first_block_id(child) {
                return Some(found);
            }
        }
    }
    None
}

fn collect_block_ids(node: &Value, out: &mut Vec<PaneId>) {
    if node.get("type").and_then(Value::as_str) == Some("block") {
        if let Some(id) = node
            .get("id")
            .and_then(Value::as_str)
            .and_then(|id| id.parse().ok())
        {
            out.push(id);
        }
        return;
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            collect_block_ids(child, out);
        }
    }
}

fn collect_terminals_in_value(node: &Value, out: &mut Vec<TerminalId>) {
    if node.get("type").and_then(Value::as_str) == Some("block") {
        if let Some(term) = node
            .get("content")
            .and_then(|c| c.get("terminal"))
            .and_then(Value::as_str)
            .and_then(|id| id.parse().ok())
        {
            out.push(term);
        }
        return;
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            collect_terminals_in_value(child, out);
        }
    }
}
