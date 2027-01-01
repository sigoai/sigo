//! Shared Space display naming, linked worktree grouping, and Tab display title derivation
//! for `sigo-layout-client` (SIGO-1102).
//!
//! - Space display names delegate directly to [`sigo_types::space_name::space_display_name`],
//!   the exact same implementation used by `sigo-daemon`'s `WorkbenchService/GetCatalog`.
//! - Linked worktree grouping mirrors `groupSpaces()` in `contexts/layout/src/client.ts`.
//! - Tab display titles delegate directly to [`herdr_client::tab_label::tab_label`].

use std::collections::{BTreeMap, HashMap, HashSet};

use herdr_client::programs::TerminalProgram;
use herdr_client::tab_label::{TabLabelTerminal, tab_label, telling_agent_title};
use sigo_layout_machine::SpaceModel;
use sigo_types::id::{PaneId, SpaceId, TerminalId};
use sigo_types::space_name::{SpaceNameSources, space_display_name as shared_space_display_name};

use crate::types::{RepositoryWorktreeInfo, SpaceRepositoryInfo};

/// Derives a Space's display name from its explicit name, checkout root, first Terminal place,
/// launch folder, and 0-based index, folding `home` to `"~"`.
#[must_use]
pub fn space_display_name(
    space: &SpaceModel,
    index: usize,
    repositories: &BTreeMap<SpaceId, SpaceRepositoryInfo>,
    places: &BTreeMap<SpaceId, String>,
    home: Option<&str>,
) -> String {
    let checkout_path = repositories
        .get(&space.id)
        .map(|repo| repo.checkout.path.as_str());
    let place = places.get(&space.id).map(String::as_str);
    shared_space_display_name(
        space.name.as_deref(),
        space.folder.as_deref(),
        index,
        SpaceNameSources {
            checkout_path,
            place,
            home,
        },
    )
}

/// Returns `true` when `branch` is a conventional default Git branch (`"main"` or `"master"`).
#[must_use]
pub fn is_default_branch(branch: &str) -> bool {
    matches!(branch.trim(), "main" | "master")
}

/// Worktree metadata attached to a grouped Space entry.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SpaceWorktreeSummary {
    /// Repository identity (Git common dir).
    pub common_dir: String,
    /// Root path of this Space's checkout.
    pub checkout_path: String,
    /// Checkout branch name, or short HEAD SHA when detached; `None` when unknown.
    pub branch: Option<String>,
    /// `true` when `branch` is `"main"` or `"master"`.
    pub is_default_branch: bool,
    /// Commits behind upstream for this checkout, set only when `> 0`.
    pub behind: Option<u64>,
    /// `true` when this Space is a linked worktree rather than the main checkout.
    pub linked: bool,
    /// All worktrees belonging to the repository.
    pub worktrees: Vec<RepositoryWorktreeInfo>,
}

/// One Space after linked-worktree grouping under its repository's main checkout.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GroupedSpaceEntry {
    pub space_id: SpaceId,
    pub display_name: String,
    /// `true` when rendered indented directly beneath `parent_space_id`.
    pub nested: bool,
    /// Main checkout Space ID when `nested` is `true`.
    pub parent_space_id: Option<SpaceId>,
    /// Repository/worktree metadata when resolved for this Space.
    pub worktree: Option<SpaceWorktreeSummary>,
}

fn trim_path(path: &str) -> &str {
    path.trim().trim_end_matches(['/', '\\'])
}

/// Infers a parent checkout path from standard `.worktrees/` directory layouts when Git
/// repository projection is unavailable (e.g. a deleted/prunable worktree).
fn infer_worktree_parent(path: Option<&str>) -> Option<String> {
    let raw = path?.trim();
    if raw.is_empty() {
        return None;
    }
    // `<repo>/.worktrees/<name>` or `<repo>\.worktrees\<name>`
    for marker in ["/.worktrees/", "\\.worktrees\\"] {
        if let Some(pos) = raw.find(marker) {
            let tail = &raw[pos + marker.len()..];
            if !tail.is_empty() {
                let parent = trim_path(&raw[..pos]);
                if !parent.is_empty() {
                    return Some(parent.to_owned());
                }
            }
        }
    }
    // `<repo>.worktrees/<name>` or `<repo>.worktrees\<name>`
    for marker in [".worktrees/", ".worktrees\\"] {
        if let Some(pos) = raw.find(marker) {
            let tail = &raw[pos + marker.len()..];
            if !tail.is_empty() {
                let prefix = &raw[..pos];
                let has_basename = prefix
                    .rsplit(['/', '\\'])
                    .next()
                    .is_some_and(|seg| !seg.is_empty());
                if has_basename {
                    let parent = trim_path(prefix);
                    if !parent.is_empty() {
                        return Some(parent.to_owned());
                    }
                }
            }
        }
    }
    None
}

