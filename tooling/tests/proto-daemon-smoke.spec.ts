import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  TERMINAL_RECORDS_VERSION,
  terminalDirectorySchema,
} from "../../contexts/terminals/src/contract.ts";
import {
  CoreHealthState,
  DOMAIN_CODES,
  RelayHealthState,
  isDaemonRpcError,
  StatusCode,
} from "../../packages/daemon-protocol/src/index.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { compiledSigo, runHostDaemon } from "./host-daemon-fixture.ts";
import { detectBinaryRuntime } from "./host-daemon-memory-benchmark-helpers.ts";
import { localOwnerFetch } from "./local-environment.ts";
import {
  connectProtoLocalDaemon,
  DEFAULT_PROTO_PROTOCOL_VERSIONS,
  isProtoTestBackend,
} from "./proto-backend/index.ts";
import { clientInstance, openRecordsChannel } from "./records-channel.ts";

async function requireRustProtoDaemon(): Promise<string> {
  const executable = compiledSigo();
  const runtime = await detectBinaryRuntime(executable);
  test.skip(
    runtime !== "rust" && !isProtoTestBackend(),
    "Requires Rust sigo executable (SIGO_TEST_CLI or target/release/sigo).",
  );
  return executable;
}

test("proto test-helper backend completes hello, status, diagnostics, and version rejection over Rust Unix socket mux", async () => {
  const executable = await requireRustProtoDaemon();
  const root = mkdtempSync("/tmp/sigo-proto-smoke-");
  const stateDir = join(root, "state");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    SIGO_STATE_DIR: stateDir,
    SIGO_PORT: "0",
    HC_SOCKET: join(root, "absent-core.sock"),
    SIGO_CORE_SOCKETS: "[]",
  };
  delete env.SIGO_RELAY_ORIGIN;

  const daemon = runHostDaemon(env, 15_000, false, executable);
  try {
    const origin = await daemon.origin;
    const client = await connectProtoLocalDaemon(stateDir);
    try {
      const hello = await client.hello();
      expect(hello.protocolVersion).toBe(DEFAULT_PROTO_PROTOCOL_VERSIONS[0]);
      expect(hello.daemon?.pid).toBe(daemon.pid);
      expect(hello.daemon?.environmentId).toBeTruthy();

      const status = await client.status();
      expect(status.linkState).toBe("not_linked");
      // Loopback workbench gateway was retired in ADR-0087 §8; local daemon communicates over `daemon.sock`.
      expect(origin).toMatch(/daemon\.sock$/);
      expect(status.workbenchOrigin).toBe("");
      expect(status.daemon?.pid).toBe(daemon.pid);

      const diagnostics = await client.diagnostics();
      expect(diagnostics.daemon?.pid).toBe(daemon.pid);
      expect(diagnostics.relay).toBe(RelayHealthState.UNCONFIGURED);
      expect(diagnostics.core?.state).not.toBe(CoreHealthState.REACHABLE);

      // A newer client gets a structured `update_daemon` trailer. Clients on protocol 1
      // through 7 get `update_client` before they can open a records stream.
      for (const { version, code } of [
        { version: 999, code: DOMAIN_CODES.UPDATE_DAEMON },
        { version: 1, code: DOMAIN_CODES.UPDATE_CLIENT },
        { version: 2, code: DOMAIN_CODES.UPDATE_CLIENT },
        { version: 3, code: DOMAIN_CODES.UPDATE_CLIENT },
        { version: 4, code: DOMAIN_CODES.UPDATE_CLIENT },
        { version: 5, code: DOMAIN_CODES.UPDATE_CLIENT },
        { version: 6, code: DOMAIN_CODES.UPDATE_CLIENT },
        { version: 7, code: DOMAIN_CODES.UPDATE_CLIENT },
      ]) {
        let rejected: unknown;
        try {
          await client.hello({ protocolVersions: [version] });
        } catch (error) {
          rejected = error;
        }
        expect(isDaemonRpcError(rejected)).toBe(true);
        if (isDaemonRpcError(rejected)) {
          expect(rejected.status).toBe(StatusCode.FAILED_PRECONDITION);
          expect(rejected.domainCode).toBe(code);
        }
      }
    } finally {
      client.close();
    }
  } finally {
    await cleanUp(
      () => daemon.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("proto test-helper backend drives local terminal records over Rust Unix socket mux against real herdr-core", async () => {
  const executable = await requireRustProtoDaemon();
  test.skip(
    !process.env.SIGO_TEST_HC,
    "Requires SIGO_TEST_HC (isolated real herdr-core) to verify local terminal records.",
  );

  const root = mkdtempSync("/tmp/sigo-proto-records-");
  const stateDir = join(root, "state");
  const core = await startCore(join(root, "core"), "proto-smoke");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    SIGO_STATE_DIR: stateDir,
    SIGO_PORT: "0",
    HC_SOCKET: core.socketPath,
    SIGO_CORE_SOCKETS: "[]",
  };
  delete env.SIGO_RELAY_ORIGIN;

  const daemon = runHostDaemon(env, 15_000, false, executable);
  try {
    const origin = await daemon.origin;

    // Exercise the protocol-agnostic Helper API (`localOwnerFetch` + `openRecordsChannel`).
    const owner = await localOwnerFetch(stateDir, origin);
    const diagRes = await owner("/api/diagnostics");
    expect(diagRes.status).toBe(200);
    const diagBody = (await diagRes.json()) as { core?: { state?: string } };
    expect(diagBody.core?.state).toBe("reachable");

    const dirRes = await owner("/api/terminals");
    expect(dirRes.status).toBe(200);
    const directory = terminalDirectorySchema.parse(await dirRes.json());
    const coreId = directory.cores[0]?.coreId;
    expect(coreId).toBeTruthy();

    const channel = await openRecordsChannel(origin, owner.cookie);
    try {
      const reference = {
        environmentId: directory.environmentId,
        coreId: coreId!,
        terminalId: "t7",
      };
      channel.send({
        kind: "mount",
        mountId: 1,
        clientInstance,
        visible: true,
        grid: { cols: 80, rows: 24 },
        reference,
        resume: {},
      });

      await expect
        .poll(() => channel.records.find((record) => record.kind === "hello"), { timeout: 10_000 })
        .toMatchObject({ kind: "hello", version: TERMINAL_RECORDS_VERSION });
      await expect
        .poll(() => channel.output(1).toString("utf8"), { timeout: 10_000 })
        .toContain("KEYS[");

      const beforeProbe = await core.probe();
      channel.send({ kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 });
      const control = await channel.control(1, 1);
      expect(control.take).toBe("taken");
      expect(control.owner).toBe("self");

      channel.send({
        kind: "input",
        mountId: 1,
        epoch: control.epoch,
        seq: 1,
        data: Buffer.from("P", "ascii"),
      });
      await expect
        .poll(
          () =>
            channel.records.find(
              (record) =>
                record.kind === "input_receipt" && record.mountId === 1 && record.seq === 1,
            ),
          { timeout: 10_000 },
        )
        .toMatchObject({ kind: "input_receipt", result: "accepted" });

      // Independent ground truth from probe.sock: exact lowercase hex byte `50` ('P') and unchanged PTY PID.
      await expect
        .poll(async () => (await core.probe()).keys, { timeout: 10_000 })
        .toBe(`${beforeProbe.keys}50`);
      expect((await core.probe()).pid).toBe(beforeProbe.pid);
    } finally {
      channel.close();
    }
  } finally {
    await cleanUp(
      () => daemon.stop(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
