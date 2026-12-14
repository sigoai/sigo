import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, startCore } from "./core-fixture.ts";
import { runHostDaemon, runSigoCapture, startSigoCapture } from "./host-daemon-fixture.ts";
import { withComputers } from "./remote-computer-fixture.ts";
import { activeWorkerPids } from "./worker-upgrade-fixture.ts";

test("compiled local Agent discovery and an admitted wait run in the converged resident daemon", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  test.setTimeout(45_000);
  const root = mkdtempSync("/tmp/sigo-agent-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    core = await startCore(join(root, "core"), "local-agent", undefined, {
      probeReportsAgent: true,
    });
    const home = join(root, "local");
    mkdirSync(home, { mode: 0o700 });
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      HC_SOCKET: core.socketPath,
      SIGO_STATE_DIR: join(home, "state"),
      SIGO_PORT: "0",
    };
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    await expect
      .poll(() => {
        const listed = runSigoCapture(env, ["agent", "list", "--json"]);
        expect(listed.code, listed.output).toBe(0);
        return JSON.parse(listed.stdout) as unknown;
      })
      .toMatchObject({
        type: "agent_list",
        agents: [expect.objectContaining({ state: "In progress" })],
      });
    const listed = runSigoCapture(env, ["agent", "list", "--json"]);
    const target = agentListSchema.parse(JSON.parse(listed.stdout)).agents[0];
    if (!target || !daemon.pid) throw new Error("The isolated Agent and daemon must be live.");
    const activeDaemon = daemon;
    const waiting = startSigoCapture(env, [
      "agent",
      "wait",
      target.selector,
      "--until",
      "done",
      "--timeout",
      "4",
      "--json",
    ]);
    try {
      await expect.poll(waiting.stdout).toContain('"state":"In progress"');
      // Converged single-resident-process topology (ADR-0067, SIGO-769): Agent discovery and wait
      // run inside the resident Host daemon without spawning companion or on-demand Runtime workers.
      expect(activeWorkerPids(activeDaemon.output(), "Streams")).toEqual([]);
      expect(activeWorkerPids(activeDaemon.output(), "Access")).toEqual([]);
      expect(activeWorkerPids(activeDaemon.output(), "Relay")).toEqual([]);
      expect(activeWorkerPids(activeDaemon.output(), "Replica")).toEqual([]);
      expect(activeWorkerPids(activeDaemon.output(), "Runtime")).toEqual([]);
      const result = await waiting.exit;
      expect(result.code, result.output).toBe(9);
      expect(result.stdout).toContain('"code":"wait_timeout"');
    } finally {
      waiting.stop();
      await waiting.exit;
    }
  } finally {
    await cleanUp(
      () => daemon?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

const PROBE = String.raw`
import base64, os, sys, tty
def encoded(value): return base64.b64encode(value.encode()).decode()
def report(fields): print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)
title, receipt = sys.argv[1:]
tty.setraw(sys.stdin.fileno())
report('state=working:app=claude-code:title=' + encoded(title))
line = b''
while True:
    char = os.read(sys.stdin.fileno(), 1)
    if not char: break
    if char == b'\x1b':
        report('state=idle:app=claude-code:title=' + encoded(title))
        continue
    if char not in (b'\r', b'\n'):
        line += char
        continue
    message = line.decode()
    line = b''
    if message == 'request':
        report('state=blocked:app=claude-code:kind=question:title=' + encoded(title) + ':msg=' + encoded('继续吗？'))
    elif message == 'start':
        report('state=working:app=claude-code:title=' + encoded(title))
    elif message:
        with open(receipt, 'a') as file: file.write(message + '\n')
        report('state=done:app=claude-code:title=' + encoded(title))
`;

const launchSchema = z.object({ address: z.string() });
const terminalSchema = z.object({
  state: z.string(),
  cols: z.number(),
  rows: z.number(),
  status: z.object({ state: z.string() }).nullable(),
});
const deviceSchema = z.object({ pending: z.array(z.object({ deviceId: z.string() })) });
const agentListSchema = z.object({
  agents: z.array(
    z.object({ selector: z.string(), name: z.string(), state: z.string(), computerId: z.string() }),
  ),
  issues: z.array(z.object({ error: z.object({ code: z.string() }) })),
});
const waitLineSchema = z.object({
  schemaVersion: z.literal(1),
  type: z.string(),
  state: z.string(),
});

function core(socket: string, ...args: string[]): string {
  return execFileSync(process.env.SIGO_TEST_HC!, args, {
    env: { PATH: process.env.PATH, HOME: dirname(socket), HC_SOCKET: socket },
    encoding: "utf8",
    timeout: 10_000,
  });
}

function launchAgent(socket: string, title: string, receipt: string): string {
  return launchSchema.parse(
    JSON.parse(
      core(
        socket,
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "python3",
        "-u",
        "-c",
        PROBE,
        title,
        receipt,
      ),
    ),
  ).address;
}

function lines<T>(output: string, schema: z.ZodType<T>): T[] {
  return output
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => schema.parse(JSON.parse(line)));
}

test("offline overview retains the daemon's timestamp and matches the canonical Inbox", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  const root = mkdtempSync("/tmp/sigo-overview-");
  let probe: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    probe = await startCore(join(root, "core"), "overview-probe");
    const title = "审阅; $(false) / Codex.v2";
    const address = launchAgent(probe.socketPath, title, join(root, "receipt.txt"));
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      HC_SOCKET: probe.socketPath,
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_SERVICE_ORIGIN: "http://127.0.0.1:1",
      SIGO_PORT: "0",
    };
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    core(probe.socketPath, "send", address, "request");
    await expect
      .poll(() => {
        const result = runSigoCapture(env, ["inbox", "--json"]);
        if (result.code !== 0) return [];
        return agentListSchema.parse(JSON.parse(result.stdout)).agents;
      })
      .toEqual([expect.objectContaining({ name: title, state: "Needs you" })]);

    const overviewSchema = z.object({
      cacheUpdatedAt: z.iso.datetime(),
      cacheAgeMs: z.number(),
      needsYou: z.array(z.string()),
    });
    const overview = () => {
      const result = runSigoCapture(env, ["--json"]);
      return overviewSchema.safeParse(JSON.parse(result.stdout)).data;
    };
    await expect.poll(() => overview()?.needsYou).toEqual([title]);
    expect(runSigoCapture(env, ["__complete", "bash", "agent", "view", "审"]).stdout).toBe(
      "审阅; $(false) %2F Codex%2Ev2\n",
    );
    const before = overview();
    expect(before).toBeDefined();
    await daemon.stop();
    const after = overview();
    expect(after).toMatchObject({ needsYou: [title], cacheUpdatedAt: before?.cacheUpdatedAt });
    expect(after?.cacheAgeMs).toBeGreaterThanOrEqual(before?.cacheAgeMs ?? 0);
    const human = runSigoCapture(env, []);
    expect(human).toMatchObject({ code: 0, stderr: "" });
    expect(human.stdout).toContain("Computer service is not running.");
    expect(human.stdout).toContain(before?.cacheUpdatedAt ?? "missing timestamp");
    expect(human.stdout).toContain("sigo inbox");
  } finally {
    await cleanUp(
      () => daemon?.stop(),
      () => probe?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("compiled remote agent streams state and answers the current Request on the other core", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  test.setTimeout(120_000);
  await withComputers(
    async ({
      from,
      to,
      id,
      sourceSocket,
      destinationSocket,
      run,
      runAsync,
      restartSource,
      restartDestination,
    }) => {
      expect(sourceSocket).not.toBe(destinationSocket);
      const sourceReceipt = join(dirname(sourceSocket), "reply.txt");
      const receipt = join(dirname(destinationSocket), "reply.txt");
      const sourceAgent = launchAgent(sourceSocket, "source-agent", sourceReceipt);
      const destinationAgent = launchAgent(destinationSocket, "目标代理", receipt);
      expect(sourceAgent).toBe(destinationAgent);
      const get = () =>
        terminalSchema.parse(
          JSON.parse(core(destinationSocket, "get", destinationAgent, "--json")),
        );
      await expect.poll(() => get().status?.state).toBe("working");

      const pending = run(from, "agent", "list", "--computer", id);
      expect(pending.code, pending.output).toBe(6);
      const { pending: approvals } = deviceSchema.parse(
        JSON.parse(run(to, "device", "list").stdout),
      );
      expect(approvals).toHaveLength(1);
      expect(run(to, "device", "approve", approvals[0]!.deviceId, "--yes").code).toBe(0);
      const readAgents = () => {
        const list = run(from, "agent", "list");
        expect(list.code, list.output).toBe(0);
        return agentListSchema.parse(JSON.parse(list.stdout));
      };
      await expect
        .poll(() => readAgents().agents.map(({ name }) => name))
        .toEqual(expect.arrayContaining(["source-agent", "目标代理"]));
      const { agents, issues } = readAgents();
      expect(issues).toEqual([]);
      const target = agents.find(({ computerId }) => computerId === id)!;
      expect(target.state).toBe("In progress");
      const selector = target.selector;

      core(destinationSocket, "send", destinationAgent, "request");
      await expect.poll(() => get().status?.state).toBe("blocked");
      await expect
        .poll(() => {
          const inbox = run(from, "inbox");
          expect(inbox.code, inbox.output).toBe(0);
          return agentListSchema.parse(JSON.parse(inbox.stdout)).agents;
        })
        .toEqual([expect.objectContaining({ name: "目标代理", state: "Needs you" })]);
      const view = run(from, "agent", "view", selector);
      expect(view.code, view.output).toBe(0);
      expect(JSON.parse(view.stdout)).toMatchObject({
        type: "agent_view",
        agent: { state: "Needs you", message: "继续吗？" },
      });

      const disabled = { SIGO_ALLOW_REMOTE_WRITES: "0" };
      await restartSource({ ...from, ...disabled });
      const blockedAtSource = run(from, "agent", "reply", selector, "approved");
      expect(blockedAtSource.code, blockedAtSource.output).toBe(7);
      await restartSource();
      await restartDestination({ ...to, ...disabled });
      const blockedAtDestination = run(from, "agent", "reply", selector, "approved");
      expect(blockedAtDestination.code, blockedAtDestination.output).toBe(7);
      expect(existsSync(receipt)).toBe(false);
      await restartDestination();

      const timed = await runAsync(
        from,
        "agent",
        "wait",
        selector,
        "--until",
        "done",
        "--timeout",
        "1",
      ).exit;
      expect(timed.code, timed.output).toBe(9);
      const timing = timed.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as unknown);
      expect(timing).toEqual([
        expect.objectContaining({ schemaVersion: 1, type: "agent_state", state: "Needs you" }),
        expect.objectContaining({
          schemaVersion: 1,
          type: "error",
          error: expect.objectContaining({ code: "wait_timeout" }),
        }),
      ]);

      const waiting = runAsync(
        from,
        "agent",
        "wait",
        selector,
        "--until",
        "done",
        "--timeout",
        "30",
      );
      try {
        await expect.poll(waiting.stdout).toContain('"state":"Needs you"');
        core(destinationSocket, "send", "--force", destinationAgent, "start");
        await expect.poll(waiting.stdout).toContain('"state":"In progress"');
        core(destinationSocket, "send", destinationAgent, "request");
        await expect
          .poll(() => lines(waiting.stdout(), waitLineSchema).map(({ state }) => state))
          .toEqual(["Needs you", "In progress", "Needs you"]);
        // The watch exceeds the original 14s broker and 15s worker unary deadlines.
        await new Promise<void>((resolve) => setTimeout(resolve, 16_000));
        const reply = await runAsync(from, "agent", "reply", selector, "approved").exit;
        expect(reply.code, reply.output).toBe(0);
        expect(JSON.parse(reply.stdout)).toMatchObject({ type: "agent_reply", selector });
        const waited = await waiting.exit;
        expect(waited.code, waited.output).toBe(0);
        expect(waited.stderr).toBe("");
        expect(lines(waited.stdout, waitLineSchema)).toEqual([
          { schemaVersion: 1, type: "agent_state", state: "Needs you" },
          { schemaVersion: 1, type: "agent_state", state: "In progress" },
          { schemaVersion: 1, type: "agent_state", state: "Needs you" },
          { schemaVersion: 1, type: "agent_wait", state: "Done" },
        ]);
        expect(readFileSync(receipt, "utf8")).toBe("approved\n");
        expect(existsSync(sourceReceipt)).toBe(false);
        expect(get()).toMatchObject({ state: "live", status: { state: "done" } });
      } finally {
        waiting.stop();
        await waiting.exit;
      }

      core(destinationSocket, "send", destinationAgent, "start");
      await expect.poll(() => get().status?.state).toBe("working");
      const { cols, rows } = get();
      const stopped = await runAsync(from, "agent", "stop", selector, "--yes").exit;
      expect(stopped.code, stopped.output).toBe(0);
      expect(JSON.parse(stopped.stdout)).toMatchObject({ type: "agent_stop", selector });
      expect(get()).toMatchObject({ cols, rows, state: "live", status: { state: "idle" } });
      expect(readFileSync(receipt, "utf8")).toBe("approved\n");

      const revokedWait = runAsync(
        from,
        "agent",
        "wait",
        selector,
        "--until",
        "done",
        "--timeout",
        "30",
      );
      try {
        await expect.poll(revokedWait.stdout).toContain('"state":"Idle"');
        expect(run(to, "device", "revoke", approvals[0]!.deviceId, "--yes").code).toBe(0);
        const revoked = await revokedWait.exit;
        expect(revoked.code, revoked.output).toBe(1);
        expect(revoked.stdout).toContain('"type":"error"');
        expect(revoked.stdout).not.toContain('"type":"agent_wait"');
      } finally {
        revokedWait.stop();
        await revokedWait.exit;
      }
    },
  );
});
