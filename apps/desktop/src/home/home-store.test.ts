import { signal } from "nsh";
import { expect, test } from "nsh/test";
import type {
  InboxDeviceApproval,
  InboxEntrySliceVm,
  OperationApprovalSliceVm,
  SidebarInboxSliceVm,
} from "sigo-native";

import {
  makeFixtureInboxEntry,
  makeFixtureQuestion,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
} from "../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice } from "../sidebar/bots-fixture-data.ts";
import { decisionResult } from "./home-actions.ts";
import { buildHomeStack, type HomeCard, homeTitle, inFront, nextAsk } from "./home-stack.ts";
import { createHomeStore, type HomeSendResult } from "./home-store.ts";

const NOW = 1_800_000_000_000;

const entry = (over: Parameters<typeof makeFixtureInboxEntry>[0]) =>
  makeFixtureQuestion("Run the tests?", ["Yes", "No"], { since: NOW, ...over });

const inboxOf = (
  entries: InboxEntrySliceVm[],
  approvals: OperationApprovalSliceVm[] = [],
): SidebarInboxSliceVm => makeFixtureSidebarInbox({ entries, approvals });

function stackOf(inbox: SidebarInboxSliceVm): readonly HomeCard[] {
  return buildHomeStack({
    inbox,
    devices: [],
    selfEnvironmentId: "local",
  });
}

const result = (over: Parameters<typeof makeFixtureInboxEntry>[0]) =>
  makeFixtureInboxEntry({
    terminalId: "done",
    group: "Done",
    state: "Done",
    message: "Two wrong shortcuts are fixed",
    since: NOW - 90_000,
    ...over,
  });

test("puts the longest wait first and results after everything that needs you", () => {
  const cards = stackOf(
    inboxOf([
      result({}),
      entry({ terminalId: "new", since: NOW }),
      entry({ terminalId: "old", since: NOW - 60_000 }),
      result({ terminalId: "read", unread: false }),
    ]),
  );
  expect(cards.map((card) => card.key.split(":")[4])).toEqual(["old", "new", "done"]);
  expect(cards.at(-1)?.title).toBe("Two wrong shortcuts are fixed");
  expect(homeTitle(cards)).toBe("2 things need you");
  expect(homeTitle(cards.slice(2))).toBe("1 result to look at");
  expect(homeTitle([])).toBe("What should we work on?");
});

const front = (terminalId: string, environmentId = "local") => ({
  environmentId,
  coreId: "core",
  terminalId,
});

test("the same terminal ID on two computers is two questions", () => {
  const cards = stackOf(
    inboxOf([
      entry({ terminalId: "t7", since: NOW - 2 }),
      entry({ terminalId: "t7", environmentId: "mini", since: NOW - 1 }),
    ]),
  );
  const after = (environmentId: string) =>
    nextAsk(cards, inFront(front("t7", environmentId), ""))?.key.split(":")[2];
  expect(after("local")).toBe("mini");
  expect(after("mini")).toBe("local");
});

test("goes round the questions from the one in front, and not to a result", () => {
  const cards = stackOf(
    inboxOf([
      result({}),
      entry({ terminalId: "new", since: NOW }),
      entry({ terminalId: "old", since: NOW - 60_000 }),
    ]),
  );
  const after = (terminalId: string) =>
    nextAsk(cards, inFront(front(terminalId), ""))?.key.split(":")[4];
  expect(nextAsk(cards, inFront(null, ""))?.key.split(":")[4]).toBe("old");
  expect(after("old")).toBe("new");
  expect(after("new")).toBe("old");
  expect(nextAsk(cards.slice(0, 1), inFront(front("old"), ""))).toBe(undefined);
});

test("a Bot with several questions is one stop, so agents after it are reached", () => {
  const ask = (taskId: string, since: number) =>
    makeFixtureInboxEntry({
      target: { kind: "botTask", environmentId: "env-local", botId: "bot-sentry", taskId },
      botAvatar: { seed: 1, tone: 2 },
      since: NOW - since,
    });
  const cards = stackOf(
    inboxOf([
      ask("first", 40_000),
      entry({ terminalId: "t1", since: NOW - 30_000 }),
      ask("second", 20_000),
      entry({ terminalId: "t2", since: NOW - 10_000 }),
    ]),
  );
  expect(cards[0]?.botTone).toBe(2);
  const bots = makeFixtureBotsSlice("populated", "off", false, false, false);
  const onItsPage = inFront(null, "/?bot=bot-sentry&env=env-local", bots);
  const last = (card: HomeCard | undefined) => card?.key.split(":")[4];
  expect(last(nextAsk(cards, onItsPage))).toBe("t1");
  expect(last(nextAsk(cards, inFront(front("t1"), "")))).toBe("t2");
  expect(last(nextAsk(cards, inFront(front("t2"), "")))).toBe("first");
  expect(nextAsk(cards.slice(0, 1), onItsPage)).toBe(undefined);
});

