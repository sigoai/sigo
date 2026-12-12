import {
  CoreInputUnavailable,
  CoreSessionError,
  CoreSessions,
  isWriteOutcomeUnknown,
  type CoreSession,
} from "@sigo/environment/server";
import { layoutEditSchema } from "@sigo/layout/contract";
import { createTerminal, type CoreDocuments, type TerminalLauncher } from "@sigo/layout/server";
import { replyToRequest, TerminalControl } from "@sigo/terminals/server";
import { describe, expect, test } from "vitest";

import {
  handleWorkbenchApi,
  TerminalReruns,
  type WorkbenchAccess,
  type WorkbenchOptions,
} from "../src/workbench.ts";
import { memoryDocStore } from "./memory-doc-store.ts";

const seed = {
  spaces: [
    {
      id: "sp-a",
      name: "sigo",
      folder: "",
      tabs: [
        {
          id: "tb-1",
          name: "主标签",
          root: {
            id: "tb-1",
            type: "row",
            children: [{ id: "p-1", type: "block", content: { terminal: "t7" } }],
          },
        },
      ],
    },
  ],
};

function createEdit(version: number, name?: string) {
  const parsed = layoutEditSchema.parse({
    coreId: "core-1",
    version,
    intent: {
      kind: "create-terminal",
      id: crypto.randomUUID(),
      placement: { kind: "tab", spaceId: "sp-a" },
      run: { kind: "shell" },
      worktree: null,
      ...(name && { name }),
    },
  });
  if (parsed.intent.kind !== "create-terminal") throw new Error("not create-terminal");
  return { ...parsed, intent: parsed.intent };
}

function ownerAccess(overrides: Partial<WorkbenchAccess> = {}): WorkbenchAccess {
  return {
    controlScopeId: "owner-1",
    mayControl: () => true,
    holder: () => ({ kind: "computer" }),
    active: () => true,
    authorize: () => undefined,
    watch: () => () => undefined,
    ...overrides,
  };
}

