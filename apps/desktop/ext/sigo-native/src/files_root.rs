//! Shared Files root target resolver (`Decision 0113`): one rule for the Files rail and the
//! Scratch terminal so the two can never disagree about which root a focused work surface means.
//!
//! Resolution order for the focused Workbench surface:
//! 1. Focused terminal pane -> that terminal's working directory (resolved by Host).
//! 2. Focused File pane -> that file's root (resolved by Host).
//! 3. Focused Empty pane / empty Tab -> the active Space repository.
//! 4. An open Peek overlays the layout without changing the focused pane, so the pane beneath
//!    wins by construction (`PeekSession` is intentionally ignored here).
//! 5. No usable Workbench pane -> the window's retained last valid Workbench target (Workspace
//!    pages keep the Workbench root without binding Workspace, Project, or Git remote data).
//! 6. Otherwise `None` -> Scratch exposes `needsSpace` for the Space chooser (`SIGO-1191`).

use crate::binding_id::OptionalJsId;
use sigo_types::id::{CoreId, EnvironmentId, PaneId, SpaceId, TabId, TerminalId};
use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use sigo_layout_client::LayoutSceneView;
use sigo_layout_machine::PaneContent;

use crate::layout::LayoutController;
use crate::workbench::WorkbenchManager;

/// Latest projected terminal working directories keyed by `(environment_id, core_id, terminal_id)`.
pub type TerminalCwdIndex = BTreeMap<(EnvironmentId, CoreId, TerminalId), String>;

/// Host summon target kind for a resolved Files root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FilesRootTargetKind {
    Terminal { terminal_id: TerminalId },
    File { path: String },
    Space { space_id: SpaceId },
}

/// Resolved Files root target with the originating Workbench context.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesRootTarget {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    /// Target Space for `Open as pane` and empty-tab resolution.
    pub space_id: SpaceId,
    /// Target Tab inside `space_id` when known.
    pub tab_id: OptionalJsId<TabId>,
    /// Focused/layout pane that supplied the target when known.
    pub origin_pane_id: OptionalJsId<PaneId>,
    pub kind: FilesRootTargetKind,
    /// `"terminal" | "file" | "space" | "retained" | "workspace_space"`.
    pub source: String,
    /// Last known canonical root path (a non-authoritative hint for cache/menu title).
    pub root_path_hint: String,
    pub name_hint: String,
}

impl FilesRootTarget {
    /// Stable index key for the originating target (never the root path; Host is authoritative).
    #[must_use]
    pub fn target_key(&self) -> String {
        match &self.kind {
            FilesRootTargetKind::Terminal { terminal_id } => format!("terminal:{terminal_id}"),
            FilesRootTargetKind::File { path } => format!("file:{path}"),
            FilesRootTargetKind::Space { space_id } => format!("space:{space_id}"),
        }
    }

    #[must_use]
    pub fn kind_label(&self) -> &'static str {
        match &self.kind {
            FilesRootTargetKind::Terminal { .. } => "terminal",
            FilesRootTargetKind::File { .. } => "file",
            FilesRootTargetKind::Space { .. } => "space",
        }
    }

    #[must_use]
    pub fn with_hint(mut self, root_path: &str, name: &str) -> Self {
        if !root_path.is_empty() {
            root_path.clone_into(&mut self.root_path_hint);
            name.clone_into(&mut self.name_hint);
        }
        self
    }
}