test("offers answers only for a question this computer can answer, and long ones as rows", () => {
  const [short, rows, remote, unread] = [
    entry({}),
    makeFixtureQuestion("Move on?", ["Mark as unverified, advance to done", "Wait"], {}),
    entry({ environmentId: "other" }),
    makeFixtureInboxEntry({}),
  ].map((one) => stackOf(inboxOf([one]))[0]);
  expect(short?.answers.map((answer) => `${answer.key} ${answer.label}`)).toEqual([
    "1 Yes",
    "2 No",
  ]);
  expect(short?.rows).toBe(false);
  expect(rows?.rows).toBe(true);
  expect(remote?.answers).toEqual([]);
  expect(unread?.title).toBe("Waiting for an answer in the terminal");
});

const request = (over: Partial<OperationApprovalSliceVm> = {}): OperationApprovalSliceVm => ({
  id: "op-1",
  origin: "",
  agent: "claude",
  environmentId: "local",
  computerName: "MacBook Pro",
  computerOffline: false,
  coreId: "core",
  terminalId: "t1",
  action: "Add an index to the orders table",
  target: "production",
  createdAt: NOW,
  expiresAt: NOW + 60_000,
  state: "pending",
  decidedBy: null,
  explainer: null,
  ...over,
});

test("gives a guardrail no number keys, and only Open when its action is unknown", () => {
  const [known] = stackOf(inboxOf([], [request()]));
  const [unknown] = stackOf(inboxOf([], [request({ action: " " })]));
  expect(known?.guardrail).toBe(true);
  expect(known?.answers.map((answer) => `${answer.key}${answer.label}`)).toEqual([
    "Approve",
    "Decline",
  ]);
  expect(unknown?.answers).toEqual([]);
});

test("shows a request only while it waits, and names the agent of its own computer", () => {
  for (const state of ["executing", "approved", "declined", "expired", "unavailable", "new"]) {
    expect(stackOf(inboxOf([], [request({ state })]))).toEqual([]);
  }
  // The terminals of two computers can have the same id.
  const here = makeFixtureInboxEntry({ title: "Not the one", state: "Idle", group: "Idle" });
  const there = makeFixtureInboxEntry({
    environmentId: "mini",
    title: "Orders",
    state: "Idle",
    group: "Idle",
  });
  const [card] = stackOf(inboxOf([here, there], [request({ environmentId: "mini" })]));
  expect(card?.name).toBe("Orders");
  // Another connected computer takes the decision too.
  expect(card?.answers.length).toBe(2);
});

test("tells what a decision came to, also when another client was first", () => {
  const elsewhere = { status: "over", text: "Already answered on another device" };
  const unconfirmed = {
    status: "problem",
    text: "Could not confirm the decision. Check the Request before trying again.",
  };
  const another = "Ask the agent to submit another Request.";
  const cases = [
    ["approved", "approve", { status: "sent" }],
    ["executing", "approve", { status: "sent" }],
    ["declined", "decline", { status: "sent" }],
    ["declined", "approve", elsewhere],
    ["approved", "decline", elsewhere],
    ["executing", "decline", elsewhere],
    ["expired", "approve", { status: "over", text: `Expired. ${another}` }],
    ["unavailable", "approve", { status: "over", text: `Unavailable. ${another}` }],
    ["outcome_unknown", "approve", unconfirmed],
    ["pending", "approve", unconfirmed],
  ] as const;
  for (const [state, decision, result] of cases) {
    expect(decisionResult(state, decision)).toEqual(result);
  }
});

