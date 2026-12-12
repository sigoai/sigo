import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { startProtocolSocket } from "../../apps/host-daemon/src/protocol-socket.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { compiledSigo, runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

test("compiled API validates input before connecting and keeps supplied values out of errors", () => {
  const root = mkdtempSync("/tmp/sigo-api-");
  try {
    const env = { PATH: process.env.PATH, HOME: root, SIGO_STATE_DIR: join(root, "state") };
    const request = (procedure: string, body: string) =>
      runSigoCapture(env, ["api", procedure, "--json"], body);
    const inputs = [
      ["ownerDevice", '{"action":"list","secret":"private-input"}'],
      ["ownerDevice", '{"action":"list","private-input"'],
      ["ownerDevice", " ".repeat(65_537)],
      [
        "remoteComputer",
        '{"computer":"example","command":{"action":"connect"},"service":"private-input"}',
      ],
      ["resolveOperationApproval", '{"requestId":"private-input"}'],
    ] as const;
    for (const [procedure, body] of inputs) {
      const result = request(procedure, body);
      expect(result.code, result.output).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        schemaVersion: 1,
        type: "error",
        error: { code: "usage" },
      });
      expect(result.output).not.toContain("private-input");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("compiled API uses the authenticated native daemon and streams validated records", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  const root = mkdtempSync("/tmp/sigo-api-live-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    core = await startCore(join(root, "core"), "api-probe");
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      HC_SOCKET: core.socketPath,
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_PORT: "0",
    };
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    const request = (procedure: string, body = "") =>
      runSigoCapture(env, ["api", procedure, "--json"], body);
    const status = request("status");
    expect(status.code, status.output).toBe(0);
    expect(JSON.parse(status.stdout)).toMatchObject({
      schemaVersion: 1,
      type: "api_result",
      procedure: "status",
      result: { host: "cli", pid: daemon.pid },
    });
    const workbench = request("ownerWorkbench", '{"kind":"catalog"}');
    expect(workbench.code, workbench.output).toBe(0);
    expect(JSON.parse(workbench.stdout)).toMatchObject({
      schemaVersion: 1,
      type: "api_result",
      procedure: "ownerWorkbench",
      result: { kind: "catalog", targets: [expect.anything()] },
    });
    const { result: catalog } = z
      .object({
        result: z.object({
          environmentId: z.string(),
          targets: z.array(
            z.object({
              id: z.string(),
              terminals: z.array(z.object({ name: z.string(), address: z.string() })),
            }),
          ),
        }),
      })
      .parse(JSON.parse(workbench.stdout));
    const target = catalog.targets[0];
    const terminal = target?.terminals.find(({ name }) => name === "api-probe");
    if (!target || !terminal) throw new Error("The isolated terminal is missing from the catalog.");
    const executed = request(
      "terminalWrite",
      JSON.stringify({
        scope: "owner",
        operation: {
          action: "exec",
          reference: {
            environmentId: catalog.environmentId,
            coreId: target.id,
            address: terminal.address,
          },
          argv: ["/bin/sh", "-c", "printf '%s' compiled-api-output; exit 12"],
        },
      }),
    );
    expect(executed.code, executed.output).toBe(12);
    expect(JSON.parse(executed.stdout)).toMatchObject({
      schemaVersion: 1,
      type: "api_result",
      procedure: "terminalWrite",
      result: { kind: "executed", stdout: "Y29tcGlsZWQtYXBpLW91dHB1dA==", exitCode: 12 },
    });
    const diagnostics = request("diagnostics");
    expect(diagnostics.code, diagnostics.output).toBe(0);
    expect(JSON.parse(diagnostics.stdout)).toMatchObject({
      schemaVersion: 1,
      type: "api_result",
      procedure: "diagnostics",
      result: { core: { state: "reachable" } },
    });
    const devices = request("ownerDevice", '{"action":"list"}');
    expect(devices.code, devices.output).toBe(0);
    expect(JSON.parse(devices.stdout)).toMatchObject({
      schemaVersion: 1,
      type: "api_result",
      procedure: "ownerDevice",
      result: { kind: "devices", state: { approvals: [], devices: [] } },
    });
    const unconfirmed = request("ownerDevice", '{"action":"policy","policy":"trust"}');
    expect(unconfirmed.code, unconfirmed.output).toBe(2);
    const agent = request("agentCommand", '{"scope":"owner","operation":{"action":"list"}}');
    expect(agent.code, agent.output).toBe(0);
    expect(JSON.parse(agent.stdout)).toEqual({
      schemaVersion: 1,
      type: "api_result",
      procedure: "agentCommand",
      result: { kind: "listed" },
    });
  } finally {
    await cleanUp(
      () => daemon?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("compiled API rejects a malformed native response without printing its fields", async () => {
  const state = mkdtempSync("/tmp/sigo-api-schema-");
  let stop: (() => Promise<void>) | undefined;
  try {
    stop = await startProtocolSocket(
      state,
      { protocolVersion: [1], appVersion: "1.0.0", features: [] },
      { host: "cli", pid: -1, startedAt: Date.now() },
    );
    const child = spawn(compiledSigo(), ["api", "status", "--json"], {
      env: { HOME: state, SIGO_STATE_DIR: state, PATH: process.env.PATH },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000,
    });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    const [code] = await once(child, "close");
    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toMatchObject({
      schemaVersion: 1,
      type: "error",
      error: { code: "failed" },
    });
    expect(stdout).not.toContain('"pid"');
    expect(stdout).not.toContain("-1");
  } finally {
    await cleanUp(
      () => stop?.(),
      () => rmSync(state, { recursive: true, force: true }),
    );
  }
});
