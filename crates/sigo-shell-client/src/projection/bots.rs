use super::{
    BTreeSet, BotId, ComputerRecord, EnvironmentId, Feature, PaletteBotItem, PaletteWorkspaceItem,
    ProjectionState, SidebarBotItemSlice, SidebarBotsSlice, own_problem,
};
use crate::slices::LocalTaskTarget;

/// Web surface route of one Bot: `/?bot=<id>&env=<environmentId>`.
///
/// Every native entry that opens a Bot builds its route here. The Web surface parses it in
/// `parseDesktopWebRoute`.
#[must_use]
pub fn bot_route(bot_id: &BotId, environment_id: &EnvironmentId) -> String {
    bot_page(bot_id.as_str(), environment_id.as_str())
}

fn bot_page(bot: &str, environment: &str) -> String {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("bot", bot)
        .append_pair("env", environment)
        .finish();
    format!("/?{query}")
}

/// The card of a Local Task, which the page draws over the window.
#[must_use]
pub fn local_task_route(target: &LocalTaskTarget) -> String {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("bot", target.bot_id.as_str())
        .append_pair("env", target.environment_id.as_str())
        .append_pair("task", target.task_id.as_str())
        .finish();
    format!("/?{query}")
}

/// Web surface route of the New Bot dialog on this computer.
fn new_bot_route(state: &ProjectionState) -> String {
    let environment_id = state
        .computers
        .iter()
        .find(|(_, record)| record.meta.is_self)
        // The Environment carrier resolves `local` to this computer until its ID is known.
        .map_or("local", |(id, _)| id.as_str());
    bot_page("new", environment_id)
}

/// Bots need no account on this computer. An account adds those of the other ones.
pub(super) const fn shows_bots(state: &ProjectionState, record: &ComputerRecord) -> bool {
    state.signed_in || record.meta.is_self
}

pub(super) fn project_sidebar_bots(
    state: &ProjectionState,
    all_env_ids: &[EnvironmentId],
) -> (
    SidebarBotsSlice,
    Vec<PaletteBotItem>,
    Vec<PaletteWorkspaceItem>,
) {
    let mut active_bots = Vec::new();
    let mut paused_bots = Vec::new();
    let mut hidden_bot_ids = BTreeSet::new();
    let mut palette_bots = Vec::new();

    for env_id in all_env_ids {
        let Some(record) = state.computers.get(env_id) else {
            continue;
        };
        if !shows_bots(state, record) {
            continue;
        }
        let computer_offline = !record.meta.online;
        for bot in &record.bots {
            let route = bot_route(&bot.id, env_id);
            palette_bots.push(PaletteBotItem {
                bot_id: bot.id.clone(),
                environment_id: env_id.clone(),
                name: bot.name.clone(),
                status: bot.status.clone(),
                unread: bot.unread || bot.needs_you_count > 0,
                route: route.clone(),
                last_message_preview: bot.last_message_preview.clone(),
            });

            if state.hidden_bot_ids.contains(&bot.id) {
                hidden_bot_ids.insert(bot.id.clone());
                continue;
            }

            let status_lower = bot.status.to_ascii_lowercase();
            let is_quota_exhausted = status_lower == "quota_exhausted" || status_lower == "quota";
            let is_manually_paused = bot.paused_at.is_some() || status_lower == "paused";
            let is_local_offline = computer_offline && !bot.runtime.eq_ignore_ascii_case("cloud");
            let offline_queue_count = if is_local_offline {
                bot.in_progress_count.max(bot.needs_you_count)
            } else {
                0
            };
            let offline_computer_name = if is_local_offline {
                Some(record.meta.name.clone())
            } else {
                None
            };

            let item = SidebarBotItemSlice {
                bot_id: bot.id.clone(),
                environment_id: env_id.clone(),
                name: bot.name.clone(),
                avatar_seed: bot.avatar.seed,
                avatar_tone: bot.avatar.tone.clamp(1, 5),
                unread: bot.unread || bot.needs_you_count > 0,
                needs_you_count: bot.needs_you_count,
                paused: is_manually_paused || is_quota_exhausted,
                offline_queue_count,
                offline_computer_name,
                quota_exhausted: is_quota_exhausted,
                last_message_preview: bot.last_message_preview.clone(),
                last_activity_label: String::new(),
                route,
            };

            // Manually paused Bots with no pending work fold into `Paused N`.
            if is_manually_paused && !is_quota_exhausted && bot.needs_you_count == 0 {
                paused_bots.push(item);
            } else {
                active_bots.push(item);
            }
        }
    }

    let workspaces = if state.signed_in {
        state.workspaces.clone()
    } else {
        Vec::new()
    };
    let palette_workspaces: Vec<PaletteWorkspaceItem> = workspaces
        .iter()
        .map(|w| PaletteWorkspaceItem {
            workspace_id: w.workspace_id.clone(),
            name: w.name.clone(),
            shared: w.shared,
            route: w.route.clone(),
        })
        .collect();

    let slice = SidebarBotsSlice {
        signed_in: state.signed_in,
        problem: own_problem(state, Feature::Bots),
        active_bots,
        paused_bots,
        hidden_bot_ids: hidden_bot_ids.into_iter().collect(),
        new_bot_route: new_bot_route(state),
        mention_waiting: state.signed_in && state.mention_waiting,
        workspaces,
        explainer_entry_visible: state.explainer_available,
        explainer_count: state.explainer_count,
        has_explainer_unread: state.explainer_available && state.explainer_has_unread,
        footer_attention_dot: state.footer_attention_dot,
    };

    (slice, palette_bots, palette_workspaces)
}

