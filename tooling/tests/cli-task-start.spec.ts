import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { created } from "../../apps/server/test/personal-access-tokens.ts";
import { seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import {
  listTaskEventsResultSchema,
  taskContextSchema,
} from "../../contexts/tasks/src/contract.ts";
import {
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
  workspaceSyncRpcBasePath,
} from "../../contexts/workspaces/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { cleanUp, coreRpc, startCore } from "./core-fixture.ts";
import { compiledSigo, runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

test.use({ trace: "off", screenshot: "off", video: "off" });

// A reported Codex process holds its own rollout open and invokes the compiled CLI as a child.
async function agent(root: string, socket: string, env: NodeJS.ProcessEnv) {
  const sessions = join(root, ".codex", "sessions");
  mkdirSync(sessions, { recursive: true });
  const rollout = join(sessions, "rollout-test.jsonl");
  writeFileSync(
    rollout,
    JSON.stringify({ type: "session_meta", payload: { id: randomUUID(), cwd: root } }) + "\n",
  );
  const script = join(root, "codex");
  const input = join(root, "input");
  const output = join(root, "output");
  writeFileSync(
    script,
    String.raw`#!/usr/bin/env python3
import json, os, subprocess, time, tty
from pathlib import Path
tty.setraw(0)
rollout = open(${JSON.stringify(rollout)})
os.write(1, b"\x1b]7501;state=working:app=codex\x1b\\")
env = json.loads(Path("agent-env").read_text())
while True:
    if Path("input").exists():
        args = json.loads(Path("input").read_text())
        Path("input").unlink()
        result = subprocess.run([${JSON.stringify(compiledSigo())}, *args], env=env, capture_output=True, text=True)
        Path("result").write_text(json.dumps(dict(code=result.returncode, text=result.stdout + result.stderr)))
        Path("result").rename("output")
    time.sleep(0.02)
`,
    { mode: 0o700 },
  );
  writeFileSync(join(root, "agent-env"), JSON.stringify(env), { mode: 0o600 });
  const run = await coreRpc(socket, "terminal.run", { argv: [script], cwd: root, no_parent: true });
  const { address } = z.object({ address: z.string() }).parse(run.result);
  await expect
    .poll(async () => (await coreRpc(socket, "terminal.get", { terminal: address })).result)
    .toMatchObject({ status: { app: "codex" } });
  return async (...args: string[]) => {
    writeFileSync(input, JSON.stringify(args));
    await expect.poll(() => existsSync(output), { timeout: 40_000 }).toBe(true);
    const result = z
      .object({ code: z.number(), text: z.string() })
      .parse(JSON.parse(readFileSync(output, "utf8")));
    rmSync(output);
    return result;
  };
}

test("a linked agent starts, resumes and reports Workspace work across a Service outage", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires isolated herdr-core (SIGO_TEST_HC).");
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-task-start-");
  const core = await startCore(join(root, "core"), "workspace-work");
  const { service } = await startLocalService({
    webOrigin: "https://web.example.test",
    persistRoot: join(root, "service"),
  });
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const workspace = randomUUID();
    await seedWorkspaces(db, owner, [{ id: workspace, name: "Payments", key: "PAY" }]);
    const pat = await created(service, owner.sessionToken, {
      name: "Agent fixture",
      expiresInDays: 7,
    });
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      HC_SOCKET: core.socketPath,
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_PORT: "0",
      SIGO_SERVICE_ORIGIN: service.origin.origin,
      SIGO_TOKEN: pat.token,
      SIGO_WORKSPACE: "PAY",
      CODEX_HOME: join(root, ".codex"),
    };
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    const cli = (...args: string[]) => runSigoCapture(env, args);
    const linked = cli("computer", "link");
    expect(linked.code, linked.output).toBe(0);
    const create = (title: string, ...args: string[]) => {
      const result = cli(
        "task",
        "create",
        title,
        "--description",
        "Check every invoice",
        ...args,
        "--json",
      );
      expect(result.code, result.output).toBe(0);
      return z.object({ task: z.object({ id: z.string() }) }).parse(JSON.parse(result.stdout)).task
        .id;
    };
    const first = create("Reconcile payments");
    const second = create("Check receipts", "--assignee", "me");
    const query = async (type: string, taskId: string) => {
      const response = await service.fetch(`${workspaceSyncRpcBasePath(workspace)}/query`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "application/json",
          [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
        },
        body: JSON.stringify({ json: { type, payload: { taskId } } }),
      });
      expect(response.status).toBe(200);
      return z.object({ json: z.object({ result: z.unknown() }) }).parse(await response.json()).json
        .result;
    };
    const task = async (id: string) =>
      taskContextSchema.parse(await query("tasks.getContext", id)).task;
    const events = async (id: string) =>
      listTaskEventsResultSchema.parse(await query("tasks.listEvents", id)).events;
    const call = await agent(root, core.socketPath, env);
    const start = async (number: string, title: string) => {
      const result = await call("task", "start", number);
      expect(result.code, result.text).toBe(0);
      expect(result.text).toContain(title);
      expect(result.text).toContain("Check every invoice");
      expect(result.text).toContain("attempt report");
      return z.string().parse(result.text.match(/--token (sgr_[a-z0-9]+)/)?.[1]);
    };
    const report = (token: string, outcome: string) =>
      call("attempt", "report", "--token", token, outcome, "--summary", "Private report");
    const old = await start("PAY-1", "Reconcile payments");
    await expect
      .poll(() => task(first))
      .toMatchObject({
        assignee: { kind: "member", accountId: owner.accountId },
        statusId: "status_in_progress",
        work: { agentName: "Codex" },
      });
    const work = (await task(first)).work;
    await expect
      .poll(() => cli("task", "view", "PAY-1").stdout)
      .toContain(`Codex on ${work?.environmentName}`);
    expect(cli("task", "edit", "PAY-1", "--title", "Edited").code).toBe(0);
    const fresh = await start("PAY-1", "Reconcile payments");
    expect(fresh).not.toBe(old);
    expect((await report(old, "--done")).code).not.toBe(0);
    const busy = await call("task", "start", "PAY-2");
    expect(busy.code).not.toBe(0);
    expect(busy.text).toMatch(/report.*first/i);
    const selector = await call("task", "start", "PAY-2", "--terminal", "t1");
    expect(selector.code).toBe(2);
    expect(selector.text).toContain("--terminal");
    expect((await report(fresh, "--done")).code).toBe(0);
    expect((await report(fresh, "--done")).code).not.toBe(0);
    await expect.poll(() => task(first)).toMatchObject({ statusId: "status_in_review" });
    expect((await task(first)).work).toBeUndefined();
    expect((await events(first)).filter((e) => e.kind.startsWith("work_"))).toMatchObject([
      { kind: "work_started", payload: { work } },
      { kind: "work_ended", payload: { work, outcome: "completed" } },
    ]);
    await service.restart(async () => {
      const token = await start("PAY-2", "Check receipts");
      expect((await report(token, "--gave-up")).code).toBe(0);
    });
    await expect
      .poll(async () => (await events(second)).filter((e) => e.kind.startsWith("work_")), {
        timeout: 30_000,
      })
      .toMatchObject([
        { kind: "work_started" },
        { kind: "work_ended", payload: { outcome: "abandoned" } },
      ]);
    expect(await task(second)).toMatchObject({
      statusId: "status_in_progress",
      assignee: { accountId: owner.accountId },
    });
    expect((await task(second)).work).toBeUndefined();
    expect(JSON.stringify(await events(second))).not.toContain("Private report");
    expect(JSON.stringify(await events(first))).not.toContain("Private report");
  } finally {
    await cleanUp(
      () => daemon?.stop(),
      () => core.stop(),
      () => service.dispose(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
