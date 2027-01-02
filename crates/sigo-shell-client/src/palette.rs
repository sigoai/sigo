//! Cross-type Command palette search, ranking, partitioning, and scoping engine (`SIGO-1109`).
//!
//! Pure Rust with zero `nsh` dependencies so sorting, grouping, highlight span extraction, and
//! scope projection are deterministic and unit-tested in `sigo-shell-client`.

mod candidates;
mod hints;
mod ranking;
mod scopes;

use candidates::{
    SpaceKey, bot_candidate, bot_conversation_candidate, command_candidate, computer_candidate,
    inbox_candidate, space_candidate, space_key, status_dot_for_agent_state, terminal_candidate,
    terminal_copy_text, terminal_row_id, web_result_candidate, workspace_candidate,
};
use hints::{build_chips, compute_hints};
use ranking::{PaletteWords, plain_text, score_candidate};
use scopes::{
    project_commands_scope, project_inside_space, project_root_scope, project_spaces_scope,
};
use std::collections::{HashMap, HashSet};

use sigo_types::id::{CoreId, EnvironmentId, PaletteItemId, SpaceId, TerminalId};

#[cfg(test)]
use crate::slices::PaletteWebResultLabel;
use crate::slices::{
    InboxTarget, PaletteBotItem, PaletteComputerItem, PaletteInboxItem, PaletteIndexSlice,
    PaletteSpaceItem, PaletteTerminalItem, PaletteWebResultItem, PaletteWebResultKind,
    PaletteWorkspaceItem,
};

/// Kind and ID of the row that repeats a search on every Computer.
const SEARCH_ALL: &str = "search-all";

mod fuzzy;
mod model;
pub use model::{
    PaletteCommandInput, PaletteGroupId, PaletteHint, PaletteHintAction, PaletteInsidePaneInput,
    PaletteInsideTabInput, PaletteQueryRequest, PaletteQueryResult, PaletteResultGroup,
    PaletteResultRow, PaletteRowLabel, PaletteRowLead, PaletteScope, PaletteScopeChip,
    PaletteTargetId, PaletteTextPart,
};
#[derive(Debug, Clone)]
struct Candidate {
    row: PaletteResultRow,
    search_fields: Vec<String>,
    pane_name: Option<String>,
    kind_rank: u8,
    is_needs_you: bool,
    /// Set for what a page found.
    web_kind: Option<PaletteWebResultKind>,
    /// What the page says of a Task, for a query that needs the names of labels.
    labels: Vec<PaletteRowLabel>,
    found_by_page: bool,
}

