//! Owner-scope local WorkbenchService RPC handlers (`GetCatalog`, `ReadScreen`)
//! supporting local `herdr-core` targets and `hc machine` Remote machines (ADR-0063, ADR-0072).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use herdr_client::error::CoreError;
use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::{
    CoreErrorKind, DocGetParams, DocGetResult, METHOD_DOC_GET, MachineState, Terminal,
    TerminalListParams, TerminalReadParams, TerminalState,
};
use sigo_protocol::terminals::v1::{
    CatalogPane, CatalogSpace, CatalogTab, CatalogTarget, CatalogTerminal, EnvironmentCatalog,
    GetCatalogRequest, GetCatalogResponse, ReadScreenRequest, ReadScreenResponse, WorkbenchService,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::codes;

use crate::rpc_auth::{DaemonAuthorizer, WorkbenchCtx};
use crate::streams::TerminalStreamManager;
use sigo_access::SessionCaller;

/// Generated `sigo.terminals.v1.WorkbenchService` implementation (ADR-0081).
pub(crate) struct Workbench {
    streams: TerminalStreamManager,
}

impl Workbench {
    pub(crate) fn new(streams: TerminalStreamManager) -> Self {
        Self { streams }
    }
}

impl WorkbenchService<DaemonAuthorizer> for Workbench {
    async fn get_catalog(
        &self,
        caller: WorkbenchCtx,
        _request: GetCatalogRequest,
    ) -> Result<GetCatalogResponse, Trailer> {
        let local_owner = matches!(caller.caller(), SessionCaller::Local(_));
        let catalog = handle_get_catalog_for_caller(&self.streams, local_owner).await;
        Ok(GetCatalogResponse {
            catalog: Some(catalog),
        })
    }

    async fn read_screen(
        &self,
        _caller: WorkbenchCtx,
        request: ReadScreenRequest,
    ) -> Result<ReadScreenResponse, Trailer> {
        handle_read_screen(&self.streams, request).await
    }
}

/// Handles workbench catalog projection with `local_owner` controlling whether local core socket
/// paths and local git checkout roots are resolved (disabled for remote Trusted device callers).
pub(crate) async fn handle_get_catalog_for_caller(
    streams: &TerminalStreamManager,
    local_owner: bool,
) -> EnvironmentCatalog {
    let environment_id = streams.local_environment_id().await;
    let cores = streams.list_core_sessions().await;
    let mut targets = Vec::new();

    for (core_id, socket_path, session) in cores {
        let socket_str = if local_owner {
            socket_path.to_string_lossy().into_owned()
        } else {
            String::new()
        };
        let list_res = session
            .terminal_list(TerminalListParams {
                all: Some(true),
                labels: None,
            })
            .await;

        let Ok(list) = list_res else {
            targets.push(CatalogTarget {
                id: core_id.into_inner(),
                name: String::new(),
                socket_path: socket_str,
                status: "offline".to_owned(),
                spaces: Vec::new(),
                terminals: Vec::new(),
            });
            continue;
        };

        let mut local_raw: Vec<Terminal> = Vec::new();
        let mut machine_raw: HashMap<String, Vec<Terminal>> = HashMap::new();
        for term in list.terminals {
            if let Some((machine_name, stripped_addr)) = term.address.split_once('/') {
                if !machine_name.is_empty() && !stripped_addr.is_empty() {
                    let mut cloned = term.clone();
                    stripped_addr.clone_into(&mut cloned.address);
                    machine_raw
                        .entry(machine_name.to_owned())
                        .or_default()
                        .push(cloned);
                }
            } else {
                local_raw.push(term);
            }
        }

        let (local_terminals, local_names, local_cwds, local_titles) =
            summarize_terminals(&local_raw);
        let (local_spaces, local_status) = read_spaces_for_target(
            &session,
            None,
            &local_names,
            &local_cwds,
            &local_titles,
            local_owner,
        )
        .await;

        targets.push(CatalogTarget {
            id: core_id.into_inner(),
            name: String::new(),
            socket_path: socket_str,
            status: local_status.to_owned(),
            spaces: local_spaces,
            terminals: local_terminals,
        });

        // Include Remote machines (`hc machine`) hosted through this local core.
        if let Ok(machines) = session.machine_list().await {
            for machine in machines.machines {
                if machine.id.is_empty() || machine.name.is_empty() {
                    continue;
                }
                let raw_terms = machine_raw.remove(&machine.name).unwrap_or_default();
                let (m_terminals, m_names, m_cwds, m_titles) = summarize_terminals(&raw_terms);
                let connected = machine.state == MachineState::Connected;
                if !connected {
                    targets.push(CatalogTarget {
                        id: machine.id,
                        name: machine.name,
                        socket_path: String::new(),
                        status: "offline".to_owned(),
                        spaces: Vec::new(),
                        terminals: m_terminals,
                    });
                    continue;
                }

                let (m_spaces, m_status) = read_spaces_for_target(
                    &session,
                    Some(&machine.name),
                    &m_names,
                    &m_cwds,
                    &m_titles,
                    false,
                )
                .await;

                targets.push(CatalogTarget {
                    id: machine.id,
                    name: machine.name,
                    socket_path: String::new(),
                    status: m_status.to_owned(),
                    spaces: m_spaces,
                    terminals: m_terminals,
                });
            }
        }
    }

    EnvironmentCatalog {
        environment_id: environment_id.into_inner(),
        name: streams.account_linker().local_environment().await.name,
        targets,
    }
}

/// Handles `WorkbenchService/ReadScreen` for a local core terminal or Remote machine terminal.
pub(crate) async fn handle_read_screen(
    streams: &TerminalStreamManager,
    req: ReadScreenRequest,
) -> Result<ReadScreenResponse, Trailer> {
    let Some(reference) = req.reference else {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            codes::INVALID_ARGUMENT,
            "Missing Terminal reference.",
        ));
    };
    if reference.environment_id != streams.local_environment_id().await.as_str()
        || reference.core_id.is_empty()
        || reference.terminal_id.is_empty()
        || reference.terminal_id.contains('/')
    {
        return Err(terminal_unavailable_trailer());
    }

    let cores = streams.list_core_sessions().await;

    // 1. Direct local core match.
    if let Some((_, _, session)) = cores
        .iter()
        .find(|(id, _, _)| id.as_str() == reference.core_id)
    {
        return read_screen_from_session(session, reference.terminal_id, req.lines).await;
    }

    // 2. Remote machine (`hc machine`) match hosted by a local core.
    for (_, _, session) in &cores {
        let Ok(machines) = session.machine_list().await else {
            continue;
        };
        if let Some(machine) = machines
            .machines
            .into_iter()
            .find(|m| m.id == reference.core_id)
        {
            if machine.state != MachineState::Connected || machine.name.is_empty() {
                return Err(core_unavailable_trailer());
            }
            let routed = format!("{}/{}", machine.name, reference.terminal_id);
            return read_screen_from_session(session, routed, req.lines).await;
        }
    }

    Err(core_unavailable_trailer())
}