#[cfg(test)]
mod bots_projection_tests {
    use super::super::{
        BotSummaryInfo, ComputerMetadataInput, PaletteWebResultItem, SidebarWorkspaceItemSlice,
        WorkbenchProjection,
    };
    use super::*;
    use crate::slices::{ComputerFilter, InboxTarget};
    use sigo_environment_client::{LocalTaskInboxEntryInfo, LocalTaskWaitKind};

    fn sample_bot(id: &str, name: &str, status: &str, runtime: &str) -> BotSummaryInfo {
        serde_json::from_value(serde_json::json!({
            "id": id, "environmentId": "env-local", "name": name,
            "avatar": {"seed": 2, "tone": 3}, "runtime": runtime, "status": status
        }))
        .unwrap()
    }

    /// A Bot runs on the computer with the person's own model, so it needs no account (decision 0227).
    #[test]
    fn signed_out_lists_the_bots_of_this_computer_alone() {
        let proj = WorkbenchProjection::new();
        for (id, is_self, bot, name) in [
            ("env-local", true, "bot-1", "Iris"),
            ("env-remote", false, "bot-9", "Nova"),
        ] {
            let environment_id: EnvironmentId = id.parse().unwrap();
            proj.upsert_computer(ComputerMetadataInput {
                name: id.into(),
                is_self,
                online: true,
                ..ComputerMetadataInput::new(environment_id.clone())
            });
            proj.set_computer_bots(
                &environment_id,
                vec![sample_bot(bot, name, "active", "local")],
            );
            proj.set_waiting_local_tasks(
                &environment_id,
                vec![LocalTaskInboxEntryInfo {
                    task_id: "task-43".parse().unwrap(),
                    bot_id: bot.parse().unwrap(),
                    title: "Which branch?".into(),
                    waits_for: LocalTaskWaitKind::Guardrail,
                    since: 0,
                }],
            );
        }
        let sidebar = || {
            let bots = proj.sidebar_bots().active_bots;
            bots.into_iter().map(|bot| bot.name).collect::<Vec<_>>()
        };
        let palette = || {
            let bots = proj.palette_index().bots;
            bots.into_iter().map(|bot| bot.name).collect::<Vec<_>>()
        };

        assert_eq!(sidebar(), ["Iris"]);
        assert_eq!(palette(), ["Iris"]);
        assert_eq!(proj.sidebar_inbox().needs_you_count, 1);

        proj.set_shell_flags("connected", true, false);
        assert_eq!(sidebar(), ["Iris", "Nova"]);
        assert_eq!(proj.sidebar_inbox().needs_you_count, 2);

        proj.set_shell_flags("connected", false, false);
        assert_eq!(sidebar(), ["Iris"]);
        assert_eq!(palette(), ["Iris"]);
        assert_eq!(proj.sidebar_inbox().needs_you_count, 1);
    }

