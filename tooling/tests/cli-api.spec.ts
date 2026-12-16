import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer as createNetServer, type Socket } from "node:net";
import { dirname, join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  decodeOpenHeader,
  encodeTrailerFrame,
  FRAME_MESSAGE,
  StatusCode,
} from "../../packages/daemon-protocol/src/index.ts";
import { openLocalSession } from "../../packages/secure-channel/src/index.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import {
  compiledSigo,
  runHostDaemon,
  runSigoCapture,
  rustDaemonSocketPath,
} from "./host-daemon-fixture.ts";
import { attachUnixSocketCarrier } from "./proto-backend/unix-socket-carrier.ts";

const isRustCli = Boolean(process.env.SIGO_TEST_CLI);

async function startFakeProtoServer(
  socketPath: string,
  handler: (method: string) => {
    payloads?: Uint8Array[];
    trailer: {
      status: StatusCode;
      domainCode?: string;
      message?: string;
      details?: Record<string, string>;
    };
  },
): Promise<() => Promise<void>> {
  mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
  chmodSync(dirname(socketPath), 0o700);
  rmSync(socketPath, { force: true });

  const sockets = new Set<Socket>();
  const server = createNetServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const carrier = attachUnixSocketCarrier(socket);
    void openLocalSession(carrier, "responder").then((session) => {
      session.onStream((stream) => {
        void (async () => {
          try {
            const header = decodeOpenHeader(stream.options.metadata);
            // Drain incoming client request frames until half-close.
            for await (const _chunk of stream.messages) {
              // Discard request bytes in fake server.
            }
            const reply = handler(header.method);
            for (const payload of reply.payloads ?? []) {
              const frame = new Uint8Array(1 + payload.byteLength);
              frame[0] = FRAME_MESSAGE;
              frame.set(payload, 1);
              await stream.send(frame);
            }
            await stream.send(
              encodeTrailerFrame({
                status: reply.trailer.status,
                domainCode: reply.trailer.domainCode ?? "",
                message: reply.trailer.message ?? "",
                details: { ...reply.trailer.details },
              }),
            );
            stream.close();
          } catch {
            stream.reset();
          }
        })();
      });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });
  chmodSync(socketPath, 0o600);

  return async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(socketPath, { force: true });
  };
}

