import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, startCore } from "./core-fixture.ts";
import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

// ADR-0072 (SIGO-863): pinning uses `herdr.pinned` and Done vs Idle uses `herdr.seen` on herdr-core.
// Setting labels directly with `hc` immediately updates `sigo agent list` and `sigo inbox`,
// Sigo writes via `InboxService/MarkInbox` are visible to `hc get`, and finished terminals ignore `herdr.pinned`.

const PROBE = String.raw`
import base64, os, sys, tty
def encoded(value): return base64.b64encode(value.encode()).decode()
def report(fields): print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)
title = sys.argv[1]
tty.setraw(sys.stdin.fileno())
report('state=working:app=claude-code:title=' + encoded(title))
line = b''
while True:
    char = os.read(sys.stdin.fileno(), 1)
    if not char: break
    if char not in (b'\r', b'\n'):
        line += char
        continue
    message = line.decode()
    line = b''
    if message == 'request':
        report('state=blocked:app=claude-code:kind=question:title=' + encoded(title) + ':msg=' + encoded('Continue?'))
    elif message == 'done':
        report('state=done:app=claude-code:title=' + encoded(title))
    elif message == 'quit':
        break
`;

const launchSchema = z.object({ address: z.string() });
const coreTerminalSchema = z.object({
  turn: z.number().int().nonnegative(),
  labels: z.record(z.string(), z.string()),
});
const agentRowSchema = z.object({
  selector: z.string(),
  name: z.string(),
  state: z.string(),
  pinned: z.boolean(),
});
const agentListSchema = z.object({
  agents: z.array(agentRowSchema),
});
const apiInboxEntrySchema = z.object({
  reference: z.object({
    environmentId: z.string(),
    coreId: z.string(),
    terminalId: z.string(),
  }),
  hasCreatedAt: z.boolean().optional(),
  createdAt: z.number().optional(),
  turn: z.number().optional(),
  state: z.union([z.string(), z.number()]).optional(),
  hasSince: z.boolean().optional(),
  since: z.number().optional(),
});
const apiGetInboxSchema = z.object({
  result: z.object({
    inbox: z.object({
      entries: z.array(apiInboxEntrySchema),
    }),
  }),
});

function core(socket: string, ...args: string[]): string {
  return execFileSync(process.env.SIGO_TEST_HC!, args, {
    env: { PATH: process.env.PATH, HOME: dirname(socket), HC_SOCKET: socket },
    encoding: "utf8",
    timeout: 10_000,
  });
}

function getCoreTerminal(socket: string, address: string) {
  return coreTerminalSchema.parse(JSON.parse(core(socket, "get", address, "--json")));
}

function launchAgent(socket: string, title: string): string {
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
      ),
    ),
  ).address;
}

