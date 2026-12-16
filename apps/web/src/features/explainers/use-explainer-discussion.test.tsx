import type { ExplainerVersion, FollowUp } from "@sigo/explainers/contract";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { useExplainerAccess } from "./explainer-availability.ts";
import type { FollowUpComputer } from "./use-explainer-follow-ups.ts";

const mocks = vi.hoisted(() => ({
  items: [] as FollowUp[],
  computers: [] as FollowUpComputer[],
  targetDevice: null as CryptoKeyPair | null,
  replyDevices: new Map<string, CryptoKeyPair | null>(),
  probeResponder: undefined as
    | { responder: "original-conversation" | "new-agent"; busy: boolean }
    | undefined,
  mutate: vi.fn(),
  markReadMutate: vi.fn(),
  reset: vi.fn(),
}));

vi.mock("./use-explainer-follow-ups.ts", () => ({
  useExplainerFollowUps: () => ({
    list: { data: { items: mocks.items }, isError: false, isPending: false },
    mutation: { mutate: mocks.mutate, reset: mocks.reset, isPending: false, isError: false },
    markRead: { mutate: mocks.markReadMutate, isPending: false, isError: false },
  }),
  useFollowUpComputers: () => ({
    service: new URL("https://service.example"),
    relay: undefined,
    computers: mocks.computers,
  }),
  useFollowUpDevice: () => ({
    data: mocks.targetDevice,
    isFetching: false,
  }),
  useFollowUpReplyDevices: () => mocks.replyDevices,
}));

vi.mock("./use-follow-up-responder-probe.ts", () => ({
  useFollowUpResponderProbe: () => ({
    data: mocks.probeResponder,
    isFetched: mocks.probeResponder !== undefined,
  }),
}));

import { useExplainerDiscussion } from "./use-explainer-discussion.ts";

const explainerId = "8d0663ba-312b-4f43-960a-5ca775f8eb27";
const anchor = {
  kind: "text" as const,
  path: "/p[1]",
  start: 0,
  end: 8,
  quote: "recorded",
  prefix: "",
  suffix: "",
  uniqueAtCapture: true,
};

function makeComputer(id: string, name: string): FollowUpComputer {
  return {
    id,
    name,
    publicKey: `pub-${id}`,
    online: true,
    latencyMs: null,
    linkedAt: new Date(1_700_000_000_000),
    lastSeenAt: new Date(1_700_000_000_000),
    generation: "1",
  };
}

function makeKeyPair(tag: string): CryptoKeyPair {
  return {
    publicKey: { type: "public", tag } as unknown as CryptoKey,
    privateKey: { type: "private", tag } as unknown as CryptoKey,
  };
}

function makeDisplayed(originEnvironmentId: string): ExplainerVersion {
  return {
    id: explainerId,
    version: 1,
    title: "Sync",
    html: "<p>recorded</p>",
    sourceNote: "Note",
    bytes: 16,
    publishedAt: 1_700_000_000_000,
    origin: {
      environmentId: originEnvironmentId,
      terminal: { coreId: "local", address: "t1" },
      conversation: { agent: "claude-code", id: "session-1" },
    },
  };
}

function makeFollowUp(environmentId: string, overrides: Partial<FollowUp> = {}): FollowUp {
  return {
    id: explainerId,
    followUpId: "11111111-1111-4111-8111-111111111111",
    version: 1,
    htmlDigest: "A".repeat(43),
    sourceNoteDigest: "A".repeat(43),
    anchor,
    question: "How does it recover?",
    revision: 1,
    environmentId,
    createdAt: 1_700_000_000_000,
    status: "needs-you",
    responder: "new-agent",
    answer: "Which failure mode?",
    ...overrides,
  };
}

const access = {
  origin: "https://service.example",
  accountId: "acct-1",
  enabled: true,
} as unknown as ReturnType<typeof useExplainerAccess>;

