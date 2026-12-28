import {
  createDaemonRpcServer,
  DaemonRpcError,
  EnvironmentRequestUnsent,
  LayoutService,
  StatusCode,
  WorktreeBranchPlanKind,
  WorktreeCatalogKind,
  WorktreeIntentKind,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { TopicUnavailable } from "@sigo/relay/channel-client";
import { createMemoryCarrierPair, openLocalSession, type Session } from "@sigo/secure-channel";
import { describe, expect, onTestFinished, test } from "vitest";

import {
  applyLayoutEdit,
  enterWorktree,
  getAgentAvailability,
  getWorktreeCatalog,
  LayoutEditRefused,
  layoutsTopic,
  readLayout,
  type LayoutViews,
} from "../client.ts";
import type { LayoutIntent } from "../contract.ts";

const generation = "0ac42c3c-6eb3-4346-98e4-31a73b3d5b55";
const rename: LayoutIntent = { kind: "rename", spaceId: "s1", name: "Docs" };

function document(version: number, name: string) {
  const root = { id: "p1", type: "block", content: { type: "terminal", address: "t1" } };
  return {
    version,
    valueJson: JSON.stringify({ spaces: [{ id: "s1", name, tabs: [{ id: "tab1", root }] }] }),
  };
}

async function serveWatch(
  watch: Parameters<ReturnType<typeof createDaemonRpcServer>["handleServerStream"]>[1],
): Promise<Session> {
  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const [client, host] = await Promise.all([
    openLocalSession(clientCarrier, "initiator"),
    openLocalSession(serverCarrier, "responder"),
  ]);
  createDaemonRpcServer(host).handleServerStream(LayoutService.method.watchLayout, watch);
  onTestFinished(() => {
    client.close();
    host.close();
  });
  return client;
}

describe("reading", () => {
  test("a layout read decodes the document with its valid repository projections", async () => {
    const rpc = createFakeRpcClient(({ method, input }) => {
      expect(method).toBe("ReadLayout");
      expect(input).toEqual({ coreId: "core-1" });
      return {
        snapshot: document(7, "Web"),
        places: { s1: "/repo" },
        home: "/Users/test",
        pendingRepositories: ["s2"],
        repositoriesJson: {
          s1: JSON.stringify({
            commonDir: "/repo/.git",
            branch: "main",
            head: "abc1234",
            behind: 0,
            checkout: { path: "/repo", branch: "main", head: null, behind: 0, linked: false },
            worktrees: [],
          }),
          s3: "{not json",
        },
      };
    });
    const view = await readLayout(rpc, "core-1");
    expect(view).toMatchObject({
      version: 7,
      value: { spaces: [{ id: "s1", name: "Web" }] },
      places: { s1: "/repo" },
      home: "/Users/test",
      pendingRepositories: ["s2"],
    });
    expect(Object.keys(view.repositories ?? {})).toEqual(["s1"]);
  });

  test("a layout that was never written reads as null", async () => {
    const rpc = createFakeRpcClient(() => ({ snapshot: { version: 0 } }));
    await expect(readLayout(rpc, "core-1")).resolves.toEqual({ version: 0, value: null });
  });
});

describe("editing", () => {
  test("an edit moves to the newest version after a conflict and returns its receipt", async () => {
    const sent: unknown[] = [];
    const seen: number[] = [];
    const rpc = createFakeRpcClient(({ input }) => {
      sent.push(input);
      return sent.length === 1
        ? { result: { case: "conflict", value: { snapshot: document(8, "Other") } } }
        : {
            result: {
              case: "settled",
              value: {
                snapshot: document(9, "Docs"),
                obsolete: false,
                createdTabId: "tab2",
                releaseFailures: [{ terminalId: "t1", operation: "end", reason: "unconfirmed" }],
              },
            },
          };
    });
    const receipt = await applyLayoutEdit(
      rpc,
      { coreId: "core-1", version: 7, intent: rename },
      ({ version }) => void seen.push(version),
    );
    expect(receipt).toMatchObject({
      snapshot: { version: 9 },
      obsolete: false,
      createdTabId: "tab2",
      releaseFailures: [{ terminalId: "t1", operation: "end", reason: "unconfirmed" }],
    });
    expect(seen).toEqual([8]);
    expect(sent).toMatchObject([
      { coreId: "core-1", version: 7, intent: { case: "rename", value: { name: "Docs" } } },
      { coreId: "core-1", version: 8 },
    ]);
  });

  test("a caller can give up on a conflict instead of sending again", async () => {
    let calls = 0;
    const rpc = createFakeRpcClient(() => {
      calls++;
      return { result: { case: "conflict", value: { snapshot: document(8, "Other") } } };
    });
    const changed = new Error("Target changed.");
    await expect(
      applyLayoutEdit(rpc, { coreId: "core-1", version: 7, intent: rename }, () => {
        throw changed;
      }),
    ).rejects.toBe(changed);
    expect(calls).toBe(1);
  });

  test.each([
    [StatusCode.FAILED_PRECONDITION, "unsupported_intent", "invalid", "unsupported_intent"],
    [StatusCode.INVALID_ARGUMENT, "", "invalid", "invalid_request"],
    [StatusCode.PERMISSION_DENIED, "control_denied", "denied", "control_denied"],
    [StatusCode.UNAVAILABLE, "core_unavailable", "not-found", "core_unavailable"],
    [StatusCode.UNAVAILABLE, "layout_unavailable", "unavailable", "layout_unavailable"],
  ] as const)("RPC status %s %s is a refusal: %s", async (status, domainCode, reason, code) => {
    const rpc = createFakeRpcClient(() => {
      throw new DaemonRpcError(status, domainCode, "Refused.");
    });
    const failure = await applyLayoutEdit(rpc, {
      coreId: "core-1",
      version: 1,
      intent: rename,
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LayoutEditRefused);
    expect(failure).toMatchObject({ reason, code });
  });

  test("a rejected edit keeps the computer's code", async () => {
    const rpc = createFakeRpcClient(() => ({
      result: { case: "rejected", value: { code: "worktree_exists" } },
    }));
    await expect(
      applyLayoutEdit(rpc, { coreId: "core-1", version: 1, intent: rename }),
    ).rejects.toMatchObject({ reason: "invalid", code: "worktree_exists" });
  });

  test.each([
    new DaemonRpcError(StatusCode.DEADLINE_EXCEEDED, "", "Expired."),
    new DaemonRpcError(StatusCode.DEADLINE_EXCEEDED, "outcome_unknown", "Unknown."),
    new DaemonRpcError(StatusCode.INTERNAL, "", "RPC stream closed without a trailer."),
    new Error("Stream reset."),
  ])("an edit without an answer has an unknown outcome: %s", async (lost) => {
    const rpc = createFakeRpcClient(() => {
      throw lost;
    });
    await expect(
      applyLayoutEdit(rpc, { coreId: "core-1", version: 1, intent: rename }),
    ).rejects.toMatchObject({ name: "LayoutEditUnconfirmed", cause: lost });
  });

  test("an edit that never left this client stays unsent", async () => {
    const unsent = new EnvironmentRequestUnsent(new Error("Offline."));
    const rpc = createFakeRpcClient(() => {
      throw unsent;
    });
    await expect(
      applyLayoutEdit(rpc, { coreId: "core-1", version: 1, intent: rename }),
    ).rejects.toBe(unsent);
  });
});

describe("live layouts", () => {
  async function follow(session: Session, coreIds: string[]) {
    const kinds: string[] = [];
    let views: LayoutViews = {};
    const topic = layoutsTopic(coreIds);
    for await (const frame of topic.open(session, undefined, AbortSignal.timeout(5_000))) {
      kinds.push(frame.kind);
      if (frame.kind === "snapshot") views = frame.apply();
      if (frame.kind === "changes") views = frame.apply(views);
    }
    return { kinds, views };
  }

  test("the first layouts arrive together, then typed patches and snapshots update one core", async () => {
    const session = await serveWatch(async function* () {
      const cursor = (seq: number) => ({ generation, seq });
      yield { coreId: "a", snapshot: document(1, "A"), cursor: cursor(1) };
      yield { coreId: "b", snapshot: document(1, "B"), cursor: cursor(1) };
      yield { caughtUp: { cursor: cursor(1) }, cursor: cursor(1) };
      yield {
        coreId: "a",
        patch: {
          coreId: "a",
          patchJson: JSON.stringify([{ op: "set", path: ["version"], value: 2 }]),
        },
        cursor: cursor(2),
      };
      yield { coreId: "b", snapshot: document(5, "B2"), cursor: cursor(3) };
    });
    const { kinds, views } = await follow(session, ["a", "b"]);
    expect(kinds).toEqual(["snapshot", "caught-up", "changes", "changes"]);
    expect(views).toMatchObject({
      a: { version: 2, value: { spaces: [{ name: "A" }] } },
      b: { version: 5, value: { spaces: [{ name: "B2" }] } },
    });
  });

  test("an unreachable core reports the topic as unavailable", async () => {
    // oxlint-disable-next-line require-yield -- the daemon refuses before the first frame
    const session = await serveWatch(async function* () {
      throw new DaemonRpcError(StatusCode.UNAVAILABLE, "core_unavailable", "No core.");
    });
    await expect(follow(session, ["a"])).rejects.toBeInstanceOf(TopicUnavailable);
  });

  test("subscriptions of different cores do not share a stream", () => {
    expect(layoutsTopic(["a"]).key).toBe(layoutsTopic(["a"]).key);
    expect(layoutsTopic(["a"]).key).not.toBe(layoutsTopic(["a", "b"]).key);
  });
});

describe("worktrees", () => {
  const source = { commonDir: "/repo/.git", checkout: "/repo" };

  test("the catalog decodes checkouts and the branch plan", async () => {
    const rpc = createFakeRpcClient(({ input }) => {
      expect(input).toEqual({ coreId: "core-1", spaceId: "s1", source, branch: "docs" });
      return {
        kind: WorktreeCatalogKind.REPOSITORY,
        source,
        main: "/repo",
        checkouts: [{ path: "/repo", branch: "main", space: { id: "s1", name: "Web" } }],
        intent: { kind: WorktreeIntentKind.NEW_BRANCH, path: "/repo/.worktrees/docs" },
      };
    });
    await expect(
      getWorktreeCatalog(rpc, { coreId: "core-1", spaceId: "s1", source, branch: "docs" }),
    ).resolves.toEqual({
      kind: "repository",
      source,
      main: "/repo",
      checkouts: [{ path: "/repo", branch: "main", head: null, space: { id: "s1", name: "Web" } }],
      intent: { kind: "new-branch", path: "/repo/.worktrees/docs" },
    });
  });

  test("entering a branch sends its expected plan, and a refusal keeps its domain code", async () => {
    let failure: Error | undefined;
    const sent: unknown[] = [];
    const rpc = createFakeRpcClient(({ input }) => {
      sent.push(input);
      if (failure) throw failure;
      const { version, valueJson } = document(3, "docs");
      return {
        spaceId: "s2",
        checkout: "/repo/.worktrees/docs",
        snapshotVersion: version,
        snapshotValueJson: valueJson,
      };
    });
    const request = {
      coreId: "core-1",
      spaceId: "s1",
      source,
      choice: {
        kind: "branch",
        branch: "docs",
        expected: { kind: "new-branch", path: "/repo/.worktrees/docs" },
      },
    } as const;
    await expect(enterWorktree(rpc, request)).resolves.toMatchObject({
      spaceId: "s2",
      checkout: "/repo/.worktrees/docs",
      snapshot: { version: 3 },
    });
    expect(sent[0]).toMatchObject({
      choice: {
        case: "branch",
        value: { branch: "docs", expected: { kind: WorktreeBranchPlanKind.NEW_BRANCH } },
      },
    });
    failure = new DaemonRpcError(StatusCode.FAILED_PRECONDITION, "worktree_exists", "Exists.");
    await expect(enterWorktree(rpc, request)).rejects.toMatchObject({
      domainCode: "worktree_exists",
    });
  });

  test("agents that the computer does not report count as missing", async () => {
    const rpc = createFakeRpcClient(() => ({ claude: 1 }));
    await expect(getAgentAvailability(rpc, "core-1")).resolves.toEqual({
      claude: "available",
      codex: "missing",
      opencode: "missing",
      antigravity: "missing",
      pi: "missing",
    });
  });
});
