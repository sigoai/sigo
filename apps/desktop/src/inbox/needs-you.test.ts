import { expect, test } from "nsh/test";
import type { TerminalTargetVm } from "sigo-native";

import {
  makeFixtureApproval,
  makeFixtureInboxEntry,
  makeFixtureQuestion,
  makeFixtureSidebarInbox,
} from "../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice } from "../sidebar/bots-fixture-data.ts";
import {
  countNeedsYou,
  inFront,
  nextWaiting,
  type WaitingAgent,
  waitingAgents,
} from "./needs-you.ts";

const NOW = 1_800_000_000_000;

const question = (over: Parameters<typeof makeFixtureQuestion>[2]) =>
  makeFixtureQuestion("Run the tests?", ["Yes", "No"], { since: NOW, ...over });

const entries = [
  question({ terminalId: "new", title: "New" }),
  question({ terminalId: "old", title: "Old", since: (NOW - 60_000) / 1000 }),
  makeFixtureInboxEntry({ terminalId: "done", state: "Done" }),
];
const inbox = makeFixtureSidebarInbox({ entries });
const ids = (agents: readonly WaitingAgent[]) =>
  agents.map(({ target }) => (target.kind === "terminal" ? target.terminalId : target.taskId));
const nowhere = inFront(null, "");
const at = (terminalId: string, over: Partial<TerminalTargetVm> = {}) =>
  inFront({ environmentId: "local", coreId: "core", terminalId, ...over }, "");
const task = (botId: string, taskId: string, minutesAgo: number) =>
  makeFixtureInboxEntry({
    target: { kind: "botConversation", environmentId: "env-local", botId, taskId },
    title: taskId,
    since: NOW - minutesAgo * 60_000,
  });

test("who waits longest is first, and an agent that waits for an approval is one of them", () => {
  expect(ids(waitingAgents(inbox))).toEqual(["old", "new"]);

  const approvals = [
    makeFixtureApproval({ createdAt: NOW - 90_000 }),
    makeFixtureApproval({ id: "operation-4", createdAt: NOW - 30_000 }),
    makeFixtureApproval({ id: "operation-2", terminalId: "old" }),
    makeFixtureApproval({ id: "operation-3", terminalId: "late", state: "approved" }),
  ];
  const all = waitingAgents(makeFixtureSidebarInbox({ entries, approvals }));
  expect(ids(all)).toEqual(["asks-approval", "old", "new"]);
  expect(all[0]?.name).toBe("Codex");
});

test("the count is the one of the native projection", () => {
  expect(countNeedsYou({ ...inbox, needsYouCount: 7 })).toBe(7);
  expect(countNeedsYou(undefined)).toBe(0);
});

test("next goes round, and never to the one in front", () => {
  expect(nextWaiting(inbox, nowhere)?.name).toBe("Old");
  expect(nextWaiting(inbox, at("old"))?.name).toBe("New");
  expect(nextWaiting(inbox, at("new"))?.name).toBe("Old");
  // The same number on another computer is another terminal.
  expect(nextWaiting(inbox, at("old", { environmentId: "mini" }))?.name).toBe("Old");
  const alone = makeFixtureSidebarInbox({ entries: entries.slice(0, 1) });
  expect(nextWaiting(alone, at("new"))).toBe(undefined);
});

test("the questions of one Bot are one stop, and its page is where they are", () => {
  const round = makeFixtureSidebarInbox({
    entries: [
      task("bot-sentry", "first", 9),
      task("bot-sentry", "second", 8),
      question({ terminalId: "new", title: "New" }),
    ],
  });
  const bots = makeFixtureBotsSlice("populated", "off", false, false, false);
  const route = bots.activeBots.find(({ botId }) => botId === "bot-sentry")?.route ?? "";
  expect(route).not.toBe("");
  expect(nextWaiting(round, nowhere)?.name).toBe("first");
  expect(nextWaiting(round, inFront(null, `${route}?conversation=side_1`))?.name).toBe("New");
  expect(nextWaiting(round, at("new"))?.name).toBe("first");
});

test("each card of a Local Task is a stop of its own", () => {
  const card = (taskId: string, minutesAgo: number) =>
    makeFixtureInboxEntry({
      target: { kind: "localTask", environmentId: "env-local", botId: "bot-sentry", taskId },
      title: taskId,
      since: NOW - minutesAgo * 60_000,
    });
  const round = makeFixtureSidebarInbox({
    entries: [card("first", 9), card("second", 8), question({ terminalId: "new", title: "New" })],
  });
  const onCard = (taskId: string) =>
    inFront(null, `/computers/env-local/bots/bot-sentry/tasks/${taskId}`);
  expect(nextWaiting(round, nowhere)?.name).toBe("first");
  expect(nextWaiting(round, onCard("first"))?.name).toBe("second");
  expect(nextWaiting(round, onCard("second"))?.name).toBe("New");
  expect(nextWaiting(round, at("new"))?.name).toBe("first");
});

test("an operation on a computer out of reach is listed, and next skips it", () => {
  const away = makeFixtureApproval({ environmentId: "mini", computerOffline: true, createdAt: 1 });
  const waiting = makeFixtureSidebarInbox({ entries, approvals: [away] });
  expect(ids(waitingAgents(waiting))).toEqual(["asks-approval", "old", "new"]);
  expect(nextWaiting(waiting, nowhere)?.name).toBe("Old");
});
