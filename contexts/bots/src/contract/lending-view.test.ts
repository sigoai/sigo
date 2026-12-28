import { describe, expect, test } from "vitest";

import {
  lendTaskView,
  lentChangesNote,
  lentTerminalKey,
  proposalView,
  withChecklist,
  type LendCardContext,
} from "./lending-view.ts";
import type { LendProposal, LentWork } from "./lending.ts";
import type { LocalTask, TaskAttempt } from "./local-tasks.ts";

const NOW = 10_000_000;
const context: LendCardContext = {
  now: NOW,
  botName: "Iris",
  computer: "MacBook Pro",
  offline: false,
  deviceLabel: "This computer",
};
const terminal = { coreId: "core", terminalId: "t1" };
const candidate = {
  terminal,
  title: "SIGO-13 wrap-up",
  agentName: "Claude Code",
  directory: "/code/sigo/",
  permissionMode: "asks",
} as const;
const proposal: LendProposal = {
  id: "p1",
  state: "open",
  candidates: [candidate],
  remote: [],
  createdAt: NOW - 60_000,
};
const lent: LentWork = {
  terminal,
  terminalTitle: "SIGO-13 wrap-up",
  inUse: true,
  lentAt: NOW - 120_000,
  lentOn: "iPhone",
  giving: "drafting",
};
const task = (change: Partial<LentWork> = {}, rest: Partial<LocalTask> = {}): LocalTask => ({
  id: "task",
  botId: "iris",
  title: "Finish the wrap-up",
  description: "Close what is open.\n\n- [ ] Tests pass\n- [x] Docs say so",
  checklist: ["Tests pass", "Docs say so"],
  requirementsVersion: 2,
  state: "working",
  attempts: [],
  revisions: [],
  openDecisions: [],
  agentRequests: [],
  lent: { ...lent, ...change },
  ...rest,
});

const pick = (change: Partial<LendProposal> = {}, options: Partial<LendCardContext> = {}) =>
  proposalView(
    { ...proposal, ...change },
    { ...context, ...options },
    { terminal: () => ({ space: "sigo", state: "Needs you" }), problems: new Map() },
  );

describe("terminals that a Bot offers to look after", () => {
  test("ask which one, with its place and state", () => {
    expect(pick()).toEqual({
      kind: "pick",
      title: "Which terminal should Iris look after?",
      about:
        "Iris answers that agent for you. The agent keeps your access; Sigo does not sandbox it.",
      rows: [
        {
          key: lentTerminalKey(terminal),
          terminal,
          title: "SIGO-13 wrap-up",
          agent: "claude-code",
          place: "sigo \u00b7 Needs you",
          off: false,
        },
      ],
    });
  });

  test("a terminal that `Agents` does not show falls back to its folder", () => {
    const view = proposalView(proposal, context, {
      terminal: () => undefined,
      problems: new Map([
        [lentTerminalKey(terminal), { text: "Not lent. This terminal has ended.", final: true }],
      ]),
    });
    expect(view).toMatchObject({
      rows: [{ place: "sigo", problem: "Not lent. This terminal has ended.", off: true }],
    });
  });

  test("while the computer is away nothing can be lent", () => {
    expect(pick({}, { offline: true })).toMatchObject({
      rows: [{ off: true }],
      offline: "You can lend a terminal when MacBook Pro is back.",
    });
  });

  test("one on a Remote machine is named with the reason", () => {
    const remote = [{ title: "Bench", machineName: "vps-tokyo" }];
    const why =
      "Bench cannot be lent here. It is on vps-tokyo, and Iris looks after terminals on MacBook Pro only.";
    expect(pick({ remote })).toMatchObject({ kind: "pick", others: why });
    expect(pick({ remote, candidates: [] })).toMatchObject({
      kind: "none",
      about: expect.stringContaining(why),
    });
  });

  test("a chosen one becomes a line that names another device", () => {
    const settled = (lentOn: string) =>
      proposalView({ ...proposal, state: "lent", taskId: "task" }, context, {
        task: task({ lentOn }),
        terminal: () => undefined,
        problems: new Map(),
      });
    expect(settled("iPhone")).toEqual({
      kind: "settled",
      title: "SIGO-13 wrap-up",
      note: "on iPhone \u00b7 2m",
    });
    expect(settled("This computer")).toMatchObject({ note: "2m" });
  });
});

