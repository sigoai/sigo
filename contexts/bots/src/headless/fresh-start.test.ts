import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient, type FakeRpcCall } from "@sigo/daemon-protocol/testing";
import { describe, expect, test, vi } from "vitest";

import { startCleanBotContext } from "../client.ts";
import { approvalCause, type BotDecisionCardView } from "../contract.ts";
import {
  BotReadOnlyError,
  freshStartCopy,
  freshStartFailure,
  freshStartNotice,
  freshStartOf,
  freshStartWait,
  type FreshStartProblem,
} from "./index.ts";

const guardrail = (
  overrides: Partial<Extract<BotDecisionCardView, { kind: "guardrail" }>> = {},
): BotDecisionCardView => ({
  id: "card_1",
  botId: "bot_abc",
  kind: "guardrail",
  status: "pending",
  version: 1,
  payload: {
    title: "Approve MEMORY.md update",
    ruleId: "tainted_write",
    ruleLabel: "Untrusted content taint guard",
    actionCommand: "Prefers tabs",
  },
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const turn = { turnId: "turn_1", startedAt: 1, parts: [] };
const idle = { activeTurn: null, decisionCards: [] };

describe("what a fresh start waits for", () => {
  test("nothing, once the Bot is idle and its computer is connected", () => {
    expect(freshStartWait(idle, true)).toBeNull();
    expect(
      freshStartWait({ ...idle, decisionCards: [guardrail({ status: "answered" })] }, true),
    ).toBeNull();
  });

  test("the answer, the open request, and the connection", () => {
    expect(freshStartWait({ ...idle, activeTurn: turn }, true)).toBe("answering");
    expect(freshStartWait({ ...idle, decisionCards: [guardrail()] }, true)).toBe("deciding");
    expect(freshStartWait({ ...idle, activeTurn: turn }, false)).toBe("offline");
  });
});

test("a refused fresh start is told apart by its code, never by its message", () => {
  const cases: readonly [unknown, FreshStartProblem][] = [
    [
      new DaemonRpcError(StatusCode.FAILED_PRECONDITION, DOMAIN_CODES.BOT_TURN_ACTIVE, "raw"),
      "busy",
    ],
    [new DaemonRpcError(StatusCode.UNIMPLEMENTED, "", "raw"), "outdated"],
    [new BotReadOnlyError(), "offline"],
    [new Error("raw"), "unconfirmed"],
  ];
  for (const [error, problem] of cases) {
    expect(freshStartFailure(error)).toBe(problem);
    expect(freshStartNotice(problem, "Iris")).not.toContain("raw");
  }
  expect(freshStartNotice("outdated", "Iris")).toBe(
    "Update Sigo on the computer that runs Iris first, then try again.",
  );
});

test("asks the Host daemon for an empty context of this Bot", async () => {
  const unary = vi.fn<(call: FakeRpcCall) => Promise<unknown>>(async () => ({}));
  await startCleanBotContext(createFakeRpcClient(unary), "bot_abc", "bot_abc");
  expect(unary).toHaveBeenCalledOnce();
  expect(unary.mock.calls[0]?.[0]).toMatchObject({ input: { botId: "bot_abc" } });
});

test("a fresh start is of the conversation that is open, and its words say which", () => {
  const mutate = vi.fn<(side: string | undefined, options: object) => void>();
  const mutation = {
    mutate,
    isPending: false,
    isError: false,
    reset: vi.fn(),
  } as unknown as Parameters<typeof freshStartOf>[0];
  freshStartOf(mutation, idle, true).start(vi.fn());
  freshStartOf(mutation, idle, true, "side_refunds").start(vi.fn());
  expect(mutate.mock.calls.map(([side]) => side)).toEqual([undefined, "side_refunds"]);
  // A turn there holds the old context still.
  const answering = freshStartOf(mutation, { ...idle, activeTurn: turn }, true, "side_refunds");
  answering.start(vi.fn());
  expect(answering.problem).toBe("answering");
  expect(mutate).toHaveBeenCalledTimes(2);

  expect(freshStartCopy("Iris").consequence).toContain("forgets this conversation for good");
  expect(freshStartCopy("Iris", "side").title).toBe("Start fresh in this conversation?");
  expect(freshStartCopy("Iris", "side").consequence).toContain("its other conversations stay");
});

describe("why a card asks", () => {
  test("text from outside is said in plain words, whatever the Host daemon wrote", () => {
    const card = guardrail();
    const cause = card.kind === "guardrail" && approvalCause(card.payload, "Iris");
    expect(cause).toMatchObject({ kind: "outside_text" });
    expect(JSON.stringify(cause)).not.toMatch(/taint|untrusted/iu);
  });

  test("every other rule keeps the words of the Host daemon", () => {
    const payload = {
      title: "Approve",
      ruleId: "external_send",
      ruleLabel: "External send requires human approval",
      actionCommand: "POST",
      detail: "External actions always require explicit human approval.",
    };
    expect(approvalCause(payload, "Iris")).toEqual({
      kind: "rule",
      label: payload.ruleLabel,
      detail: payload.detail,
    });
  });
});
