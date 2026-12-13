import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createBot,
  createBotTask,
  exportBotMigration,
  getBot,
  getBotSnapshotKey,
  importBotMigration,
  publishBotSnapshots,
  saveBotDocument,
  sendBotMessage,
  submitDeliveryProof,
  type BotApiTransport,
} from "@sigo/bots/client";
import {
  botPresenceSnapshotPlaintextSchema,
  botReadArchivePagePlaintextSchema,
  botReadSnapshotPlaintextSchema,
} from "@sigo/bots/contract";
import { createDefaultBotResponder } from "@sigo/bots/testing";
import {
  botArchivePageAad,
  botMigrationSnapshotAad,
  botPresenceSnapshotAad,
  botReadSnapshotAad,
  decryptE2eJson,
} from "@sigo/cloud-environments/contract";
import {
  connectConnectorToken,
  listConnectors,
  type ConnectorApiTransport,
} from "@sigo/connectors/client";
import { createRoutine, listRoutines, type RoutineApiTransport } from "@sigo/routines/client";
import { listSkills, saveSkill, type SkillApiTransport } from "@sigo/skills/client";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { startHostDaemon, type HostDaemon } from "../src/daemon.ts";
import { createFakeCodingPlan, type FakeCodingPlan } from "./fake-coding-plan.ts";

let root: string;
let assets: string;
const running: HostDaemon[] = [];
const stubServers: Server[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-host-daemon-snapshots-mig-"));
  assets = join(root, "web");
  mkdirSync(join(assets, "assets"), { recursive: true });
  writeFileSync(
    join(assets, "index.html"),
    "<!doctype html><html><head></head><body></body></html>",
  );
  writeFileSync(join(assets, "assets", "app.js"), "console.log(1)");
  writeFileSync(
    join(assets, "_headers"),
    "/*\n  Referrer-Policy: no-referrer\n  Content-Security-Policy: script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'\n",
  );
});

afterEach(async () => {
  for (const hostDaemon of running.splice(0)) await hostDaemon.stop();
  for (const server of stubServers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  rmSync(root, { recursive: true, force: true });
});

async function startHostDaemonWithOwner(options: {
  readonly name: string;
  readonly serviceOrigin?: URL;
  readonly hotWindowSize?: number;
  readonly archivePageSize?: number;
  readonly codingPlan?: FakeCodingPlan;
}) {
  const stateDirectory = join(root, `state-${options.name}`);
  const codingPlan =
    options.codingPlan ?? createFakeCodingPlan({ defaultResponder: createDefaultBotResponder() });
  const started = await startHostDaemon({
    host: "cli",
    stateDirectory,
    coreSockets: [join(root, "missing-core.sock")],
    port: 0,
    webAssets: assets,
    // Bots answer through a scripted coding plan, never an agent found on the test machine.
    modelAccess: { loginShell: codingPlan.loginShell, cliSubprocess: codingPlan.cliSubprocess },
    ...(options.serviceOrigin && { serviceOrigin: options.serviceOrigin }),
    ...(options.hotWindowSize !== undefined && {
      snapshots: {
        hotWindowSize: options.hotWindowSize,
        ...(options.archivePageSize !== undefined && { archivePageSize: options.archivePageSize }),
        debounceMs: 20,
      },
    }),
  });
  if (started.kind !== "started") throw new Error("Expected the Host daemon to start.");
  const { hostDaemon } = started;
  running.push(hostDaemon);

  const workbenchUrl = hostDaemon.localWorkbenchUrl();
  const origin = workbenchUrl.origin;
  const token = workbenchUrl.searchParams.get("token");
  if (!token) throw new Error("Expected local owner token.");
  const sessionRes = await fetch(`${origin}/api/local/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ token }),
  });
  expect(sessionRes.status).toBe(200);
  const cookie = sessionRes.headers.get("set-cookie")?.split(";")[0] ?? "";

  const postJson = async (path: string, body: Record<string, unknown>, signal?: AbortSignal) => {
    const res = await fetch(`${origin}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Cookie: cookie,
      },
      body: JSON.stringify(body),
      ...(signal && { signal }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status} on ${path}: ${text}`);
    return JSON.parse(text) as unknown;
  };

  const botTransport: BotApiTransport = {
    postJson,
    openStream: (path, body, signal) =>
      fetch(`${origin}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
          Cookie: cookie,
        },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      }),
  };
  const skillTransport: SkillApiTransport = { postJson };
  const routineTransport: RoutineApiTransport = { postJson };
  const connectorTransport: ConnectorApiTransport = { postJson };

  return { hostDaemon, origin, botTransport, skillTransport, routineTransport, connectorTransport };
}

