import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  POST_TASK_COMMENT_MUTATION,
  UPDATE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import {
  workspaceInviteLinkSchema,
  workspaceSchema,
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
  workspaceSyncRpcBasePath,
} from "../../contexts/workspaces/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { compiledSigo, runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";
import { activeWorkerPids } from "./worker-upgrade-fixture.ts";

async function mutateTask(
  service: TestService,
  workspaceId: string,
  headers: Record<string, string>,
  type: string,
  payload: object,
  mutationId: string = crypto.randomUUID(),
) {
  return service.fetch(`${workspaceSyncRpcBasePath(workspaceId)}/mutate`, {
    method: "POST",
    headers: {
      ...headers,
      [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
    },
    body: JSON.stringify({ json: { mutationId, type, payload } }),
  });
}

test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(60_000);

test("compiled CLI reads and writes Workspace Tasks without a daemon", async () => {
  const root = mkdtempSync("/tmp/sigo-cli-daemonless-");
  const { service } = await startLocalService({ webOrigin: "https://web.example.test" });
  try {
    const account = await createTestAccount(await service.d1());
    const headers = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
    });
    expect(created.status).toBe(201);
    const { id } = workspaceSchema.parse(await created.json());
    expect(
      (
        await mutateTask(service, id, headers, CREATE_TASK_MUTATION, {
          id: "seed",
          title: "Seed Task",
        })
      ).status,
    ).toBe(200);
    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Daemonless acceptance", expiresInDays: 30 }),
    });
    expect(issued.status).toBe(200);
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    const env = {
      ...process.env,
      HOME: root,
      HC_SOCKET: join(root, "unused-core.sock"),
      SIGO_CORE_SOCKETS: "[]",
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_SERVICE_ORIGIN: service.origin.origin,
      SIGO_TOKEN: token,
      SIGO_WORKSPACE: undefined,
    };
    for (const resource of ["task", "document", "project"]) {
      const omitted = runSigoCapture(env, [resource, "view", "--json"]);
      expect(omitted.code, omitted.output).toBe(2);
      expect(JSON.parse(omitted.stdout)).toMatchObject({
        type: "error",
        error: { code: "usage", next: `sigo ${resource} list` },
      });
    }
    const pty = fileURLToPath(new URL("./cli-attach-pty.py", import.meta.url));
    const interactive = spawn("python3", [pty, "--stderr-tty", compiledSigo(), "task", "view"], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let transcript = "";
    interactive.stdout.setEncoding("utf8").on("data", (text: string) => (transcript += text));
    interactive.stderr.setEncoding("utf8").on("data", (text: string) => (transcript += text));
    const exited = once(interactive, "close");
    try {
      await expect.poll(() => transcript).toContain("Select a Workspace");
      interactive.stdin.write(`input ${Buffer.from("Pymts\r").toString("hex")}\n`);
      await expect.poll(() => transcript).toContain("Select a Task");
      interactive.stdin.write(`input ${Buffer.from("SdTs\r").toString("hex")}\n`);
      const [code] = await exited;
      expect(code, transcript).toBe(0);
      expect(transcript).toContain("PAY-1  Seed Task");
    } finally {
      interactive.stdin.end();
      await exited;
    }

    const selected = runSigoCapture(env, ["workspace", "use", "PAY", "--json"]);
    expect(selected.code, selected.output).toBe(0);
    expect(JSON.parse(selected.stdout)).toMatchObject({ workspace: { key: "PAY" }, cache: null });
    const list = runSigoCapture(env, ["task", "list", "--json"]);
    expect(list.code, list.output).toBe(0);
    expect(JSON.parse(list.stdout)).toMatchObject({
      tasks: [{ identifier: "PAY-1", title: "Seed Task" }],
      cache: null,
    });
    const create = runSigoCapture(env, ["task", "create", "Reconcile accounts", "--json"]);
    expect(create.code, create.output).toBe(0);
    expect(JSON.parse(create.stdout)).toMatchObject({
      queued: false,
      task: { identifier: "PAY-2", title: "Reconcile accounts" },
    });
    const edit = runSigoCapture(env, [
      "task",
      "edit",
      "PAY-2",
      "--title",
      "Match invoices",
      "--json",
    ]);
    expect(edit.code, edit.output).toBe(0);
    expect(JSON.parse(edit.stdout)).toMatchObject({
      queued: false,
      task: { title: "Match invoices" },
    });
    const done = runSigoCapture(env, ["task", "done", "PAY-2", "--json"]);
    expect(done.code, done.output).toBe(0);
    expect(JSON.parse(done.stdout)).toMatchObject({
      queued: false,
      task: { statusId: "status_accepted" },
    });
    // `sigo open` prints its link without requiring a local daemon (Desktop on macOS, Web elsewhere),
    // while daemon-backed commands (such as `sigo inbox`) still report offline exit code 5.
    const opened = runSigoCapture(env, ["open", "--print", "--json"]);
    expect(opened.code, opened.output).toBe(0);
    expect(JSON.parse(opened.stdout)).toMatchObject(
      process.platform === "darwin" ? { type: "open", url: "sigo://open" } : { type: "web_open" },
    );
    const offline = runSigoCapture(env, ["inbox", "--json"]);
    expect(offline.code, offline.output).toBe(5);
    expect(JSON.parse(offline.stdout)).toMatchObject({ error: { next: "sigo daemon run" } });
  } finally {
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("compiled completion uses cached Computer names and Task identifiers offline", async () => {
  test.skip(
    process.platform !== "linux",
    "Requires an isolated Linux credential store. The compiled CLI uses the user's Keychain on macOS.",
  );
  const root = mkdtempSync("/tmp/sigo-cli-completion-");
  const { service } = await startLocalService({
    webOrigin: "https://web.example.test",
    persistRoot: join(root, "service"),
  });
  const env = {
    ...process.env,
    HOME: root,
    HC_SOCKET: join(root, "unused-core.sock"),
    SIGO_CORE_SOCKETS: "[]",
    SIGO_PORT: "0",
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_SERVICE_ORIGIN: service.origin.origin,
    SIGO_TOKEN: undefined,
    SIGO_WORKSPACE: undefined,
  };
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    const account = await createTestAccount(await service.d1());
    const headers = {
      Authorization: "Bearer " + account.sessionToken,
      "Content-Type": "application/json",
    };
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
    });
    const { id } = workspaceSchema.parse(await created.json());
    const title = "支付审阅";
    expect(
      (
        await mutateTask(service, id, headers, CREATE_TASK_MUTATION, {
          id: "task-to-complete",
          title,
        })
      ).status,
    ).toBe(200);
    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Completion acceptance", expiresInDays: 30 }),
    });
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    const login = runSigoCapture(env, ["login", "--token", "--json"], token + "\n");
    expect(login.code, login.output).toBe(0);
    const link = runSigoCapture(env, ["computer", "link", "--json"]);
    expect(link.code, link.output).toBe(0);
    const name = "构建; $(false) / node";
    const renamed = runSigoCapture(env, ["computer", "rename", name, "--json"]);
    expect(renamed.code, renamed.output).toBe(0);
    const listed = runSigoCapture(env, ["computer", "list", "--json"]);
    expect(listed.code, listed.output).toBe(0);
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    await expect
      .poll(() => runSigoCapture(env, ["task", "view", "PAY-1", "--json"]).stdout)
      .toContain(title);
    await daemon.stop();
    await service.restart(async () => {
      const complete = (...args: string[]) => runSigoCapture(env, ["__complete", ...args]);
      expect(complete("bash", "computer", "view", "构")).toMatchObject({
        code: 0,
        stdout: "构建; $(false) %2F node\n",
        stderr: "",
      });
      expect(complete("zsh", "task", "view", "支付")).toMatchObject({
        code: 0,
        stdout: "PAY-1\t" + title + "\n",
        stderr: "",
      });
      expect(complete("fish", "task", "view", "--workspace", "Elsewhere", "PAY")).toMatchObject({
        code: 0,
        stdout: "",
      });
      for (const outside of [
        { SIGO_TOKEN: token },
        { SIGO_SERVICE_ORIGIN: "http://127.0.0.1:1" },
      ]) {
        expect(
          runSigoCapture({ ...env, ...outside }, ["__complete", "bash", "task", "view", "PAY"])
            .stdout,
        ).toBe("");
      }
      const logout = runSigoCapture(env, ["logout", "--json"]);
      expect(logout.code, logout.output).toBe(0);
      expect(complete("bash", "task", "view", "PAY").stdout).toBe("");
      expect(complete("bash", "computer", "view", "构").stdout).toBe("");
    });
  } finally {
    await daemon?.stop();
    runSigoCapture(env, ["logout", "--json"]);
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("compiled Workspace outbox preserves offline effects and reuses mutation IDs after restart", async () => {
  const root = mkdtempSync("/tmp/sigo-cli-outbox-");
  const { service } = await startLocalService({
    webOrigin: "https://web.example.test",
    persistRoot: join(root, "service"),
  });
  const { SIGO_TOKEN: _token, ...inherited } = process.env;
  const env = {
    ...inherited,
    HOME: root,
    HC_SOCKET: join(root, "unused-core.sock"),
    SIGO_CORE_SOCKETS: "[]",
    SIGO_DAEMON_MANAGED: "",
    SIGO_PORT: "0",
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_SERVICE_ORIGIN: service.origin.origin,
    SIGO_WORKSPACE: "PAY",
  };
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    const account = await createTestAccount(await service.d1());
    const headers = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
    });
    expect(created.status).toBe(201);
    const { id } = workspaceSchema.parse(await created.json());
    const taskId = "seed-task";
    expect(
      (
        await mutateTask(service, id, headers, CREATE_TASK_MUTATION, {
          id: taskId,
          title: "Seed Task",
        })
      ).status,
    ).toBe(200);

    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Outbox acceptance", expiresInDays: 30 }),
    });
    expect(issued.status).toBe(200);
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    const cliEnv = { ...env, SIGO_TOKEN: token };
    daemon = runHostDaemon(cliEnv, 15_000);
    await daemon.origin;
    await expect
      .poll(() => runSigoCapture(cliEnv, ["task", "view", "PAY-1"]).stdout)
      .toContain("Seed Task");

    const onlineEdit = runSigoCapture(cliEnv, [
      "task",
      "edit",
      "PAY-1",
      "--title",
      "Confirmed title",
      "--json",
    ]);
    expect(onlineEdit.code, onlineEdit.output).toBe(0);
    expect(JSON.parse(onlineEdit.stdout)).toMatchObject({
      queued: false,
      task: { title: "Confirmed title" },
    });

    const queuedWrite = z.object({ id: z.uuid(), mutationId: z.uuid(), queued: z.literal(true) });
    const body = "A queued comment survives its acknowledgement being lost.";
    const following = "The later write is delivered after replay.";
    let replay: z.infer<typeof queuedWrite> | undefined;
    await service.restart(async () => {
      const create = runSigoCapture(cliEnv, [
        "task",
        "create",
        "Queued Task",
        "--no-wait",
        "--json",
      ]);
      expect(create.code, create.output).toBe(0);
      const pending = queuedWrite.parse(JSON.parse(create.stdout));
      const optimistic = runSigoCapture(cliEnv, ["task", "view", pending.id, "--json"]);
      expect(optimistic.code, optimistic.output).toBe(0);
      expect(JSON.parse(optimistic.stdout)).toMatchObject({
        task: { id: pending.id, title: "Queued Task", number: null },
      });

      const edit = runSigoCapture(cliEnv, [
        "task",
        "edit",
        "PAY-1",
        "--title",
        "Offline edits converge",
        "--json",
      ]);
      expect(edit.code, edit.output).toBe(0);
      expect(JSON.parse(edit.stdout)).toMatchObject({ queued: true });

      const comment = runSigoCapture(cliEnv, [
        "task",
        "comment",
        "PAY-1",
        body,
        "--no-wait",
        "--json",
      ]);
      expect(comment.code, comment.output).toBe(0);
      replay = queuedWrite.parse(JSON.parse(comment.stdout));
      const viewed = runSigoCapture(cliEnv, ["task", "view", "PAY-1", "--json"]);
      expect(JSON.parse(viewed.stdout)).toMatchObject({
        task: { title: "Offline edits converge" },
        commentThreads: [{ id: replay.id, taskId, resolution: null, comments: [{ body }] }],
      });
      const next = runSigoCapture(cliEnv, [
        "task",
        "comment",
        "PAY-1",
        following,
        "--thread",
        replay.id,
        "--no-wait",
        "--json",
      ]);
      expect(next.code, next.output).toBe(0);
      expect(JSON.parse(next.stdout)).toMatchObject({ queued: true });
      await daemon?.stop();
      daemon = undefined;
    });

    if (!replay) throw new Error("Missing queued comment.");
    const accepted = await mutateTask(
      service,
      id,
      headers,
      POST_TASK_COMMENT_MUTATION,
      { id: replay.id, taskId, body },
      replay.mutationId,
    );
    expect(accepted.status).toBe(200);
    daemon = runHostDaemon(cliEnv, 15_000);
    await daemon.origin;
    await expect
      .poll(() => runSigoCapture(cliEnv, ["task", "view", "PAY-2", "--json"]).stdout)
      .toContain("Queued Task");
    await expect
      .poll(() => runSigoCapture(cliEnv, ["task", "view", "PAY-1", "--json"]).stdout)
      .toContain("Offline edits converge");
    const liveEnv = { ...cliEnv, SIGO_STATE_DIR: join(root, "daemonless-state") };
    await expect
      .poll(() => runSigoCapture(liveEnv, ["task", "view", "PAY-1", "--json"]).stdout)
      .toContain(following);
    const final = JSON.parse(runSigoCapture(liveEnv, ["task", "view", "PAY-1", "--json"]).stdout);
    const written = {
      taskId,
      threadId: replay.id,
      authorId: account.accountId,
      authorName: expect.any(String),
      via: null,
      createdAt: expect.any(Number),
      editedAt: null,
      deletedAt: null,
    };
    expect(final.commentThreads).toEqual([
      {
        id: replay.id,
        taskId,
        resolution: null,
        comments: [
          { ...written, id: replay.id, body },
          { ...written, id: expect.any(String), body: following },
        ],
      },
    ]);
    const readable = runSigoCapture(cliEnv, ["task", "view", "PAY-1"]).stdout;
    expect(readable).toContain(`Thread ${replay.id}`);
    expect(readable.indexOf(body)).toBeLessThan(readable.indexOf(following));
    const elsewhere = runSigoCapture(cliEnv, [
      "task",
      "comment",
      "PAY-2",
      "Wrong Task",
      "--thread",
      replay.id,
      "--json",
    ]);
    expect(elsewhere.code).toBe(2);
    expect(JSON.parse(elsewhere.stdout)).toMatchObject({
      error: { message: "No comment thread on this Task matches that ID." },
    });
    const repeated = await mutateTask(
      service,
      id,
      headers,
      POST_TASK_COMMENT_MUTATION,
      { id: replay.id, taskId, body },
      replay.mutationId,
    );
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({
      json: { deduplicated: true, result: { comment: { id: replay.id } } },
    });
  } finally {
    await daemon?.stop();
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("compiled CLI keeps Task reads offline, applies Service changes, and isolates replica data", async () => {
  const root = mkdtempSync("/tmp/sigo-cli-workspace-");
  const { service } = await startLocalService({ webOrigin: "https://web.example.test" });
  const { SIGO_TOKEN: _token, SIGO_WORKSPACE: _selection, ...inherited } = process.env;
  const env = {
    ...inherited,
    HC_SOCKET: join(root, "isolated-core.sock"),
    SIGO_CORE_SOCKETS: "[]",
    SIGO_DAEMON_MANAGED: "",
    SIGO_PORT: "0",
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_SERVICE_ORIGIN: service.origin.origin,
  };
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let online = true;

  try {
    const account = await createTestAccount(await service.d1(), { name: "Workspace test owner" });
    const headers = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
    });
    expect(created.status).toBe(201);
    const payments = workspaceSchema.parse(await created.json());
    const task = { id: "payments-task", title: "Settle a payment", priority: "high" };
    expect(
      (await mutateTask(service, payments.id, headers, CREATE_TASK_MUTATION, task)).status,
    ).toBe(200);

    const other = await createTestAccount(await service.d1(), { name: "Other Workspace owner" });
    const otherHeaders = { ...headers, Authorization: `Bearer ${other.sessionToken}` };
    const createdOther = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: otherHeaders,
      body: JSON.stringify({ name: "Operations", key: "OPS", color: "tile-2" }),
    });
    expect(createdOther.status).toBe(201);
    const { id } = workspaceSchema.parse(await createdOther.json());
    const otherTask = { id: "operations-task", title: "Check connected operations" };
    expect(
      (await mutateTask(service, id, otherHeaders, CREATE_TASK_MUTATION, otherTask)).status,
    ).toBe(200);
    const invite = await service.fetch(`/v1/workspaces/${id}/invite-link`, {
      method: "PUT",
      headers: otherHeaders,
      body: JSON.stringify({ enabled: true, role: "guest", expires: "7d" }),
    });
    expect(invite.status).toBe(200);
    const inviteLink = workspaceInviteLinkSchema.parse(await invite.json());
    if (!inviteLink.enabled || !inviteLink.token) throw new Error("Guest invite link missing.");
    const joinGuest = await service.fetch("/v1/workspaces/invite-link/join", {
      method: "POST",
      headers,
      body: JSON.stringify({ token: inviteLink.token }),
    });
    expect(joinGuest.status).toBe(200);

    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Workspace replica acceptance", expiresInDays: 30 }),
    });
    expect(issued.status).toBe(200);
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    const login = runSigoCapture(env, ["login", "--token", "--json"], token);
    expect(login.code, login.output).toBe(0);
    await expect
      .poll(() => JSON.parse(runSigoCapture(env, ["workspace", "list", "--json"]).stdout), {
        timeout: 5_000,
      })
      .toMatchObject({
        schemaVersion: 1,
        type: "workspace_list",
        workspaces: [
          { key: "OPS", role: "guest" },
          { key: "PAY", role: "owner" },
        ],
      });

    const issuedOther = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: otherHeaders,
      body: JSON.stringify({ name: "Transient account acceptance", expiresInDays: 30 }),
    });
    expect(issuedOther.status).toBe(200);
    const otherToken = createdPersonalAccessTokenSchema.parse(await issuedOther.json()).token;
    const otherEnv = { ...env, SIGO_TOKEN: otherToken };
    await expect
      .poll(() => JSON.parse(runSigoCapture(otherEnv, ["workspace", "list", "--json"]).stdout), {
        timeout: 5_000,
      })
      .toMatchObject({ workspaces: [{ key: "OPS", role: "owner" }] });

    const selected = runSigoCapture(env, ["workspace", "use", "PAY", "--json"]);
    expect(selected.code, selected.output).toBe(0);

    await expect
      .poll(() => JSON.parse(runSigoCapture(env, ["task", "list", "--json"]).stdout))
      .toMatchObject({
        schemaVersion: 1,
        type: "task_list",
        workspace: { key: "PAY", role: "owner" },
        tasks: [{ identifier: "PAY-1", title: task.title }],
        cache: { syncedAt: expect.any(Number), ageMs: expect.any(Number) },
      });

    const guest = runSigoCapture(env, ["task", "view", "ops-1"]);
    expect(guest.code, guest.output).toBe(0);
    expect(guest.stdout).toContain(otherTask.title);
    expect(guest.stdout).toContain("Guest (can view and comment)");
    const guestComment = runSigoCapture(env, [
      "task",
      "comment",
      "OPS-1",
      "Asked by a Guest",
      "--json",
    ]);
    expect(guestComment.code, guestComment.output).toBe(0);
    await expect
      .poll(() => runSigoCapture(otherEnv, ["task", "view", "OPS-1"]).stdout)
      .toContain("Asked by a Guest");
    const refusedEdit = runSigoCapture(env, [
      "task",
      "edit",
      "OPS-1",
      "--title",
      "Refused title",
      "--json",
    ]);
    expect(refusedEdit.code).toBe(2);
    expect(JSON.parse(refusedEdit.stdout)).toMatchObject({
      error: { message: "Guests can only view and comment in this Workspace." },
    });
    expect(
      (
        await mutateTask(service, id, headers, UPDATE_TASK_MUTATION, {
          id: otherTask.id,
          title: "Refused update",
        })
      ).status,
    ).toBe(403);

    const updatedTitle = "Reconcile a payment from the stream";
    expect(
      (
        await mutateTask(service, payments.id, headers, UPDATE_TASK_MUTATION, {
          id: task.id,
          title: updatedTitle,
        })
      ).status,
    ).toBe(200);
    await expect
      .poll(() => runSigoCapture(env, ["task", "view", "PAY-1"]).stdout)
      .toContain(updatedTitle);

    const temporaryTask = { id: "temporary-task", title: "Delete this Task" };
    expect(
      (await mutateTask(service, payments.id, headers, CREATE_TASK_MUTATION, temporaryTask)).status,
    ).toBe(200);
    await expect
      .poll(() => runSigoCapture(env, ["task", "view", "PAY-2"]).stdout)
      .toContain(temporaryTask.title);
    expect(
      (
        await mutateTask(service, payments.id, headers, DELETE_TASK_MUTATION, {
          id: temporaryTask.id,
        })
      ).status,
    ).toBe(200);
    await expect.poll(() => runSigoCapture(env, ["task", "view", "PAY-2", "--json"]).code).toBe(2);

    await daemon.stop();
    const resumedTitle = "Finish reconciliation after restart";
    expect(
      (
        await mutateTask(service, payments.id, headers, UPDATE_TASK_MUTATION, {
          id: task.id,
          title: resumedTitle,
        })
      ).status,
    ).toBe(200);
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    await expect
      .poll(() => runSigoCapture(env, ["task", "view", "PAY-1"]).stdout)
      .toContain(resumedTitle);

    await expect
      .poll(() => runSigoCapture(env, ["task", "view", "OPS-1"]).stdout)
      .toContain("Guest (can view and comment)");
    await expect
      .poll(() => runSigoCapture(otherEnv, ["task", "view", "OPS-1"]).stdout)
      .toContain(otherTask.title);
    const removed = await service.fetch(`/v1/workspaces/${id}/members/${account.accountId}`, {
      method: "DELETE",
      headers: otherHeaders,
    });
    expect(removed.ok).toBe(true);
    await expect.poll(() => runSigoCapture(env, ["task", "view", "OPS-1", "--json"]).code).toBe(2);
    expect(runSigoCapture(otherEnv, ["task", "view", "OPS-1"]).stdout).toContain(otherTask.title);

    const onlineTask = JSON.parse(runSigoCapture(env, ["task", "view", "PAY-1", "--json"]).stdout);
    await service.dispose();
    online = false;
    await daemon.stop();
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    const result = runSigoCapture(env, ["workspace", "view", "--json"]);
    expect(result.code, result.output).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      type: "workspace_view",
      workspace: { name: "Payments", key: "PAY", role: "owner" },
      cache: { syncedAt: expect.any(Number), ageMs: expect.any(Number) },
    });
    const offlineView = runSigoCapture(env, ["task", "view", "pay-1", "--json"]);
    expect(offlineView.code, offlineView.output).toBe(0);
    expect(JSON.parse(offlineView.stdout)).toMatchObject({
      type: "task_view",
      task: { identifier: "PAY-1", title: resumedTitle },
      cache: { syncedAt: onlineTask.cache.syncedAt, ageMs: expect.any(Number) },
    });
    const offlineList = runSigoCapture(env, [
      "task",
      "list",
      "--status",
      "planned",
      "--priority",
      "high",
      "--owner",
      "unassigned",
      "--search",
      "after restart",
    ]);
    expect(offlineList.code, offlineList.output).toBe(0);
    expect(offlineList.stdout).toContain("PAY-1");
    expect(offlineList.stdout).toContain("Local replica as of");
    const noMatch = runSigoCapture(env, ["task", "list", "--priority", "low", "--json"]);
    expect(JSON.parse(noMatch.stdout)).toMatchObject({ tasks: [] });

    const override = { ...env, SIGO_WORKSPACE: "OPS" };
    expect(runSigoCapture(override, ["workspace", "view", "--json"]).code).toBe(2);
    const fromFlag = runSigoCapture(override, [
      "workspace",
      "view",
      "--workspace",
      "PAY",
      "--json",
    ]);
    expect(fromFlag.code, fromFlag.output).toBe(0);
    expect(JSON.parse(fromFlag.stdout)).toMatchObject({ workspace: { key: "PAY" } });

    await daemon.stop();
    const replicaPath = join(env.SIGO_STATE_DIR, "workspace-replica.sqlite");
    expect(readFileSync(replicaPath).includes(resumedTitle)).toBe(true);
    const logout = runSigoCapture(env, ["logout", "--json"]);
    expect(logout.code, logout.output).toBe(0);
    const remaining = readFileSync(replicaPath);
    expect(remaining.includes("Payments")).toBe(false);
    expect(remaining.includes(resumedTitle)).toBe(false);
    expect(remaining.includes(otherTask.title)).toBe(true);
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    expect(runSigoCapture(env, ["task", "list", "--json"]).code).toBe(3);
  } finally {
    runSigoCapture(env, ["logout", "--json"]);
    await daemon?.stop();
    if (online) await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("compiled CLI runs the Workspace replica in the single resident Host daemon and resumes local Task reads across restarts", async () => {
  const root = mkdtempSync("/tmp/sigo-cli-replica-resident-");
  const { service } = await startLocalService({ webOrigin: "https://web.example.test" });
  let daemon: ReturnType<typeof runHostDaemon> | undefined;

  try {
    const account = await createTestAccount(await service.d1(), { name: "Replica resident owner" });
    const headers = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Release", key: "REL", color: "tile-1" }),
    });
    expect(created.status).toBe(201);
    const { id } = workspaceSchema.parse(await created.json());
    const task = { id: "release-task", title: "Check the release" };
    expect((await mutateTask(service, id, headers, CREATE_TASK_MUTATION, task)).status).toBe(200);
    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Resident replica acceptance", expiresInDays: 30 }),
    });
    expect(issued.status).toBe(200);
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    const env = {
      ...process.env,
      HOME: root,
      HC_SOCKET: join(root, "isolated-core.sock"),
      SIGO_CORE_SOCKETS: "[]",
      SIGO_DAEMON_MANAGED: "",
      SIGO_PORT: "0",
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_SERVICE_ORIGIN: service.origin.origin,
      SIGO_TOKEN: token,
    };

    const host = runHostDaemon(env, 15_000);
    daemon = host;
    await host.origin;
    const readTask = () => runSigoCapture(env, ["task", "view", "REL-1"]).stdout;
    await expect.poll(readTask).toContain(task.title);
    // Single resident process topology: no separate Replica, Access, Streams, Relay, or idle Runtime workers.
    expect(activeWorkerPids(host.output(), "Replica")).toEqual([]);
    expect(activeWorkerPids(host.output(), "Access")).toEqual([]);
    expect(activeWorkerPids(host.output(), "Streams")).toEqual([]);
    expect(activeWorkerPids(host.output(), "Relay")).toEqual([]);
    expect(activeWorkerPids(host.output(), "Runtime")).toEqual([]);

    // Full Host daemon restart resumes persisted Workspace replica reads and picks up new mutations.
    await host.stop();
    const restarted = runHostDaemon(env, 15_000);
    daemon = restarted;
    await restarted.origin;
    expect(readTask()).toContain(task.title);
    expect(activeWorkerPids(restarted.output(), "Replica")).toEqual([]);
    expect(activeWorkerPids(restarted.output(), "Runtime")).toEqual([]);

    const updatedTitle = "Continue the release after restart";
    expect(
      (
        await mutateTask(service, id, headers, UPDATE_TASK_MUTATION, {
          id: task.id,
          title: updatedTitle,
        })
      ).status,
    ).toBe(200);
    await expect.poll(readTask).toContain(updatedTitle);
  } finally {
    await daemon?.stop();
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