async fn read_screen_from_session(
    session: &CoreSession,
    terminal: String,
    lines: u32,
) -> Result<ReadScreenResponse, Trailer> {
    let params = TerminalReadParams {
        caller: None,
        lines: Some(u64::from(lines)),
        terminal,
    };
    match session.terminal_read(params).await {
        Ok(res) => Ok(ReadScreenResponse { text: res.text }),
        Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::NotFound => {
            Err(terminal_unavailable_trailer())
        }
        Err(_) => Err(core_unavailable_trailer()),
    }
}

fn terminal_unavailable_trailer() -> Trailer {
    Trailer::error(
        StatusCode::NotFound,
        codes::TERMINAL_UNAVAILABLE,
        "The selected Terminal is unavailable.",
    )
}

fn core_unavailable_trailer() -> Trailer {
    Trailer::error(
        StatusCode::Unavailable,
        codes::CORE_UNAVAILABLE,
        "The selected core is unavailable.",
    )
}

type SummarizedTerminals = (
    Vec<CatalogTerminal>,
    HashMap<String, String>,
    HashMap<String, String>,
    HashMap<String, String>,
);

fn summarize_terminals(terminals: &[Terminal]) -> SummarizedTerminals {
    let mut rows = Vec::with_capacity(terminals.len());
    let mut names = HashMap::with_capacity(terminals.len());
    let mut cwds = HashMap::with_capacity(terminals.len());
    let mut titles = HashMap::with_capacity(terminals.len());

    for term in terminals {
        let display_name = term
            .name
            .as_deref()
            .filter(|s| !s.is_empty())
            .or_else(|| (!term.title.is_empty()).then_some(term.title.as_str()))
            .unwrap_or(term.address.as_str())
            .to_owned();
        let display_title = if term.title.is_empty() {
            display_name.clone()
        } else {
            term.title.clone()
        };
        let state = match term.state {
            TerminalState::Live => "live",
            _ => "finished",
        };
        if !term.cwd.is_empty() {
            cwds.insert(term.address.clone(), term.cwd.clone());
        }
        names.insert(term.address.clone(), display_name.clone());
        titles.insert(term.address.clone(), term.title.clone());
        rows.push(CatalogTerminal {
            terminal_id: term.address.clone(),
            name: display_name,
            title: display_title,
            state: state.to_owned(),
        });
    }

    (rows, names, cwds, titles)
}