    #[test]
    fn projects_bots_workspaces_explainers_and_inbox_merge() {
        let proj = WorkbenchProjection::new();
        proj.upsert_computer(ComputerMetadataInput {
            environment_id: "env-local".parse().unwrap(),
            name: "MacBook Pro".into(),
            is_self: true,
            status: "online".into(),
            online: true,
            service_online: true,
            ..ComputerMetadataInput::new("env-local".parse().unwrap())
        });

        let mut iris = sample_bot("bot-1", "Iris", "active", "cloud");
        iris.unread = true;
        iris.needs_you_count = 2;
        let mut paused = sample_bot("bot-2", "Dependency check", "paused", "local");
        paused.paused_at = Some(1_700_000_000_000);
        let mut quota = sample_bot("bot-3", "Sentry on-call", "quota_exhausted", "cloud");
        quota.needs_you_count = 1;

        proj.set_computer_bots(&"env-local".parse().unwrap(), vec![iris, paused, quota]);
        proj.set_waiting_local_tasks(
            &"env-local".parse().unwrap(),
            vec![LocalTaskInboxEntryInfo {
                task_id: "task-43".parse().unwrap(),
                bot_id: "bot-1".parse().unwrap(),
                title: "Guardrail awaiting approval".into(),
                waits_for: LocalTaskWaitKind::Guardrail,
                since: 0,
            }],
        );
        proj.set_workspaces(vec![SidebarWorkspaceItemSlice {
            workspace_id: "ws-1".parse().unwrap(),
            name: "Payments".into(),
            shared: true,
            route: "/?workspaces=ws-1".into(),
        }]);

        // Signed out: Workspaces and Explainers stay hidden.
        let out = proj.sidebar_bots();
        assert!(!out.signed_in);
        assert_eq!(out.workspaces.len(), 0);
        assert!(!out.explainer_entry_visible);

        // Sign in (before SPA is ready): Workspaces appear immediately; Explainers stays hidden.
        proj.set_shell_flags("connected", true, false);
        let signed = proj.sidebar_bots();
        assert!(signed.signed_in);
        assert_eq!(signed.active_bots.len(), 2);
        assert_eq!(signed.paused_bots.len(), 1);
        assert_eq!(signed.paused_bots[0].bot_id.as_str(), "bot-2");
        assert!(signed.active_bots[1].quota_exhausted);
        assert_eq!(signed.workspaces.len(), 1);
        assert!(!signed.explainer_entry_visible);

        // The sidebar row, the palette entry, and New Bot open routes the Web surface parses.
        assert_eq!(signed.active_bots[0].route, "/?bot=bot-1&env=env-local");
        assert_eq!(signed.paused_bots[0].route, "/?bot=bot-2&env=env-local");
        assert_eq!(signed.new_bot_route, "/?bot=new&env=env-local");
        assert_eq!(
            proj.palette_index().bots[0].route,
            "/?bot=bot-1&env=env-local"
        );
        let found = crate::query_palette(
            &proj.palette_index(),
            &crate::PaletteQueryRequest {
                query: "Iris".into(),
                ..Default::default()
            },
        );
        let row = found
            .groups
            .iter()
            .flat_map(|group| &group.rows)
            .find(|row| row.item_kind == "bot")
            .expect("palette Bot row");
        assert_eq!(row.target_route, "/?bot=bot-1&env=env-local");
        assert_eq!(bot_page("a&b", "c d"), "/?bot=a%26b&env=c+d");

        // Bot Inbox merged into SidebarInboxSlice and PaletteIndexSlice.
        let inbox = proj.sidebar_inbox();
        assert_eq!(inbox.needs_you_count, 1);
        assert_eq!(inbox.entries.len(), 1);
        assert_eq!(
            inbox.entries[0].target,
            InboxTarget::BotConversation(LocalTaskTarget {
                environment_id: "env-local".parse().unwrap(),
                bot_id: "bot-1".parse().unwrap(),
                task_id: "task-43".parse().unwrap(),
            })
        );
        assert_eq!(inbox.entries[0].space_name, "Iris");

        let palette = proj.palette_index();
        assert_eq!(palette.bots.len(), 3);
        assert_eq!(palette.workspaces.len(), 1);

        // Hide from sidebar removes from sidebar_bots without affecting palette_bots.
        // A hidden Bot that no longer exists cannot be shown again, so it is not reported.
        proj.set_hidden_bot_ids(["bot-1".parse().unwrap(), "bot-deleted".parse().unwrap()].into());
        assert_eq!(proj.sidebar_bots().active_bots.len(), 1);
        assert_eq!(
            proj.sidebar_bots().hidden_bot_ids,
            ["bot-1".parse().unwrap()]
        );
        assert_eq!(proj.palette_index().bots.len(), 3);

        // Bridge pushes Explainers summary and Web palette results.
        proj.set_explainer_summary(true, 3, true);
        assert!(proj.sidebar_bots().explainer_entry_visible);
        assert!(proj.sidebar_bots().has_explainer_unread);

        proj.set_web_palette_results(vec![PaletteWebResultItem {
            kind: "explainer".into(),
            id: "exp-1".parse().unwrap(),
            title: "How auth works".into(),
            subtitle: "Explainer".into(),
            route: "/?explainers=exp-1".into(),
            workspace_id: None,
            workspace_name: String::new(),
            unread: true,
        }]);
        assert_eq!(proj.palette_index().web_results.len(), 1);

        // Zero-notification deduplication on identical update.
        let before = proj.sidebar_bots_notifications();
        proj.set_explainer_summary(true, 3, true);
        assert_eq!(proj.sidebar_bots_notifications(), before);
    }

