//! The rules of what waits, from the scenario table that the browser passes too (decision 0227).

use std::collections::BTreeMap;
use std::fmt::Write as _;

use serde::Deserialize;
use sigo_environment_client::{
    BotCardAskInfo, BotSummaryInfo, InboxEntryDetail, InboxLoanInfo, InboxMarkInfo,
    InboxSnapshotInfo, LocalTaskDecisionsInfo, LocalTaskInboxEntryInfo, LocalTaskWaitKind,
    OperationApprovalInfo, OperationApprovalStateKind, TaskDecisionInfo,
};
use sigo_service_client::{
    WorkspaceInbox, WorkspaceInboxItem, WorkspaceInboxMention, WorkspaceInboxPlace,
};
use sigo_shell_client::{
    AnswerPlace, BotAsks, ComputerMetadataInput, DEVICE_REQUEST_LIFETIME_MS, DeviceAnswer,
    DeviceRequest, InFront, PlaceCounts, TerminalTarget, WaitingThing, WorkbenchProjection,
};
use sigo_types::id::EnvironmentId;

const TABLE: &str = include_str!("../../../packages/golden-vectors/vectors/inbox/waiting.json");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Table {
    now: u64,
    device_request_lifetime_ms: i64,
    scenarios: Vec<Scenario>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Scenario {
    name: String,
    computers: Vec<Computer>,
    workspaces: Vec<Workspace>,
    expected: Expected,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Expected {
    counts: PlaceCounts,
    next: Vec<Stop>,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
struct Stop {
    thing: String,
    opens: AnswerPlace,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Computer {
    id: String,
    connected: bool,
    agents: Vec<Agent>,
    devices: Vec<Device>,
    operations: Vec<Operation>,
    bots: Vec<Bot>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Agent {
    core: String,
    terminal: String,
    state: String,
    since: u64,
    snoozed_until: Option<u64>,
    muted: bool,
    lent_to: Option<String>,
    without_tab: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Device {
    id: String,
    expires_at: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Operation {
    id: String,
    state: String,
    since: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Bot {
    id: String,
    cards: Vec<Card>,
    tasks: Vec<Task>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Card {
    id: String,
    kind: String,
    state: String,
    since: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Task {
    id: String,
    decisions: Vec<Decision>,
    kept_worktree_since: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Decision {
    kind: LocalTaskWaitKind,
    id: String,
    since: i64,
    lent_terminal: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Workspace {
    id: String,
    requests: Vec<Request>,
    mentions: Vec<Mention>,
    #[serde(rename = "updates")]
    _updates: Vec<serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    #[serde(rename = "kind")]
    _kind: String,
    id: String,
    since: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Mention {
    task: String,
    since: i64,
    read: bool,
}

fn table() -> Table {
    serde_json::from_str(TABLE).expect("the shared table")
}

/// The Inbox of a Computer as its Host daemon reports it.
fn inbox_of(computer: &Computer) -> InboxSnapshotInfo {
    let environment_id: EnvironmentId = computer.id.parse().unwrap();
    let entries = computer.agents.iter().map(|agent| {
        let state = match agent.state.as_str() {
            "needs_you" => "Needs you",
            "error" => "Error",
            "in_progress" => "In progress",
            "done" => "Done",
            "idle" => "Idle",
            other => panic!("unknown state {other}"),
        };
        InboxEntryDetail {
            environment_id: environment_id.clone(),
            core_id: agent.core.parse().unwrap(),
            terminal_id: agent.terminal.parse().unwrap(),
            created_at: Some(1),
            group: if state == "Error" { "Needs you" } else { state }.into(),
            state: state.into(),
            title: agent.terminal.clone(),
            agent: "claude".into(),
            kind: String::new(),
            message: None,
            progress: None,
            since: Some(agent.since),
            turn: 1,
            parent_core_id: None,
            parent_terminal_id: None,
            detached: agent.without_tab,
            cwd: String::new(),
            request: None,
            mark: InboxMarkInfo {
                snoozed_until: agent.snoozed_until,
                muted: agent.muted,
                ..InboxMarkInfo::default()
            },
            permission: None,
            loan: agent.lent_to.as_ref().map(|bot| InboxLoanInfo {
                bot_id: bot.parse().unwrap(),
                bot_name: bot.clone(),
                avatar: sigo_environment_client::BotAvatarInfo::default(),
                answering: state == "In progress",
            }),
        }
    });
    let approvals = computer
        .operations
        .iter()
        .map(|operation| OperationApprovalInfo {
            id: operation.id.parse().unwrap(),
            origin: "Terminal".into(),
            agent: "claude".into(),
            environment_id: Some(environment_id.clone()),
            core_id: Some("core".parse().unwrap()),
            terminal_id: Some("asker".parse().unwrap()),
            action: "End".into(),
            target: "other".into(),
            created_at: operation.since,
            expires_at: u64::MAX,
            state: match operation.state.as_str() {
                "pending" => OperationApprovalStateKind::Pending,
                "executing" => OperationApprovalStateKind::Executing,
                "approved" => OperationApprovalStateKind::Approved,
                "declined" => OperationApprovalStateKind::Declined,
                other => panic!("unknown state {other}"),
            },
            decided_by: None,
            explainer: None,
        });
    InboxSnapshotInfo {
        entries: entries.collect(),
        approvals: approvals.collect(),
        ..InboxSnapshotInfo::default()
    }
}

/// The summary of a Bot counts everything it asks, also in Lent terminals.
fn summary_of(bot: &Bot) -> BotSummaryInfo {
    let pending = bot.cards.iter().filter(|card| card.state == "pending");
    let decisions: usize = bot.tasks.iter().map(|task| task.decisions.len()).sum();
    serde_json::from_value(serde_json::json!({
        "id": bot.id, "name": bot.id, "needsYouCount": pending.count() + decisions,
    }))
    .unwrap()
}

/// The entry of a Task in the Bot Inbox, when it has one.
fn entry_of(bot: &Bot, task: &Task) -> Option<LocalTaskInboxEntryInfo> {
    let first = task.decisions.iter().find(|it| it.lent_terminal.is_none());
    let (waits_for, since) = match (first, task.kept_worktree_since) {
        (Some(first), _) => (first.kind, first.since),
        (None, Some(since)) => (LocalTaskWaitKind::KeptWorktree, since),
        (None, None) => return None,
    };
    Some(LocalTaskInboxEntryInfo {
        task_id: task.id.parse().unwrap(),
        bot_id: Some(bot.id.parse().unwrap()),
        title: task.id.clone(),
        waits_for,
        since,
    })
}

fn asks_of(bot: &Bot) -> BotAsks {
    let named = |decision: &Decision| match decision.kind {
        LocalTaskWaitKind::Review => decision.id.clone(),
        LocalTaskWaitKind::Failure => format!("failure:{}", decision.id),
        _ => format!("request:{}", decision.id),
    };
    let tasks = bot.tasks.iter().map(|task| LocalTaskDecisionsInfo {
        task_id: task.id.parse().unwrap(),
        open: task.decisions.len(),
        decisions: task
            .decisions
            .iter()
            .map(|decision| TaskDecisionInfo {
                kind: decision.kind,
                id: named(decision),
                since: decision.since,
                lent: decision.lent_terminal.is_some(),
                text: String::new(),
            })
            .collect(),
    });
    // `EnvironmentClient::bot_card_asks` leaves the others out.
    let cards = bot
        .cards
        .iter()
        .filter(|card| card.state == "pending" && card.kind != "setting")
        .map(|card| BotCardAskInfo {
            id: card.id.clone(),
            since: card.since,
            text: String::new(),
        });
    BotAsks {
        tasks: tasks.collect(),
        cards: cards.collect(),
        work: None,
    }
}

/// The Service names unread mentions only, and ordinary updates are no part of the Inbox.
fn workspace_inbox(workspaces: &[Workspace]) -> WorkspaceInbox {
    let place = |workspace: &Workspace| WorkspaceInboxPlace {
        id: workspace.id.parse().unwrap(),
        name: workspace.id.clone(),
    };
    let mut inbox = WorkspaceInbox::default();
    for workspace in workspaces {
        inbox
            .items
            .extend(workspace.requests.iter().map(|request| WorkspaceInboxItem {
                id: request.id.parse().unwrap(),
                workspace: place(workspace),
                created_at: request.since,
            }));
        let unread = workspace.mentions.iter().filter(|mention| !mention.read);
        inbox
            .mentions
            .extend(unread.map(|mention| WorkspaceInboxMention {
                workspace: place(workspace),
                task_key: mention.task.clone(),
                task_title: mention.task.clone(),
                comment_id: "c".parse().unwrap(),
                since: mention.since,
            }));
    }
    inbox
}

fn zoe() -> sigo_service_client::AccountIdentity {
    sigo_service_client::AccountIdentity {
        service_origin: "https://api.sigo.sh".into(),
        account_id: "zoe".parse().unwrap(),
    }
}

fn projection_of(scenario: &Scenario, now: u64) -> WorkbenchProjection {
    let projection = WorkbenchProjection::new();
    projection.set_account(Some(zoe()));
    for (index, computer) in scenario.computers.iter().enumerate() {
        let id: EnvironmentId = computer.id.parse().unwrap();
        projection.upsert_computer(ComputerMetadataInput {
            name: computer.id.clone(),
            is_self: index == 0,
            online: computer.connected,
            ..ComputerMetadataInput::new(id.clone())
        });
        projection.set_inbox_snapshot(&id, inbox_of(computer));
        projection.set_device_requests(
            &id,
            DeviceAnswer {
                requests: computer
                    .devices
                    .iter()
                    .map(|device| DeviceRequest {
                        device_id: device_id(&device.id).parse().unwrap(),
                        name: String::new(),
                        kind: String::new(),
                        code: "2222-2222".into(),
                        expires_at_ms: device.expires_at,
                    })
                    .collect(),
                ..DeviceAnswer::default()
            },
        );
        let bots = &computer.bots;
        projection.set_computer_bots(&id, bots.iter().map(summary_of).collect(), None);
        projection.set_waiting_local_tasks(
            &id,
            bots.iter()
                .flat_map(|bot| bot.tasks.iter().filter_map(|task| entry_of(bot, task)))
                .collect(),
        );
        let asks: BTreeMap<_, _> = bots
            .iter()
            .map(|bot| (bot.id.parse().unwrap(), asks_of(bot)))
            .collect();
        projection.set_bot_asks(&id, asks);
    }
    projection.set_workspace_inbox(&zoe(), workspace_inbox(&scenario.workspaces));
    projection.flush_coalesced(now);
    projection
}

/// A device ID is a digest, so the short names of the table are written as one, in the same order.
fn device_id(name: &str) -> String {
    let hex = name.bytes().fold(String::new(), |mut hex, byte| {
        write!(hex, "{byte:02x}").unwrap();
        hex
    });
    format!("{hex:0<64}")
}

/// The key as the table has it.
fn table_key(key: &str) -> String {
    let Some((environment, id)) = key
        .strip_prefix("device/")
        .and_then(|rest| rest.split_once('/'))
    else {
        return key.to_owned();
    };
    let bytes = id
        .as_bytes()
        .chunks(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap());
    let name = bytes.take_while(|byte| *byte != 0).collect();
    format!("device/{environment}/{}", String::from_utf8(name).unwrap())
}

fn stop(thing: &WaitingThing) -> Stop {
    Stop {
        thing: table_key(&thing.key),
        opens: thing.subject.answer_place(),
    }
}

#[test]
fn every_scenario_of_the_shared_table() {
    let table = table();
    assert_eq!(DEVICE_REQUEST_LIFETIME_MS, table.device_request_lifetime_ms);
    assert!(!table.scenarios.is_empty());
    for scenario in &table.scenarios {
        let projection = projection_of(scenario, table.now);
        let Expected { counts, next } = &scenario.expected;
        assert_eq!(projection.waiting().counts, *counts, "{}", scenario.name);

        let walked: Vec<Stop> = next
            .iter()
            .filter_map(|_| projection.take_next_waiting(InFront::default()))
            .map(|thing| stop(&thing))
            .collect();
        assert_eq!(walked, *next, "{}", scenario.name);
        // After the last one it starts again.
        let again = projection.take_next_waiting(InFront::default());
        assert_eq!(again.as_ref().map(stop).as_ref(), next.first());
        assert_eq!(projection.waiting().things.len(), next.len());
    }
}

fn every_kind() -> WorkbenchProjection {
    let table = table();
    let scenario = table
        .scenarios
        .iter()
        .find(|scenario| scenario.name.starts_with("every kind"))
        .expect("the scenario");
    projection_of(scenario, table.now)
}

fn next_key(projection: &WorkbenchProjection, front: InFront) -> String {
    table_key(&projection.take_next_waiting(front).expect("a thing").key)
}

#[test]
fn next_goes_on_from_the_same_point_when_what_it_opened_was_settled() {
    let projection = every_kind();
    let first = next_key(&projection, InFront::default());
    assert_eq!(first, "agent/mac/core/t2");
    let card = next_key(&projection, InFront::default());
    assert_eq!(card, "bot_question/mac/iris/c1");
    projection.set_bot_asks(&"mac".parse().unwrap(), BTreeMap::new());
    assert_eq!(
        next_key(&projection, InFront::default()),
        "device/mac/phone"
    );
}

#[test]
fn next_goes_on_from_a_waiting_terminal_that_the_person_went_to() {
    let projection = every_kind();
    let at = |terminal: &str| InFront {
        terminal: Some(TerminalTarget {
            environment_id: "mac".parse().unwrap(),
            core_id: "core".parse().unwrap(),
            terminal_id: terminal.parse().unwrap(),
        }),
        page: String::new(),
    };
    assert_eq!(next_key(&projection, at("t1")), "bot_review/mac/iris/k1/r1");
    // The card lies over the terminal, so the next press comes from another place.
    let page = InFront {
        terminal: None,
        page: "/?bot=iris&env=mac&task=k1".into(),
    };
    assert_eq!(next_key(&projection, page), "mention/pay/PAY-1");
    // A thing that opens in a dialog changes nothing in front, and the round still goes on.
    let device = at("t2");
    assert_eq!(
        next_key(&projection, device.clone()),
        "bot_question/mac/iris/c1"
    );
    assert_eq!(next_key(&projection, device), "device/mac/phone");
}

#[test]
fn the_only_agent_that_waits_is_not_next_while_it_is_in_front() {
    let table = table();
    let scenario = table
        .scenarios
        .iter()
        .find(|scenario| scenario.expected.next.len() == 1)
        .expect("a scenario with one");
    let projection = projection_of(scenario, table.now);
    let only = &scenario.expected.next[0].thing;
    let mut parts = only.strip_prefix("agent/").expect("an agent").split('/');
    let mut part = || parts.next().expect("a part");
    let here = InFront {
        terminal: Some(TerminalTarget {
            environment_id: part().parse().unwrap(),
            core_id: part().parse().unwrap(),
            terminal_id: part().parse().unwrap(),
        }),
        page: String::new(),
    };
    assert_eq!(projection.next_waiting(&here), None);
    assert!(projection.next_waiting(&InFront::default()).is_some());
}

#[test]
fn signing_out_empties_workspaces_and_nothing_else() {
    let projection = every_kind();
    let before = projection.waiting().counts;
    projection.set_account(None);
    assert_eq!(
        projection.waiting().counts,
        PlaceCounts {
            workspaces: 0,
            ..before
        }
    );
    // A late answer or report reaches neither the signed-out window nor the next account.
    projection.report_workspace_inbox(&zoe(), workspace_inbox(&table().scenarios[1].workspaces));
    projection.set_account(Some(zoe()));
    assert_eq!(projection.waiting().counts.workspaces, 0);
    assert_eq!(projection.waiting().counts.bots, before.bots);
}

#[test]
fn a_task_counts_as_one_thing_until_the_computer_said_what_it_asks() {
    let table = table();
    let scenario = table
        .scenarios
        .iter()
        .find(|scenario| scenario.name.starts_with("one Bot asks several"))
        .expect("the scenario");
    let projection = projection_of(scenario, table.now);
    projection.set_bot_asks(&"mac".parse().unwrap(), BTreeMap::new());
    let keys: Vec<String> = projection
        .waiting()
        .things
        .into_iter()
        .map(|thing| thing.key)
        .collect();
    assert_eq!(
        keys,
        [
            "bot_question/mac/iris/k1",
            "bot_review/mac/iris/k2",
            "bot_question/mac/iris/k3",
            "bot_question/mac/iris/k4/worktree",
        ]
    );
}

#[test]
fn a_new_device_says_how_it_ended_only_when_its_computer_does() {
    let projection = every_kind();
    let mac: EnvironmentId = "mac".parse().unwrap();
    let request = |name: &str| DeviceRequest {
        device_id: device_id(name).parse().unwrap(),
        name: name.into(),
        kind: String::new(),
        code: "2222-2222".into(),
        expires_at_ms: i64::MAX,
    };
    let ids = |names: &[&str]| -> Vec<_> {
        names
            .iter()
            .map(|name| device_id(name).parse().unwrap())
            .collect()
    };
    let ended = || -> Vec<_> {
        let devices = projection.waiting().answered_devices;
        devices
            .into_iter()
            .map(|device| (device.device_id.to_string(), device.approved))
            .collect()
    };
    projection.set_device_requests(
        &mac,
        DeviceAnswer {
            requests: vec![request("a"), request("b"), request("c")],
            trusted: ids(&["old"]),
            refused: ids(&["lost"]),
        },
    );
    assert_eq!(ended(), []);
    projection.set_device_requests(
        &mac,
        DeviceAnswer {
            trusted: ids(&["old", "a"]),
            refused: ids(&["lost", "b"]),
            ..DeviceAnswer::default()
        },
    );
    assert_eq!(ended(), [(device_id("a"), true), (device_id("b"), false)]);

    // It was restored and asks again.
    projection.set_device_requests(
        &mac,
        DeviceAnswer {
            requests: vec![request("b")],
            ..DeviceAnswer::default()
        },
    );
    assert_eq!(ended(), [(device_id("a"), true)]);
}

#[test]
fn only_a_computer_that_answers_is_said_to() {
    let projection = every_kind();
    let mac: EnvironmentId = "mac".parse().unwrap();
    let answers = || -> Vec<_> {
        let computers = projection.waiting().answering;
        computers
            .into_iter()
            .map(|computer| computer.environment_id)
            .collect()
    };
    assert!(answers().contains(&mac));
    projection.upsert_computer(ComputerMetadataInput {
        name: "mac".into(),
        is_self: true,
        online: false,
        ..ComputerMetadataInput::new(mac.clone())
    });
    assert!(!answers().contains(&mac));
}