describe("Host daemon E2E zero-wake snapshots & Local <-> Cloud Bot migration", () => {
  test("publishes E2E-encrypted presence, read snapshots, and generational archive pages with zero plaintext to Relay", async () => {
    const received = new Map<string, string>();
    const relayStub = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        received.set(`${req.method ?? "GET"} ${req.url ?? "/"}`, body);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    stubServers.push(relayStub);
    await new Promise<void>((resolve) => relayStub.listen(0, "127.0.0.1", () => resolve()));
    const addr = relayStub.address();
    if (!addr || typeof addr === "string") throw new Error("Expected TCP address.");
    const serviceOrigin = new URL(`http://127.0.0.1:${addr.port}`);

    const codingPlan = createFakeCodingPlan({ defaultResponder: createDefaultBotResponder() });
    let resumeReply!: () => void;
    const replyGate = new Promise<void>((resolve) => {
      resumeReply = resolve;
    });
    codingPlan.queueResponses([
      {
        kind: "fn",
        async respond() {
          await replyGate;
          return { kind: "text", text: "First settled reply." };
        },
      },
    ]);
    const local = await startHostDaemonWithOwner({
      name: "snap",
      codingPlan,
      serviceOrigin,
      hotWindowSize: 3,
      archivePageSize: 2,
    });

    const created = await createBot(local.botTransport, {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 1, tone: 1 },
      runtime: "local",
    });

    const readPath = `PUT /v1/environments/${local.hostDaemon.environmentId}/bots/${created.bot.id}/read-snapshot`;
    expect((await publishBotSnapshots(local.botTransport)).botsPublished).toBe(1);
    const settledRead = received.get(readPath);
    expect(settledRead).toBeDefined();
    try {
      await sendBotMessage(local.botTransport, {
        botId: created.bot.id,
        text: "CONFIDENTIAL_TURN_1_PAYLOAD",
        operationId: "op-snap-1",
      });
      expect((await getBot(local.botTransport, created.bot.id)).activeTurn).not.toBeNull();
      expect((await publishBotSnapshots(local.botTransport)).botsPublished).toBe(0);
      expect(received.get(readPath)).toBe(settledRead);
    } finally {
      resumeReply();
    }
    await expect
      .poll(async () => (await getBot(local.botTransport, created.bot.id)).activeTurn)
      .toBeNull();

    // Generate enough conversation turns to spill older items into generational cold-archive pages.
    for (let i = 2; i <= 4; i += 1) {
      await sendBotMessage(local.botTransport, {
        botId: created.bot.id,
        text: `CONFIDENTIAL_TURN_${i}_PAYLOAD`,
        operationId: `op-snap-${i}`,
      });
      await new Promise((resolve) => setTimeout(resolve, 120));
    }

    const published = await publishBotSnapshots(local.botTransport);
    expect(published.published).toBe(true);
    expect(published.botsPublished).toBe(1);

    const snapshotKey = await getBotSnapshotKey(local.botTransport);
    const presencePath = `PUT /v1/environments/${local.hostDaemon.environmentId}/bot-presence`;

    const rawPresence = received.get(presencePath);
    const rawRead = received.get(readPath);
    expect(rawPresence).toBeDefined();
    expect(rawRead).toBeDefined();

    // Zero plaintext invariant across EVERY payload received by Relay!
    for (const [routeKey, payloadText] of received.entries()) {
      expect(payloadText, `Plaintext leaked on ${routeKey}`).not.toContain("CONFIDENTIAL_TURN_");
      expect(payloadText, `Bot name leaked on ${routeKey}`).not.toContain('"Iris"');
    }

    // Decrypt presence snapshot using the E2E snapshot key.
    const presenceUpload = JSON.parse(rawPresence!) as { snapshotSeq: number; ciphertext: string };
    const decryptedPresence = botPresenceSnapshotPlaintextSchema.parse(
      await decryptE2eJson({
        keyBase64Url: snapshotKey.keyBase64Url,
        aad: botPresenceSnapshotAad(local.hostDaemon.environmentId, presenceUpload.snapshotSeq),
        ciphertext: presenceUpload.ciphertext,
      }),
    );
    expect(decryptedPresence.bots).toHaveLength(1);
    expect(decryptedPresence.bots[0]?.name).toBe("Iris");

    // Decrypt hot read snapshot and verify older items moved to generational archive pages.
    const readUpload = JSON.parse(rawRead!) as { snapshotSeq: number; ciphertext: string };
    const decryptedRead = botReadSnapshotPlaintextSchema.parse(
      await decryptE2eJson({
        keyBase64Url: snapshotKey.keyBase64Url,
        aad: botReadSnapshotAad(
          local.hostDaemon.environmentId,
          created.bot.id,
          readUpload.snapshotSeq,
        ),
        ciphertext: readUpload.ciphertext,
      }),
    );
    expect(decryptedRead.items.length).toBeLessThanOrEqual(3);
    expect(decryptedRead.archivePages.length).toBeGreaterThanOrEqual(2);

    // Decrypt the first generational cold-archive page and verify older messages are intact.
    const firstPageRef = decryptedRead.archivePages[0]!;
    const rawPage = received.get(
      `PUT /v1/environments/${local.hostDaemon.environmentId}/bots/${created.bot.id}/read-snapshot/pages/${firstPageRef.pageId}`,
    );
    expect(rawPage).toBeDefined();
    const pageUpload = JSON.parse(rawPage!) as { ciphertext: string };
    const decryptedPage = botReadArchivePagePlaintextSchema.parse(
      await decryptE2eJson({
        keyBase64Url: snapshotKey.keyBase64Url,
        aad: botArchivePageAad(local.hostDaemon.environmentId, created.bot.id, firstPageRef.pageId),
        ciphertext: pageUpload.ciphertext,
      }),
    );
    expect(decryptedPage.items.length).toBe(firstPageRef.itemCount);
    expect(decryptedPage.fromSeq).toBe(1);

    // Zero-wake E2E migration snapshot was also uploaded with zero plaintext!
    const migSnapPath = `PUT /v1/environments/${local.hostDaemon.environmentId}/bots/${created.bot.id}/migration-snapshot`;
    const rawMigSnap = received.get(migSnapPath);
    expect(rawMigSnap).toBeDefined();
    const migUpload = JSON.parse(rawMigSnap!) as { snapshotSeq: number; ciphertext: string };
    const decryptedMig = (await decryptE2eJson({
      keyBase64Url: snapshotKey.keyBase64Url,
      aad: botMigrationSnapshotAad(
        local.hostDaemon.environmentId,
        created.bot.id,
        migUpload.snapshotSeq,
      ),
      ciphertext: migUpload.ciphertext,
    })) as { version: number; core: { bot: { id: string; name: string } } };
    expect(decryptedMig.version).toBe(1);
    expect(decryptedMig.core.bot.id).toBe(created.bot.id);
    expect(decryptedMig.core.bot.name).toBe("Iris");
  });

  test("Host daemon cloud reporter sends signed heartbeats with nextWakeAt and triggers snapshot flush + hibernate on quota exhaustion", async () => {
    const requests: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
    const relayStub = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const parsed = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
        requests.push({ method: req.method ?? "GET", url: req.url ?? "/", body: parsed });
        if ((req.url ?? "").endsWith("/heartbeat")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ warning80: true, quotaExhausted: true }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    stubServers.push(relayStub);
    await new Promise<void>((resolve) => relayStub.listen(0, "127.0.0.1", () => resolve()));
    const addr = relayStub.address();
    if (!addr || typeof addr === "string") throw new Error("Expected TCP address.");
    const serviceOrigin = new URL(`http://127.0.0.1:${addr.port}`);

    let quotaCallbackFired = false;
    const stateDirectory = join(root, "state-cloud-reporter");
    const started = await startHostDaemon({
      host: "cli",
      stateDirectory,
      coreSockets: [join(root, "missing-core.sock")],
      port: 0,
      webAssets: assets,
      serviceOrigin,
      cloudReporter: {
        enabled: true,
        intervalMs: 60_000,
        onQuotaExhausted: () => {
          quotaCallbackFired = true;
        },
      },
    });
    if (started.kind !== "started") throw new Error("Expected the Host daemon to start.");
    running.push(started.hostDaemon);

    const hbResult = await started.hostDaemon.reportCloudHeartbeatNow(45);
    expect(hbResult.sent).toBe(true);
    expect(hbResult.quotaExhausted).toBe(true);
    expect(quotaCallbackFired).toBe(true);

    const heartbeatReq = requests.find((r) => r.url.endsWith("/heartbeat"));
    const hibernateReq = requests.find((r) => r.url.endsWith("/hibernate"));
    expect(heartbeatReq?.body["runtimeSecondsDelta"]).toBe(45);
    expect(heartbeatReq?.body).toHaveProperty("nextWakeAt");
    expect(hibernateReq).toBeDefined();
    expect(hibernateReq?.body).toHaveProperty("nextWakeAt");
  });

  test("migrates Bot E2E-encrypted between Local and Cloud Host daemons, preserving pending acceptance, Skills, Routines, SOUL/MEMORY, and returning webhook repoint targets", async () => {
    const local = await startHostDaemonWithOwner({ name: "local-src" });
    const cloud = await startHostDaemonWithOwner({ name: "cloud-dst" });

    const created = await createBot(local.botTransport, {
      name: "Nova",
      preset: "blank",
      avatar: { seed: 5, tone: 5 },
      responsibility: "Fix urgent production regressions",
      runtime: "local",
    });
    const botId = created.bot.id;

    await saveBotDocument(local.botTransport, botId, "soul", "# Nova\n\nSECRET_SOUL_RULE_8842");
    await saveBotDocument(
      local.botTransport,
      botId,
      "memory",
      "# Memory\n\n- SECRET_MEMORY_NOTE_7731",
    );
    await sendBotMessage(local.botTransport, {
      botId,
      text: "Check payment timeout bug",
      operationId: "mig-msg-1",
    });
    await new Promise((resolve) => setTimeout(resolve, 120));

    // Create a custom Skill bound to this Bot.
    await saveSkill(local.skillTransport, {
      slug: "payment-triage",
      name: "Payment Triage",
      description: "Reproduce Safari checkout failures",
      body: "# Payment Triage\n\nCheck pointerup handlers.",
      botId,
    });

    // Create a Webhook Routine so migration must return its repoint target.
    const routineCreated = await createRoutine(local.routineTransport, {
      botId,
      name: "Sentry webhook",
      instructions: "Triage incoming Sentry alerts",
      trigger: { kind: "webhook" },
    });
    expect(routineCreated.oneTimeWebhookUrl).toContain("/wh/wh_");

    // Connect a GitHub token on the source environment bound to this Bot (credentials are NEVER migrated,
    // so destination must create a credential-free `reauth_required` placeholder + `disabled` grant!).
    const fakeGithub = createServer((req, res) => {
      if (req.url === "/user") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: 9001, login: "octocat" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    stubServers.push(fakeGithub);
    await new Promise<void>((resolve) => fakeGithub.listen(0, "127.0.0.1", () => resolve()));
    const ghAddr = fakeGithub.address();
    if (!ghAddr || typeof ghAddr === "string") throw new Error("Expected fake GitHub address.");
    await connectConnectorToken(local.connectorTransport, {
      connectorId: "github",
      token: "ghp_source_only_secret_token",
      apiBaseUrlOverride: `http://127.0.0.1:${ghAddr.port}`,
      botId,
      grantLevel: "write",
    });

    // Create 1 active in_progress task AND 1 task pending acceptance (needs_you with Delivery proof).
    const runningTask = await createBotTask(local.botTransport, {
      botId,
      title: "Active background refactor",
      acceptanceCriteria: ["Refactor complete"],
    });
    const acceptanceTask = await createBotTask(local.botTransport, {
      botId,
      title: "Safari pay button fix",
      acceptanceCriteria: ["Button responds on pointerup"],
    });
    await submitDeliveryProof(local.botTransport, {
      botId,
      taskId: acceptanceTask.task.id,
      summary: ["Fixed Safari click handler"],
      additions: 12,
      deletions: 3,
      totalFiles: 1,
    });

    // Default activeTaskMode="wait" reports running task instead of silently interrupting.
    const migrationId = randomUUID();
    const waitCheck = await exportBotMigration(local.botTransport, {
      botId,
      targetEnvironmentId: cloud.hostDaemon.environmentId,
      targetRuntime: "cloud",
      activeTaskMode: "wait",
      checkOnly: true,
      migrationId,
    });
    expect(waitCheck.status).toBe("active_tasks_running");
    if (waitCheck.status !== "active_tasks_running") {
      throw new Error("Expected active_tasks_running status.");
    }
    expect(waitCheck.activeTasks.some((t) => t.id === runningTask.task.id)).toBe(true);
    expect(waitCheck.pendingAcceptanceCount).toBe(1);

    // Explicit activeTaskMode="interrupt" interrupts running task while preserving pending-acceptance task!
    const exported = await exportBotMigration(local.botTransport, {
      botId,
      targetEnvironmentId: cloud.hostDaemon.environmentId,
      targetRuntime: "cloud",
      activeTaskMode: "interrupt",
      migrationId,
    });
    expect(exported.status).toBe("ready");
    if (exported.status !== "ready") throw new Error("Expected ready migration export.");
    expect(exported.interruptedTaskIds).toContain(runningTask.task.id);
    expect(exported.pendingAcceptancePreservedCount).toBe(1);

    // Ciphertext must contain ZERO plaintext!
    expect(exported.ciphertext).not.toContain("SECRET_SOUL_RULE_8842");
    expect(exported.ciphertext).not.toContain("SECRET_MEMORY_NOTE_7731");
    expect(exported.ciphertext).not.toContain("payment-triage");

    // Import into Cloud Host daemon!
    const imported = await importBotMigration(cloud.botTransport, {
      migrationId: exported.migrationId,
      botId: exported.botId,
      sourceEnvironmentId: exported.sourceEnvironmentId,
      targetRuntime: "cloud",
      ciphertext: exported.ciphertext,
      contentHash: exported.contentHash,
      keyBase64Url: exported.keyBase64Url,
    });

    expect(imported.bot.id).toBe(botId);
    expect(imported.bot.runtime).toBe("cloud");
    expect(imported.bot.environmentId).toBe(cloud.hostDaemon.environmentId);
    expect(imported.importedSkillsCount).toBe(1);
    expect(imported.importedRoutinesCount).toBe(1);
    expect(imported.importedTasksCount).toBe(2);
    expect(imported.webhookRoutesToRepoint).toHaveLength(1);
    expect(imported.webhookRoutesToRepoint[0]?.routeId).toBeTruthy();
    expect(imported.webhookRoutesToRepoint[0]?.routineId).toBe(routineCreated.routine.id);
    expect(imported.webhookRoutesToRepoint[0]?.targetEnvironmentId).toBe(
      cloud.hostDaemon.environmentId,
    );

    // Verify destination Bot state: SOUL, MEMORY, conversation + migration activity line, tasks, proofs, skills, routines.
    const destBot = await getBot(cloud.botTransport, botId);
    expect(destBot.documents.find((d) => d.kind === "soul")?.content).toContain(
      "SECRET_SOUL_RULE_8842",
    );
    expect(destBot.documents.find((d) => d.kind === "memory")?.content).toContain(
      "SECRET_MEMORY_NOTE_7731",
    );
    expect(
      destBot.items.some(
        (item) => item.kind === "activity_summary" && item.label.startsWith("Migrated from "),
      ),
    ).toBe(true);
    expect(destBot.tasks.find((t) => t.id === acceptanceTask.task.id)?.status).toBe("needs_you");
    expect(destBot.tasks.find((t) => t.id === runningTask.task.id)?.status).toBe("canceled");
    expect(destBot.proofs).toHaveLength(1);

    const destSkills = await listSkills(cloud.skillTransport, { botId });
    expect(destSkills.skills.some((s) => s.slug === "payment-triage")).toBe(true);

    const destRoutines = await listRoutines(cloud.routineTransport, { botId });
    expect(destRoutines.routines.some((r) => r.name === "Sentry webhook")).toBe(true);

    // Migrated connector grants must NOT transfer secrets; destination creates a `reauth_required`
    // placeholder connection and binds an `off` grant until re-authorized!
    const destConnectors = await listConnectors(cloud.connectorTransport, { botId });
    const migratedConn = destConnectors.connections.find(
      (c) => c.connectorId === "github" && c.externalAccountId === "github:9001",
    );
    expect(migratedConn).toBeDefined();
    expect(migratedConn?.status).toBe("reauth_required");
    const migratedGrant = destConnectors.grants.find(
      (g) => g.botId === botId && g.connectionId === migratedConn?.id,
    );
    expect(migratedGrant?.level).toBe("off");
  });
});
