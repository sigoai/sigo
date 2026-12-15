import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  TERMINAL_RECORDS_VERSION,
  terminalDirectorySchema,
} from "../../contexts/terminals/src/contract.ts";
import { CoreHealthState, RelayHealthState } from "../../packages/daemon-protocol/src/gen/index.ts";
import {
  isDaemonRpcError,
  StatusCode,
  UPDATE_DAEMON_DOMAIN_CODE,
} from "../../packages/daemon-protocol/src/index.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { compiledSigo, runHostDaemon } from "./host-daemon-fixture.ts";
import { detectBinaryRuntime } from "./host-daemon-memory-benchmark-helpers.ts";
import { localOwnerFetch } from "./local-environment.ts";
import { connectProtoLocalDaemon, isProtoTestBackend } from "./proto-backend/index.ts";
import { openRecordsChannel } from "./records-channel.ts";

async function requireRustProtoDaemon(): Promise<string> {
  const executable = compiledSigo();
  const runtime = await detectBinaryRuntime(executable);
  test.skip(
    runtime !== "rust" && !isProtoTestBackend(),
    "Requires Rust sigo executable (SIGO_TEST_CLI=target/release/sigo) or SIGO_TEST_DAEMON_PROTOCOL=proto.",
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
      expect(hello.protocolVersion).toBe(1);
      expect(hello.daemon?.pid).toBe(daemon.pid);
      expect(hello.daemon?.environmentId).toBeTruthy();

      const status = await client.status();
      expect(status.linkState).toBe("not_linked");
      expect(status.workbenchOrigin).toBe(origin);
      expect(status.daemon?.pid).toBe(daemon.pid);

      const diagnostics = await client.diagnostics();
      expect(diagnostics.daemon?.pid).toBe(daemon.pid);
      expect(diagnostics.relay).toBe(RelayHealthState.UNCONFIGURED);
      expect(diagnostics.core?.state).not.toBe(CoreHealthState.REACHABLE);

      // Client asking for newer protocol version 999 gets structured `update_daemon` trailer.
      let rejected: unknown;
      try {
        await client.hello({ protocolVersions: [999] });
      } catch (error) {
        rejected = error;
      }
      expect(isDaemonRpcError(rejected)).toBe(true);
      if (isDaemonRpcError(rejected)) {
        expect(rejected.status).toBe(StatusCode.FAILED_PRECONDITION);
        expect(rejected.domainCode).toBe(UPDATE_DAEMON_DOMAIN_CODE);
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

test("proto test-helper backend drives local terminal records rev 7 over Rust Unix socket mux against real herdr-core", async () => {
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

  const previousProtocol = process.env.SIGO_TEST_DAEMON_PROTOCOL;
  const daemon = runHostDaemon(env, 15_000, false, executable);
  try {
    const origin = await daemon.origin;
    process.env.SIGO_TEST_DAEMON_PROTOCOL = "proto";

    // Exercise the protocol-agnostic Helper API (`localOwnerFetch` + `openRecordsChannel`) under proto mode.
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
        address: "t7",
      };
      channel.send({ kind: "mount", mountId: 1, visible: true, reference, resume: {} });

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
    if (previousProtocol === undefined) delete process.env.SIGO_TEST_DAEMON_PROTOCOL;
    else process.env.SIGO_TEST_DAEMON_PROTOCOL = previousProtocol;
    await cleanUp(
      () => daemon.stop(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
