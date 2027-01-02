import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { initialWorkspaceSyncRequest } from "../../apps/server/test/workspace-sync-request.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { POST_COMMENT_MUTATION } from "../../contexts/comments/src/contract.ts";
import { CREATE_TASK_MUTATION, UPDATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import {
  WORKSPACES_PATH,
  workspaceInviteLinkSchema,
  workspaceSchema,
  workspaceSyncRpcBasePath,
} from "../../contexts/workspaces/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { compiledSigo, runHostDaemon } from "./host-daemon-fixture.ts";

async function runSigoAsync(
  env: NodeJS.ProcessEnv,
  args: readonly string[],
): Promise<{ readonly code: number | null; readonly stdout: string; readonly output: string }> {
  const child = spawn(compiledSigo(), args, { env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const [code] = await once(child, "close");
  return { code: typeof code === "number" ? code : null, stdout, output: stdout + stderr };
}

test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(90_000);

interface PullRecord {
  readonly path: string;
  readonly sinceSeq: number;
  readonly status: number;
  readonly mode?: "delta" | "snapshot";
}

interface MutateRecord {
  readonly path: string;
  readonly mutationId: string;
  readonly status: number;
}

class ObservingServiceProxy {
  offline = false;
  forceSnapshotOnPull = false;
  catalogCount = 0;
  wsOpenedCount = 0;
  wsClosedCount = 0;
  readonly pulls: PullRecord[] = [];
  readonly mutates: MutateRecord[] = [];
  origin = "";

  private readonly target: URL;
  private readonly server: Server;
  private readonly openSockets = new Set<Duplex>();

  constructor(target: URL) {
    this.target = target;
    this.server = createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    this.server.on("upgrade", (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
  }

  get openWebSockets(): number {
    return this.openSockets.size;
  }

  async start(): Promise<void> {
    this.server.listen(0, "127.0.0.1");
    await once(this.server, "listening");
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("Failed to bind observing proxy.");
    this.origin = `http://127.0.0.1:${address.port}`;
  }

  async stop(): Promise<void> {
    for (const socket of this.openSockets) socket.destroy();
    this.openSockets.clear();
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (this.offline) {
      res.destroy();
      return;
    }
    const urlPath = req.url ?? "/";
    if (urlPath === WORKSPACES_PATH && req.method === "GET") {
      this.catalogCount++;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) if (Buffer.isBuffer(chunk)) chunks.push(chunk);
    let bodyBuffer = Buffer.concat(chunks);
    const isPull = urlPath.endsWith("/sync/rpc/pull");
    const isMutate = urlPath.endsWith("/sync/rpc/mutate");

    let recordedSinceSeq: number | undefined;
    let recordedMutationId: string | undefined;
    if (isPull && bodyBuffer.length > 0) {
      const parsed = z
        .object({
          json: z
            .object({ sinceSeq: z.number().int(), recoveryGeneration: z.int().positive() })
            .optional(),
        })
        .safeParse(JSON.parse(bodyBuffer.toString("utf8")));
      if (parsed.success && parsed.data.json) {
        recordedSinceSeq = parsed.data.json.sinceSeq;
        if (this.forceSnapshotOnPull && recordedSinceSeq > 0) {
          bodyBuffer = Buffer.from(
            JSON.stringify({ json: { ...parsed.data.json, sinceSeq: 0 } }),
            "utf8",
          );
        }
      }
    } else if (isMutate && bodyBuffer.length > 0) {
      const parsed = z
        .object({ json: z.object({ mutationId: z.string() }).optional() })
        .safeParse(JSON.parse(bodyBuffer.toString("utf8")));
      if (parsed.success && parsed.data.json) recordedMutationId = parsed.data.json.mutationId;
    }

    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value !== "string") continue;
      const lower = key.toLowerCase();
      if (lower === "host" || lower === "content-length" || lower === "connection") continue;
      headers[key] = value;
    }

    try {
      const upstream = await fetch(new URL(urlPath, this.target), {
        method: req.method ?? "GET",
        headers,
        ...(bodyBuffer.length > 0 && { body: bodyBuffer }),
        redirect: "manual",
      });
      const responseBytes = Buffer.from(await upstream.arrayBuffer());
      if (isPull && recordedSinceSeq !== undefined) {
        let mode: "delta" | "snapshot" | undefined;
        if (upstream.status === 200) {
          const parsed = z
            .object({ json: z.object({ mode: z.enum(["delta", "snapshot"]) }).optional() })
            .safeParse(JSON.parse(responseBytes.toString("utf8")));
          if (parsed.success && parsed.data.json) mode = parsed.data.json.mode;
        }
        this.pulls.push({
          path: urlPath,
          sinceSeq: recordedSinceSeq,
          status: upstream.status,
          ...(mode !== undefined && { mode }),
        });
      } else if (isMutate && recordedMutationId !== undefined) {
        this.mutates.push({
          path: urlPath,
          mutationId: recordedMutationId,
          status: upstream.status,
        });
      }
      const responseHeaders: Record<string, string> = {};
      upstream.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (lower === "transfer-encoding" || lower === "content-encoding") return;
        responseHeaders[key] = value;
      });
      responseHeaders["content-length"] = String(responseBytes.byteLength);
      res.writeHead(upstream.status, responseHeaders);
      res.end(responseBytes);
    } catch {
      res.destroy();
    }
  }

  private handleUpgrade(req: IncomingMessage, clientSocket: Duplex, head: Buffer): void {
    if (this.offline) {
      clientSocket.destroy();
      return;
    }
    const targetPort = Number(this.target.port || (this.target.protocol === "https:" ? 443 : 80));
    const upstreamSocket = connect(targetPort, this.target.hostname);
    this.wsOpenedCount++;
    this.openSockets.add(clientSocket);

    let closed = false;
    const closeBoth = () => {
      if (closed) return;
      closed = true;
      this.openSockets.delete(clientSocket);
      this.wsClosedCount++;
      clientSocket.destroy();
      upstreamSocket.destroy();
    };

    clientSocket.once("end", closeBoth);
    clientSocket.once("close", closeBoth);
    clientSocket.once("error", closeBoth);
    upstreamSocket.once("end", closeBoth);
    upstreamSocket.once("close", closeBoth);
    upstreamSocket.once("error", closeBoth);

    upstreamSocket.once("connect", () => {
      const lines = [`${req.method ?? "GET"} ${req.url ?? "/"} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        const value = req.rawHeaders[i + 1];
        if (!name || value === undefined) continue;
        if (name.toLowerCase() === "host") {
          lines.push(`Host: ${this.target.host}`);
        } else {
          lines.push(`${name}: ${value}`);
        }
      }
      lines.push("", "");
      upstreamSocket.write(lines.join("\r\n"));
      if (head.length > 0) upstreamSocket.write(head);
      clientSocket.pipe(upstreamSocket);
      upstreamSocket.pipe(clientSocket);
    });
  }
}

async function mutateTask(
  service: TestService,
  workspaceId: string,
  headers: Record<string, string>,
  type: string,
  payload: object,
  mutationId: string = crypto.randomUUID(),
) {
  return service.fetch(
    `${workspaceSyncRpcBasePath(workspaceId)}/mutate`,
    initialWorkspaceSyncRequest(headers, { mutationId, type, payload }),
  );
}

test("compiled Workspace replica pauses live subscriptions when idle, catches up from cursor or snapshot, and enforces revocation on re-access", async () => {
  const root = mkdtempSync("/tmp/sigo-replica-ondemand-e2e-");
  const core = await startCore(join(root, "core"), "replica-ondemand");
  const { service } = await startLocalService({
    webOrigin: "https://web.example.test",
    persistRoot: join(root, "service"),
  });
  const proxy = new ObservingServiceProxy(service.origin);
  await proxy.start();
  let daemon: ReturnType<typeof runHostDaemon> | undefined;

  try {
    const owner = await createTestAccount(await service.d1(), { name: "OnDemand Owner" });
    const ownerHeaders = {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    };
    const other = await createTestAccount(await service.d1(), { name: "Ops Owner" });
    const otherHeaders = {
      Authorization: `Bearer ${other.sessionToken}`,
      "Content-Type": "application/json",
    };

    const payRes = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    expect(payRes.status).toBe(201);
    const payments = workspaceSchema.parse(await payRes.json());
    const payTaskId = "pay-seed-task";
    expect(
      (
        await mutateTask(service, payments.id, ownerHeaders, CREATE_TASK_MUTATION, {
          id: payTaskId,
          title: "Initial Payment Task",
        })
      ).status,
    ).toBe(200);

    const opsRes = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: otherHeaders,
      body: JSON.stringify({
        name: "Operations",
        key: "OPS",
        address: "operations",
        color: "tile-2",
      }),
    });
    expect(opsRes.status).toBe(201);
    const ops = workspaceSchema.parse(await opsRes.json());
    expect(
      (
        await mutateTask(service, ops.id, otherHeaders, CREATE_TASK_MUTATION, {
          id: "ops-seed-task",
          title: "Ops Watch Task",
        })
      ).status,
    ).toBe(200);

    const inviteRes = await service.fetch(`/v1/workspaces/${ops.id}/invite-link`, {
      method: "PUT",
      headers: otherHeaders,
      body: JSON.stringify({ enabled: true, role: "guest", expires: "7d" }),
    });
    expect(inviteRes.status).toBe(200);
    const inviteLink = workspaceInviteLinkSchema.parse(await inviteRes.json());
    if (!inviteLink.enabled || !inviteLink.token) throw new Error("Missing guest invite token.");
    expect(
      (
        await service.fetch("/v1/workspaces/invite-link/join", {
          method: "POST",
          headers: ownerHeaders,
          body: JSON.stringify({ token: inviteLink.token }),
        })
      ).status,
    ).toBe(200);

    const patRes = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ name: "OnDemand E2E", expiresInDays: 30 }),
    });
    expect(patRes.status).toBe(200);
    const { token } = createdPersonalAccessTokenSchema.parse(await patRes.json());

    const { SIGO_WORKSPACE: _ws, ...inherited } = process.env;
    const env = {
      ...inherited,
      HOME: root,
      HC_SOCKET: core.socketPath,
      SIGO_CORE_SOCKETS: JSON.stringify([core.socketPath]),
      SIGO_DAEMON_MANAGED: "",
      SIGO_PORT: "0",
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_SERVICE_ORIGIN: proxy.origin,
      SIGO_TOKEN: token,
      SIGO_WORKSPACE_REPLICA_IDLE_MS: "500",
    };

    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;

    // Cold boot with empty outbox must stay idle without opening live subscriptions.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(proxy.catalogCount).toBe(0);
    expect(proxy.wsOpenedCount).toBe(0);
    expect(proxy.openWebSockets).toBe(0);

    // First CLI reads sync PAY and OPS and open live subscriptions.
    const firstPay = await runSigoAsync(env, ["task", "view", "PAY-1", "--json"]);
    expect(firstPay.code, firstPay.output).toBe(0);
    expect(JSON.parse(firstPay.stdout)).toMatchObject({
      task: { title: "Initial Payment Task" },
    });
    const firstOps = await runSigoAsync(env, ["task", "view", "OPS-1", "--json"]);
    expect(firstOps.code, firstOps.output).toBe(0);
    expect(JSON.parse(firstOps.stdout)).toMatchObject({
      workspace: { role: "guest" },
      task: { title: "Ops Watch Task" },
    });
    await expect.poll(() => proxy.wsOpenedCount).toBeGreaterThanOrEqual(2);

    // After the idle window with empty outbox, all live WebSocket subscriptions close.
    await expect.poll(() => proxy.openWebSockets, { timeout: 5_000 }).toBe(0);
    expect(proxy.wsClosedCount).toBeGreaterThanOrEqual(2);

    // While subscriptions are paused: update PAY-1 and revoke owner's membership from OPS.
    expect(
      (
        await mutateTask(service, payments.id, ownerHeaders, UPDATE_TASK_MUTATION, {
          id: payTaskId,
          title: "Updated During Idle Pause",
        })
      ).status,
    ).toBe(200);
    const removed = await service.fetch(`/v1/workspaces/${ops.id}/members/${owner.accountId}`, {
      method: "DELETE",
      headers: otherHeaders,
    });
    expect(removed.ok).toBe(true);

    // Next online CLI read catches up PAY-1 from the saved cursor via delta and enforces OPS revocation.
    const pullsBeforeDelta = proxy.pulls.length;
    const afterDelta = await runSigoAsync(env, ["task", "view", "PAY-1", "--json"]);
    expect(afterDelta.code, afterDelta.output).toBe(0);
    expect(JSON.parse(afterDelta.stdout)).toMatchObject({
      task: { title: "Updated During Idle Pause" },
    });
    const deltaPull = proxy.pulls.at(pullsBeforeDelta);
    expect(deltaPull?.sinceSeq).toBeGreaterThan(0);
    expect(deltaPull?.mode).toBe("delta");

    const revokedOps = await runSigoAsync(env, ["task", "view", "OPS-1", "--json"]);
    expect(revokedOps.code, revokedOps.output).toBe(2);

    // Return to idle again.
    await expect.poll(() => proxy.openWebSockets, { timeout: 5_000 }).toBe(0);

    // Simulate cursor falling outside the server's change-log retention window -> real Service returns snapshot.
    expect(
      (
        await mutateTask(service, payments.id, ownerHeaders, UPDATE_TASK_MUTATION, {
          id: payTaskId,
          title: "Refreshed From Retention Snapshot",
        })
      ).status,
    ).toBe(200);
    proxy.forceSnapshotOnPull = true;
    const pullsBeforeSnapshot = proxy.pulls.length;
    const afterSnapshot = await runSigoAsync(env, ["task", "view", "PAY-1", "--json"]);
    proxy.forceSnapshotOnPull = false;
    expect(afterSnapshot.code, afterSnapshot.output).toBe(0);
    expect(JSON.parse(afterSnapshot.stdout)).toMatchObject({
      task: { title: "Refreshed From Retention Snapshot" },
    });
    const snapshotPull = proxy.pulls.at(pullsBeforeSnapshot);
    expect(snapshotPull?.sinceSeq).toBeGreaterThan(0);
    expect(snapshotPull?.mode).toBe("snapshot");

    // Return to idle, then disconnect Service and verify offline reads preserve cached state & revoked access.
    await expect.poll(() => proxy.openWebSockets, { timeout: 5_000 }).toBe(0);
    const wentOfflineAt = Date.now();
    proxy.offline = true;
    const offlinePay = await runSigoAsync(env, ["task", "view", "PAY-1", "--json"]);
    expect(offlinePay.code, offlinePay.output).toBe(0);
    const offlinePayload = z
      .object({
        task: z.object({ title: z.string() }),
        cache: z.object({ syncedAt: z.number().int() }),
      })
      .parse(JSON.parse(offlinePay.stdout));
    expect(offlinePayload.task.title).toBe("Refreshed From Retention Snapshot");
    expect(offlinePayload.cache.syncedAt).toBeLessThanOrEqual(wentOfflineAt);
    expect((await runSigoAsync(env, ["task", "view", "OPS-1", "--json"])).code).toBe(2);
    expect(proxy.openWebSockets).toBe(0);
  } finally {
    await daemon?.stop();
    await proxy.stop();
    await service.dispose();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("compiled Workspace outbox delivers pending writes without live subscriptions and reuses mutation IDs across restart", async () => {
  const root = mkdtempSync("/tmp/sigo-replica-outbox-ondemand-");
  const core = await startCore(join(root, "core"), "replica-outbox-ondemand");
  const { service } = await startLocalService({
    webOrigin: "https://web.example.test",
    persistRoot: join(root, "service"),
  });
  const proxy = new ObservingServiceProxy(service.origin);
  await proxy.start();
  let daemon: ReturnType<typeof runHostDaemon> | undefined;

  try {
    const owner = await createTestAccount(await service.d1(), { name: "Outbox Owner" });
    const headers = {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    };
    const payRes = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    expect(payRes.status).toBe(201);
    const payments = workspaceSchema.parse(await payRes.json());
    const taskId = "outbox-seed-task";
    expect(
      (
        await mutateTask(service, payments.id, headers, CREATE_TASK_MUTATION, {
          id: taskId,
          title: "Outbox Seed Task",
        })
      ).status,
    ).toBe(200);

    const patRes = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Outbox OnDemand E2E", expiresInDays: 30 }),
    });
    expect(patRes.status).toBe(200);
    const { token } = createdPersonalAccessTokenSchema.parse(await patRes.json());

    const env = {
      ...process.env,
      HOME: root,
      HC_SOCKET: core.socketPath,
      SIGO_CORE_SOCKETS: JSON.stringify([core.socketPath]),
      SIGO_DAEMON_MANAGED: "",
      SIGO_PORT: "0",
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_SERVICE_ORIGIN: proxy.origin,
      SIGO_TOKEN: token,
      SIGO_WORKSPACE: "PAY",
      SIGO_WORKSPACE_REPLICA_IDLE_MS: "500",
    };
    const daemonlessEnv = {
      ...env,
      SIGO_STATE_DIR: join(root, "daemonless-state"),
      SIGO_SERVICE_ORIGIN: service.origin.origin,
    };

    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;

    // Initial sync, then let all live WebSockets close completely.
    const initial = await runSigoAsync(env, ["task", "view", "PAY-1", "--json"]);
    expect(initial.code, initial.output).toBe(0);
    await expect.poll(() => proxy.openWebSockets, { timeout: 5_000 }).toBe(0);

    // Part A: Queue write while offline & subscriptions closed -> reconnect -> delivers WITHOUT opening live WS!
    proxy.offline = true;
    const wsOpenedBeforeOfflineWrite = proxy.wsOpenedCount;
    const queuedWriteSchema = z.object({
      id: z.uuid(),
      mutationId: z.uuid(),
      queued: z.literal(true),
    });
    const noWsComment = "Delivered while Workbench and live subscriptions remain closed.";
    const queuedNoWs = await runSigoAsync(env, [
      "task",
      "comment",
      "PAY-1",
      noWsComment,
      "--no-wait",
      "--json",
    ]);
    expect(queuedNoWs.code, queuedNoWs.output).toBe(0);
    const firstWrite = queuedWriteSchema.parse(JSON.parse(queuedNoWs.stdout));
    expect(proxy.openWebSockets).toBe(0);

    // Reconnect Service with NO Workbench and NO CLI commands issued against the daemon.
    proxy.offline = false;
    await expect
      .poll(
        async () => (await runSigoAsync(daemonlessEnv, ["task", "view", "PAY-1", "--json"])).stdout,
        {
          timeout: 15_000,
        },
      )
      .toContain(noWsComment);
    // Outbox delivered over HTTP without opening any live WebSocket subscription.
    expect(proxy.wsOpenedCount).toBe(wsOpenedBeforeOfflineWrite);
    expect(proxy.openWebSockets).toBe(0);
    expect(proxy.mutates.some((entry) => entry.mutationId === firstWrite.mutationId)).toBe(true);

    // Part B: Queue two writes while offline, restart daemon, pre-apply first mutationId on Service ->
    // verify original mutationId reuse, single application, and clean return to zero-subscription idle.
    proxy.offline = true;
    const replayBody = "Replayed comment with lost acknowledgement.";
    const followBody = "Following comment after daemon restart.";
    const qReplay = await runSigoAsync(env, [
      "task",
      "comment",
      "PAY-1",
      replayBody,
      "--no-wait",
      "--json",
    ]);
    expect(qReplay.code, qReplay.output).toBe(0);
    const replayWrite = queuedWriteSchema.parse(JSON.parse(qReplay.stdout));

    const qFollow = await runSigoAsync(env, [
      "task",
      "comment",
      "PAY-1",
      followBody,
      "--no-wait",
      "--json",
    ]);
    expect(qFollow.code, qFollow.output).toBe(0);
    const followWrite = queuedWriteSchema.parse(JSON.parse(qFollow.stdout));

    await daemon.stop();
    daemon = undefined;

    // Pre-apply replayWrite directly on Service using its original mutationId to simulate a lost ack.
    expect(
      (
        await mutateTask(
          service,
          payments.id,
          headers,
          POST_COMMENT_MUTATION,
          { id: replayWrite.id, subject: { kind: "task", id: taskId }, body: replayBody },
          replayWrite.mutationId,
        )
      ).status,
    ).toBe(200);

    proxy.offline = false;
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;

    // Trigger credential presentation for SIGO_TOKEN scope so persisted outbox resumes draining.
    const wakeup = await runSigoAsync(env, ["workspace", "list", "--json"]);
    expect(wakeup.code, wakeup.output).toBe(0);

    await expect
      .poll(
        async () => (await runSigoAsync(daemonlessEnv, ["task", "view", "PAY-1", "--json"])).stdout,
        {
          timeout: 15_000,
        },
      )
      .toContain(followBody);

    // Confirm server applied each comment exactly once and deduplicates replayWrite.mutationId.
    const finalView = z
      .object({
        commentThreads: z.array(z.object({ comments: z.array(z.object({ body: z.string() })) })),
      })
      .parse(
        JSON.parse((await runSigoAsync(daemonlessEnv, ["task", "view", "PAY-1", "--json"])).stdout),
      );
    expect(
      finalView.commentThreads.flatMap(({ comments }) => comments.map(({ body }) => body)),
    ).toEqual([noWsComment, replayBody, followBody]);
    const dedupCheck = await mutateTask(
      service,
      payments.id,
      headers,
      POST_COMMENT_MUTATION,
      { id: replayWrite.id, subject: { kind: "task", id: taskId }, body: replayBody },
      replayWrite.mutationId,
    );
    expect(dedupCheck.status).toBe(200);
    expect(await dedupCheck.json()).toMatchObject({
      json: { deduplicated: true, result: { comment: { id: replayWrite.id } } },
    });
    expect(proxy.mutates.some((entry) => entry.mutationId === replayWrite.mutationId)).toBe(true);
    expect(proxy.mutates.some((entry) => entry.mutationId === followWrite.mutationId)).toBe(true);

    // After outbox drains and idle window elapses, replica returns cleanly to 0 open WebSockets.
    await expect.poll(() => proxy.openWebSockets, { timeout: 5_000 }).toBe(0);
  } finally {
    await daemon?.stop();
    await proxy.stop();
    await service.dispose();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
