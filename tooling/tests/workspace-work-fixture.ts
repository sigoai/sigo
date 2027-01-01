import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { created } from "../../apps/server/test/personal-access-tokens.ts";
import { initialWorkspaceSyncRequest } from "../../apps/server/test/workspace-sync-request.ts";
import { addWorkspaceMember, seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import {
  listTaskEventsResultSchema,
  taskContextSchema,
} from "../../contexts/tasks/src/contract.ts";
import { workspaceSyncRpcBasePath } from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startAccountWebHost } from "./account-web-host.ts";
import { cleanUp, coreRpc, startCore } from "./core-fixture.ts";
import { compiledSigo, runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

// A reported Codex process holds its own rollout open and invokes the compiled CLI as a child.
export async function agent(
  root: string,
  socket: string,
  env: NodeJS.ProcessEnv,
  identifiable = true,
) {
  const sessions = join(z.string().parse(env.CODEX_HOME), "sessions");
  mkdirSync(root, { recursive: true });
  mkdirSync(sessions, { recursive: true });
  const rollout = join(sessions, `rollout-${randomUUID()}.jsonl`);
  writeFileSync(
    rollout,
    identifiable
      ? JSON.stringify({ type: "session_meta", payload: { id: randomUUID(), cwd: root } }) + "\n"
      : "",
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
  const call = async (...args: string[]) => {
    writeFileSync(input, JSON.stringify(args));
    await expect.poll(() => existsSync(output), { timeout: 40_000 }).toBe(true);
    const result = z
      .object({ code: z.number(), text: z.string() })
      .parse(JSON.parse(readFileSync(output, "utf8")));
    rmSync(output);
    return result;
  };
  return { address, call };
}

async function setup(webOrigin = "https://web.example.test") {
  const root = mkdtempSync("/tmp/sigo-task-start-");
  const core = await startCore(join(root, "core"), "workspace-work");
  const { service } = await startLocalService({
    webOrigin,
    persistRoot: join(root, "service"),
  });
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  const dispose = () =>
    cleanUp(
      () => daemon?.stop(),
      () => core.stop(),
      () => service.dispose(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  try {
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const workspace = randomUUID();
    await seedWorkspaces(db, owner, [{ id: workspace, name: "Payments", key: "PAY" }]);
    const member = await createTestAccount(db, { name: "Ada" });
    await addWorkspaceMember(db, workspace, member);
    const guestWorkspace = randomUUID();
    await seedWorkspaces(db, member, [{ id: guestWorkspace, name: "Guest workspace", key: "GUE" }]);
    await addWorkspaceMember(db, guestWorkspace, owner, { role: "guest" });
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
    const rpc = async (
      operation: "query" | "mutate",
      type: string,
      payload: object,
      target = workspace,
      actor = owner,
    ) => {
      const response = await service.fetch(
        `${workspaceSyncRpcBasePath(target)}/${operation}`,
        initialWorkspaceSyncRequest(
          { Authorization: `Bearer ${actor.sessionToken}` },
          { type, payload, ...(operation === "mutate" && { mutationId: randomUUID() }) },
        ),
      );
      expect(response.status).toBe(200);
      return z.object({ json: z.object({ result: z.unknown() }) }).parse(await response.json()).json
        .result;
    };
    const query = (type: string, taskId: string) => rpc("query", type, { taskId });
    const mutate = (type: string, payload: object) => rpc("mutate", type, payload);
    await rpc(
      "mutate",
      "tasks.create",
      { id: randomUUID(), title: "Guest task" },
      guestWorkspace,
      member,
    );
    const task = async (id: string) =>
      taskContextSchema.parse(await query("tasks.getContext", id)).task;
    const events = async (id: string) =>
      listTaskEventsResultSchema.parse(await query("tasks.listEvents", id)).events;
    const { call, address } = await agent(root, core.socketPath, env);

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

    // A desktop app: `sigo` is not on the PATH, and every printed command goes through a shell.
    const outside =
      (directory: string) =>
      (line: string, names: NodeJS.ProcessEnv = {}) => {
        const ran = spawnSync("/bin/sh", ["-c", line], {
          cwd: directory,
          env: { ...env, PATH: "/usr/bin:/bin", ...names },
          encoding: "utf8",
          timeout: 40_000,
        });
        return { code: ran.status, text: ran.stdout + ran.stderr };
      };

    const restart = async () => {
      await daemon?.stop();
      daemon = runHostDaemon(env, 15_000);
      await daemon.origin;
    };
    const stop = () => daemon?.stop();
    return {
      dispose,
      restart,
      stop,
      cli,
      call,
      outside,
      start,
      report,
      create,
      task,
      events,
      first,
      second,
      member,
      owner,
      service,
      workspace,
      address,
      core,
      mutate,
      env,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

export type Work = Awaited<ReturnType<typeof setup>>;

/** One linked computer with its daemon and core, an agent in a terminal, and two Tasks in PAY. */
export function workTest(
  name: string,
  run: (work: Work, web: { openTask(key: string): Promise<Page> }) => Promise<void>,
) {
  test(name, async ({ browser }) => {
    test.skip(!process.env.SIGO_TEST_HC, "Requires isolated herdr-core (SIGO_TEST_HC).");
    test.setTimeout(120_000);
    // Only a test that looks at a page opens the browser.
    const host = startAccountWebHost();
    const origin = await host.ready;
    const work = await setup(origin).catch(async (error: unknown) => {
      await host.dispose();
      throw error;
    });
    const openTask = async (key: string) => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await signInAs(page, work.service, work.owner.sessionToken);
      const url = new URL(origin);
      url.searchParams.set("service", work.service.origin.origin);
      url.searchParams.set("workspaces", work.workspace);
      url.searchParams.set("tab", "tasks");
      url.searchParams.set("task", key);
      await page.goto(url.href);
      return page;
    };
    try {
      await run(work, { openTask });
    } finally {
      await cleanUp(
        () => work.dispose(),
        () => host.dispose(),
      );
    }
  });
}

/** The printed line with `part` in it, from the command on. A report leaves out the JSON that it may add. */
export const printedCommand = (text: string, part: string) =>
  z
    .string()
    .parse(text.split("\n").find((line) => line.includes(part)))
    .replace(/^.*(?:run|any more): /, "")
    .replace(" --from - <<'REPORT'", "");