function makeStore(
  entries: InboxEntrySliceVm[],
  result: HomeSendResult,
  approvals: OperationApprovalSliceVm[] = [],
) {
  const inbox = signal(inboxOf(entries, approvals));
  const devices = signal<readonly InboxDeviceApproval[]>([]);
  const spaces = signal(makeFixtureSidebarSpaces());
  const sent: string[] = [];
  const store = createHomeStore({
    inbox,
    spaces,
    devices,
    send: (card, answer) => {
      sent.push(`${card.key.split(":")[4]} ${answer.label}`);
      return Promise.resolve(result);
    },
  });
  const give = (index = 0) => {
    const [card] = store.cards();
    const answer = card?.answers[index];
    if (card && answer) store.answer(card, answer);
  };
  const front = () => store.cards()[0]?.key.split(":")[4];
  return { inbox, store, sent, give, front };
}

test("holds one answer: the next card comes up at once, and undo brings the first one back", async () => {
  const { store, sent, give, front } = makeStore(
    [entry({ terminalId: "a", since: NOW - 2 }), entry({ terminalId: "b", since: NOW - 1 })],
    { status: "sent" },
  );
  give();
  expect(front()).toBe("b");
  expect(store.inbox()?.entries.filter((one) => one.state === "Needs you").length).toBe(1);
  expect(store.inbox()?.needsYouCount).toBe(1);
  expect(store.notice()).toEqual({ kind: "held", name: "Fix the login test", answer: "Yes" });
  expect(sent).toEqual([]);

  store.undo();
  expect(front()).toBe("a");
  expect(store.notice()).toBe(null);

  // The next answer sends the one that is held.
  give();
  give(1);
  expect(sent).toEqual(["a Yes"]);
  await store.flush();
  expect(sent).toEqual(["a Yes", "b No"]);
  expect(store.cards().length).toBe(0);
});

test("brings a card back when its answer could not be sent, and never sends it again", async () => {
  const { store, sent, give, front } = makeStore([entry({ terminalId: "a" })], {
    status: "problem",
    text: "Not sent.",
  });
  give();
  await store.flush();
  const [card] = store.cards();
  expect(front()).toBe("a");
  expect(card && store.problemOf(card)).toBe("Not sent.");
  await store.flush();
  expect(sent).toEqual(["a Yes"]);
});

test("drops a held answer when the question was answered somewhere else", async () => {
  const { inbox, store, sent, give } = makeStore([entry({ terminalId: "a" })], { status: "sent" });
  give();
  inbox.set(inboxOf([]));
  await Promise.resolve();
  expect(store.notice()).toEqual({
    kind: "told",
    name: "Fix the login test",
    text: "Already answered on another device",
  });
  await store.flush();
  expect(sent).toEqual([]);
});

test("a held decision leaves the count at once, and is dropped when the request is over", async () => {
  for (const [over, text] of [
    [{ state: "expired" }, "Expired. Ask the agent to submit another Request."],
    [{ state: "declined", decidedBy: "iPhone" }, "Already answered on another device"],
  ] as const) {
    const { inbox, store, sent, give } = makeStore([], { status: "sent" }, [request()]);
    expect(store.inbox()?.needsYouCount).toBe(1);
    give();
    expect(store.inbox()?.needsYouCount).toBe(0);
    inbox.set(inboxOf([], [request(over)]));
    await Promise.resolve();
    expect(store.inbox()?.needsYouCount).toBe(0);
    expect(store.notice()).toEqual({ kind: "told", name: "Claude Code", text });
    await store.flush();
    expect(sent).toEqual([]);
  }
});

test("an answered result does not lower the count, which never held it", () => {
  const done = makeFixtureInboxEntry({ state: "Done", group: "Done", unread: true });
  const { store, give } = makeStore([done], { status: "sent" }, [request()]);
  const result = store.cards().find((card) => card.kind === "result");
  if (!result) throw new Error("no result card");
  store.answer(result, { label: "Next", key: "", send: { kind: "decide", decision: "approve" } });
  expect(store.inbox()?.needsYouCount).toBe(1);
  give();
  expect(store.inbox()?.needsYouCount).toBe(0);
});

test("puts a postponed card at the back of the stack", () => {
  const { store, front } = makeStore(
    [entry({ terminalId: "a", since: NOW - 2 }), entry({ terminalId: "b", since: NOW - 1 })],
    { status: "sent" },
  );
  const [card] = store.cards();
  if (card) store.later(card);
  expect(front()).toBe("b");
  expect(store.cards().length).toBe(2);
});