fn summarize_repository(repo: &SpaceRepositoryInfo) -> SpaceWorktreeSummary {
    let branch = repo
        .checkout
        .branch
        .as_deref()
        .or(repo.checkout.head.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let default_branch = branch.as_deref().is_some_and(is_default_branch);
    let behind = repo.checkout.behind.filter(|&n| n > 0);
    SpaceWorktreeSummary {
        common_dir: repo.common_dir.clone(),
        checkout_path: repo.checkout.path.clone(),
        branch,
        is_default_branch: default_branch,
        behind,
        linked: repo.checkout.linked,
        worktrees: repo.worktrees.clone(),
    }
}

/// Groups linked worktree Spaces directly beneath their repository's first main checkout Space
/// (matching `groupSpaces()` in `contexts/layout/src/client.ts`).
///
/// Linked worktree Spaces whose repository has no main checkout Space open remain top-level
/// (`nested = false`, `parent_space_id = None`) in their original relative order.
#[must_use]
pub fn group_spaces_by_worktree(
    spaces: &[SpaceModel],
    repositories: &BTreeMap<SpaceId, SpaceRepositoryInfo>,
    places: &BTreeMap<SpaceId, String>,
    home: Option<&str>,
) -> Vec<GroupedSpaceEntry> {
    struct Classified {
        item: Prepared,
        group: Option<String>,
        child: bool,
    }

    struct Prepared {
        space_id: SpaceId,
        display_name: String,
        worktree: Option<SpaceWorktreeSummary>,
        repo_key: Option<String>,
        parent_key: Option<String>,
        own_key: Option<String>,
    }

    let prepared: Vec<Prepared> = spaces
        .iter()
        .enumerate()
        .map(|(index, space)| {
            let repo = repositories.get(&space.id);
            let worktree = repo.map(summarize_repository);
            let display_name = space_display_name(space, index, repositories, places, home);
            let place = places
                .get(&space.id)
                .map(String::as_str)
                .filter(|s| !s.trim().is_empty());
            let folder = space.folder.as_deref().filter(|s| !s.trim().is_empty());
            let own = worktree
                .as_ref()
                .map(|w| w.checkout_path.as_str())
                .or(folder);
            let own_key = own
                .map(trim_path)
                .filter(|s| !s.is_empty())
                .map(|p| format!("path:{p}"));
            let repo_key = worktree.as_ref().map(|w| format!("repo:{}", w.common_dir));
            let parent_key = if repo_key.is_some() {
                None
            } else {
                infer_worktree_parent(place.or(folder)).map(|p| format!("path:{p}"))
            };
            Prepared {
                space_id: space.id.clone(),
                display_name,
                worktree,
                repo_key,
                parent_key,
                own_key,
            }
        })
        .collect();

    // Map main checkout path keys to their canonical group key so `.worktrees/` fallback children
    // can attach under an existing main Space.
    let mut aliases: HashMap<String, String> = HashMap::new();
    for item in &prepared {
        if item.parent_key.is_some() {
            continue;
        }
        if let Some(repo_key) = &item.repo_key {
            if let Some(wt) = &item.worktree
                && !wt.linked
            {
                let trimmed = trim_path(&wt.checkout_path);
                if !trimmed.is_empty() {
                    aliases.insert(format!("path:{trimmed}"), repo_key.clone());
                }
            }
        } else if let Some(own_key) = &item.own_key {
            aliases.insert(own_key.clone(), own_key.clone());
        }
    }

    let classified: Vec<Classified> = prepared
        .into_iter()
        .map(|item| {
            let group = item
                .repo_key
                .clone()
                .or_else(|| {
                    item.parent_key
                        .as_ref()
                        .and_then(|pk| aliases.get(pk).cloned())
                })
                .or_else(|| item.own_key.clone());
            let child = if item.repo_key.is_some() {
                item.worktree.as_ref().is_some_and(|w| w.linked)
            } else {
                item.parent_key.is_some() && group.is_some()
            };
            Classified { item, group, child }
        })
        .collect();

    let mut main_space_by_group: HashMap<String, SpaceId> = HashMap::new();
    for entry in &classified {
        if !entry.child
            && let Some(group) = &entry.group
        {
            main_space_by_group
                .entry(group.clone())
                .or_insert_with(|| entry.item.space_id.clone());
        }
    }

    let is_nested = |entry: &Classified| -> bool {
        entry.child
            && entry
                .group
                .as_deref()
                .is_some_and(|g| main_space_by_group.contains_key(g))
    };

    let mut placed_groups: HashSet<String> = HashSet::new();
    let mut out = Vec::with_capacity(classified.len());

    for entry in &classified {
        if is_nested(entry) {
            continue;
        }
        out.push(GroupedSpaceEntry {
            space_id: entry.item.space_id.clone(),
            display_name: entry.item.display_name.clone(),
            nested: false,
            parent_space_id: None,
            worktree: entry.item.worktree.clone(),
        });
        let Some(group) = &entry.group else {
            continue;
        };
        if entry.child || !placed_groups.insert(group.clone()) {
            continue;
        }
        let parent_id = entry.item.space_id.clone();
        for kid in classified
            .iter()
            .filter(|cand| is_nested(cand) && cand.group.as_deref() == Some(group.as_str()))
        {
            out.push(GroupedSpaceEntry {
                space_id: kid.item.space_id.clone(),
                display_name: kid.item.display_name.clone(),
                nested: true,
                parent_space_id: Some(parent_id.clone()),
                worktree: kid.item.worktree.clone(),
            });
        }
    }

    out
}

/// Program metadata for a terminal participating in Tab title derivation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TabTerminalProgramInfo {
    pub key: String,
    pub name: String,
    pub agent: bool,
}