function runSigoApi(
  env: NodeJS.ProcessEnv,
  procedure: string,
  payload: unknown,
  mutating: boolean,
): { code: number; stdout: string; stderr: string } {
  const executable = process.env.SIGO_TEST_CLI;
  if (!executable) throw new Error("SIGO_TEST_CLI is required.");
  const args = ["api", procedure, ...(mutating ? ["--yes"] : []), "--json"];
  const result = spawnSync(executable, args, {
    env,
    input: JSON.stringify(payload),
    encoding: "utf8",
    timeout: 15_000,
  });
  return {
    code: result.status ?? -1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

test("hc herdr.pinned and herdr.seen sync bidirectionally with sigo agent list and sigo inbox", async () => {
  test.skip(
    !process.env.SIGO_TEST_HC || !process.env.SIGO_TEST_CLI,
    "Requires isolated herdr-core (SIGO_TEST_HC) and Rust CLI (SIGO_TEST_CLI).",
  );
  test.setTimeout(60_000);

  const root = mkdtempSync("/tmp/sigo-cli-labels-");
  let probe: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    probe = await startCore(join(root, "core"), "labels-probe");
    const alpha = launchAgent(probe.socketPath, "alpha-done");
    const beta = launchAgent(probe.socketPath, "beta-ask");
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      HC_SOCKET: probe.socketPath,
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_SERVICE_ORIGIN: "http://127.0.0.1:1",
      SIGO_PORT: "0",
      NO_COLOR: "1",
    };

    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;

    core(probe.socketPath, "send", alpha, "done");
    core(probe.socketPath, "send", beta, "request");

    await expect
      .poll(() => {
        const res = runSigoCapture(env, ["agent", "list", "--json"]);
        if (res.code !== 0) return [];
        return agentListSchema
          .parse(JSON.parse(res.stdout))
          .agents.map((a) => `${a.name}:${a.state}:${a.pinned}`);
      })
      .toEqual(expect.arrayContaining(["alpha-done:Done:false", "beta-ask:Needs you:false"]));

    // 1. Set herdr.pinned and herdr.seen via hc -> sigo agent list & sigo inbox reflect both.
    const alphaTurn = getCoreTerminal(probe.socketPath, alpha).turn;
    expect(alphaTurn).toBeGreaterThanOrEqual(1);
    core(probe.socketPath, "label", alpha, "herdr.pinned=1", `herdr.seen=${alphaTurn}`);

    await expect
      .poll(() => {
        const listRes = runSigoCapture(env, ["agent", "list", "--json"]);
        const inboxRes = runSigoCapture(env, ["inbox", "--json"]);
        if (listRes.code !== 0 || inboxRes.code !== 0) return null;
        return {
          listFirst: agentListSchema.parse(JSON.parse(listRes.stdout)).agents[0],
          inboxFirst: agentListSchema.parse(JSON.parse(inboxRes.stdout)).agents[0],
        };
      })
      .toMatchObject({
        listFirst: { name: "alpha-done", state: "Idle", pinned: true },
        inboxFirst: { name: "alpha-done", state: "Idle", pinned: true },
      });

    // 2. Sigo writes UNREAD and UNPIN -> visible to hc get and reflected in CLI.
    const inboxResp = runSigoApi(env, "sigo.terminals.v1.InboxService/GetInbox", {}, false);
    expect(inboxResp.code, inboxResp.stderr).toBe(0);
    const alphaEntry = apiGetInboxSchema
      .parse(JSON.parse(inboxResp.stdout))
      .result.inbox.entries.find((e) => e.reference.terminalId === alpha);
    expect(alphaEntry).toBeDefined();

    const markPayload = (action: string) => ({
      action,
      entry: {
        reference: alphaEntry!.reference,
        hasCreatedAt: alphaEntry!.hasCreatedAt ?? false,
        createdAt: alphaEntry!.createdAt ?? 0,
        turn: alphaEntry!.turn ?? 0,
        state: alphaEntry!.state ?? 0,
        hasSince: alphaEntry!.hasSince ?? false,
        since: alphaEntry!.since ?? 0,
      },
    });

    expect(
      runSigoApi(
        env,
        "sigo.terminals.v1.InboxService/MarkInbox",
        markPayload("INBOX_MARK_ACTION_UNREAD"),
        true,
      ).code,
    ).toBe(0);
    expect(
      runSigoApi(
        env,
        "sigo.terminals.v1.InboxService/MarkInbox",
        markPayload("INBOX_MARK_ACTION_UNPIN"),
        true,
      ).code,
    ).toBe(0);

    const afterUnreadUnpin = getCoreTerminal(probe.socketPath, alpha);
    expect(afterUnreadUnpin.labels["herdr.seen"]).toBe(String(alphaTurn - 1));
    expect(afterUnreadUnpin.labels["herdr.pinned"]).toBeUndefined();

    await expect
      .poll(() => {
        const res = runSigoCapture(env, ["agent", "list", "--json"]);
        if (res.code !== 0) return null;
        return agentListSchema
          .parse(JSON.parse(res.stdout))
          .agents.find((a) => a.name === "alpha-done");
      })
      .toMatchObject({ name: "alpha-done", state: "Done", pinned: false });

    // 3. Sigo writes PIN and READ -> visible to hc get.
    expect(
      runSigoApi(
        env,
        "sigo.terminals.v1.InboxService/MarkInbox",
        markPayload("INBOX_MARK_ACTION_PIN"),
        true,
      ).code,
    ).toBe(0);
    expect(
      runSigoApi(
        env,
        "sigo.terminals.v1.InboxService/MarkInbox",
        markPayload("INBOX_MARK_ACTION_READ"),
        true,
      ).code,
    ).toBe(0);

    const afterPinRead = getCoreTerminal(probe.socketPath, alpha);
    expect(afterPinRead.labels["herdr.pinned"]).toBe("1");
    expect(afterPinRead.labels["herdr.seen"]).toBe(String(alphaTurn));

    // 4. Finished pinned terminal is ignored on projection.
    core(probe.socketPath, "kill", alpha);
    await expect
      .poll(() => {
        const listRes = runSigoCapture(env, ["agent", "list", "--json"]);
        const inboxRes = runSigoCapture(env, ["inbox", "--json"]);
        if (listRes.code !== 0 || inboxRes.code !== 0) return null;
        return {
          inList: agentListSchema
            .parse(JSON.parse(listRes.stdout))
            .agents.some((a) => a.name === "alpha-done"),
          inInbox: agentListSchema
            .parse(JSON.parse(inboxRes.stdout))
            .agents.some((a) => a.name === "alpha-done"),
        };
      })
      .toEqual({ inList: false, inInbox: false });
  } finally {
    await cleanUp(
      () => daemon?.stop(),
      () => probe?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
