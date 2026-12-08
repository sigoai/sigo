import { CoreIdentityChangedError, CoreRpcError, CoreSessionError } from "@sigo/hc-rpc";
import { describe, expect, test } from "vitest";

import { coreLogEntrySchema } from "../contract.ts";
import { CoreLog } from "./core-log.ts";

describe("CoreLog 结构化诊断与敏感信息脱敏", () => {
  test("记录建连、握手、RPC、心跳、关闭与身份阶段，包含耗时、重连次数与恢复结果", () => {
    let now = 1_700_000_000_000;
    const log = new CoreLog(() => (now += 100));

    log.record({
      kind: "connected",
      scope: "local_core",
      stage: "handshake",
      code: "ok",
      outcome: "ok",
      sockets: ["/tmp/core/default.sock"],
      durationMs: 12,
      generation: 1,
      terminals: 2,
    });
    log.record({
      kind: "degraded",
      scope: "local_core",
      stage: "rpc",
      code: "timeout",
      outcome: "stale",
      sockets: ["/tmp/core/default.sock"],
      durationMs: 3_005,
      generation: 1,
    });
    log.record({
      kind: "unreachable",
      scope: "local_core",
      stage: "heartbeat",
      code: "timeout",
      outcome: "failed",
      sockets: ["/tmp/core/default.sock"],
      durationMs: 2_001,
      attempt: 1,
      generation: 1,
    });
    log.record({
      kind: "unreachable",
      scope: "local_core",
      stage: "close",
      code: "closed",
      outcome: "reconnecting",
      sockets: ["/tmp/core/default.sock"],
      attempt: 2,
      generation: 1,
    });
    log.record({
      kind: "unreachable",
      scope: "local_core",
      stage: "identity",
      code: "identity_changed",
      outcome: "identity_changed",
      sockets: ["/tmp/core/default.sock"],
      generation: 1,
    });
    log.record({
      kind: "connected",
      scope: "local_core",
      stage: "connect",
      code: "ok",
      outcome: "recovered",
      sockets: ["/tmp/core/default.sock"],
      durationMs: 24,
      attempt: 2,
      generation: 2,
      terminals: 2,
    });

    const entries = log.entries();
    expect(entries).toHaveLength(6);
    for (const entry of entries) {
      expect(coreLogEntrySchema.safeParse(entry).success).toBe(true);
    }
    expect(entries.map((entry) => entry.stage)).toEqual([
      "handshake",
      "rpc",
      "heartbeat",
      "close",
      "identity",
      "connect",
    ]);
    expect(entries[1]).toMatchObject({
      scope: "local_core",
      stage: "rpc",
      code: "timeout",
      durationMs: 3_005,
      outcome: "stale",
    });
    expect(entries[2]).toMatchObject({
      scope: "local_core",
      stage: "heartbeat",
      code: "timeout",
      durationMs: 2_001,
      attempt: 1,
      outcome: "failed",
    });
    expect(entries[5]).toMatchObject({
      kind: "connected",
      outcome: "recovered",
      durationMs: 24,
      attempt: 2,
      generation: 2,
    });
  });

  test("绝不把凭据、token、终端输出或用户输入字节写进连接日志", () => {
    const log = new CoreLog(() => 1_700_000_000_000);
    const secretToken = "Bearer sk-super-secret-token-99999";
    const terminalOutput = "TERMINAL_SECRET_STDOUT_LINE_42";
    const userInput = "sudo-password-input-bytes-xyz";
    const cookieHeader = "sigo_session=top-secret-cookie-value";

    log.unreachable(
      ["/tmp/core/default.sock"],
      new Error(`failed: ${secretToken} ${terminalOutput} ${userInput} ${cookieHeader}`),
    );
    log.unreachable(
      ["/tmp/core/default.sock"],
      new CoreSessionError("handshake", "timeout", {
        durationMs: 1_500,
        message: `leaked ${secretToken} ${terminalOutput} ${userInput}`,
      }),
    );
    log.unreachable(
      ["/tmp/core/default.sock"],
      new CoreRpcError("unavailable", {
        message: `rpc leaked ${userInput} ${cookieHeader}`,
      }),
    );
    log.unreachable(["/tmp/core/default.sock"], new CoreIdentityChangedError());
    log.selected(`/tmp/core/default.sock?token=${secretToken}`);

    const serialized = JSON.stringify(log.entries());
    expect(serialized).not.toContain(secretToken);
    expect(serialized).not.toContain(terminalOutput);
    expect(serialized).not.toContain(userInput);
    expect(serialized).not.toContain(cookieHeader);
    expect(serialized).not.toContain("sk-super-secret");
    expect(serialized).not.toContain("top-secret-cookie");

    // Structured error codes and stages are still preserved accurately.
    const entries = log.entries();
    expect(entries.some((entry) => entry.stage === "handshake" && entry.code === "timeout")).toBe(
      true,
    );
    expect(entries.some((entry) => entry.stage === "rpc" && entry.code === "unavailable")).toBe(
      true,
    );
    expect(
      entries.some((entry) => entry.stage === "identity" && entry.code === "identity_changed"),
    ).toBe(true);
  });

  test("formats multiple socket targets with an English comma separator", () => {
    const log = new CoreLog(() => 1_700_000_000_000);
    log.unreachable(["/tmp/core/a.sock", "/tmp/core/b.sock"], new Error("connect failed"));
    const entries = log.entries();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.detail).toBe("/tmp/core/a.sock, /tmp/core/b.sock");
  });
});