/// Minimal terminal facts needed to derive a Tab display title via [`tab_display_title`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TabLabelTerminalInfo {
    pub address: TerminalId,
    pub title: String,
    pub program: Option<TabTerminalProgramInfo>,
}

/// The layout order includes panes that do not contain a terminal.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TabLabelPane {
    Terminal(TerminalId),
    Other(PaneId),
}

/// The informative part of an agent's live title, without its spinner and brand, or `None` when it
/// says nothing. [`herdr_client::tab_label::telling_agent_title`] is the single source of truth.
#[must_use]
pub fn agent_title(
    raw_title: &str,
    address: &TerminalId,
    program: &TabTerminalProgramInfo,
) -> Option<String> {
    let prog = TerminalProgram {
        key: program.key.clone(),
        name: program.name.clone(),
        agent: program.agent,
    };
    telling_agent_title(raw_title, address.as_str(), &prog)
}

/// Returns whether `raw_title` is an informative live title for an agent terminal.
#[must_use]
pub fn is_telling_agent_title(
    raw_title: &str,
    address: &TerminalId,
    program: &TabTerminalProgramInfo,
) -> bool {
    agent_title(raw_title, address, program).is_some()
}

/// Derives a Tab display title reusing [`herdr_client::tab_label::tab_label`].
///
/// Rules:
/// - Lead pane is the first agent pane in layout order, otherwise the first pane.
/// - Base title is explicit `tab_name` > lead program name > `"Terminal"`.
/// - When the lead pane is an agent, the tab is unnamed (or named after the program), and the
///   cleaned live title is informative (not empty, not the address/program name, not a path or
///   `user@host`), the cleaned live title replaces the base.
/// - Zoomed tabs append `" Z"`.
#[must_use]
pub fn tab_display_title(
    tab_name: Option<&str>,
    panes: &[TabLabelPane],
    terminals: &[TabLabelTerminalInfo],
    zoomed: bool,
) -> String {
    let converted: Vec<TabLabelTerminal> = terminals
        .iter()
        .map(|t| TabLabelTerminal {
            address: t.address.to_string(),
            title: t.title.clone(),
            program: t.program.as_ref().map(|p| TerminalProgram {
                key: p.key.clone(),
                name: p.name.clone(),
                agent: p.agent,
            }),
        })
        .collect();
    let addresses: Vec<String> = panes
        .iter()
        .map(|pane| match pane {
            TabLabelPane::Terminal(id) => id.to_string(),
            TabLabelPane::Other(id) => id.to_string(),
        })
        .collect();
    tab_label(tab_name, &addresses, &converted, zoomed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::RepositoryCheckoutInfo;

    fn make_space(id: &str, name: Option<&str>, folder: Option<&str>) -> SpaceModel {
        SpaceModel {
            id: id.parse().unwrap(),
            name: name.map(ToOwned::to_owned),
            folder: folder.map(ToOwned::to_owned),
            tabs: Vec::new(),
        }
    }

    fn make_repo(
        common_dir: &str,
        checkout_path: &str,
        branch: Option<&str>,
        behind: Option<u64>,
        linked: bool,
    ) -> SpaceRepositoryInfo {
        SpaceRepositoryInfo {
            common_dir: common_dir.to_owned(),
            branch: Some(String::from("main")),
            head: Some(String::from("abc1234")),
            behind: Some(0),
            worktrees: vec![
                RepositoryWorktreeInfo {
                    path: String::from("/Users/dev/sigo"),
                    branch: Some(String::from("main")),
                    head: Some(String::from("abc1234")),
                },
                RepositoryWorktreeInfo {
                    path: checkout_path.to_owned(),
                    branch: branch.map(ToOwned::to_owned),
                    head: Some(String::from("def5678")),
                },
            ],
            checkout: RepositoryCheckoutInfo {
                path: checkout_path.to_owned(),
                branch: branch.map(ToOwned::to_owned),
                head: Some(String::from("def5678")),
                behind,
                linked,
            },
        }
    }

    #[test]
    fn space_display_name_delegates_to_shared_rule_with_tilde_and_fallback() {
        let s1 = make_space("s1", None, Some("/Users/dev/initial"));
        let s2 = make_space("s2", None, None);
        let mut places = BTreeMap::new();
        places.insert(SpaceId::from_static("s1"), String::from("/Users/dev/"));
        let repos = BTreeMap::new();

        assert_eq!(
            space_display_name(&s1, 0, &repos, &places, Some("/Users/dev")),
            "~"
        );
        assert_eq!(
            space_display_name(&s2, 1, &repos, &places, Some("/Users/dev")),
            "Space 2"
        );
    }

    #[test]
    fn groups_linked_worktrees_under_main_checkout_with_branch_default_and_behind() {
        let spaces = vec![
            make_space("main-sp", None, Some("/Users/dev/sigo")),
            make_space("other-sp", Some("Notes"), Some("/Users/dev/notes")),
            make_space("wt-sp", None, Some("/Users/dev/sigo/.worktrees/feat-x")),
        ];
        let mut repos = BTreeMap::new();
        repos.insert(
            SpaceId::from_static("main-sp"),
            make_repo(
                "/Users/dev/sigo/.git",
                "/Users/dev/sigo",
                Some("main"),
                Some(0),
                false,
            ),
        );
        repos.insert(
            SpaceId::from_static("wt-sp"),
            make_repo(
                "/Users/dev/sigo/.git",
                "/Users/dev/sigo/.worktrees/feat-x",
                Some("feat/x"),
                Some(3),
                true,
            ),
        );
        let places = BTreeMap::new();

        let grouped = group_spaces_by_worktree(&spaces, &repos, &places, Some("/Users/dev"));
        assert_eq!(grouped.len(), 3);

        // Main checkout first.
        assert_eq!(grouped[0].space_id.as_str(), "main-sp");
        assert_eq!(grouped[0].display_name, "sigo");
        assert!(!grouped[0].nested);
        assert_eq!(grouped[0].parent_space_id, None);
        let main_wt = grouped[0].worktree.as_ref().unwrap();
        assert_eq!(main_wt.branch.as_deref(), Some("main"));
        assert!(main_wt.is_default_branch);
        assert_eq!(main_wt.behind, None);

        // Linked worktree pulled directly beneath main checkout.
        assert_eq!(grouped[1].space_id.as_str(), "wt-sp");
        assert_eq!(grouped[1].display_name, "feat-x");
        assert!(grouped[1].nested);
        assert_eq!(
            grouped[1].parent_space_id.as_ref().map(SpaceId::as_str),
            Some("main-sp")
        );
        let wt = grouped[1].worktree.as_ref().unwrap();
        assert_eq!(wt.branch.as_deref(), Some("feat/x"));
        assert!(!wt.is_default_branch);
        assert_eq!(wt.behind, Some(3));
        assert!(wt.linked);

        // Unrelated space stays after the main+worktree group.
        assert_eq!(grouped[2].space_id.as_str(), "other-sp");
        assert!(!grouped[2].nested);
    }

    #[test]
    fn orphan_linked_worktree_stays_top_level_and_deleted_worktree_path_nests_under_main() {
        let spaces = vec![
            make_space("orphan-wt", None, Some("/Users/dev/other/.worktrees/fix")),
            make_space("main-sp", None, Some("/Users/dev/sigo")),
            make_space("deleted-wt", None, Some("/Users/dev/sigo/.worktrees/old")),
        ];
        let mut repos = BTreeMap::new();
        repos.insert(
            SpaceId::from_static("orphan-wt"),
            make_repo(
                "/Users/dev/other/.git",
                "/Users/dev/other/.worktrees/fix",
                Some("fix/a"),
                None,
                true,
            ),
        );
        repos.insert(
            SpaceId::from_static("main-sp"),
            make_repo(
                "/Users/dev/sigo/.git",
                "/Users/dev/sigo",
                Some("master"),
                None,
                false,
            ),
        );
        let places = BTreeMap::new();

        let grouped = group_spaces_by_worktree(&spaces, &repos, &places, Some("/Users/dev"));
        assert_eq!(grouped[0].space_id.as_str(), "orphan-wt");
        assert!(!grouped[0].nested);
        assert_eq!(grouped[0].parent_space_id, None);

        assert_eq!(grouped[1].space_id.as_str(), "main-sp");
        assert!(!grouped[1].nested);
        assert!(grouped[1].worktree.as_ref().unwrap().is_default_branch);

        assert_eq!(grouped[2].space_id.as_str(), "deleted-wt");
        assert!(grouped[2].nested);
        assert_eq!(
            grouped[2].parent_space_id.as_ref().map(SpaceId::as_str),
            Some("main-sp")
        );
        assert!(grouped[2].worktree.is_none());
    }

    #[test]
    fn tab_display_title_covers_agent_lead_explicit_program_fallback_and_zoom() {
        let shell = TabLabelTerminalInfo {
            address: TerminalId::from_static("t1"),
            title: String::from("~/repos/sigo"),
            program: Some(TabTerminalProgramInfo {
                key: String::from("zsh"),
                name: String::from("zsh"),
                agent: false,
            }),
        };
        let agent = TabLabelTerminalInfo {
            address: TerminalId::from_static("t2"),
            title: String::from("⠋ [ ! ] Fix layout patch"),
            program: Some(TabTerminalProgramInfo {
                key: String::from("claude"),
                name: String::from("Claude Code"),
                agent: true,
            }),
        };
        let terms = vec![shell, agent];
        let panes = vec![
            TabLabelPane::Terminal(TerminalId::from_static("t1")),
            TabLabelPane::Terminal(TerminalId::from_static("t2")),
        ];

        // First agent pane wins over earlier shell pane, cleaned live title used.
        assert_eq!(
            tab_display_title(None, &panes, &terms, false),
            "Fix layout patch"
        );
        // Zoomed appends " Z".
        assert_eq!(
            tab_display_title(None, &panes, &terms, true),
            "Fix layout patch Z"
        );
        // Tab named after the agent program still uses cleaned live title.
        assert_eq!(
            tab_display_title(Some("Claude Code"), &panes, &terms, false),
            "Fix layout patch"
        );
        // Custom human tab name stays verbatim (with zoom suffix when zoomed).
        assert_eq!(
            tab_display_title(Some("Deploy"), &panes, &terms, true),
            "Deploy Z"
        );
        // Shell-only tab uses program name, not shell path title.
        assert_eq!(
            tab_display_title(
                None,
                &[TabLabelPane::Terminal(TerminalId::from_static("t1"))],
                &terms,
                false
            ),
            "zsh"
        );
        // Unknown terminal falls back to "Terminal".
        assert_eq!(tab_display_title(None, &[], &[], false), "Terminal");
        // Agent with path-like title falls back to program name.
        let path_agent = vec![TabLabelTerminalInfo {
            address: TerminalId::from_static("t3"),
            title: String::from("✳ /Users/dev/sigo"),
            program: Some(TabTerminalProgramInfo {
                key: String::from("codex"),
                name: String::from("Codex"),
                agent: true,
            }),
        }];
        assert_eq!(
            tab_display_title(
                None,
                &[TabLabelPane::Terminal(TerminalId::from_static("t3"))],
                &path_agent,
                false
            ),
            "Codex"
        );
    }
}
