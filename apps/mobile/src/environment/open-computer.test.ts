import { describe, expect, test, vi } from "vitest";

import type { DeviceSigner, EnvironmentConnection, EnvironmentReply } from "./connection.ts";
import { ApprovalPending } from "./join.ts";
import { openComputer } from "./open-computer.ts";

// Native module is only needed at import time; the connection here is a stub and never reads or writes device keys.
vi.mock("./device-key.ts", () => ({ loadOrCreateDevice: vi.fn(), loadDevice: vi.fn() }));
vi.mock("./direct.ts", () => ({ directConnection: vi.fn() }));

// Opening a computer (IOSStateApproval): the environment stub replies per Host daemon's HTTP contract:
// while waiting for approval the token is not an AccessSession (/api/terminals 401) and `/api/approval` reports status;
// calling join again replaces the request and verification code.

const device: DeviceSigner = {
  key: { kty: "EC", crv: "P-256", x: "x".repeat(43), y: "y".repeat(43) },
  sign: async () => new Uint8Array(64),
};
const DIRECTORY = { environmentId: "env-1", name: "MacBook Pro", cores: [] };
const signal = new AbortController().signal;

function reply(status: number, body: unknown): EnvironmentReply {
  return {
    status,
    async *chunks() {
      yield new TextEncoder().encode(JSON.stringify(body));
    },
    discard: async () => undefined,
  };
}

type Approval = "none" | "pending" | "approved" | "denied" | "expired";

function fakeComputer(initial: Approval) {
  const state = { approval: initial, joins: 0, paths: [] as string[] };
  const connection: EnvironmentConnection = {
    id: "relay:test|env-1",
    device: async () => device,
    async post(path) {
      state.paths.push(path);
      if (path === "/api/challenge") return reply(200, { challenge: "c".repeat(43) });
      if (path === "/api/terminals")
        return state.approval === "approved"
          ? reply(200, DIRECTORY)
          : reply(401, { error: "session_required" });
      if (path === "/api/approval")
        return state.approval === "none"
          ? reply(401, { error: "session_required" })
          : reply(200, {
              state: state.approval,
              ...(state.approval === "pending" && { expiresAt: 2_000 }),
            });
      return reply(404, { error: "not_found" });
    },
    lease: () => ({ session: null, post: connection.post }),
    async join() {
      state.joins += 1;
      state.approval = "pending";
      throw new ApprovalPending({ code: `CODE-000${state.joins}`, expiresAt: 1_000 });
    },
  };
  return { connection, state };
}

describe("openComputer", () => {
  test("新设备首次打开开了批准的电脑：显示本机算出的核对码，不列终端", async () => {
    const { connection } = fakeComputer("none");
    await expect(openComputer(connection, signal)).resolves.toEqual({
      kind: "waiting",
      waiting: { code: "CODE-0001", expiresAt: 1_000 },
    });
  });

  test("等待中轮询：仍待批准时保持同一个码（不重新 join），到期时间以环境为准", async () => {
    const { connection, state } = fakeComputer("pending");
    const result = await openComputer(connection, signal, { code: "SAME-CODE", expiresAt: 1_000 });
    expect(result).toEqual({ kind: "waiting", waiting: { code: "SAME-CODE", expiresAt: 2_000 } });
    expect(state.joins).toBe(0);
    expect(state.paths).not.toContain("/api/terminals");
  });

  test("批准后自动打开：同一个 token 直接列出终端", async () => {
    const { connection, state } = fakeComputer("approved");
    const result = await openComputer(connection, signal, { code: "SAME-CODE", expiresAt: 1_000 });
    expect(result).toEqual({ kind: "ready", directory: DIRECTORY });
    expect(state.joins).toBe(0);
  });

  test("过期后自动换一个新码", async () => {
    const { connection, state } = fakeComputer("expired");
    const result = await openComputer(connection, signal, { code: "OLD-CODE", expiresAt: 1_000 });
    expect(result).toEqual({ kind: "waiting", waiting: { code: "CODE-0001", expiresAt: 1_000 } });
    expect(state.joins).toBe(1);
  });

  test("电脑上拒绝后停在「已拒绝」，不再重新请求", async () => {
    const { connection, state } = fakeComputer("denied");
    const result = await openComputer(connection, signal, { code: "OLD-CODE", expiresAt: 1_000 });
    expect(result).toEqual({ kind: "refused", reason: "approval_denied" });
    expect(state.joins).toBe(0);
  });

  test("连接丢了等待中的 token（应用被系统回收后重开）：重新请求换新码", async () => {
    const { connection, state } = fakeComputer("none");
    const result = await openComputer(connection, signal, { code: "OLD-CODE", expiresAt: 1_000 });
    expect(result).toEqual({ kind: "waiting", waiting: { code: "CODE-0001", expiresAt: 1_000 } });
    expect(state.joins).toBe(1);
  });
});