describe("Host daemon and domain write outcome handling", () => {
  test("createTerminal：doc.set 回执丢失（outcomeUnknown）时不收回刚开的终端，与明确失败收回严格区分", async () => {
    const layout = memoryDocStore(seed);
    const runs: number[] = [];
    const kills: string[] = [];
    const launcher: TerminalLauncher = {
      cwd: async () => "/work",
      addWorktree: async () => ({ rejected: "failed" }),
      run: async () => {
        runs.push(runs.length + 1);
        return { address: `t${100 + runs.length}`, cwd: "/work" };
      },
      kill: async (address) => {
        kills.push(address);
      },
    };

    const unknownDocs: CoreDocuments = {
      read: layout.docStore.read,
      write: async () => {
        throw new CoreSessionError("rpc", "timeout", {
          method: "doc.set",
          outcomeUnknown: true,
        });
      },
    };

    await expect(
      createTerminal(unknownDocs, launcher, "/bin/zsh", createEdit(1, "未知任务")),
    ).rejects.toSatisfy((error: unknown) => isWriteOutcomeUnknown(error));
    // doc.set may have already succeeded in core, so never kill the newly started terminal or replay terminal.run.
    expect(runs).toHaveLength(1);
    expect(kills).toEqual([]);

    // Control case: a definite failure before writing the layout (not outcomeUnknown) still tears down the newly started terminal.
    const definiteFailDocs: CoreDocuments = {
      read: layout.docStore.read,
      write: async () => {
        throw new CoreSessionError("stream", "closed", {
          method: "doc.set",
          outcomeUnknown: false,
        });
      },
    };
    await expect(
      createTerminal(definiteFailDocs, launcher, "/bin/zsh", createEdit(1, "明确失败")),
    ).rejects.toBeInstanceOf(CoreSessionError);
    expect(kills).toEqual(["t102"]);
  });

  test("/api/layout/edit：terminal.run 回执丢失返回 504 outcome_unknown，不重放且不降级为 401/503", async () => {
    const layout = memoryDocStore(seed);
    let runCalls = 0;
    let active = true;
    const fakeCore: CoreSession = {
      coreId: "core-1",
      name: "default",
      directory: { terminals: [{ address: "t7", state: "live" }] },
      readDirectory: async () => [],
      documents: () => layout.docStore,
      observe: async function* () {},
      terminal: async () => undefined,
      exec: () => {
        throw new Error("unused");
      },
      run: async () => {
        runCalls += 1;
        // Simulate the session becoming invalid with a lost receipt while the write is in flight: must still return 504 outcome_unknown, never 401.
        active = false;
        throw new CoreSessionError("stream", "closed", {
          method: "terminal.run",
          outcomeUnknown: true,
        });
      },
      kill: async () => {},
      label: async () => {},
      screen: async () => undefined,
      openActive: async () => {
        throw new Error("unused");
      },
      input: async () => {},
    };
    const coreSessions = {
      find: async (coreId: string) => (coreId === "core-1" ? fakeCore : undefined),
    } as unknown as CoreSessions;
    const options: WorkbenchOptions = {
      coreSessions,
      terminalControl: new TerminalControl(coreSessions, "env-1"),
      environmentId: "env-1",
      reruns: new TerminalReruns(coreSessions, "env-1"),
    };

    const editBody = createEdit(1, "断线新建");
    const response = await handleWorkbenchApi(
      {
        method: "POST",
        path: "/api/layout/edit",
        json: async () => editBody,
      },
      options,
      ownerAccess({ active: () => active }),
    );
    expect(response.status).toBe(504);
    await expect(response.json()).resolves.toEqual({
      error: "outcome_unknown",
      outcomeUnknown: true,
    });
    expect(runCalls).toBe(1);
  });

  test("终端输入：写入异常为 unknown，写入前不可用为 unavailable，过期代次为 conflict", async () => {
    let sendMode: "throw_unknown" | "false" = "throw_unknown";
    const fakeCore: CoreSession = {
      coreId: "core-1",
      name: "default",
      directory: { terminals: [{ address: "t7", state: "live" }] },
      readDirectory: async () => [],
      documents: () => memoryDocStore(seed).docStore,
      observe: async function* () {},
      terminal: async () => ({ address: "t7", state: "live" }),
      exec: () => {
        throw new Error("unused");
      },
      run: async () => "t8",
      kill: async () => {},
      label: async () => {},
      screen: async () => undefined,
      openActive: async () => ({
        send: () => {
          if (sendMode === "throw_unknown") {
            throw new CoreSessionError("stream", "closed", {
              method: "terminal.input",
              outcomeUnknown: true,
            });
          }
          return false;
        },
        events: (async function* () {
          yield { kind: "data" as const, data: new Uint8Array([0x18]) };
          await new Promise(() => {});
        })(),
      }),
      input: async () => {},
    };
    const coreSessions = {
      find: async (coreId: string) => (coreId === "core-1" ? fakeCore : undefined),
    } as unknown as CoreSessions;
    const control = new TerminalControl(coreSessions, "env-1");
    let latestEvent: { streamId: string; generation: string } | undefined;
    const unwatch = control.watch(
      { environmentId: "env-1", coreId: "core-1", address: "t7" },
      "owner-1",
      (ev) => {
        latestEvent = { streamId: ev.streamId, generation: ev.generation };
      },
    );
    try {
      expect(latestEvent).toBeDefined();
      const taken = await control.take(
        "owner-1",
        latestEvent!,
        { cols: 80, rows: 24 },
        { kind: "computer" },
      );
      if (taken === "conflict" || taken === "unavailable") throw new Error("take failed");

      // HTTP input was replaced by the data channel (ADR-0028): semantics live on TerminalControl.input return values,
      // and the data channel maps "unknown" to outcome_unknown and "unavailable" to unavailable.
      const version = { ...latestEvent!, generation: taken.generation, receipt: taken.receipt };
      // 1. Link broken during write -> unknown (outcome unknown, do not replay)
      expect(control.input("owner-1", version, Buffer.from("ls\n"))).toBe("unknown");

      // 2. Socket unwritable before write -> unavailable (not sent)
      sendMode = "false";
      expect(control.input("owner-1", version, Buffer.from("a"))).toBe("unavailable");

      // 3. Stale generation -> conflict (explicitly rejected)
      expect(
        control.input("owner-1", { ...version, generation: crypto.randomUUID() }, Buffer.from("b")),
      ).toBe("conflict");
    } finally {
      unwatch();
    }
  });

  test("TerminalControl.reply 与 replyToRequest：输入回执丢失返回 unknown/outcome_unknown，与明确拒绝区分且只调用 core.input 一次", async () => {
    let inputCalls = 0;
    let mode: "unknown" | "rejected" = "unknown";
    const blockedTerminal = {
      address: "t7",
      name: "agent",
      title: "claude",
      state: "live",
      reported: true,
      status: { state: "blocked", app: "claude", msg: "需要确认" },
      created_ms: 1_000,
      status_ms: 5_000,
      turn: 2,
      parent: null,
      foreground: { cwd: "/work" },
    };
    const fakeCore: CoreSession = {
      coreId: "core-1",
      name: "default",
      directory: { terminals: [blockedTerminal] },
      readDirectory: async () => [],
      documents: () => memoryDocStore(seed).docStore,
      observe: async function* () {},
      terminal: async () => blockedTerminal,
      exec: () => {
        throw new Error("unused");
      },
      run: async () => "t8",
      kill: async () => {},
      label: async () => {},
      screen: async () => undefined,
      openActive: async () => {
        throw new Error("unused");
      },
      input: async () => {
        inputCalls += 1;
        if (mode === "unknown") {
          throw new CoreSessionError("rpc", "timeout", {
            method: "terminal.keys",
            outcomeUnknown: true,
          });
        }
        throw new CoreInputUnavailable();
      },
    };
    const coreSessions = {
      list: async () => [fakeCore],
      find: async (coreId: string) => (coreId === "core-1" ? fakeCore : undefined),
    } as unknown as CoreSessions;
    const control = new TerminalControl(coreSessions, "env-1");
    const request = {
      reference: { environmentId: "env-1", coreId: "core-1", address: "t7" },
      createdAt: 1_000,
      turn: 2,
      blockedAt: 5_000,
    };

    const unknownOutcome = await replyToRequest(
      { coreSessions, environmentId: "env-1", control },
      request,
      { kind: "key", key: "enter" },
      { kind: "computer" },
      AbortSignal.timeout(5_000),
    );
    expect(unknownOutcome).toBe("outcome_unknown");
    expect(inputCalls).toBe(1);

    mode = "rejected";
    const rejectedOutcome = await control.reply(
      request.reference,
      { kind: "computer" },
      { kind: "key", key: "enter" },
      AbortSignal.timeout(5_000),
    );
    expect(rejectedOutcome).toBe("unavailable");
    expect(inputCalls).toBe(2);
  });
});