describe("the Task of a Lent terminal", () => {
  test("reads the conversation first", () => {
    expect(lendTaskView(task(), context)).toMatchObject({
      what: "Task for SIGO-13 wrap-up",
      time: "2m",
      phase: "reading",
      says: "Iris already answers this agent.",
    });
  });

  test("shows the checklist apart from the words", () => {
    expect(lendTaskView(task({ giving: "waits_for_agent" }), context)).toMatchObject({
      phase: "written",
      title: "Finish the wrap-up",
      about: "Close what is open.",
      checks: ["Tests pass", "Docs say so"],
    });
  });

  test("a checklist inside a code block is text", () => {
    const description = "Print this:\n```\n- [ ] sample\n```\n- [ ] Tests pass";
    expect(lendTaskView(task({}, { description }), context)?.about).toBe(
      "Print this:\n```\n- [ ] sample\n```",
    );
  });

  test.each([
    [{ giving: "waits_for_agent" }, "when it next waits for a message"],
    [{ giving: "waits_for_field" }, "Your text is in the message field"],
    [{ giving: "given", givenAt: NOW - 120_000 }, "The agent got this 2 minutes ago."],
    [
      { giving: "given", inUse: false },
      "You took the terminal back. The agent is still working on this Task.",
    ],
  ] as const)("%j says what the agent has", (change, says) => {
    expect(lendTaskView(task(change), context)?.says).toContain(says);
  });

  test("says how the loan ended", () => {
    const work = (id: string, rest: Partial<TaskAttempt>): TaskAttempt => ({
      id,
      state: "canceled",
      origin: "lent",
      lentTerminal: terminal,
      requirementsVersion: 1,
      createdAt: NOW,
      ...rest,
    });
    const gone = work("a1", { state: "lost", failure: "terminal_gone" });
    const ended = (attempts: readonly TaskAttempt[]) =>
      lendTaskView(task({ inUse: false }, { attempts }), context);
    expect(ended([gone])).toMatchObject({
      phase: "ended",
      says: "The agent in this terminal has ended, so nobody works on this Task now. Lend it a terminal again, or cancel it.",
    });
    // Lent again after that, and taken back.
    expect(ended([gone, work("a2", {})])?.says).toContain("You took the terminal back.");
    // A terminal of the Bot that is gone says nothing about the loan.
    const { lentTerminal: _lent, ...own } = work("a2", { state: "lost", failure: "terminal_gone" });
    expect(ended([work("a1", {}), own])?.says).toContain("You took the terminal back.");
  });

  test("is over with its Task, and other Tasks have none", () => {
    expect(lendTaskView(task({}, { state: "done" }), context)).toBeUndefined();
    const { lent: _lent, ...plain } = task();
    expect(lendTaskView(plain, context)).toBeUndefined();
  });
});

describe("the changes in a Review", () => {
  const changed = (totalFiles: number): TaskAttempt => ({
    id: "a1",
    state: "delivered",
    lentTerminal: terminal,
    requirementsVersion: 1,
    evidence: {
      changes: {
        kind: "captured",
        files: [],
        totalFiles,
        addedLines: 3,
        removedLines: 1,
        leftOut: [],
      },
      checks: [],
    },
    createdAt: NOW,
  });

  test("of a Lent terminal may hold edits of the person", () => {
    expect(lentChangesNote(changed(2))).toContain("Your own edits since then may be among them.");
  });

  test("have no note without changes or in a terminal of the Bot", () => {
    expect(lentChangesNote(changed(0))).toBeUndefined();
    const { lentTerminal: _lent, ...own } = changed(2);
    expect(lentChangesNote(own)).toBeUndefined();
  });
});

test("an edited checklist goes back into the description", () => {
  expect(withChecklist(" Close it. ", ["Tests  pass", " ", "Docs\nsay so"])).toBe(
    "Close it.\n\n- [ ] Tests pass\n- [ ] Docs say so",
  );
  expect(withChecklist("", ["One"])).toBe("- [ ] One");
});