/// Projects the Command palette groups, rows, highlight spans, scope chips, and footer hints
/// from the Rust `PaletteIndexSlice` and query request.
#[must_use]
pub fn query_palette(
    index: &PaletteIndexSlice,
    request: &PaletteQueryRequest,
) -> PaletteQueryResult {
    let chips = build_chips(&request.scope_stack, index);
    let top_scope = request.scope_stack.last();
    let query = PaletteWords::parse(&request.query);

    let recent_map: HashMap<&PaletteItemId, usize> = request
        .recent_ids
        .iter()
        .enumerate()
        .map(|(i, id)| (id, i))
        .collect();
    let favorite_set: HashSet<&PaletteItemId> = request.favorite_ids.iter().collect();
    let offline_envs: HashSet<&EnvironmentId> = index
        .computers
        .iter()
        .filter(|c| !c.online)
        .map(|c| &c.environment_id)
        .collect();

    // Compute highest-priority status dot per Space from indexed terminals.
    let mut space_dots: HashMap<SpaceKey<'_>, String> = HashMap::new();
    for term in &index.terminals {
        if let Some(space_id) = term.space_id.as_ref()
            && let Some(dot) = status_dot_for_agent_state(term.agent_state.as_deref())
        {
            let key = (&term.environment_id, &term.core_id, space_id);
            let replace = match space_dots.get(&key).map(String::as_str) {
                None => true,
                Some("done") => dot == "active" || dot == "attention",
                Some("active") => dot == "attention",
                _ => false,
            };
            if replace {
                space_dots.insert(key, dot);
            }
        }
    }

    let (placeholder, list_label, groups) = match top_scope {
        Some(PaletteScope::InsideSpace { space_id }) => {
            let space_name = index
                .spaces
                .iter()
                .find(|s| s.space_id == *space_id)
                .map(|s| s.display_name.clone())
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| String::from("Space"));
            let groups = project_inside_space(index, request, space_id, &space_name, &query);
            (
                format!("Search in {space_name}"),
                format!("Tabs and terminals in {space_name}"),
                groups,
            )
        }
        Some(PaletteScope::Spaces) => {
            let groups = project_spaces_scope(
                index,
                request,
                &query,
                &recent_map,
                &space_dots,
                &offline_envs,
            );
            (
                String::from("Search Spaces"),
                String::from("Spaces"),
                groups,
            )
        }
        Some(PaletteScope::Commands) => {
            let groups = project_commands_scope(request, &query, &recent_map);
            (
                String::from("Search Commands"),
                String::from("Commands"),
                groups,
            )
        }
        None => {
            let groups = project_root_scope(
                index,
                request,
                &query,
                &recent_map,
                &favorite_set,
                &space_dots,
                &offline_envs,
            );
            let label = if query.is_empty() {
                String::from("Recent, Needs you, and Favorites")
            } else {
                String::from("Results")
            };
            (String::from("Search or run a command"), label, groups)
        }
    };

    let flat_rows: Vec<&PaletteResultRow> = groups.iter().flat_map(|g| g.rows.iter()).collect();
    let default_selected_id = if matches!(top_scope, Some(PaletteScope::Spaces)) {
        flat_rows
            .iter()
            .find(|r| !r.current && !r.disabled)
            .or_else(|| flat_rows.first())
            .map(|r| r.id.clone())
    } else if top_scope.is_none() && query.is_empty() {
        // Return goes to the previous place, and does nothing without one (ADR-0065).
        flat_rows
            .iter()
            .filter(|r| !r.disabled && !request.current_ids.contains(&r.id))
            .filter_map(|r| Some((recent_map.get(&r.id)?, r)))
            .min_by_key(|(rank, _)| **rank)
            .map(|(_, r)| r.id.clone())
    } else {
        flat_rows
            .iter()
            .find(|r| !r.disabled)
            .or_else(|| flat_rows.first())
            .map(|r| r.id.clone())
    };

    let active_row = request
        .selected_id
        .as_ref()
        .and_then(|id| flat_rows.iter().copied().find(|r| &r.id == id))
        .or_else(|| {
            flat_rows
                .iter()
                .copied()
                .find(|r| Some(&r.id) == default_selected_id.as_ref())
        });

    let hints = compute_hints(request, top_scope, active_row);

    PaletteQueryResult {
        placeholder,
        list_label,
        chips,
        groups,
        default_selected_id,
        hints,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use sigo_types::id::PaneId;

    #[test]
    fn palette_accepts_the_desktop_request_with_no_active_selection() {
        let request: PaletteQueryRequest = serde_json::from_value(serde_json::json!({
            "activeSpaceId": null,
            "activeEnvironmentId": null,
            "activeCoreId": null,
            "selectedId": null,
            "scopeStack": [{"kind": "spaces"}]
        }))
        .unwrap();
        assert!(request.active_space_id.is_none());
        assert!(request.active_environment_id.is_none());
        assert!(request.active_core_id.is_none());
        assert!(request.selected_id.is_none());
        let result = query_palette(&PaletteIndexSlice::default(), &request);
        assert_eq!(result.chips.len(), 1);
    }

    #[test]
    fn empty_selections_round_trip_as_empty_strings_and_malformed_ids_fail() {
        let request: PaletteQueryRequest = serde_json::from_value(serde_json::json!({
            "activeEnvironmentId": "",
            "selectedId": ""
        }))
        .unwrap();
        assert!(request.active_environment_id.is_none());
        assert!(request.selected_id.is_none());
        let result = query_palette(&PaletteIndexSlice::default(), &request);
        assert_eq!(
            serde_json::to_value(result).unwrap()["defaultSelectedId"],
            ""
        );
        assert!(
            serde_json::from_value::<PaletteQueryRequest>(serde_json::json!({
                "activeEnvironmentId": "bad id"
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<PaletteQueryRequest>(serde_json::json!({
                "recentIds": [""]
            }))
            .is_err()
        );
    }

    fn sample_index() -> PaletteIndexSlice {
        PaletteIndexSlice {
            computers: vec![
                PaletteComputerItem {
                    environment_id: "env-mac".parse().unwrap(),
                    name: String::from("MacBook Pro"),
                    is_self: true,
                    status: String::from("online"),
                    online: true,
                    last_seen_at_ms: None,
                    latency_ms: Some(4),
                },
                PaletteComputerItem {
                    environment_id: "env-mini".parse().unwrap(),
                    name: String::from("Mac mini"),
                    is_self: false,
                    status: String::from("offline"),
                    online: false,
                    last_seen_at_ms: None,
                    latency_ms: None,
                },
            ],
            spaces: vec![
                PaletteSpaceItem {
                    core_id: "core".parse().unwrap(),
                    machine_name: None,
                    environment_id: "env-mac".parse().unwrap(),
                    computer_name: String::from("MacBook Pro"),
                    space_id: "sp-sigo".parse().unwrap(),
                    display_name: String::from("sigo"),
                    branch: Some(String::from("main")),
                    nested: false,
                    parent_space_id: None,
                    folder: String::from("~/repos/sigo"),
                },
                PaletteSpaceItem {
                    core_id: "core".parse().unwrap(),
                    machine_name: None,
                    environment_id: "env-mini".parse().unwrap(),
                    computer_name: String::from("Mac mini"),
                    space_id: "sp-shop".parse().unwrap(),
                    display_name: String::from("shop-web"),
                    branch: Some(String::from("feat/security-hardening")),
                    nested: false,
                    parent_space_id: None,
                    folder: String::from("~/repos/shop-web"),
                },
                PaletteSpaceItem {
                    core_id: "core".parse().unwrap(),
                    machine_name: None,
                    environment_id: "env-mac".parse().unwrap(),
                    computer_name: String::from("MacBook Pro"),
                    space_id: "sp-berth".parse().unwrap(),
                    display_name: String::from("berth"),
                    branch: Some(String::from("main")),
                    nested: false,
                    parent_space_id: None,
                    folder: String::from("~/repos/berth"),
                },
            ],
            terminals: vec![PaletteTerminalItem {
                environment_id: "env-mac".parse().unwrap(),
                computer_name: String::from("MacBook Pro"),
                core_id: "core-1".parse().unwrap(),
                terminal_id: "t7".parse().unwrap(),
                pane_id: Some("p-1".parse().unwrap()),
                space_id: Some("sp-sigo".parse().unwrap()),
                space_name: Some(String::from("sigo")),
                title: String::from("claude — SIGO-13 wrap-up"),
                program_key: Some(String::from("claude")),
                program_name: Some(String::from("Claude")),
                is_agent: true,
                agent_state: Some(String::from("Needs you")),
                is_remote_machine: false,
                machine_name: None,
            }],
            inbox: Vec::new(),
            bots: vec![PaletteBotItem {
                bot_id: "bot-rev".parse().unwrap(),
                environment_id: "env-mac".parse().unwrap(),
                name: String::from("Reviewer"),
                status: String::from("In progress"),
                unread: true,
                route: String::from("/computers/env-mac/bots/bot-rev"),
                avatar_seed: 7,
                avatar_tone: 3,
                last_message_preview: String::from("Two tests still fail in checkout"),
            }],
            workspaces: vec![PaletteWorkspaceItem {
                workspace_id: "ws-sigo".parse().unwrap(),
                name: String::from("Sigo Core"),
                shared: true,
                route: String::from("/sigo-team/tasks"),
            }],
            web_results: Vec::new(),
            web_results_query: String::new(),
        }
    }

    fn sample_commands() -> Vec<PaletteCommandInput> {
        vec![
            PaletteCommandInput {
                id: "command:sign-out".parse().unwrap(),
                kind: String::from("command"),
                title: String::from("Sign out"),
                subtitle: String::new(),
                search_terms: vec![String::from("logout")],
                shortcut: None,
                unavailable_reason: None,
                target_id: PaletteTargetId::of(&"sign-out").unwrap(),
            },
            PaletteCommandInput {
                id: "command:close-pane".parse().unwrap(),
                kind: String::from("command"),
                title: String::from("Close pane"),
                subtitle: String::new(),
                search_terms: vec![String::from("pane")],
                shortcut: Some(String::from("⌘W")),
                unavailable_reason: None,
                target_id: PaletteTargetId::of(&"close-pane").unwrap(),
            },
            PaletteCommandInput {
                id: "settings-page:general".parse().unwrap(),
                kind: String::from("settings-page"),
                title: String::from("General"),
                subtitle: String::from("Settings"),
                search_terms: vec![String::from("settings"), String::from("general")],
                shortcut: None,
                unavailable_reason: None,
                target_id: PaletteTargetId::of(&"general").unwrap(),
            },
        ]
    }

    #[test]
    fn empty_root_groups_recent_needs_you_and_favorites() {
        let index = sample_index();
        let res = query_palette(
            &index,
            &PaletteQueryRequest {
                recent_ids: vec![
                    "space:env-mac:core:sp-sigo".parse().unwrap(),
                    "bot:bot-rev".parse().unwrap(),
                ],
                favorite_ids: vec!["space:env-mac:core:sp-berth".parse().unwrap()],
                commands: sample_commands(),
                ..Default::default()
            },
        );
        let group_labels: Vec<&str> = res.groups.iter().map(|g| g.label.as_str()).collect();
        assert_eq!(group_labels, vec!["Recent", "Needs you", "Favorites"]);
        assert_eq!(res.groups[0].rows[0].full_title, "sigo");
        assert_eq!(res.groups[1].rows[0].full_title, "claude — SIGO-13 wrap-up");
        assert_eq!(
            res.groups[1].rows[0].status_dot.as_deref(),
            Some("attention")
        );
        assert_eq!(res.groups[2].rows[0].full_title, "berth");
        assert_eq!(hints(&res), ["Open Space ↵", "Actions ⌘K"]);
    }

    /// Each hint as its words and its keys.
    fn hints(res: &PaletteQueryResult) -> Vec<String> {
        res.hints
            .iter()
            .map(|hint| format!("{} {}", hint.label, hint.keys.concat()))
            .collect()
    }

    #[test]
    fn an_empty_palette_suggests_commands_that_can_run_now() {
        let command = |id: &str, reason: Option<&str>| PaletteCommandInput {
            id: format!("command:{id}").parse().unwrap(),
            kind: String::from("command"),
            title: String::from(id),
            subtitle: String::new(),
            search_terms: Vec::new(),
            shortcut: None,
            unavailable_reason: reason.map(String::from),
            target_id: PaletteTargetId::of(&id).unwrap(),
        };
        let res = query_palette(
            &sample_index(),
            &PaletteQueryRequest {
                commands: vec![
                    command("settings", None),
                    command("line-start", None),
                    command("split-right", Some("Requires an editable terminal pane")),
                    command("new-terminal", None),
                ],
                ..Default::default()
            },
        );
        let last = res.groups.last().unwrap();
        assert_eq!(last.label, "Commands");
        let titles: Vec<&str> = last.rows.iter().map(|r| r.full_title.as_str()).collect();
        assert_eq!(titles, ["new-terminal", "settings"]);
    }

    fn in_range_of(environment_id: &str, query: &str, scope: &[PaletteScope]) -> Vec<String> {
        let request = PaletteQueryRequest {
            query: String::from(query),
            scope_stack: scope.to_vec(),
            range_environment_id: Some(environment_id.parse().unwrap()),
            commands: sample_commands(),
            ..Default::default()
        };
        query_palette(&sample_index(), &request)
            .groups
            .into_iter()
            .flat_map(|group| group.rows)
            .map(|row| row.id.to_string())
            .collect()
    }

    #[test]
    fn a_range_lists_one_computer_and_offers_the_others_last() {
        let everywhere = query_palette(
            &sample_index(),
            &PaletteQueryRequest {
                query: String::from("a"),
                ..Default::default()
            },
        );
        let mac: EnvironmentId = "env-mac".parse().unwrap();
        assert!(
            everywhere.groups[0]
                .rows
                .iter()
                .any(|row| row.environment_id.as_ref() == Some(&mac)
                    && row.item_kind != "computer")
        );

        let ids = in_range_of("env-mini", "a", &[]);
        assert_eq!(ids.last().map(String::as_str), Some(SEARCH_ALL));
        assert!(!ids.iter().any(|id| id.contains(":env-mac:")), "{ids:?}");
        // How a person gets to another Computer.
        assert!(in_range_of("env-mini", "MacBook", &[]).contains(&"computer:env-mac".into()));
    }

    #[test]
    fn a_range_with_no_match_leaves_the_row_that_searches_everywhere() {
        assert_eq!(in_range_of("env-mini", "zzzz", &[]), [SEARCH_ALL]);
        // Nothing is searched yet, so there is nothing to repeat.
        assert!(!in_range_of("env-mini", "", &[]).contains(&SEARCH_ALL.into()));
    }

    #[test]
    fn a_scope_searches_every_computer() {
        let ids = in_range_of("env-mini", "", &[PaletteScope::Spaces]);
        assert!(ids.iter().any(|id| id.contains(":env-mac:")), "{ids:?}");
        assert!(!ids.contains(&SEARCH_ALL.into()));
    }

    fn empty_root(recent: &[&str], current: &[&str]) -> PaletteQueryResult {
        let ids = |ids: &[&str]| ids.iter().map(|id| id.parse().unwrap()).collect();
        query_palette(
            &sample_index(),
            &PaletteQueryRequest {
                recent_ids: ids(recent),
                current_ids: ids(current),
                commands: sample_commands(),
                ..Default::default()
            },
        )
    }

    #[test]
    fn return_on_an_empty_palette_goes_to_the_previous_place_and_not_to_the_one_in_front() {
        let here = "space:env-mac:core:sp-sigo";
        let agent = "terminal:env-mac:core-1:t7";
        let before = "space:env-mac:core:sp-berth";
        let res = empty_root(&[here, agent, before], &[here, agent]);
        assert_eq!(
            res.default_selected_id.as_ref().map(PaletteItemId::as_str),
            Some(before)
        );
        assert_eq!(res.groups[0].label, "Recent");
        let recent: Vec<&str> = res.groups[0].rows.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(recent, [before]);
        // The terminal in front still says that it needs the user.
        assert_eq!(res.groups[1].rows[0].id.as_str(), agent);
    }

    #[test]
    fn an_empty_palette_with_no_previous_place_selects_nothing() {
        let here = "space:env-mac:core:sp-sigo";
        for recent in [&[][..], &[here][..]] {
            let res = empty_root(recent, &[here]);
            assert_eq!(
                res.default_selected_id.as_ref().map(PaletteItemId::as_str),
                None
            );
            assert!(
                res.groups
                    .iter()
                    .all(|g| g.rows.iter().all(|r| r.id.as_str() != here))
            );
        }
    }

    #[test]
    fn terminals_and_spaces_with_one_id_on_two_computers_are_two_rows() {
        let mut index = sample_index();
        let mut other = index.terminals[0].clone();
        other.environment_id = "env-mini".parse().unwrap();
        other.agent_state = None;
        index.terminals.push(other);
        let mut space = index.spaces[0].clone();
        space.environment_id = "env-mini".parse().unwrap();
        index.spaces.push(space);
        let res = query_palette(
            &index,
            &PaletteQueryRequest {
                query: String::from("sigo"),
                active_environment_id: Some("env-mac".parse().unwrap()),
                active_core_id: Some(index.spaces[0].core_id.clone()),
                active_space_id: Some(index.spaces[0].space_id.clone()),
                ..Default::default()
            },
        );
        let rows: Vec<&PaletteResultRow> = res.groups.iter().flat_map(|g| &g.rows).collect();
        let ids: HashSet<&str> = rows.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids.len(), rows.len());
        assert!(ids.contains("terminal:env-mac:core-1:t7"));
        assert!(ids.contains("terminal:env-mini:core-1:t7"));
        let current: Vec<&str> = rows
            .iter()
            .filter(|r| r.current)
            .map(|r| r.environment_id.as_ref().unwrap().as_str())
            .collect();
        assert_eq!(current, ["env-mac"]);
    }

    #[test]
    fn unavailable_command_shows_its_reason_and_is_not_selected_first() {
        let mut commands = sample_commands();
        commands.truncate(2);
        commands[1].id = "command:toggle-pane-zoom".parse().unwrap();
        commands[1].title = String::from("Close other pane");
        commands[1].subtitle = String::from("Current pane");
        commands[0].title = String::from("Close all panes");
        commands[1].unavailable_reason = Some(String::from("Requires a split pane"));
        commands.reverse();
        let res = query_palette(
            &PaletteIndexSlice::default(),
            &PaletteQueryRequest {
                query: String::from("close"),
                commands,
                ..Default::default()
            },
        );
        let rows = &res.groups[0].rows;
        let blocked = rows
            .iter()
            .find(|row| row.id.as_str() == "command:toggle-pane-zoom")
            .expect("unavailable command stays listed");
        assert!(blocked.disabled);
        assert_eq!(blocked.meta, "Requires a split pane");
        assert_eq!(
            res.default_selected_id.as_ref().map(PaletteItemId::as_str),
            Some("command:sign-out")
        );
    }

    #[test]
    fn cross_type_search_ranks_prefix_over_substring_and_appends_web_sections_only_when_present() {
        let mut index = sample_index();
        // Without web_results (SPA not ready), only native Results appear.
        let res_no_web = query_palette(
            &index,
            &PaletteQueryRequest {
                query: String::from("sig"),
                commands: sample_commands(),
                ..Default::default()
            },
        );
        assert_eq!(res_no_web.groups.len(), 1);
        assert_eq!(res_no_web.groups[0].label, "Results");
        // Prefix match "sigo" ranks ahead of substring match "claude — SIGO-13 wrap-up".
        assert_eq!(res_no_web.groups[0].rows[0].full_title, "sigo");
        assert_eq!(marked(&res_no_web.groups[0].rows[0].title), "[sig]o");

        // With web_results (SPA ready), Tasks / Documents / Explainers append as separate sections.
        index.web_results = vec![
            PaletteWebResultItem {
                kind: PaletteWebResultKind::Task,
                id: "SIGO-723".parse().unwrap(),
                title: String::from("SIGO-723 Project lifecycle"),
                subtitle: String::from("Sigo · In progress"),
                route: String::from("/tasks/SIGO-723"),
                workspace_id: Some("ws-sigo".parse().unwrap()),
                workspace_name: String::from("Sigo"),
                unread: false,
                labels: Vec::new(),
            },
            PaletteWebResultItem {
                kind: PaletteWebResultKind::Explainer,
                id: "exp-1".parse().unwrap(),
                title: String::from("Signal routing in Sigo"),
                subtitle: String::from("acme-app"),
                route: String::from("/explainers/exp-1"),
                workspace_id: Some("ws-sigo".parse().unwrap()),
                workspace_name: String::from("Sigo"),
                unread: false,
                labels: Vec::new(),
            },
        ];
        let res_with_web = query_palette(
            &index,
            &PaletteQueryRequest {
                query: String::from("sig"),
                commands: sample_commands(),
                ..Default::default()
            },
        );
        let labels: Vec<&str> = res_with_web
            .groups
            .iter()
            .map(|g| g.label.as_str())
            .collect();
        assert_eq!(labels, vec!["Results", "Tasks", "Explainers"]);
    }

    fn marked(parts: &[PaletteTextPart]) -> String {
        parts
            .iter()
            .map(|PaletteTextPart { text, hit }| {
                if *hit {
                    format!("[{text}]")
                } else {
                    text.clone()
                }
            })
            .collect()
    }

    fn page_item(
        kind: PaletteWebResultKind,
        id: &str,
        title: &str,
        labels: &[&str],
    ) -> PaletteWebResultItem {
        PaletteWebResultItem {
            kind,
            id: id.parse().unwrap(),
            title: title.to_owned(),
            subtitle: String::from("Payments"),
            route: format!("/payments/{}s/{id}", kind.as_str()),
            workspace_id: Some("ws-1".parse().unwrap()),
            workspace_name: String::from("Payments"),
            unread: false,
            labels: labels
                .iter()
                .map(|name| PaletteWebResultLabel {
                    name: (*name).to_owned(),
                    color: String::from("label-blue"),
                })
                .collect(),
        }
    }

    fn titles(found: &PaletteQueryResult) -> Vec<String> {
        found
            .groups
            .iter()
            .flat_map(|group| &group.rows)
            .map(|row| marked(&row.title))
            .collect()
    }

    #[test]
    fn a_task_is_found_by_its_words_in_any_order_and_a_label_match_comes_last() {
        let mut index = sample_index();
        index.web_results = vec![
            page_item(
                PaletteWebResultKind::Task,
                "t-1",
                "PAY-39 Refund flow",
                &["Telegram"],
            ),
            page_item(
                PaletteWebResultKind::Task,
                "t-2",
                "PAY-50 Telegram 机器人发送图片失败",
                &[],
            ),
        ];
        let found = search(&index, "图片 telegram");
        assert_eq!(titles(&found), ["PAY-50 [Telegram] 机器人发送[图片]失败"]);

        let found = search(&index, "telegram");
        assert_eq!(
            titles(&found),
            ["PAY-50 [Telegram] 机器人发送图片失败", "PAY-39 Refund flow"]
        );
        let rows = &found.groups[0].rows;
        assert_eq!(rows[0].labels, []);
        assert_eq!(rows[1].labels[0].color, "label-blue");
        assert_eq!(marked(&rows[1].labels[0].text), "[Telegram]");

        // The title and the label hold the query together.
        let found = search(&index, "39 TELE");
        assert_eq!(titles(&found), ["PAY-[39] Refund flow"]);
        assert_eq!(
            marked(&found.groups[0].rows[0].labels[0].text),
            "[Tele]gram"
        );
        // The place is no reason to list a Task.
        assert_eq!(search(&index, "payments").groups, []);
    }

    /// The cases that the list, the page, the Service and the CLI pass too.
    #[test]
    fn a_task_is_found_as_the_shared_cases_say() {
        let file: serde_json::Value = serde_json::from_str(include_str!(
            "../../../contexts/tasks/fixtures/match-tasks.json"
        ))
        .unwrap();
        let cases = file["cases"].as_array().unwrap();
        assert_ne!(cases, &Vec::<serde_json::Value>::new());
        for case in cases {
            let task = &case["task"];
            let labels: Vec<&str> = task["labels"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|label| label.as_str().unwrap())
                .collect();
            let title = format!(
                "{} {}",
                task["identifier"].as_str().unwrap_or("SIGO-90000"),
                task["title"].as_str().unwrap()
            );
            let index = PaletteIndexSlice {
                web_results: vec![page_item(
                    PaletteWebResultKind::Task,
                    "t-1",
                    &title,
                    &labels,
                )],
                // The answer to another query, so that the words alone decide.
                web_results_query: String::from("another query"),
                ..Default::default()
            };
            let found = search(&index, case["query"].as_str().unwrap());
            assert_eq!(
                found.groups.iter().any(|group| group.label == "Tasks"),
                case["circle"] == "primary",
                "{}",
                case["name"]
            );
        }
    }

    /// The cases that the palette in a browser passes too.
    #[test]
    fn a_title_is_found_as_the_shared_cases_say() {
        let file: serde_json::Value = serde_json::from_str(include_str!(
            "../../../packages/commands/fixtures/match-titles.json"
        ))
        .unwrap();
        for case in file["cases"].as_array().unwrap() {
            let mut index = sample_index();
            index.spaces.truncate(1);
            index.spaces[0].display_name = case["title"].as_str().unwrap().to_owned();
            index.terminals.clear();
            index.bots.clear();
            index.workspaces.clear();
            index.computers.clear();
            let found = search(&index, case["query"].as_str().unwrap());
            assert_eq!(
                titles(&found).first().map(String::as_str),
                case["marked"].as_str(),
                "{}",
                case["name"]
            );
        }
    }

    #[test]
    fn letters_find_a_space_below_other_matches_and_never_a_task() {
        let mut index = sample_index();
        let space = index.spaces[0].clone();
        index.spaces = ["shown above", "sigo-web", "my swift app"]
            .into_iter()
            .enumerate()
            .map(|(at, name)| PaletteSpaceItem {
                space_id: format!("space-{at}").parse().unwrap(),
                display_name: name.to_owned(),
                ..space.clone()
            })
            .collect();
        index.terminals.clear();
        index.web_results = vec![page_item(
            PaletteWebResultKind::Task,
            "t-1",
            "PAY-1 Show why",
            &[],
        )];
        assert_eq!(
            titles(&search(&index, "sw")),
            ["my [sw]ift app", "[s]igo-[w]eb", "[s]ho[w]n above"]
        );
    }

    #[test]
    fn a_space_and_a_document_are_found_by_every_word_of_a_cjk_query() {
        let mut index = sample_index();
        index.spaces[0].display_name = String::from("telegram-图片");
        index.web_results = vec![page_item(
            PaletteWebResultKind::Document,
            "d-1",
            "Telegram：ｅ\u{301}\u{2026} 图片",
            &[],
        )];
        assert_eq!(
            titles(&search(&index, "图片 telegram")),
            ["[telegram]-[图片]", "[Telegram]：ｅ\u{301}\u{2026} [图片]"]
        );
        assert_eq!(search(&index, "图片 视频").groups, []);
    }

    #[test]
    fn what_the_page_found_for_this_query_stays_and_an_earlier_answer_is_checked() {
        let mut index = sample_index();
        index.web_results = vec![page_item(
            PaletteWebResultKind::Document,
            "d-1",
            "deploy-script",
            &[],
        )];
        index.web_results_query = String::from("release");
        assert_eq!(titles(&search(&index, "release")), ["deploy-script"]);
        // Typed on: the answer to `release` says nothing of `releases`.
        assert_eq!(search(&index, "releases").groups, []);
        assert_eq!(titles(&search(&index, "script")), ["deploy-[script]"]);
    }

    fn search(index: &PaletteIndexSlice, query: &str) -> PaletteQueryResult {
        query_palette(
            index,
            &PaletteQueryRequest {
                query: query.to_owned(),
                ..Default::default()
            },
        )
    }

    #[test]
    fn a_bot_conversation_is_found_by_its_latest_message_and_opens_the_bot() {
        let mut index = sample_index();
        let found = search(&index, "checkout");
        let row = &found.groups[0].rows[0];
        assert_eq!(row.id.as_str(), "bot-conversation:bot-rev");
        assert_eq!(row.item_kind, "bot-conversation");
        assert_eq!(row.kind_label, "Conversation");
        assert_eq!(row.full_title, "Two tests still fail in checkout");
        assert_eq!(marked(&row.title), "Two tests still fail in [checkout]");
        assert_eq!(row.meta, "Reviewer");
        assert_eq!(row.target_id.as_str(), "bot-rev");
        assert_eq!(
            row.environment_id.as_ref().map(EnvironmentId::as_str),
            Some("env-mac")
        );
        assert_eq!(row.target_route, "/computers/env-mac/bots/bot-rev");

        // The name of the Bot finds both, the Bot first.
        let by_name = search(&index, "reviewer");
        let ids: Vec<&str> = by_name.groups[0]
            .rows
            .iter()
            .map(|row| row.id.as_str())
            .collect();
        assert_eq!(ids, ["bot:bot-rev", "bot-conversation:bot-rev"]);

        // A Bot nobody wrote to has no conversation to find.
        index.bots[0].last_message_preview = String::from("  ");
        assert_eq!(search(&index, "reviewer").groups[0].rows.len(), 1);
    }

    #[test]
    fn a_project_is_found_in_its_own_section_and_opens_its_page() {
        let mut index = sample_index();
        index.web_results = vec![PaletteWebResultItem {
            kind: PaletteWebResultKind::Project,
            id: "pr-1".parse().unwrap(),
            title: String::from("Signal routing"),
            subtitle: String::from("Payments · In progress"),
            route: String::from("/sigo-team/projects/signal-routing-0123456789ab"),
            workspace_id: Some("ws-1".parse().unwrap()),
            workspace_name: String::from("Payments"),
            unread: false,
            labels: Vec::new(),
        }];
        let found = search(&index, "signal");
        assert_eq!(found.groups.len(), 1);
        assert_eq!(found.groups[0].label, "Projects");
        let row = &found.groups[0].rows[0];
        assert_eq!(row.id.as_str(), "project:pr-1");
        assert_eq!(row.item_kind, "project");
        assert_eq!(row.kind_label, "Project");
        assert_eq!(row.meta, "Payments · In progress");
        assert_eq!(row.target_id.as_str(), "pr-1");
        assert_eq!(
            row.target_route,
            "/sigo-team/projects/signal-routing-0123456789ab"
        );
    }

    #[test]
    fn spaces_scope_places_current_space_at_bottom_and_supports_switching_hints() {
        let index = sample_index();
        let res = query_palette(
            &index,
            &PaletteQueryRequest {
                scope_stack: vec![PaletteScope::Spaces],
                active_space_id: Some("sp-sigo".parse().unwrap()),
                active_core_id: Some("core".parse().unwrap()),
                active_environment_id: Some("env-mac".parse().unwrap()),
                quick_switch_phase: String::from("switching"),
                ..Default::default()
            },
        );
        assert_eq!(res.chips.len(), 1);
        assert_eq!(res.chips[0].label, "Spaces");
        assert_eq!(res.groups.len(), 1);
        let rows = &res.groups[0].rows;
        assert_eq!(rows.len(), 3);
        let last = rows.last().unwrap();
        assert_eq!(last.target_id.as_str(), "sp-sigo");
        assert!(last.current);
        assert!(last.meta.contains("Current"));
        assert_ne!(res.default_selected_id.as_ref(), Some(&last.id));
        assert_eq!(hints(&res), ["Next ⌘P", "Let go to open ⌘"]);
    }

    #[test]
    fn inside_space_groups_by_tab_with_tab_shortcuts_and_back_hint() {
        let index = sample_index();
        let res = query_palette(
            &index,
            &PaletteQueryRequest {
                scope_stack: vec![PaletteScope::InsideSpace {
                    space_id: "sp-sigo".parse().unwrap(),
                }],
                inside_tabs: vec![
                    PaletteInsideTabInput {
                        tab_id: "tb-1".parse().unwrap(),
                        name: String::from("main"),
                        shortcut: Some(String::from("⌘1")),
                        available: true,
                        panes: vec![PaletteInsidePaneInput {
                            terminal_id: "t7".parse().unwrap(),
                            pane_id: Some("p-1".parse().unwrap()),
                            title: String::from("claude — SIGO-13 wrap-up"),
                            subtitle: String::from("Waiting for reply"),
                            agent_state: Some(String::from("Needs you")),
                            program_key: Some(String::from("claude")),
                            is_agent: true,
                        }],
                    },
                    PaletteInsideTabInput {
                        tab_id: "tb-2".parse().unwrap(),
                        name: String::from("web"),
                        shortcut: Some(String::from("⌘2")),
                        available: true,
                        panes: vec![PaletteInsidePaneInput {
                            terminal_id: "t8".parse().unwrap(),
                            pane_id: Some("p-2".parse().unwrap()),
                            title: String::from("pnpm dev"),
                            subtitle: String::from("~/repos/sigo"),
                            agent_state: None,
                            program_key: None,
                            is_agent: false,
                        }],
                    },
                    PaletteInsideTabInput {
                        tab_id: "tb-3".parse().unwrap(),
                        name: String::from("logs"),
                        shortcut: None,
                        available: true,
                        panes: Vec::new(),
                    },
                ],
                ..Default::default()
            },
        );
        assert_eq!(res.placeholder, "Search in sigo");
        assert_eq!(res.chips[0].label, "sigo");
        assert_eq!(res.chips[0].aria, "Leave sigo");
        assert_eq!(res.groups.len(), 3);
        assert_eq!(res.groups[0].label, "Tab 1 · main");
        assert_eq!(res.groups[0].rows[0].item_kind, "terminal");
        assert_eq!(
            res.groups[0].rows[0].pane_id.as_ref().map(PaneId::as_str),
            Some("p-1")
        );
        // A tab whose panes are not known is a tab, not a terminal.
        assert_eq!(res.groups[2].rows[0].item_kind, "tab");
        assert_eq!(res.groups[2].rows[0].target_id.as_str(), "tb-3");
        assert_eq!(res.groups[0].rows[0].kbd.as_deref(), Some("⌘1"));
        assert_eq!(res.groups[1].label, "Tab 2 · web");
        assert_eq!(res.groups[1].rows[0].kbd.as_deref(), Some("⌘2"));
        assert_eq!(hints(&res), ["Open terminal ↵", "On the right ⌘↵"]);
        let marks: Vec<&PaletteRowLead> = res.groups.iter().map(|g| &g.rows[0].lead).collect();
        assert_eq!(
            (marks[0].kind.as_str(), marks[0].value.as_str()),
            ("program", "claude")
        );
        assert_eq!(
            (marks[1].kind.as_str(), marks[1].value.as_str()),
            ("program", "")
        );
    }

    #[test]
    fn terminal_rows_carry_their_pane_and_the_id_to_copy() {
        let mut index = sample_index();
        index.terminals[0].is_remote_machine = true;
        index.terminals[0].machine_name = Some(String::from("vps-tokyo"));
        let inbox = |core_id: &str| PaletteInboxItem {
            target: InboxTarget::Terminal(crate::TerminalTarget {
                environment_id: "env-mac".parse().unwrap(),
                core_id: core_id.parse().unwrap(),
                terminal_id: "t7".parse().unwrap(),
            }),
            computer_name: String::from("MacBook Pro"),
            computer_offline: false,
            group: String::from("Needs you"),
            state: String::from("Needs you"),
            title: String::from("wrap-up"),
            agent: String::from("claude"),
            space_name: String::from("sigo"),
        };
        let row = terminal_candidate(&index.terminals[0]).unwrap().row;
        assert_eq!(row.pane_id.as_ref().map(PaneId::as_str), Some("p-1"));
        assert_eq!(row.copy_text.as_deref(), Some("vps-tokyo/t7"));
        assert_eq!(row.core_id.as_ref().map(CoreId::as_str), Some("core-1"));
        let same = inbox_candidate(&inbox("core-1"), &index.terminals, &index.bots)
            .unwrap()
            .row;
        assert_eq!(same.pane_id.as_ref().map(PaneId::as_str), Some("p-1"));
        assert_eq!(same.copy_text.as_deref(), Some("vps-tokyo/t7"));
        // The same ID on another core is another terminal.
        let other = inbox_candidate(&inbox("core-2"), &index.terminals, &index.bots)
            .unwrap()
            .row;
        assert_eq!(other.pane_id, None);
        assert_eq!(other.copy_text.as_deref(), Some("t7"));
    }

    #[test]
    fn a_space_row_offers_no_second_window() {
        let res = query_palette(
            &sample_index(),
            &PaletteQueryRequest {
                query: String::from("sigo"),
                ..Default::default()
            },
        );
        assert_eq!(
            res.default_selected_id.as_ref().map(PaletteItemId::as_str),
            Some("space:env-mac:core:sp-sigo")
        );
        assert_eq!(hints(&res), ["Open Space ↵", "Actions ⌘K"]);
    }

    #[test]
    fn commands_scope_filters_commands_and_settings_and_omits_kind_label() {
        let index = sample_index();
        let res = query_palette(
            &index,
            &PaletteQueryRequest {
                query: String::from("pane"),
                scope_stack: vec![PaletteScope::Commands],
                commands: sample_commands(),
                ..Default::default()
            },
        );
        assert_eq!(res.chips[0].label, "Commands");
        assert_eq!(res.groups.len(), 1);
        assert_eq!(res.groups[0].rows.len(), 1);
        assert_eq!(res.groups[0].rows[0].full_title, "Close pane");
        assert_eq!(marked(&res.groups[0].rows[0].title), "Close [pane]");
        assert_eq!(res.groups[0].rows[0].kind_label, "");
        assert_eq!(res.groups[0].rows[0].kbd.as_deref(), Some("⌘W"));
    }

    #[test]
    fn the_foot_offers_only_to_choose_while_actions_are_open() {
        let index = sample_index();
        let res = query_palette(
            &index,
            &PaletteQueryRequest {
                query: String::from("sig"),
                actions_open: true,
                commands: sample_commands(),
                ..Default::default()
            },
        );
        assert_eq!(hints(&res), ["Choose ↵"]);
    }
}
