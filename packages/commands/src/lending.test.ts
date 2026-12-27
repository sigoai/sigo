import { describe, expect, test } from "vitest";

import {
  candidateNote,
  CANNOT_LEND_REASONS,
  lendDialogView,
  loanLabel,
  type Lendable,
  type LendDialogInput,
} from "./lending.ts";

const PR = { botId: "b1", name: "PR acceptance", modelReady: true };
const NIGHT = { botId: "b2", name: "Night shift", modelReady: false };

const lendable: Lendable = {
  reason: null,
  agentName: "Claude Code",
  machineName: "",
  permissionMode: "asks",
  bots: [PR],
  loan: null,
};

const view = (change: Partial<Lendable> = {}, input: Partial<LendDialogInput<typeof PR>> = {}) =>
  lendDialogView({
    terminal: "SIGO-13 wrap-up",
    computer: "MacBook Pro",
    offline: false,
    progress: "ready",
    lendable: { ...lendable, ...change },
    now: 1_000_000,
    ...input,
  });

describe("a terminal that can be lent", () => {
  test("names the terminal, the Bot and what the agent keeps", () => {
    expect(view()).toEqual({
      kind: "lend",
      title: "Lend SIGO-13 wrap-up?",
      text: "PR acceptance answers this agent for you. The agent keeps your access; Sigo does not sandbox it.",
      bots: [PR],
      chosen: PR,
      notes: [],
      button: { label: "Lend", off: false },
    });
  });

  test.each([
    ["asks", []],
    [
      "doesNotAsk",
      ["This agent does not ask before it acts, so guardrails will not see what it does."],
    ],
    [
      "mayActWithoutAsking",
      ["This agent may act without asking. Guardrails see only what it asks."],
    ],
    ["unknown", ["This agent may act without asking. Guardrails see only what it asks."]],
  ] as const)("a mode of %s says what guardrails see", (permissionMode, notes) => {
    expect(view({ permissionMode })).toMatchObject({ notes, button: { off: false } });
  });

  test("the Bot of the last loan is chosen, and a Bot without a model says so", () => {
    expect(view({ bots: [PR, NIGHT] })).toMatchObject({ chosen: PR, notes: [] });
    expect(view({ bots: [PR, NIGHT] }, { chosenBotId: "b2" })).toMatchObject({
      chosen: NIGHT,
      notes: [
        "Night shift has no working model right now, so everything this agent asks still comes to you.",
      ],
    });
  });

  test("a click that nobody confirmed can be sent again, and an offline computer takes none", () => {
    expect(view({}, { progress: "lending" })).toMatchObject({
      button: { label: "Lending…", off: true },
    });
    expect(view({}, { progress: "unconfirmed" })).toMatchObject({
      problem: "MacBook Pro did not confirm it. Check the connection and try again.",
      button: { label: "Try again", off: false },
    });
    expect(view({}, { progress: "refused" })).toMatchObject({
      problem: "Not lent. Look at the terminal and try again.",
      button: { label: "Try again", off: false },
    });
    expect(view({}, { offline: true })).toMatchObject({
      problem: "Computer offline. You can lend this terminal when MacBook Pro is back.",
      button: { label: "Lend", off: true },
    });
  });

  test("nothing can be clicked before the computer has answered", () => {
    const checking = view({}, { progress: "checking", lendable: undefined });
    expect(checking).toMatchObject({
      text: "Asking MacBook Pro about this terminal…",
      bots: [],
      notes: [],
      button: { off: true },
    });
    expect(view({}, { offline: true, lendable: undefined })).not.toHaveProperty("text");
  });
});

describe("a terminal that cannot be lent", () => {
  test.each([
    ["noConversation", "Nothing to look after yet", "openTerminal"],
    ["conversationUnknown", "This terminal cannot be lent", "newTerminal"],
    ["agentTooNew", "This terminal cannot be lent yet", "updateSigo"],
    ["remoteMachine", "This terminal cannot be lent", undefined],
    ["noBotHere", "No Bot on MacBook Pro", "newBot"],
    ["alreadyLent", "Already lent", "takeBack"],
  ] as const)("%s says why and what to do next", (reason, title, step) => {
    const shown = view({ reason });
    expect(shown).toMatchObject({ kind: "cannot", title });
    expect(shown.kind === "cannot" ? shown.next?.step : "lend").toBe(step);
  });

  test("every reason has words", () => {
    for (const reason of CANNOT_LEND_REASONS)
      expect(view({ reason })).toMatchObject({
        kind: "cannot",
        text: expect.stringMatching(/\.$/),
      });
  });

  test("a loan says who has it, since when and where it was lent", () => {
    const loan = { botName: "PR acceptance", since: 1_000_000 - 130_000, lentOn: "iPhone" };
    expect(view({ reason: "alreadyLent", loan })).toMatchObject({
      text: "PR acceptance has looked after this terminal for 2 minutes. It was lent on iPhone.",
    });
  });

  test("a Remote machine is named", () => {
    expect(view({ reason: "remoteMachine", machineName: "vps-tokyo" })).toMatchObject({
      text: expect.stringContaining("It is on vps-tokyo, a Remote machine"),
    });
  });
});

test("a Lent terminal says whether its Bot answers now", () => {
  expect(loanLabel({ botName: "Iris", answering: false })).toBe("Lent to Iris");
  expect(loanLabel({ botName: "Iris", answering: true })).toBe("Iris is answering");
  expect(candidateNote("asks")).toBeUndefined();
});