    #[test]
    fn local_offline_bot_shows_offline_computer_and_queue_count() {
        let proj = WorkbenchProjection::new();
        proj.set_shell_flags("connected", true, false);
        proj.upsert_computer(ComputerMetadataInput {
            environment_id: "env-local".parse().unwrap(),
            name: "MacBook Pro".into(),
            is_self: true,
            status: "offline".into(),
            online: false,
            service_online: false,
            ..ComputerMetadataInput::new("env-local".parse().unwrap())
        });

        let mut local_bot = sample_bot("bot-local", "PR acceptance", "active", "local");
        local_bot.in_progress_count = 2;
        let cloud_bot = sample_bot("bot-cloud", "Sentry on-call", "active", "cloud");
        proj.set_computer_bots(&"env-local".parse().unwrap(), vec![local_bot, cloud_bot]);

        let bots = proj.sidebar_bots();
        assert_eq!(bots.active_bots.len(), 2);
        assert_eq!(
            bots.active_bots[0].offline_computer_name.as_deref(),
            Some("MacBook Pro")
        );
        assert_eq!(bots.active_bots[0].offline_queue_count, 2);
        // Cloud bot is unaffected by local computer offline.
        assert_eq!(bots.active_bots[1].offline_computer_name, None);
        assert_eq!(bots.active_bots[1].offline_queue_count, 0);
    }

    #[test]
    fn the_filter_lists_a_computer_of_the_account_or_this_one() {
        let proj = WorkbenchProjection::new();
        let shown = || {
            proj.sidebar_spaces()
                .shown_environment_id
                .map(|id| id.to_string())
        };
        let (local, mini): (EnvironmentId, EnvironmentId) =
            ("env-local".parse().unwrap(), "env-mini".parse().unwrap());
        let add = |id: &EnvironmentId, is_self| {
            proj.upsert_computer(ComputerMetadataInput {
                is_self,
                online: true,
                ..ComputerMetadataInput::new(id.clone())
            });
        };
        proj.set_shell_flags("connected", true, false);
        add(&local, true);
        assert_eq!(shown(), None, "one Computer needs no filter");

        add(&mini, false);
        assert_eq!(shown().as_deref(), Some("env-local"));
        assert_eq!(proj.filter_for(&local), ComputerFilter::This);

        proj.set_computer_filter(proj.filter_for(&mini));
        assert_eq!(shown().as_deref(), Some("env-mini"));
        assert_eq!(proj.sidebar_spaces().computers.len(), 2, "nothing is cut");

        // Not in the account, as while the list still loads: the choice waits.
        proj.remove_computer(&mini);
        add(&"env-tokyo".parse().unwrap(), false);
        assert_eq!(shown().as_deref(), Some("env-local"));
        add(&mini, false);
        assert_eq!(shown().as_deref(), Some("env-mini"));

        proj.set_computer_filter(ComputerFilter::All);
        assert_eq!(shown(), None);
        proj.set_computer_filter(ComputerFilter::This);
        proj.set_shell_flags("connected", false, false);
        assert_eq!(shown(), None, "signed out there is no filter");
    }

    #[test]
    fn bots_of_every_computer_are_listed_until_the_computer_leaves() {
        let proj = WorkbenchProjection::new();
        proj.set_shell_flags("connected", true, false);
        for (id, is_self) in [("env-other", false), ("env-local", true)] {
            proj.upsert_computer(ComputerMetadataInput {
                environment_id: id.parse().unwrap(),
                name: id.into(),
                is_self,
                online: true,
                ..ComputerMetadataInput::new(id.parse().unwrap())
            });
        }
        proj.set_computer_bots(
            &"env-other".parse().unwrap(),
            vec![sample_bot("nova", "Nova", "active", "local")],
        );
        proj.set_computer_bots(
            &"env-local".parse().unwrap(),
            vec![sample_bot("iris", "Iris", "active", "local")],
        );
        let routes = || -> Vec<String> {
            let bots = proj.sidebar_bots().active_bots;
            bots.into_iter().map(|bot| bot.route).collect()
        };
        assert_eq!(
            routes(),
            ["/?bot=iris&env=env-local", "/?bot=nova&env=env-other"]
        );

        proj.remove_computer(&"env-other".parse().unwrap());
        assert_eq!(routes(), ["/?bot=iris&env=env-local"]);
        assert_eq!(proj.palette_index().bots.len(), 1);
    }
}
