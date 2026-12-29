use sigo_environment_client::{BotSummaryInfo, LocalTaskWaitKind};

use super::waiting::{SaidAsk, asks_of_bots};
use super::{
    BotActivity, BotId, ComputerRecord, EnvironmentId, Feature, FirstBotSlice, OwnTaskSlice,
    PaletteBotItem, PaletteWorkspaceItem, ProjectionState, SidebarBotItemSlice, SidebarBotsSlice,
    own_problem,
};
use crate::slices::LocalTaskTarget;
use crate::waiting::WaitingSubject;

/// Web surface route of one Bot: `/?bot=<id>&env=<environmentId>`.
///
/// Every native entry that opens a Bot builds its route here. The Web surface parses it in
/// `parseDesktopWebRoute`.
#[must_use]
pub fn bot_route(bot_id: &BotId, environment_id: &EnvironmentId) -> String {
    bot_page(bot_id.as_str(), environment_id.as_str())
}

fn bot_page(bot: &str, environment: &str) -> String {
    page_route(&[("bot", bot), ("env", environment)])
}

/// Web surface route of what `query` names.
pub(crate) fn page_route(query: &[(&str, &str)]) -> String {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(query)
        .finish();
    format!("/?{query}")
}

/// The card of a Local Task, which the page draws over the window.
#[must_use]
pub fn local_task_route(target: &LocalTaskTarget) -> String {
    page_route(&[
        ("bot", target.bot_id.as_str()),
        ("env", target.environment_id.as_str()),
        ("task", target.task_id.as_str()),
    ])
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
    state.account.is_some() || record.meta.is_self
}

/// Web surface route of the Bot that a Computer offers before it has one.
fn first_bot_route(environment_id: &EnvironmentId) -> String {
    bot_page(sigo_types::page_route::FIRST_BOT, environment_id.as_str())
}

/// The second line of a Bot. The browser has the same rules in `bot-row-state.ts`, and
/// `vectors/inbox/bot-lines.json` holds both to one table.
fn bot_item(
    state: &ProjectionState,
    environment_id: &EnvironmentId,
    record: &ComputerRecord,
    bot: &BotSummaryInfo,
    asks: &[SaidAsk],
) -> SidebarBotItemSlice {
    let used_up = bot.status == "quota_exhausted";
    let paused = bot.status == "paused";
    let offline = !record.meta.online && bot.runtime != "cloud";
    let first_ask = asks
        .iter()
        .filter(|ask| match &ask.thing.subject {
            WaitingSubject::BotAsk(it) => it.bot_id.as_ref() == Some(&bot.id),
            _ => false,
        })
        .min_by_key(|ask| ask.thing.since);
    let work = record
        .bot_asks
        .get(&bot.id)
        .and_then(|read| read.work.as_ref())
        .filter(|_| bot.in_progress_count > 0);
    let (line, activity, since_ms) = if let Some(ask) = first_ask {
        let since = Some(ask.thing.since);
        (ask.text.clone(), Some(BotActivity::NeedsYou), since)
    } else if used_up {
        ("Paused, cloud time used up today".into(), None, None)
    } else if offline {
        (format!("{} is offline", record.meta.name), None, None)
    } else if let Some(work) = work {
        let since = Some(work.since);
        (work.title.clone(), Some(BotActivity::Working), since)
    } else if paused {
        ("Paused by you".into(), None, None)
    } else {
        ("Nothing to do".into(), None, None)
    };
    SidebarBotItemSlice {
        bot_id: bot.id.clone(),
        environment_id: environment_id.clone(),
        name: bot.name.clone(),
        avatar_seed: bot.avatar.seed,
        avatar_tone: bot.avatar.tone.clamp(1, 5),
        unread: bot.unread,
        line,
        activity,
        since_ms,
        quiet: used_up || offline || paused,
        offline: !record.meta.online,
        hidden: state.hidden_bot_ids.contains(&bot.id),
        route: bot_route(&bot.id, environment_id),
    }
}