/// Resolves the Files root target from a raw layout scene using the shared Decision 0113 rule.
#[must_use]
pub fn resolve_target_from_scene(
    scene: &LayoutSceneView,
    environment_id: &EnvironmentId,
    core_id: &CoreId,
    retained: Option<&FilesRootTarget>,
) -> Option<FilesRootTarget> {
    if scene.core_id != *core_id {
        return fallback_retained(retained, environment_id, core_id);
    }
    if let Some(focused_id) = scene.focused_pane_id.as_ref()
        && let Some((space, tab, pane)) = scene.model.locate_pane(focused_id)
    {
        let target_space_id = space.id.clone();
        let target_tab_id = tab.id.clone();
        let (kind, source) = match &pane.content {
            PaneContent::Terminal { terminal_id } => (
                FilesRootTargetKind::Terminal {
                    terminal_id: terminal_id.clone(),
                },
                "terminal",
            ),
            PaneContent::File { path } if !path.trim().is_empty() => {
                (FilesRootTargetKind::File { path: path.clone() }, "file")
            }
            PaneContent::Empty | PaneContent::File { .. } if space_has_usable_root(space) => (
                FilesRootTargetKind::Space {
                    space_id: target_space_id.clone(),
                },
                "space",
            ),
            PaneContent::Empty | PaneContent::File { .. } => {
                return fallback_retained(retained, environment_id, core_id);
            }
        };
        return Some(FilesRootTarget {
            environment_id: environment_id.to_owned(),
            core_id: core_id.to_owned(),
            space_id: target_space_id,
            tab_id: target_tab_id.into(),
            origin_pane_id: focused_id.clone().into(),
            kind,
            source: source.to_owned(),
            root_path_hint: String::new(),
            name_hint: String::new(),
        });
    }

    if let Some(space_id) = scene.active_space_id.as_ref()
        && scene
            .model
            .space(space_id)
            .is_some_and(space_has_usable_root)
    {
        return Some(FilesRootTarget {
            environment_id: environment_id.clone(),
            core_id: core_id.clone(),
            space_id: space_id.clone(),
            tab_id: scene.active_tab_id.clone().into(),
            origin_pane_id: Default::default(),
            kind: FilesRootTargetKind::Space {
                space_id: space_id.clone(),
            },
            source: String::from("space"),
            root_path_hint: String::new(),
            name_hint: String::new(),
        });
    }

    fallback_retained(retained, environment_id, core_id)
}

/// A Space yields a Files root only when it has a repository folder or at least one live terminal
/// pane whose working directory Host can resolve. An empty Space with neither opens the Space
/// chooser instead of producing an unusable Scratch target (`SIGO-1191`).
fn space_has_usable_root(space: &sigo_layout_machine::SpaceModel) -> bool {
    space
        .folder
        .as_deref()
        .is_some_and(|folder| !folder.trim().is_empty())
        || space.tabs.iter().any(|tab| {
            tab.panes().iter().any(|pane| {
                matches!(
                    &pane.content,
                    PaneContent::Terminal { terminal_id } if !terminal_id.trim().is_empty()
                )
            })
        })
}

fn fallback_retained(
    retained: Option<&FilesRootTarget>,
    environment_id: &EnvironmentId,
    core_id: &CoreId,
) -> Option<FilesRootTarget> {
    retained
        .filter(|r| r.environment_id == environment_id && r.core_id == core_id)
        .cloned()
        .map(|mut r| {
            r.source = String::from("retained");
            r
        })
}

/// Resolves the current Files root target from the live Workbench connection and layout scene,
/// falling back to the window's retained Workbench target for Workspace pages.
#[must_use]
pub fn resolve_files_root_target(
    workbench: &WorkbenchManager,
    layout: &LayoutController,
    retained: Option<&FilesRootTarget>,
) -> Option<FilesRootTarget> {
    let connected = workbench.connected_core()?;
    let environment_id = connected.environment_id;
    let scene = layout.current_scene();
    match scene {
        Some(scene) => {
            resolve_target_from_scene(&scene, &environment_id, &connected.core_id, retained)
        }
        None => fallback_retained(retained, &environment_id, &connected.core_id),
    }
}

/// Resolves the canonical local root hint for a directory path without a Host round trip.
///
/// Mirrors the shared canonical Files root rule for local checkouts: canonicalize the path,
/// then use the nearest ancestor containing `.git` (directory or worktree file), or that canonical
/// directory outside a repository. Host remains authoritative for new sessions and unknown paths;
/// this is used only to locate an already cached live Scratch session by canonical root.
#[must_use]
pub fn canonical_local_root_hint(path: &str) -> Option<String> {
    let Ok(canonical) = std::fs::canonicalize(path) else {
        return None;
    };
    let dir = if canonical.is_dir() {
        canonical
    } else {
        canonical.parent()?.to_path_buf()
    };
    for ancestor in dir.ancestors() {
        if ancestor.join(".git").exists() {
            return Some(ancestor.to_string_lossy().into_owned());
        }
    }
    Some(dir.to_string_lossy().into_owned())
}