beforeEach(() => {
  mocks.items = [];
  mocks.computers = [];
  mocks.targetDevice = null;
  mocks.replyDevices = new Map();
  mocks.probeResponder = undefined;
  mocks.mutate.mockReset();
  mocks.markReadMutate.mockReset();
  mocks.reset.mockReset();
});

describe("useExplainerDiscussion per-computer reply trust and deep-link cleanup", () => {
  it("signs retargeted Computer B replies with Computer B's key and expectedResponder='new-agent'", () => {
    const keyA = makeKeyPair("computer-a");
    const keyB = makeKeyPair("computer-b");
    const compA = makeComputer("env-a", "Origin Mac");
    const compB = makeComputer("env-b", "Retarget Linux");
    const retargeted = makeFollowUp("env-b");

    mocks.computers = [compA, compB];
    mocks.items = [retargeted];
    mocks.targetDevice = keyA;
    mocks.replyDevices = new Map([
      ["env-a", keyA],
      ["env-b", keyB],
    ]);
    mocks.probeResponder = { responder: "original-conversation", busy: false };

    const { result } = renderHook(() =>
      useExplainerDiscussion(access, explainerId, makeDisplayed("env-a"), retargeted.followUpId),
    );

    expect(result.current.canReplyTo(retargeted)).toBe(true);
    act(() => {
      result.current.replyTo(retargeted, "Check crash recovery");
    });

    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(mocks.mutate.mock.calls[0]?.[0]).toMatchObject({
      kind: "reply",
      computer: compB,
      keys: keyB,
      expectedResponder: "new-agent",
      reply: "Check crash recovery",
    });
  });

  it("allows replying when origin computer is unbound and 2+ other computers exist (target is undefined)", () => {
    const keyB = makeKeyPair("computer-b");
    const compB = makeComputer("env-b", "Mac Studio");
    const compC = makeComputer("env-c", "Linux Box");
    const itemOnB = makeFollowUp("env-b");

    mocks.computers = [compB, compC];
    mocks.items = [itemOnB];
    mocks.targetDevice = null;
    mocks.replyDevices = new Map([["env-b", keyB]]);

    const { result } = renderHook(() =>
      useExplainerDiscussion(access, explainerId, makeDisplayed("env-unbound"), itemOnB.followUpId),
    );

    expect(result.current.target).toBeUndefined();
    expect(result.current.canReplyTo(itemOnB)).toBe(true);
    act(() => {
      result.current.replyTo(itemOnB, "Use Mac Studio");
    });

    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(mocks.mutate.mock.calls[0]?.[0]).toMatchObject({
      kind: "reply",
      computer: compB,
      keys: keyB,
      expectedResponder: "new-agent",
    });
  });

  it("marks focused answered follow-ups read via separate markRead mutation and clears focus on close", () => {
    const compA = makeComputer("env-a", "Origin Mac");
    const answered = makeFollowUp("env-a", { status: "answered", readAt: null });
    const onClearFocused = vi.fn();

    mocks.computers = [compA];
    mocks.items = [answered];

    const initialProps: { focused: string | undefined } = { focused: answered.followUpId };
    const { result, rerender } = renderHook(
      ({ focused }) =>
        useExplainerDiscussion(
          access,
          explainerId,
          makeDisplayed("env-a"),
          focused,
          onClearFocused,
        ),
      { initialProps },
    );

    expect(mocks.markReadMutate).toHaveBeenCalledWith(answered.followUpId);
    expect(mocks.mutate).not.toHaveBeenCalled();

    act(() => {
      result.current.close();
    });

    // Stays closed even before async navigation clears focusedFollowUpId.
    expect(result.current.open).toBe(false);
    expect(onClearFocused).toHaveBeenCalledTimes(1);

    // Once URL clears focusedFollowUpId and the user clicks the same Inbox item again, drawer reopens.
    rerender({ focused: undefined });
    expect(result.current.open).toBe(false);
    rerender({ focused: answered.followUpId });
    expect(result.current.open).toBe(true);
  });
});