fn own_tasks<'a>(
    environment_id: &'a EnvironmentId,
    record: &'a ComputerRecord,
) -> impl Iterator<Item = OwnTaskSlice> + 'a {
    let own = record.local_tasks.iter().filter(|it| it.bot_id.is_none());
    own.map(|task| OwnTaskSlice {
        environment_id: environment_id.clone(),
        task_id: task.task_id.clone(),
        title: task.title.clone(),
        line: match task.waits_for {
            LocalTaskWaitKind::Question | LocalTaskWaitKind::Guardrail => "An agent asks you",
            LocalTaskWaitKind::Review => "Ready to review",
            LocalTaskWaitKind::Failure => "Failed",
            LocalTaskWaitKind::KeptWorktree => "Its worktree is still there",
        }
        .into(),
        since_ms: task.since,
        route: page_route(&[
            ("bot", ""),
            ("env", environment_id.as_str()),
            ("task", task.task_id.as_str()),
        ]),
    })
}

pub(super) fn project_sidebar_bots(
    state: &ProjectionState,
    all_env_ids: &[EnvironmentId],
) -> (
    SidebarBotsSlice,
    Vec<PaletteBotItem>,
    Vec<PaletteWorkspaceItem>,
) {
    let mut bots = Vec::new();
    let mut tasks = Vec::new();
    let mut first_bot = None;
    let mut first_bot_online = false;
    let mut palette_bots = Vec::new();

    for env_id in all_env_ids {
        let Some(record) = state.computers.get(env_id) else {
            continue;
        };
        if !shows_bots(state, record) {
            continue;
        }
        let asks = asks_of_bots(state, env_id, record);
        // Rows stay while their computer is away or its Bots fail, so that nothing moves; only the
        // counts leave them out.
        tasks.extend(own_tasks(env_id, record));
        if let Some(first) = &record.first_bot
            && record.bots.is_empty()
            && (first_bot.is_none() || (record.meta.online && !first_bot_online))
        {
            first_bot_online = record.meta.online;
            first_bot = Some(FirstBotSlice {
                environment_id: env_id.clone(),
                name: first.name.clone(),
                avatar_seed: first.avatar.seed,
                avatar_tone: first.avatar.tone.clamp(1, 5),
                route: first_bot_route(env_id),
            });
        }
        for bot in &record.bots {
            palette_bots.push(PaletteBotItem {
                bot_id: bot.id.clone(),
                environment_id: env_id.clone(),
                name: bot.name.clone(),
                status: bot.status.clone(),
                unread: bot.unread || bot.needs_you_count > 0,
                route: bot_route(&bot.id, env_id),
                last_message_preview: bot.last_message_preview.clone(),
            });
            bots.push(bot_item(state, env_id, record, bot, &asks));
        }
    }

    let workspaces = if state.account.is_some() {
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
        signed_in: state.account.is_some(),
        problem: own_problem(state, Feature::Bots),
        first_bot: first_bot.filter(|_| bots.is_empty()),
        bots,
        own_tasks: tasks,
        new_bot_route: new_bot_route(state),
        workspaces,
        explainers_available: state.explainer_available,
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

    fn zoe() -> sigo_service_client::AccountIdentity {
        sigo_service_client::AccountIdentity {
            service_origin: "https://api.sigo.sh".into(),
            account_id: "zoe".parse().unwrap(),
        }
    }
    use crate::BotAsks;
    use crate::slices::{ComputerFilter, InboxTarget};
    use sigo_environment_client::{
        BotAvatarInfo, BotCardAskInfo, BotWorkInfo, FirstBotInfo, LocalTaskInboxEntryInfo,
        LocalTaskWaitKind,
    };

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
        let list = |id: &str, is_self, bot: &str, name: &str| {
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
                None,
            );
            proj.set_waiting_local_tasks(
                &environment_id,
                vec![LocalTaskInboxEntryInfo {
                    task_id: "task-43".parse().unwrap(),
                    bot_id: Some(bot.parse().unwrap()),
                    title: "Which branch?".into(),
                    waits_for: LocalTaskWaitKind::Guardrail,
                    since: 0,
                }],
            );
        };
        list("env-local", true, "bot-1", "Iris");
        list("env-remote", false, "bot-9", "Nova");
        let sidebar = || {
            let bots = proj.sidebar_bots().bots;
            bots.into_iter().map(|bot| bot.name).collect::<Vec<_>>()
        };
        let palette = || {
            let bots = proj.palette_index().bots;
            bots.into_iter().map(|bot| bot.name).collect::<Vec<_>>()
        };

        assert_eq!(sidebar(), ["Iris"]);
        assert_eq!(palette(), ["Iris"]);
        assert_eq!(proj.waiting().counts.bots, 1);

        // The account lists the other computers again.
        proj.set_account(Some(zoe()));
        list("env-remote", false, "bot-9", "Nova");
        assert_eq!(sidebar(), ["Iris", "Nova"]);
        assert_eq!(proj.waiting().counts.bots, 2);

        proj.set_account(None);
        assert_eq!(sidebar(), ["Iris"]);
        assert_eq!(palette(), ["Iris"]);
        assert_eq!(proj.waiting().counts.bots, 1);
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

        proj.set_computer_bots(
            &"env-local".parse().unwrap(),
            vec![iris, paused, quota],
            None,
        );
        proj.set_waiting_local_tasks(
            &"env-local".parse().unwrap(),
            vec![LocalTaskInboxEntryInfo {
                task_id: "task-43".parse().unwrap(),
                bot_id: Some("bot-1".parse().unwrap()),
                title: "Guardrail awaiting approval".into(),
                waits_for: LocalTaskWaitKind::Guardrail,
                since: 0,
            }],
        );
        let workspaces = || {
            proj.set_workspaces(
                &zoe(),
                vec![SidebarWorkspaceItemSlice {
                    workspace_id: "ws-1".parse().unwrap(),
                    name: "Payments".into(),
                    tone: 1,
                    shared: true,
                    route: "/?workspaces=ws-1".into(),
                }],
            );
        };
        workspaces();

        // Signed out: Workspaces and Explainers stay hidden.
        let out = proj.sidebar_bots();
        assert!(!out.signed_in);
        assert_eq!(out.workspaces.len(), 0);
        assert!(!out.explainers_available);

        // Sign in (before SPA is ready): Workspaces appear immediately; Explainers stays hidden.
        proj.set_account(Some(zoe()));
        workspaces();
        let signed = proj.sidebar_bots();
        assert!(signed.signed_in);
        let lines: Vec<_> = signed
            .bots
            .iter()
            .map(|bot| (bot.name.as_str(), bot.line.as_str(), bot.quiet))
            .collect();
        assert_eq!(
            lines,
            [
                ("Iris", "Guardrail awaiting approval", false),
                ("Dependency check", "Paused by you", true),
                ("Sentry on-call", "Paused, cloud time used up today", true),
            ]
        );
        assert_eq!(signed.workspaces.len(), 1);
        assert!(!signed.explainers_available);

        // The sidebar row, the palette entry, and New Bot open routes the Web surface parses.
        assert_eq!(signed.bots[0].route, "/?bot=bot-1&env=env-local");
        assert_eq!(signed.bots[1].route, "/?bot=bot-2&env=env-local");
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
        assert_eq!(proj.waiting().counts.bots, 1);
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

        // A hidden Bot says so: the list still has it while it needs the person or is open.
        proj.set_hidden_bot_ids(["bot-1".parse().unwrap(), "bot-deleted".parse().unwrap()].into());
        let hidden = proj.sidebar_bots().bots.into_iter().map(|bot| bot.hidden);
        assert_eq!(hidden.collect::<Vec<_>>(), [true, false, false]);
        assert_eq!(proj.palette_index().bots.len(), 3);

        // Bridge pushes Explainers summary and Web palette results.
        proj.set_explainers_available(Some(&zoe()), true);
        assert!(proj.sidebar_bots().explainers_available);

        proj.set_web_palette_results(
            Some(&zoe()),
            vec![PaletteWebResultItem {
                kind: "explainer".into(),
                id: "exp-1".parse().unwrap(),
                title: "How auth works".into(),
                subtitle: "Explainer".into(),
                route: "/?explainers=exp-1".into(),
                workspace_id: None,
                workspace_name: String::new(),
                unread: true,
            }],
        );
        assert_eq!(proj.palette_index().web_results.len(), 1);

        // Zero-notification deduplication on identical update.
        let before = proj.sidebar_bots_notifications();
        proj.set_explainers_available(Some(&zoe()), true);
        assert_eq!(proj.sidebar_bots_notifications(), before);
    }

    /// The browser holds itself to the same table.
    #[test]
    fn the_lines_of_the_shared_table() {
        let table: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../packages/golden-vectors/vectors/inbox/bot-lines.json"
        ))
        .unwrap();
        let env: EnvironmentId = "env-local".parse().unwrap();
        let rows = table["bots"].as_array().unwrap();
        assert!(!rows.is_empty());
        for row in rows {
            let text = |name: &str| row[name].as_str().unwrap();
            let proj = WorkbenchProjection::new();
            proj.upsert_computer(ComputerMetadataInput {
                name: "Studio".into(),
                is_self: true,
                online: true,
                ..ComputerMetadataInput::new(env.clone())
            });
            let mut bot = sample_bot("iris", "Iris", text("status"), text("runtime"));
            // What it works on is no message that waits for its computer.
            bot.in_progress_count = u32::from(!row["work"].is_null());
            let cards = row["asks"].as_array().unwrap().iter().enumerate();
            let cards: Vec<_> = cards
                .map(|(at, ask)| BotCardAskInfo {
                    id: format!("c{at}").parse().unwrap(),
                    since: ask["since"].as_i64().unwrap(),
                    text: ask["text"].as_str().unwrap().into(),
                })
                .collect();
            bot.needs_you_count = u32::try_from(cards.len()).unwrap();
            let asks = BotAsks {
                cards,
                work: row["work"].as_object().map(|work| BotWorkInfo {
                    title: work["title"].as_str().unwrap().into(),
                    since: work["since"].as_i64().unwrap(),
                }),
                ..BotAsks::default()
            };
            proj.set_computer_bots(&env, vec![bot], None);
            proj.set_bot_asks(&env, [("iris".parse().unwrap(), asks)].into());
            if row["online"] == false {
                proj.upsert_computer(ComputerMetadataInput {
                    name: "Studio".into(),
                    is_self: true,
                    ..ComputerMetadataInput::new(env.clone())
                });
            }
            let shown = proj.sidebar_bots().bots.remove(0);
            let state = shown.activity.map(|activity| match activity {
                BotActivity::NeedsYou => "needs",
                BotActivity::Working => "working",
            });
            assert_eq!(
                serde_json::json!([shown.line, state, shown.since_ms, shown.quiet]),
                serde_json::json!([row["line"], row["state"], row["since"], row["quiet"]]),
                "{}",
                text("name")
            );
        }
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
        proj.set_account(Some(zoe()));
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
        proj.set_account(None);
        assert_eq!(shown(), None, "signed out there is no filter");
    }

    #[test]
    fn bots_of_every_computer_are_listed_until_the_computer_leaves() {
        let proj = WorkbenchProjection::new();
        proj.set_account(Some(zoe()));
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
            None,
        );
        proj.set_computer_bots(
            &"env-local".parse().unwrap(),
            vec![sample_bot("iris", "Iris", "active", "local")],
            None,
        );
        let routes = || -> Vec<String> {
            let bots = proj.sidebar_bots().bots;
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

    #[test]
    fn a_bot_says_what_it_asks_first_and_then_what_it_works_on() {
        let env: EnvironmentId = "env-local".parse().unwrap();
        let proj = WorkbenchProjection::new();
        proj.upsert_computer(ComputerMetadataInput {
            is_self: true,
            online: true,
            ..ComputerMetadataInput::new(env.clone())
        });
        let mut iris = sample_bot("iris", "Iris", "active", "local");
        iris.in_progress_count = 1;
        proj.set_computer_bots(&env, vec![iris], None);
        let row = || {
            let bot = proj.sidebar_bots().bots.remove(0);
            (bot.line, bot.activity, bot.since_ms)
        };
        assert_eq!(row(), ("Nothing to do".into(), None, None));

        let asks = BotAsks {
            work: Some(BotWorkInfo {
                title: "Fix the login page".into(),
                since: 5,
            }),
            ..BotAsks::default()
        };
        proj.set_bot_asks(&env, [("iris".parse().unwrap(), asks)].into());
        let working = Some(BotActivity::Working);
        assert_eq!(row(), ("Fix the login page".into(), working, Some(5)));

        // Of two things that wait, the one that waits longest.
        let waits = |id: &str, waits_for, since| LocalTaskInboxEntryInfo {
            task_id: id.parse().unwrap(),
            bot_id: Some("iris".parse().unwrap()),
            title: id.to_uppercase(),
            waits_for,
            since,
        };
        proj.set_waiting_local_tasks(
            &env,
            vec![
                waits("later", LocalTaskWaitKind::Question, 9),
                waits("first", LocalTaskWaitKind::Review, 7),
            ],
        );
        let asks = Some(BotActivity::NeedsYou);
        assert_eq!(row(), ("Review: FIRST".into(), asks, Some(7)));
        assert_eq!(proj.waiting().counts.bots, 2);
    }

    #[test]
    fn a_computer_without_a_bot_offers_its_first_one_until_there_is_one() {
        let env: EnvironmentId = "env-local".parse().unwrap();
        let proj = WorkbenchProjection::new();
        proj.upsert_computer(ComputerMetadataInput {
            is_self: true,
            online: true,
            ..ComputerMetadataInput::new(env.clone())
        });
        assert_eq!(proj.sidebar_bots().first_bot, None);
        let nova = FirstBotInfo {
            name: "Nova".into(),
            avatar: BotAvatarInfo { seed: 4, tone: 1 },
        };
        proj.set_computer_bots(&env, Vec::new(), Some(nova));
        let first = proj.sidebar_bots().first_bot.expect("a first Bot");
        assert_eq!(first.route, "/?bot=first&env=env-local");
        proj.set_computer_bots(
            &env,
            vec![sample_bot("nova", "Nova", "active", "local")],
            None,
        );
        assert_eq!(proj.sidebar_bots().first_bot, None);
    }

    #[test]
    fn a_task_without_a_bot_has_its_own_row() {
        let env: EnvironmentId = "env-local".parse().unwrap();
        let proj = WorkbenchProjection::new();
        proj.upsert_computer(ComputerMetadataInput {
            is_self: true,
            online: true,
            ..ComputerMetadataInput::new(env.clone())
        });
        proj.set_waiting_local_tasks(
            &env,
            vec![LocalTaskInboxEntryInfo {
                task_id: "k1".parse().unwrap(),
                bot_id: None,
                title: "Update the docs".into(),
                waits_for: LocalTaskWaitKind::Review,
                since: 3,
            }],
        );
        let task = proj.sidebar_bots().own_tasks.remove(0);
        assert_eq!(task.line, "Ready to review");
        assert_eq!(task.route, "/?bot=&env=env-local&task=k1");
        assert_eq!(proj.waiting().counts.bots, 1);
    }

    /// A row that goes and comes back moves every row under it. Nothing is counted there meanwhile.
    #[test]
    fn rows_stay_while_their_computer_is_offline() {
        let env: EnvironmentId = "env-local".parse().unwrap();
        let proj = WorkbenchProjection::new();
        let computer = |online| ComputerMetadataInput {
            is_self: true,
            online,
            ..ComputerMetadataInput::new(env.clone())
        };
        proj.upsert_computer(computer(true));
        let nova = FirstBotInfo {
            name: "Nova".into(),
            avatar: BotAvatarInfo { seed: 4, tone: 1 },
        };
        proj.set_computer_bots(&env, Vec::new(), Some(nova));
        proj.set_waiting_local_tasks(
            &env,
            vec![LocalTaskInboxEntryInfo {
                task_id: "k1".parse().unwrap(),
                bot_id: None,
                title: "Update the docs".into(),
                waits_for: LocalTaskWaitKind::Review,
                since: 3,
            }],
        );
        let before = proj.sidebar_bots();
        proj.upsert_computer(computer(false));
        let offline = proj.sidebar_bots();
        assert_eq!(offline.own_tasks, before.own_tasks);
        assert_eq!(offline.first_bot, before.first_bot);
        assert_eq!(proj.waiting().counts.bots, 0);
        proj.upsert_computer(computer(true));
        assert_eq!(proj.waiting().counts.bots, 1);
    }
}
