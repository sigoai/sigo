//! Pure projection of the Files rail and peek view models.

use super::{
    BTreeMap, BTreeSet, CHANGES_LOADING, EnvironmentClientError, FilePeekSlice,
    FilesChangeEntryInfo, FilesChangeEntrySlice, FilesChangeStatusInfo, FilesEntryKindInfo,
    FilesRailEntrySlice, FilesRailSlice, FilesRootKindInfo, FilesState, RailPhase, SEARCH_LIMIT,
    SearchOutcome, UnixMs, files_error_message,
};

pub(super) fn build_rail_slice(state: &FilesState, now: UnixMs) -> FilesRailSlice {
    let (offline_title, offline_detail) = state.offline_notice(now);
    let (root_handle, root_name, root_detail, root_path, is_git_repo, is_local) = match &state.root
    {
        Some(root) => (
            root.handle.clone(),
            root.name.clone(),
            root.branch.clone().unwrap_or_default(),
            root.root_path.clone().unwrap_or_default(),
            root.kind == FilesRootKindInfo::Git,
            state.is_local && !root.is_machine_target,
        ),
        None => (
            String::new(),
            String::new(),
            String::new(),
            String::new(),
            false,
            state.is_local,
        ),
    };

    let no_agents = BTreeMap::new();
    let live_agents = state.live_agents().unwrap_or(&no_agents);
    let mut status_by_path: BTreeMap<String, FilesChangeStatusInfo> = BTreeMap::new();
    let mut dirty_ancestors: BTreeSet<String> = BTreeSet::new();
    let mut changes = Vec::new();
    let mut changes_file_count = 0;
    let mut changes_added = 0;
    let mut changes_removed = 0;

    if let Some(snap) = &state.changes {
        changes_file_count = snap.file_count;
        changes_added = snap.added;
        changes_removed = snap.removed;
        for entry in &snap.entries {
            status_by_path.insert(entry.path.clone(), entry.status);
            collect_ancestors(&entry.path, &mut dirty_ancestors);
            changes.push(map_change_entry_slice(entry, live_agents));
        }
    }

    let (search, error) = match state.search.as_ref() {
        Some(SearchOutcome::Matches(answer)) => (Some(answer), None),
        Some(SearchOutcome::Failed(message)) => (None, Some(message)),
        None => (None, None),
    };
    let entries = if let Some(search) = search {
        search
            .entries
            .iter()
            .map(|hit| {
                let (name, _) = split_name_and_dir(&hit.path);
                let first_span = hit.matches.first();
                FilesRailEntrySlice {
                    path: hit.path.clone(),
                    name,
                    is_directory: hit.kind == FilesEntryKindInfo::Directory,
                    expanded: false,
                    loading: false,
                    listed: false,
                    depth: 0,
                    git_status: status_by_path
                        .get(&hit.path)
                        .map(|s| s.short_code().to_owned()),
                    contains_changes: dirty_ancestors.contains(&hit.path),
                    ignored: false,
                    live_agent: live_agents.get(&hit.path).cloned(),
                    match_start: first_span.map(|s| s.start),
                    match_end: first_span.map(|s| s.end),
                }
            })
            .collect()
    } else {
        let mut flat = Vec::new();
        flatten_dir_tree(
            state,
            "",
            0,
            &status_by_path,
            &dirty_ancestors,
            live_agents,
            &mut flat,
        );
        flat
    };

    FilesRailSlice {
        open: state.phase != RailPhase::Closed,
        active_tab: state.active_tab.clone(),
        environment_id: state
            .target
            .as_ref()
            .map(|target| target.environment_id().clone()),
        core_id: state.target.as_ref().map(|target| target.core_id().clone()),
        space_id: state.space_id.clone(),
        root_handle,
        root_name,
        root_detail,
        root_path,
        is_git_repo,
        is_local,
        pinned: state.pinned,
        offline: state.phase == RailPhase::Offline,
        offline_title,
        offline_detail,
        loading: state.phase == RailPhase::Loading,
        filter_open: state.filter_open,
        filter_query: state.filter_query.clone(),
        filter_total_matches: search.map(|search| search.total_matches),
        filter_truncated: search.is_some_and(|search| search.truncated),
        filter_limit: SEARCH_LIMIT,
        selected_path: state.selected_path.clone(),
        entries,
        changes,
        changes_state: changes_state(state).to_owned(),
        changes_file_count,
        changes_added,
        changes_removed,
        error: state.error.as_ref().or(error).cloned(),
    }
}

/// A folder outside Git never has changes, so its answer needs no `WatchChanges` snapshot.
fn changes_state(state: &FilesState) -> &'static str {
    match (&state.root, &state.changes) {
        (Some(root), _) if root.kind != FilesRootKindInfo::Git => "notGit",
        (_, Some(changes)) if !changes.is_git_repo => "notGit",
        (_, Some(changes)) if changes.unavailable => "unavailable",
        (_, Some(_)) => "ready",
        (_, None) => CHANGES_LOADING,
    }
}