/// Derives a canonical root hint for a target from its last known hint or local paths.
#[must_use]
pub fn target_root_hint(
    target: &FilesRootTarget,
    scene: Option<&LayoutSceneView>,
    terminal_cwds: &TerminalCwdIndex,
) -> Option<String> {
    let hint = target.root_path_hint.trim();
    if !hint.is_empty() {
        return canonical_local_root_hint(hint).or_else(|| Some(hint.to_owned()));
    }
    let candidate_path = match &target.kind {
        FilesRootTargetKind::File { path } => Path::new(path)
            .parent()
            .map(|parent| parent.to_string_lossy().into_owned()),
        FilesRootTargetKind::Space { space_id } => scene
            .and_then(|scene| scene.model.space(space_id))
            .and_then(|space| space.folder.clone()),
        FilesRootTargetKind::Terminal { terminal_id } => terminal_cwds
            .get(&(
                target.environment_id.clone(),
                target.core_id.clone(),
                terminal_id.clone(),
            ))
            .cloned(),
    }?;
    canonical_local_root_hint(&candidate_path)
}

/// Builds a Workspace Space-chooser target that opens Scratch for `space_id` without binding
/// Workspace/Project/Git remote data (`SIGO-1191` wires the chooser UI).
#[must_use]
pub fn workspace_space_target(
    environment_id: &EnvironmentId,
    core_id: &CoreId,
    space_id: &SpaceId,
) -> FilesRootTarget {
    FilesRootTarget {
        environment_id: environment_id.to_owned(),
        core_id: core_id.to_owned(),
        space_id: space_id.to_owned(),
        tab_id: Default::default(),
        origin_pane_id: Default::default(),
        kind: FilesRootTargetKind::Space {
            space_id: space_id.to_owned(),
        },
        source: String::from("workspace_space"),
        root_path_hint: String::new(),
        name_hint: String::new(),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use sigo_layout_client::PaneResizeStop;
    use sigo_layout_machine::{
        AgentState, LayoutModel, PaneNode, PeekControlMode, PeekFitMode, PeekSession, SpaceModel,
        SplitNode, TabModel, ThemeMode, WindowChromeMetrics,
    };

    use super::*;

    fn scene(
        focused: Option<&str>,
        content: PaneContent,
        active_space: &str,
        active_tab: &str,
        peek_terminal: Option<&str>,
    ) -> LayoutSceneView {
        let pane = PaneNode {
            id: "pane-a".parse().unwrap(),
            title: None,
            weight: 1.0,
            content,
        };
        let tab = TabModel {
            id: active_tab.parse().unwrap(),
            name: None,
            root: SplitNode::Pane(pane),
        };
        let space = SpaceModel {
            id: active_space.parse().unwrap(),
            name: None,
            folder: Some("/repo".into()),
            tabs: vec![tab],
        };
        let peek = peek_terminal.map(|tid| PeekSession {
            terminal_id: tid.parse().unwrap(),
            title: tid.into(),
            parent_terminal_id: None,
            parent_title: None,
            status: AgentState::Idle,
            control_mode: PeekControlMode::Observing,
            fit_mode: PeekFitMode::Fitted,
            loading: false,
            exited: false,
            exit_code: None,
            initial_cols: 80,
            initial_rows: 24,
            back_stack: Vec::new(),
            helper_terminals: Vec::new(),
            menu_open: false,
        });
        LayoutSceneView {
            core_id: "core-1".parse().unwrap(),
            version: 1,
            model: LayoutModel {
                version: 1,
                spaces: vec![space],
            },
            places: BTreeMap::new(),
            home: None,
            pending_repositories: Vec::new(),
            repositories: BTreeMap::new(),
            active_space_id: Some(active_space.parse().unwrap()),
            active_tab_id: Some(active_tab.parse().unwrap()),
            focused_pane_id: focused.map(|id| id.parse().unwrap()),
            zoomed_pane_id: None,
            waiting_pane_ids: Vec::new(),
            closing_pane_ids: Vec::new(),
            pane_edit_frame: 0,
            visible_pane_ids: vec![PaneId::from_static("pane-a")],
            peek,
            divider_drag: None,
            pane_resize: None,
            pane_resize_stop: PaneResizeStop::default(),
            focus_directions: Vec::new(),
            undo_toast: None,
            closed_history_len: 0,
            closing_terminal_ids: Vec::new(),
            chrome: WindowChromeMetrics::compute(false),
            theme: ThemeMode::Dark,
            window_title: "Sigo".into(),
            edit_write_count: 0,
        }
    }

    #[test]
    fn resolves_terminal_file_space_and_peek_under_rules() {
        let terminal = resolve_target_from_scene(
            &scene(
                Some("pane-a"),
                PaneContent::Terminal {
                    terminal_id: "term-1".parse().unwrap(),
                },
                "sp-1",
                "tab-1",
                None,
            ),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            None,
        )
        .expect("terminal target");
        assert_eq!(
            terminal.kind,
            FilesRootTargetKind::Terminal {
                terminal_id: "term-1".parse().unwrap()
            }
        );
        assert_eq!(terminal.source, "terminal");

        let file = resolve_target_from_scene(
            &scene(
                Some("pane-a"),
                PaneContent::File {
                    path: "/repo/src/main.ts".into(),
                },
                "sp-1",
                "tab-1",
                None,
            ),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            None,
        )
        .expect("file target");
        assert_eq!(
            file.kind,
            FilesRootTargetKind::File {
                path: "/repo/src/main.ts".into()
            }
        );
        assert_eq!(file.source, "file");

        // An open Peek leaves the focused pane underneath unchanged.
        let peek_under = resolve_target_from_scene(
            &scene(
                Some("pane-a"),
                PaneContent::Terminal {
                    terminal_id: "term-1".parse().unwrap(),
                },
                "sp-1",
                "tab-1",
                Some("peek-term"),
            ),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            None,
        )
        .expect("peek under target");
        assert_eq!(
            peek_under.kind,
            FilesRootTargetKind::Terminal {
                terminal_id: "term-1".parse().unwrap()
            }
        );

        let space = resolve_target_from_scene(
            &scene(Some("pane-a"), PaneContent::Empty, "sp-1", "tab-1", None),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            None,
        )
        .expect("space target");
        assert_eq!(
            space.kind,
            FilesRootTargetKind::Space {
                space_id: "sp-1".parse().unwrap()
            }
        );
        assert_eq!(space.space_id.as_str(), "sp-1");
    }

    #[test]
    fn falls_back_to_retained_workbench_root_for_workspace_pages() {
        let retained = FilesRootTarget {
            environment_id: "env-1".parse().unwrap(),
            core_id: "core-1".parse().unwrap(),
            space_id: "sp-retained".parse().unwrap(),
            tab_id: "tab-retained".parse().unwrap(),
            origin_pane_id: "pane-retained".parse().unwrap(),
            kind: FilesRootTargetKind::Terminal {
                terminal_id: "term-retained".parse().unwrap(),
            },
            source: "terminal".into(),
            root_path_hint: "/repo".into(),
            name_hint: "repo".into(),
        };
        let empty_scene = LayoutSceneView {
            active_space_id: None,
            active_tab_id: None,
            focused_pane_id: None,
            model: LayoutModel::default(),
            ..scene(None, PaneContent::Empty, "unused", "unused", None)
        };
        let resolved = resolve_target_from_scene(
            &empty_scene,
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            Some(&retained),
        )
        .expect("retained fallback");
        assert_eq!(resolved.source, "retained");
        assert_eq!(
            resolved.kind,
            FilesRootTargetKind::Terminal {
                terminal_id: "term-retained".parse().unwrap()
            }
        );
        // A different core never reuses another core's retained target.
        assert!(
            resolve_target_from_scene(
                &empty_scene,
                &EnvironmentId::from_static("env-1"),
                &CoreId::from_static("core-2"),
                Some(&retained)
            )
            .is_none()
        );
    }

    #[test]
    fn unusable_empty_space_falls_back_to_retained_or_none() {
        let mut scene = scene(Some("pane-a"), PaneContent::Empty, "sp-1", "tab-1", None);
        scene.model.spaces[0].folder = None;
        assert!(
            resolve_target_from_scene(
                &scene,
                &EnvironmentId::from_static("env-1"),
                &CoreId::from_static("core-1"),
                None
            )
            .is_none()
        );
        let retained = FilesRootTarget {
            environment_id: "env-1".parse().unwrap(),
            core_id: "core-1".parse().unwrap(),
            space_id: "sp-retained".parse().unwrap(),
            tab_id: "tab-retained".parse().unwrap(),
            origin_pane_id: "pane-retained".parse().unwrap(),
            kind: FilesRootTargetKind::Terminal {
                terminal_id: "term-retained".parse().unwrap(),
            },
            source: "terminal".into(),
            root_path_hint: "/repo".into(),
            name_hint: "repo".into(),
        };
        let fallback = resolve_target_from_scene(
            &scene,
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            Some(&retained),
        )
        .expect("retained fallback");
        assert_eq!(fallback.source, "retained");
        // A Space with a terminal pane remains usable even without a folder on the Space itself.
        scene.model.spaces[0].tabs[0].root = SplitNode::Pane(PaneNode {
            id: "pane-a".parse().unwrap(),
            title: None,
            weight: 1.0,
            content: PaneContent::Terminal {
                terminal_id: "term-1".parse().unwrap(),
            },
        });
        let usable = resolve_target_from_scene(
            &scene,
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            None,
        )
        .expect("space with terminal");
        assert_eq!(usable.source, "terminal");
    }

    #[test]
    fn local_root_hints_match_canonical_git_root_and_plain_directory() {
        let base =
            std::env::temp_dir().join(format!("sigo-files-root-hint-{}", uuid::Uuid::new_v4()));
        let repo = base.join("repo");
        let nested = repo.join("src").join("app");
        let plain = base.join("plain");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::create_dir_all(&plain).unwrap();
        std::fs::create_dir_all(repo.join(".git")).unwrap();

        let canonical_repo = std::fs::canonicalize(&repo).unwrap();
        let canonical_plain = std::fs::canonicalize(&plain).unwrap();
        assert_eq!(
            canonical_local_root_hint(nested.to_str().unwrap()),
            Some(canonical_repo.to_string_lossy().into_owned())
        );
        assert_eq!(
            canonical_local_root_hint(plain.to_str().unwrap()),
            Some(canonical_plain.to_string_lossy().into_owned())
        );

        let mut terminal_cwds = TerminalCwdIndex::new();
        terminal_cwds.insert(
            (
                String::from(&EnvironmentId::from_static("env-1")),
                String::from(&CoreId::from_static("core-1")),
                String::from("term-1"),
            ),
            nested.to_string_lossy().into_owned(),
        );
        let file_target = FilesRootTarget {
            environment_id: String::from(&EnvironmentId::from_static("env-1")),
            core_id: String::from(&CoreId::from_static("core-1")),
            space_id: String::from("sp-1"),
            tab_id: String::from("tab-1"),
            origin_pane_id: String::from("pane-a"),
            kind: FilesRootTargetKind::File {
                path: repo
                    .join("src")
                    .join("main.ts")
                    .to_string_lossy()
                    .into_owned(),
            },
            source: String::from("file"),
            root_path_hint: String::new(),
            name_hint: String::new(),
        };
        assert_eq!(
            target_root_hint(&file_target, None, &terminal_cwds),
            Some(canonical_repo.to_string_lossy().into_owned())
        );
        let terminal_target = FilesRootTarget {
            kind: FilesRootTargetKind::Terminal {
                terminal_id: String::from("term-1"),
            },
            source: String::from("terminal"),
            ..file_target.clone()
        };
        assert_eq!(
            target_root_hint(&terminal_target, None, &terminal_cwds),
            Some(canonical_repo.to_string_lossy().into_owned())
        );
        let scene = scene(Some("pane-a"), PaneContent::Empty, "sp-1", "tab-1", None);
        let space_target = FilesRootTarget {
            kind: FilesRootTargetKind::Space {
                space_id: String::from("sp-1"),
            },
            source: String::from("space"),
            ..file_target
        };
        let mut scene = scene;
        scene.model.spaces[0].folder = Some(repo.to_string_lossy().into_owned());
        assert_eq!(
            target_root_hint(&space_target, Some(&scene), &terminal_cwds),
            Some(canonical_repo.to_string_lossy().into_owned())
        );
        let _ = std::fs::remove_dir_all(&base);
    }
}