async fn read_spaces_for_target(
    session: &CoreSession,
    machine_name: Option<&str>,
    names: &HashMap<String, String>,
    cwds: &HashMap<String, String>,
    titles: &HashMap<String, String>,
    resolve_local_git: bool,
) -> (Vec<CatalogSpace>, &'static str) {
    let mut loaded_doc = None;
    let mut saw_ready_empty = false;
    for doc_name in ["herdr-app", "herdr.layout"] {
        let params = DocGetParams {
            name: doc_name.to_owned(),
            on: machine_name.map(ToOwned::to_owned),
        };
        let doc_res: Result<DocGetResult, CoreError> = session
            .call_typed(METHOD_DOC_GET, &params, CoreRpcCallOptions::default())
            .await;
        match doc_res {
            Ok(doc) => {
                let has_spaces = doc
                    .value
                    .get("spaces")
                    .and_then(serde_json::Value::as_array)
                    .is_some_and(|arr| !arr.is_empty());
                if has_spaces {
                    loaded_doc = Some(doc);
                    break;
                }
                saw_ready_empty = true;
            }
            Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::NotFound => {
                saw_ready_empty = true;
            }
            Err(_) => {
                if !saw_ready_empty {
                    return (Vec::new(), "layout_unavailable");
                }
            }
        }
    }

    let Some(doc) = loaded_doc else {
        return (Vec::new(), "ready");
    };

    let Some(spaces_val) = doc
        .value
        .get("spaces")
        .and_then(serde_json::Value::as_array)
    else {
        return (Vec::new(), "ready");
    };

    let local_home = resolve_local_git.then(resolve_local_home).flatten();
    let mut checkout_cache: HashMap<String, Option<String>> = HashMap::new();
    let mut spaces = Vec::with_capacity(spaces_val.len());

    for (idx, sp) in spaces_val.iter().enumerate() {
        let Some(id) = sp.get("id").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let mut first_cwd: Option<String> = None;
        let mut tabs = Vec::new();
        if let Some(tabs_val) = sp.get("tabs").and_then(serde_json::Value::as_array) {
            for tab in tabs_val {
                let Some(tab_id) = tab.get("id").and_then(serde_json::Value::as_str) else {
                    continue;
                };
                let mut panes = Vec::new();
                if let Some(root) = tab.get("root") {
                    collect_panes(root, names, cwds, &mut panes, &mut first_cwd);
                }
                let explicit_tab_name = tab
                    .get("name")
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let tab_name = explicit_tab_name
                    .map(ToOwned::to_owned)
                    .or_else(|| {
                        panes
                            .first()
                            .and_then(|p| titles.get(&p.terminal_id))
                            .map(|t| t.trim())
                            .filter(|t| !t.is_empty())
                            .map(ToOwned::to_owned)
                    })
                    .unwrap_or_else(|| "Terminal".to_owned());
                tabs.push(CatalogTab {
                    id: tab_id.to_owned(),
                    name: tab_name,
                    panes,
                });
            }
        }

        let space_folder = sp
            .get("folder")
            .or_else(|| sp.get("cwd"))
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        if first_cwd.is_none() {
            first_cwd = space_folder.map(ToOwned::to_owned);
        }

        let checkout_directory = if resolve_local_git
            && let Some(ref dir) = first_cwd
            && Path::new(dir).is_absolute()
        {
            if let Some(cached) = checkout_cache.get(dir) {
                cached.clone()
            } else {
                let resolved = checkout_root(dir).await;
                checkout_cache.insert(dir.clone(), resolved.clone());
                resolved
            }
        } else {
            None
        };
        let space_name = derive_catalog_space_name(
            sp,
            idx,
            checkout_directory.as_deref(),
            first_cwd.as_deref(),
            local_home.as_deref(),
        );

        spaces.push(CatalogSpace {
            id: id.to_owned(),
            name: space_name,
            checkout_directory: checkout_directory.unwrap_or_default(),
            tabs,
        });
    }

    (spaces, "ready")
}