fn flatten_dir_tree(
    state: &FilesState,
    dir_path: &str,
    depth: u32,
    status_by_path: &BTreeMap<String, FilesChangeStatusInfo>,
    dirty_ancestors: &BTreeSet<String>,
    live_agents: &BTreeMap<String, String>,
    out: &mut Vec<FilesRailEntrySlice>,
) {
    let Some(cached) = state.dir_cache.get(dir_path) else {
        return;
    };
    for entry in &cached.entries {
        let is_dir = entry.kind == FilesEntryKindInfo::Directory;
        let expanded = is_dir && state.expanded_dirs.contains(&entry.path);
        let loading = is_dir && state.loading_dirs.contains_key(&entry.path);
        let display_name = if entry.chain.len() > 1 {
            entry.chain.join("/")
        } else {
            entry.name.clone()
        };
        out.push(FilesRailEntrySlice {
            path: entry.path.clone(),
            name: display_name,
            is_directory: is_dir,
            expanded,
            loading,
            listed: is_dir && state.dir_cache.contains_key(&entry.path),
            depth,
            git_status: status_by_path
                .get(&entry.path)
                .map(|s| s.short_code().to_owned()),
            contains_changes: is_dir && dirty_ancestors.contains(&entry.path),
            ignored: entry.ignored,
            live_agent: live_agents.get(&entry.path).cloned(),
            match_start: None,
            match_end: None,
        });
        if expanded {
            flatten_dir_tree(
                state,
                &entry.path,
                depth + 1,
                status_by_path,
                dirty_ancestors,
                live_agents,
                out,
            );
        }
    }
}

fn map_change_entry_slice(
    entry: &FilesChangeEntryInfo,
    live_agents: &BTreeMap<String, String>,
) -> FilesChangeEntrySlice {
    let (name, dir) = split_name_and_dir(&entry.path);
    FilesChangeEntrySlice {
        path: entry.path.clone(),
        name,
        dir,
        status: entry.status.short_code().to_owned(),
        untracked: entry.untracked,
        added: entry.added.unwrap_or(0),
        removed: entry.removed.unwrap_or(0),
        binary: entry.binary,
        live_agent: live_agents.get(&entry.path).cloned(),
    }
}

fn collect_ancestors(path: &str, out: &mut BTreeSet<String>) {
    let mut current = path;
    while let Some((parent, _)) = current.rsplit_once('/') {
        if parent.is_empty() {
            break;
        }
        out.insert(parent.to_owned());
        current = parent;
    }
}

pub(super) fn split_name_and_dir(path: &str) -> (String, String) {
    match path.rsplit_once('/') {
        Some((dir, name)) => (name.to_owned(), dir.to_owned()),
        None => (path.to_owned(), String::new()),
    }
}

pub(super) fn join_root_and_rel(root_path: Option<&str>, rel: &str) -> String {
    if rel.starts_with('/') {
        return rel.to_owned();
    }
    match root_path {
        Some(root) if !root.is_empty() => {
            format!(
                "{}/{}",
                root.trim_end_matches('/'),
                rel.trim_start_matches('/')
            )
        }
        _ => rel.to_owned(),
    }
}

/// Builds a `FilePeekSlice` directly from a Chat turn-change diff patch when `FilesService`
/// is unavailable.
#[must_use]
pub fn build_direct_chat_patch_peek(path: &str, patch: &str, is_local: bool) -> FilePeekSlice {
    let (name, dir) = split_name_and_dir(path);
    let (added, removed) = count_patch_lines(patch);
    FilePeekSlice {
        open: true,
        source: String::from("chat"),
        path: path.to_owned(),
        resolved_path: path.to_owned(),
        name,
        dir,
        view_mode: String::from("diff"),
        has_diff: true,
        is_markdown: is_markdown_path(path),
        kind: String::from("text"),
        diff_patch: patch.to_owned(),
        added,
        removed,
        is_local,
        can_open_externally: is_local,
        can_pin_as_pane: true,
        origin_label: Some(String::from("Opened from Chat")),
        ..Default::default()
    }
}

/// Builds the `"loading"` slice shown while a file is read. `source` is a `FilePeekSlice` source.
#[must_use]
pub fn build_loading_file_slice(source: &str, path: &str, is_local: bool) -> FilePeekSlice {
    let (name, dir) = split_name_and_dir(path);
    FilePeekSlice {
        open: true,
        source: source.to_owned(),
        path: path.to_owned(),
        resolved_path: path.to_owned(),
        name,
        dir,
        view_mode: String::from("file"),
        is_markdown: is_markdown_path(path),
        kind: String::from("loading"),
        is_local,
        can_open_externally: is_local,
        can_pin_as_pane: source != "pane",
        ..Default::default()
    }
}

/// Builds the `"error"` slice for a file whose computer could not be asked at all.
#[must_use]
pub fn build_failed_file_slice(
    source: &str,
    path: &str,
    err: &EnvironmentClientError,
) -> FilePeekSlice {
    build_loading_file_slice(source, path, false).failed(files_error_message(err))
}

pub(super) fn is_markdown_path(path: &str) -> bool {
    has_extension(path, &["md", "mdx", "markdown"])
}

pub(super) fn is_web_page_path(path: &str) -> bool {
    has_extension(path, &["html", "htm"])
}

fn has_extension(path: &str, extensions: &[&str]) -> bool {
    std::path::Path::new(path).extension().is_some_and(|ext| {
        extensions
            .iter()
            .any(|wanted| ext.eq_ignore_ascii_case(wanted))
    })
}

fn count_patch_lines(patch: &str) -> (u64, u64) {
    let mut added = 0_u64;
    let mut removed = 0_u64;
    for line in patch.lines() {
        if line.starts_with('+') && !line.starts_with("+++") {
            added += 1;
        } else if line.starts_with('-') && !line.starts_with("---") {
            removed += 1;
        }
    }
    (added, removed)
}
