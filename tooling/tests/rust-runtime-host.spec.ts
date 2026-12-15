import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  BOT_CONVERSATION_VERSION_MISMATCH,
  createBotResponseSchema,
  deleteBotResponseSchema,
  getBotDocumentResponseSchema,
  getBotResponseSchema,
  listBotsResponseSchema,
  saveBotDocumentResponseSchema,
  updateBotResponseSchema,
} from "../../contexts/bots/src/contract.ts";
import {
  TERMINAL_RECORDS_VERSION,
  terminalDirectorySchema,
} from "../../contexts/terminals/src/contract.ts";
import { DegradedCapabilityCode } from "../../packages/daemon-protocol/src/index.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { compiledSigo, runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";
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

function runtimeChildPids(daemonPid: number): number[] {
  const out = execFileSync("ps", ["-o", "pid=,ppid=,command=", "-ax"], { encoding: "utf8" });
  const pids: number[] = [];
  for (const line of out.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^(\d+)\s+(\d+)\s+(.*)$/.exec(trimmed);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const cmd = match[3] ?? "";
    if (ppid === daemonPid && cmd.includes("--internal-runtime")) {
      pids.push(pid);
    }
  }
  return pids;
}

test("unconfigured Computer never spawns Runtime, then wakes on demand for Bots CRUD and Materials, exits on idle, and preserves state", async () => {
  const executable = await requireRustProtoDaemon();
  const root = mkdtempSync("/tmp/sigo-rust-runtime-");
  const stateDir = join(root, "state");
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    SIGO_STATE_DIR: stateDir,
    SIGO_PORT: "0",
    HC_SOCKET: join(root, "absent-core.sock"),
    SIGO_CORE_SOCKETS: "[]",
    SIGO_RUNTIME_IDLE_MS: "1000",
  };
  delete env.SIGO_RELAY_ORIGIN;

  const previousProtocol = process.env.SIGO_TEST_DAEMON_PROTOCOL;
  const daemon = runHostDaemon(env, 15_000, false, executable);
  try {
    const origin = await daemon.origin;
    const daemonPid = daemon.pid;
    if (daemonPid === undefined) throw new Error("Missing daemon PID.");
    process.env.SIGO_TEST_DAEMON_PROTOCOL = "proto";

    // 1. ADR-0072 zero-boot check: zero Runtime processes spawned across a full idle window.
    for (let i = 0; i < 6; i += 1) {
      expect(runtimeChildPids(daemonPid)).toEqual([]);
      expect(existsSync(join(stateDir, "bots.sqlite"))).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    const owner = await localOwnerFetch(stateDir, origin);

    // 2. First Bots request wakes Runtime on demand.
    const emptyListRes = await owner("/api/bots", {});
    expect(emptyListRes.status).toBe(200);
    const emptyList = listBotsResponseSchema.parse(await emptyListRes.json());
    expect(emptyList.bots).toEqual([]);
    const initialPids = runtimeChildPids(daemonPid);
    expect(initialPids).toHaveLength(1);
    const firstPid = initialPids[0]!;

    // 3. Create Bot, check GetBot version mismatch + success, UpdateBot, and Materials Get/Save.
    const createdRes = await owner("/api/bots/create", {
      name: "Sentinel",
      preset: "blank",
      avatar: { seed: 3, tone: 2 },
      responsibility: "Guard CI",
      imports: { memory: "# Memory\n\n- Seed note\n" },
    });
    expect(createdRes.status).toBe(200);
    const created = createBotResponseSchema.parse(await createdRes.json());
    const botId = created.bot.id;
    expect(created.bot.memoryNoteCount).toBe(1);
    expect(created.documents).toHaveLength(2);

    const badVerRes = await owner("/api/bots/get", { botId, protocolVersion: 99 });
    expect(badVerRes.status).toBe(409);
    expect(await badVerRes.json()).toEqual({ error: BOT_CONVERSATION_VERSION_MISMATCH });

    const fetchedRes = await owner("/api/bots/get", {
      botId,
      protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
    });
    expect(fetchedRes.status).toBe(200);
    const fetched = getBotResponseSchema.parse(await fetchedRes.json());
    expect(fetched.bot.name).toBe("Sentinel");

    const pausedRes = await owner("/api/bots/update", { botId, action: "pause" });
    expect(pausedRes.status).toBe(200);
    expect(updateBotResponseSchema.parse(await pausedRes.json()).bot.status).toBe("paused");

    const renamedRes = await owner("/api/bots/update", {
      botId,
      action: "rename",
      name: "Sentinel Prime",
    });
    expect(renamedRes.status).toBe(200);
    expect(updateBotResponseSchema.parse(await renamedRes.json()).bot.name).toBe("Sentinel Prime");

    const savedDocRes = await owner("/api/bots/documents/save", {
      botId,
      kind: "memory",
      content: "# Memory\n\n- First\n- Second\n",
    });
    expect(savedDocRes.status).toBe(200);
    const savedDoc = saveBotDocumentResponseSchema.parse(await savedDocRes.json());
    expect(savedDoc.bot.memoryNoteCount).toBe(2);

    // 4. Runtime auto-exits after the configured 1000 ms idle window.
    await expect.poll(() => runtimeChildPids(daemonPid), { timeout: 10_000 }).toEqual([]);

    // 5. Subsequent Materials read wakes a new Runtime PID and reads persisted content.
    const docRes = await owner("/api/bots/documents/get", { botId, kind: "memory" });
    expect(docRes.status).toBe(200);
    const doc = getBotDocumentResponseSchema.parse(await docRes.json());
    expect(doc.document.content).toContain("Second");
    const secondPids = runtimeChildPids(daemonPid);
    expect(secondPids).toHaveLength(1);
    expect(secondPids[0]).not.toBe(firstPid);

    // 6. Delete Bot cleans up state.
    const delRes = await owner("/api/bots/delete", { botId });
    expect(delRes.status).toBe(200);
    expect(deleteBotResponseSchema.parse(await delRes.json())).toEqual({ deleted: true, botId });

    const missingRes = await owner("/api/bots/get", {
      botId,
      protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
    });
    expect(missingRes.status).toBe(404);
    expect(await missingRes.json()).toEqual({ error: "bot_not_found" });
  } finally {
    if (previousProtocol === undefined) delete process.env.SIGO_TEST_DAEMON_PROTOCOL;
    else process.env.SIGO_TEST_DAEMON_PROTOCOL = previousProtocol;
    await cleanUp(
      () => daemon.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("unavailable Runtime returns structured runtime_unavailable and surfaces degraded in hello and sigo doctor", async () => {
  const executable = await requireRustProtoDaemon();
  const root = mkdtempSync("/tmp/sigo-rust-runtime-unavail-");
  const stateDir = join(root, "state");
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    SIGO_STATE_DIR: stateDir,
    SIGO_PORT: "0",
    HC_SOCKET: join(root, "absent-core.sock"),
    SIGO_CORE_SOCKETS: "[]",
    SIGO_RUNTIME_EXECUTABLE: join(root, "does-not-exist-runtime"),
    SIGO_RUNTIME_RETRY_BASE_MS: "200",
  };
  delete env.SIGO_RELAY_ORIGIN;

  const previousProtocol = process.env.SIGO_TEST_DAEMON_PROTOCOL;
  const daemon = runHostDaemon(env, 15_000, false, executable);
  try {
    const origin = await daemon.origin;
    process.env.SIGO_TEST_DAEMON_PROTOCOL = "proto";

    const owner = await localOwnerFetch(stateDir, origin);
    const failed = await owner("/api/bots", {});
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({ error: "runtime_unavailable" });

    const client = await connectProtoLocalDaemon(stateDir);
    try {
      const hello = await client.hello();
      const degraded = hello.degraded.find((item) => item.module === "runtime_host");
      expect(degraded?.code).toBe(DegradedCapabilityCode.RUNTIME_UNAVAILABLE);
    } finally {
      client.close();
    }

    const doctor = runSigoCapture(env, ["doctor", "--offline", "--json"], executable);
    expect(doctor.code).toBe(1);
    const parsed = z
      .object({
        checks: z.array(z.object({ id: z.string(), status: z.string(), code: z.string() })),
      })
      .parse(JSON.parse(doctor.stdout));
    const checks = Object.fromEntries(parsed.checks.map((c) => [c.id, c]));
    expect(checks.daemon).toMatchObject({ status: "pass", code: "running" });
    expect(checks.runtime_host).toMatchObject({ status: "fail", code: "runtime_unavailable" });
  } finally {
    if (previousProtocol === undefined) delete process.env.SIGO_TEST_DAEMON_PROTOCOL;
    else process.env.SIGO_TEST_DAEMON_PROTOCOL = previousProtocol;
    await cleanUp(
      () => daemon.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("SIGKILLing Runtime leaves live attached local terminal output byte-for-byte intact against real herdr-core", async () => {
  const executable = await requireRustProtoDaemon();
  test.skip(
    !process.env.SIGO_TEST_HC,
    "Requires SIGO_TEST_HC (isolated real herdr-core) to verify crash isolation.",
  );

  const root = mkdtempSync("/tmp/sigo-rust-runtime-crash-");
  const stateDir = join(root, "state");
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const core = await startCore(join(root, "core"), "rt-crash-iso");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    SIGO_STATE_DIR: stateDir,
    SIGO_PORT: "0",
    HC_SOCKET: core.socketPath,
    SIGO_CORE_SOCKETS: "[]",
    SIGO_RUNTIME_IDLE_MS: "30000",
  };
  delete env.SIGO_RELAY_ORIGIN;

  const previousProtocol = process.env.SIGO_TEST_DAEMON_PROTOCOL;
  const daemon = runHostDaemon(env, 15_000, false, executable);
  try {
    const origin = await daemon.origin;
    const daemonPid = daemon.pid;
    if (daemonPid === undefined) throw new Error("Missing daemon PID.");
    process.env.SIGO_TEST_DAEMON_PROTOCOL = "proto";

    const owner = await localOwnerFetch(stateDir, origin);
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
        .poll(() => channel.records.find((r) => r.kind === "hello"), { timeout: 10_000 })
        .toMatchObject({ kind: "hello", version: TERMINAL_RECORDS_VERSION });

      const beforeProbe = await core.probe();
      channel.send({ kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 });
      const control = await channel.control(1, 1);
      expect(control.take).toBe("taken");

      // Wake Runtime while live terminal is attached.
      expect((await owner("/api/bots", {})).status).toBe(200);
      const pidsBefore = runtimeChildPids(daemonPid);
      expect(pidsBefore).toHaveLength(1);
      const killedPid = pidsBefore[0]!;

      // Send byte 1 ('A') before SIGKILL, SIGKILL Runtime, send byte 2 ('B') immediately after.
      channel.send({
        kind: "input",
        mountId: 1,
        epoch: control.epoch,
        seq: 1,
        data: Buffer.from("A", "ascii"),
      });
      process.kill(killedPid, "SIGKILL");
      channel.send({
        kind: "input",
        mountId: 1,
        epoch: control.epoch,
        seq: 2,
        data: Buffer.from("B", "ascii"),
      });

      await expect
        .poll(async () => (await core.probe()).keys, { timeout: 10_000 })
        .toBe(`${beforeProbe.keys}4142`);
      expect((await core.probe()).pid).toBe(beforeProbe.pid);

      // Next Bots RPC restarts Runtime cleanly under a new PID.
      const recovered = await owner("/api/bots/create", {
        name: "AfterCrash",
        preset: "blank",
        avatar: { seed: 1, tone: 1 },
      });
      expect(recovered.status).toBe(200);
      const pidsAfter = runtimeChildPids(daemonPid);
      expect(pidsAfter).toHaveLength(1);
      expect(pidsAfter[0]).not.toBe(killedPid);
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