fn collect_panes(
    node: &serde_json::Value,
    names: &HashMap<String, String>,
    cwds: &HashMap<String, String>,
    panes: &mut Vec<CatalogPane>,
    first_cwd: &mut Option<String>,
) {
    if node.get("type").and_then(serde_json::Value::as_str) == Some("block") {
        let addr = node
            .get("content")
            .and_then(|c| c.get("terminal"))
            .and_then(serde_json::Value::as_str);
        if let Some(addr) = addr
            && let Some(fallback_name) = names.get(addr)
        {
            if first_cwd.is_none()
                && let Some(dir) = cwds.get(addr)
            {
                *first_cwd = Some(dir.clone());
            }
            let pane_id = node
                .get("id")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(addr);
            let title = node
                .get("title")
                .and_then(serde_json::Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(fallback_name.as_str());
            panes.push(CatalogPane {
                id: pane_id.to_owned(),
                name: title.to_owned(),
                terminal_id: addr.to_owned(),
            });
        }
        return;
    }
    if let Some(children) = node.get("children").and_then(serde_json::Value::as_array) {
        for child in children {
            collect_panes(child, names, cwds, panes, first_cwd);
        }
    }
}

/// The working tree root that contains `cwd`, read from the file system. Desktop waits for the
/// catalog before it can show a terminal, so this must not spawn `git` once per Space.
async fn checkout_root(cwd: &str) -> Option<String> {
    // Let the catalog abandon a stalled network volume independently of filesystem I/O.
    let lookup = find_checkout_root(Path::new(cwd));
    let root = tokio::time::timeout(std::time::Duration::from_secs(3), lookup)
        .await
        .ok()??;
    root.into_os_string().into_string().ok()
}

async fn find_checkout_root(cwd: &Path) -> Option<PathBuf> {
    let cwd = tokio::fs::canonicalize(cwd).await.ok()?;
    for dir in cwd.ancestors() {
        let marker = dir.join(".git");
        let metadata = tokio::fs::metadata(&marker).await;
        if metadata.is_ok_and(|meta| meta.is_file()) {
            // Linked worktrees and submodules point at their Git directory.
            let text = tokio::fs::read_to_string(&marker).await.ok()?;
            let target = text.strip_prefix("gitdir:")?.trim();
            return is_git_dir(&dir.join(target)).await.then(|| dir.to_owned());
        }
        if is_git_dir(&marker).await {
            return Some(dir.to_owned());
        }
        if is_git_dir(dir).await {
            // Inside a bare repository or a Git directory there is no working tree.
            return None;
        }
    }
    None
}

async fn is_git_dir(dir: &Path) -> bool {
    let head = tokio::fs::symlink_metadata(dir.join("HEAD")).await;
    if head.is_err() {
        return false;
    }
    let common = tokio::fs::metadata(dir.join("commondir")).await;
    if common.is_ok_and(|meta| meta.is_file()) {
        return true;
    }
    let objects = tokio::fs::metadata(dir.join("objects")).await;
    let refs = tokio::fs::metadata(dir.join("refs")).await;
    objects.is_ok_and(|meta| meta.is_dir()) && refs.is_ok_and(|meta| meta.is_dir())
}

fn resolve_local_home() -> Option<String> {
    if let Ok(home) = std::env::var("HOME")
        && !home.is_empty()
    {
        return Some(home);
    }
    #[cfg(unix)]
    if let Ok(Some(user)) = sigo_platform::host::current_user()
        && let Some(home) = user.home_dir.to_str()
        && !home.is_empty()
    {
        return Some(home.to_owned());
    }
    None
}

fn derive_catalog_space_name(
    sp: &serde_json::Value,
    idx: usize,
    checkout_directory: Option<&str>,
    first_cwd: Option<&str>,
    home: Option<&str>,
) -> String {
    let explicit_name = sp.get("name").and_then(serde_json::Value::as_str);
    let space_folder = sp
        .get("folder")
        .or_else(|| sp.get("cwd"))
        .and_then(serde_json::Value::as_str);
    sigo_types::space_name::space_display_name(
        explicit_name,
        space_folder,
        idx,
        sigo_types::space_name::SpaceNameSources {
            checkout_path: checkout_directory,
            place: first_cwd,
            home,
        },
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use sigo_types::space_name::{SpaceNameSources, space_display_name};

    use super::{derive_catalog_space_name, find_checkout_root};

    fn git(cwd: &std::path::Path, args: &[&str]) -> Option<std::path::PathBuf> {
        let output = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
            .args(["-c", "protocol.file.allow=always"])
            .args(args)
            .current_dir(cwd)
            .output()
            .unwrap();
        let text = String::from_utf8(output.stdout).unwrap();
        output.status.success().then(|| text.trim_end().into())
    }

    #[tokio::test]
    async fn checkout_root_agrees_with_git_for_every_repository_layout() {
        let root = std::env::temp_dir().join(format!("sigo-checkout-root-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let root = root.as_path();
        for dir in [
            "plain/a",
            "repo/a/b",
            "repo/.git-not",
            "broken/.git",
            "stale",
        ] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        let repo = root.join("repo");
        git(root, &["init", "-q", "repo"]).unwrap();
        git(&repo, &["commit", "-q", "--allow-empty", "-m", "first"]).unwrap();
        git(&repo, &["worktree", "add", "-q", "../linked"]).unwrap();
        git(root, &["init", "-q", "--bare", "bare.git"]).unwrap();
        git(root, &["init", "-q", "outer"]).unwrap();
        git(
            &root.join("outer"),
            &["submodule", "add", "-q", "../repo", "sub"],
        )
        .unwrap();
        std::fs::write(root.join("stale/.git"), "gitdir: /nonexistent/repo\n").unwrap();
        std::os::unix::fs::symlink(repo.join("a"), root.join("alias")).unwrap();

        for (dir, inside) in [
            ("repo", true),
            ("repo/a/b", true),
            ("alias", true),
            ("linked", true),
            ("outer/sub", true),
            ("outer", true),
            ("plain/a", false),
            ("broken", false),
            ("stale", false),
            ("bare.git", false),
            ("bare.git/refs", false),
            ("repo/.git/refs", false),
            ("missing", false),
        ] {
            let cwd = root.join(dir);
            let expected = cwd
                .is_dir()
                .then(|| git(&cwd, &["rev-parse", "--show-toplevel"]))
                .flatten();
            assert_eq!(expected.is_some(), inside, "git: {dir}");
            assert_eq!(find_checkout_root(&cwd).await, expected, "{dir}");
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn daemon_catalog_space_name_matches_shared_rule_including_home_tilde_and_fallback() {
        let home = Some("/Users/dev");

        // Home directory folds to "~" identically on daemon and client.
        let home_space = json!({ "id": "s1", "folder": "/Users/dev" });
        let daemon_home =
            derive_catalog_space_name(&home_space, 0, None, Some("/Users/dev/"), home);
        let client_home = space_display_name(
            None,
            Some("/Users/dev"),
            0,
            SpaceNameSources {
                checkout_path: None,
                place: Some("/Users/dev/"),
                home,
            },
        );
        assert_eq!(daemon_home, "~");
        assert_eq!(daemon_home, client_home);

        // Checkout root beats subdirectory place identically.
        let repo_space = json!({ "id": "s2", "folder": "/Users/dev/other" });
        let daemon_repo = derive_catalog_space_name(
            &repo_space,
            1,
            Some("/Users/dev/repos/sigo-wt"),
            Some("/Users/dev/repos/sigo-wt/crates"),
            home,
        );
        let client_repo = space_display_name(
            None,
            Some("/Users/dev/other"),
            1,
            SpaceNameSources {
                checkout_path: Some("/Users/dev/repos/sigo-wt"),
                place: Some("/Users/dev/repos/sigo-wt/crates"),
                home,
            },
        );
        assert_eq!(daemon_repo, "sigo-wt");
        assert_eq!(daemon_repo, client_repo);

        // Empty unnamed space falls back to "Space N".
        let empty_space = json!({ "id": "s3" });
        assert_eq!(
            derive_catalog_space_name(&empty_space, 2, None, None, home),
            "Space 3"
        );
    }
}