test("compiled API validates input before connecting and keeps supplied values out of errors", () => {
  const root = mkdtempSync("/tmp/sigo-api-");
  try {
    const env = { PATH: process.env.PATH, HOME: root, SIGO_STATE_DIR: join(root, "state") };
    const request = (procedure: string, body: string) =>
      runSigoCapture(env, ["api", procedure, "--json"], body);
    const inputs: readonly (readonly [string, string])[] = [
      ["ownerDevice", '{"action":"list","secret":"private-input"}'],
      ["ownerDevice", '{"action":"list","private-input"'],
      ["ownerDevice", " ".repeat(65_537)],
      [
        "remoteComputer",
        '{"computer":"example","command":{"action":"connect"},"service":"private-input"}',
      ],
      ["resolveOperationApproval", '{"requestId":"private-input"}'],
      ...(isRustCli
        ? ([
            ["/sigo.terminals.v1.WorkbenchService/ReadScreen", '{"secret":"private-input"}'],
            ["/sigo.terminals.v1.WorkbenchService/ReadScreen", '{"lines":"private-input"}'],
          ] as const)
        : []),
    ];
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
    const request = (procedure: string, body = "", extraArgs: string[] = []) =>
      runSigoCapture(env, ["api", procedure, ...extraArgs, "--json"], body);

    if (isRustCli) {
      const status = request("/sigo.environment.v1.EnvironmentService/Status");
      expect(status.code, status.output).toBe(0);
      expect(JSON.parse(status.stdout)).toMatchObject({
        schemaVersion: 1,
        type: "api_result",
        procedure: "/sigo.environment.v1.EnvironmentService/Status",
        result: { daemon: { host: "cli", pid: daemon.pid } },
      });

      const shortStatus = request("EnvironmentService/Status");
      expect(shortStatus.code, shortStatus.output).toBe(0);
      expect(JSON.parse(shortStatus.stdout)).toMatchObject({
        schemaVersion: 1,
        type: "api_result",
        procedure: "EnvironmentService/Status",
        result: { daemon: { host: "cli", pid: daemon.pid } },
      });

      const workbench = request("/sigo.terminals.v1.WorkbenchService/GetCatalog", "{}");
      expect(workbench.code, workbench.output).toBe(0);
      expect(JSON.parse(workbench.stdout)).toMatchObject({
        schemaVersion: 1,
        type: "api_result",
        procedure: "/sigo.terminals.v1.WorkbenchService/GetCatalog",
        result: { targets: [expect.anything()] },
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
      if (!target || !terminal)
        throw new Error("The isolated terminal is missing from the catalog.");

      const screenReply = request(
        "/sigo.terminals.v1.WorkbenchService/ReadScreen",
        JSON.stringify({
          reference: {
            environmentId: catalog.environmentId,
            coreId: target.id,
            address: terminal.address,
          },
          lines: 0,
        }),
      );
      expect(screenReply.code, screenReply.output).toBe(0);
      expect(JSON.parse(screenReply.stdout)).toMatchObject({
        schemaVersion: 1,
        type: "api_result",
        procedure: "/sigo.terminals.v1.WorkbenchService/ReadScreen",
        result: { text: expect.any(String) },
      });

      const execBody = JSON.stringify({
        reference: {
          environmentId: catalog.environmentId,
          coreId: target.id,
          address: terminal.address,
        },
        argv: ["/bin/sh", "-c", "printf '%s' compiled-api-output; exit 12"],
        timeoutSeconds: 10,
      });
      const unconfirmedExec = request("/sigo.terminal.v1.TerminalService/ExecProgram", execBody);
      expect(unconfirmedExec.code, unconfirmedExec.output).toBe(2);
      expect(JSON.parse(unconfirmedExec.stdout)).toMatchObject({
        schemaVersion: 1,
        type: "error",
        error: { code: "usage" },
      });

      const executed = request("/sigo.terminal.v1.TerminalService/ExecProgram", execBody, [
        "--yes",
      ]);
      expect(executed.code, executed.output).toBe(0);
      expect(JSON.parse(executed.stdout)).toMatchObject({
        schemaVersion: 1,
        type: "api_result",
        procedure: "/sigo.terminal.v1.TerminalService/ExecProgram",
        result: {
          stdout: "Y29tcGlsZWQtYXBpLW91dHB1dA==",
          hasExitCode: true,
          exitCode: 12,
        },
      });

      const diagnostics = request("/sigo.environment.v1.EnvironmentService/Diagnostics");
      expect(diagnostics.code, diagnostics.output).toBe(0);
      expect(JSON.parse(diagnostics.stdout)).toMatchObject({
        schemaVersion: 1,
        type: "api_result",
        procedure: "/sigo.environment.v1.EnvironmentService/Diagnostics",
        result: { core: { state: "CORE_HEALTH_STATE_REACHABLE" } },
      });

      const devices = request("/sigo.environment.v1.ComputerService/ListLocalDevices");
      expect(devices.code, devices.output).toBe(0);
      expect(JSON.parse(devices.stdout)).toMatchObject({
        schemaVersion: 1,
        type: "api_result",
        procedure: "/sigo.environment.v1.ComputerService/ListLocalDevices",
        result: { devices: [] },
      });

      const unconfirmedMutate = request(
        "/sigo.environment.v1.ComputerService/MutateComputer",
        '{"action":"rename","name":"renamed"}',
      );
      expect(unconfirmedMutate.code, unconfirmedMutate.output).toBe(2);

      const agents = request("/sigo.terminals.v1.AgentService/ListAgents");
      expect(agents.code, agents.output).toBe(0);
      expect(JSON.parse(agents.stdout)).toMatchObject({
        schemaVersion: 1,
        type: "api_result",
        procedure: "/sigo.terminals.v1.AgentService/ListAgents",
        result: { entries: [] },
      });

      const unconfirmedStop = request("/sigo.terminals.v1.AgentService/StopAgent", "{}");
      expect(unconfirmedStop.code, unconfirmedStop.output).toBe(2);
      return;
    }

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
  test.skip(!isRustCli, "Fake proto server malformed-response check requires SIGO_TEST_CLI.");
  const state = mkdtempSync("/tmp/sigo-api-schema-");
  const socket = rustDaemonSocketPath(state);
  let stop: (() => Promise<void>) | undefined;
  try {
    // Field 2 (link_state = "secret-leaked-value") followed by field 1 (daemon) with invalid
    // wire type (varint 0x08 instead of length-delimited) and a truncated varint (0xff, 0xff).
    const leaked = Buffer.from("secret-leaked-value", "utf8");
    const malformedPayload = Buffer.concat([
      Buffer.from([0x12, leaked.length]),
      leaked,
      Buffer.from([0x08, 0xff, 0xff]),
    ]);
    stop = await startFakeProtoServer(socket, () => ({
      payloads: [malformedPayload],
      trailer: { status: StatusCode.OK },
    }));
    const child = spawn(
      compiledSigo(),
      ["api", "/sigo.environment.v1.EnvironmentService/Status", "--json"],
      {
        env: { HOME: state, SIGO_STATE_DIR: state, PATH: process.env.PATH },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 10_000,
      },
    );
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
    expect(stdout).not.toContain("secret-leaked-value");
    expect(stdout).not.toContain('"pid"');
    expect(stdout).not.toContain("-1");
  } finally {
    await cleanUp(
      () => stop?.(),
      () => rmSync(state, { recursive: true, force: true }),
    );
  }
});

test("compiled API maps structured proto trailers to stable ADR-0063 exit codes", async () => {
  test.skip(!isRustCli, "Fake proto server trailer mapping check requires SIGO_TEST_CLI.");
  const state = mkdtempSync("/tmp/sigo-api-trailer-");
  const socket = rustDaemonSocketPath(state);
  let stop: (() => Promise<void>) | undefined;
  try {
    let nextTrailer: {
      status: StatusCode;
      domainCode?: string;
      message?: string;
      details?: Record<string, string>;
    } = { status: StatusCode.OK };

    stop = await startFakeProtoServer(socket, () => ({ trailer: nextTrailer }));

    const runCase = async (
      trailer: typeof nextTrailer,
      expectedExit: number,
      expectedCode: string,
      expectedRequestId?: string,
    ) => {
      nextTrailer = trailer;
      const child = spawn(
        compiledSigo(),
        ["api", "/sigo.environment.v1.EnvironmentService/Status", "--json"],
        {
          env: { HOME: state, SIGO_STATE_DIR: state, PATH: process.env.PATH },
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 10_000,
        },
      );
      let stdout = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
      });
      const [code] = await once(child, "close");
      expect(code, stdout).toBe(expectedExit);
      expect(JSON.parse(stdout)).toMatchObject({
        schemaVersion: 1,
        type: "error",
        error: {
          code: expectedCode,
          ...(expectedRequestId ? { requestId: expectedRequestId } : {}),
        },
      });
    };

    await runCase(
      {
        status: StatusCode.PERMISSION_DENIED,
        domainCode: "approval_required",
        message: "Approval required.",
        details: { request_id: "req-77" },
      },
      6,
      "approval_required",
      "req-77",
    );
    await runCase(
      {
        status: StatusCode.UNAVAILABLE,
        domainCode: "core_unavailable",
        message: "Core offline.",
      },
      5,
      "computer_offline",
    );
    await runCase(
      { status: StatusCode.DEADLINE_EXCEEDED, message: "Timed out." },
      9,
      "wait_timeout",
    );
    await runCase(
      { status: StatusCode.CONFLICT, message: "Version mismatch." },
      8,
      "document_conflict",
    );
    await runCase({ status: StatusCode.INVALID_ARGUMENT, message: "Invalid input." }, 2, "usage");
  } finally {
    await cleanUp(
      () => stop?.(),
      () => rmSync(state, { recursive: true, force: true }),
    );
  }
});
