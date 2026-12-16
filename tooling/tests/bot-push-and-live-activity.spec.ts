import { createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { TEST_CLOUD_ADMIN_SECRET } from "../../apps/server/test/service.ts";
import {
  createBot,
  createBotTask,
  getBot,
  sendBotMessage,
  updateBotTask,
} from "../../contexts/bots/src/client.ts";
import {
  createRoutine,
  runRoutineNow,
  setBotRoutineMute,
} from "../../contexts/routines/src/client.ts";
import { startLocalService } from "./account-fixture.ts";
import {
  createPatToken,
  startBlackBoxDaemonLinkedToRelay,
  waitForBotIdle,
  type BlackBoxDaemonHarness,
} from "./cloud-environment-fixture.ts";
import {
  createDevice,
  environmentRequest,
  proveDevice,
  proveGrant,
  type EnvironmentTarget,
} from "./environment-client.ts";

const pushPayloadSchema = z.object({
  state: z.string(),
  bot: z
    .object({
      cardId: z.string(),
    })
    .optional(),
});

test.describe("Bot DecisionCard and Routine hit push alerts + iOS Live Activity (SIGO-867)", () => {
  test.setTimeout(120_000);

  test("delivers encrypted Bot DecisionCard and Routine hit alerts plus iOS Live Activity updates on a fake push gateway", async () => {
    const root = mkdtempSync(join(tmpdir(), "sigo-bot-push-e2e-"));
    const { service } = await startLocalService({
      webOrigin: "http://127.0.0.1:5173",
      bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET },
    });

    const pushedAlerts: string[] = [];
    const liveActivityReports: string[] = [];
    const pushGateway = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req.setEncoding("utf8")) body += chunk;
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/v1/push/credential/send") {
        pushedAlerts.push(body);
        res.end(JSON.stringify({ data: { status: "ok", id: randomUUID() } }));
        return;
      }
      if (req.url === "/v1/push/credential/live-activity") {
        if (req.method === "PUT") liveActivityReports.push(body);
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.end(JSON.stringify({ data: {} }));
    });
    pushGateway.listen(0, "127.0.0.1");
    await once(pushGateway, "listening");
    const gwAddr = pushGateway.address();
    if (!gwAddr || typeof gwAddr === "string") throw new Error("Missing fake push gateway port.");
    const gatewayOrigin = `http://127.0.0.1:${gwAddr.port}`;

    let comp: BlackBoxDaemonHarness | undefined;
    try {
      const account = await createTestAccount(await service.d1());
      const patToken = await createPatToken(service, account.sessionToken);
      comp = await startBlackBoxDaemonLinkedToRelay({
        root,
        name: "PushBotHost",
        relayOrigin: service.origin.origin,
        patToken,
        failingCodex: true,
      });

      let envRecord: { id: string; publicKey: string; online: boolean } | undefined;
      await expect(async () => {
        const res = await service.fetch("/v1/account/environments", {
          headers: { Authorization: `Bearer ${account.sessionToken}` },
        });
        const list = z
          .object({
            environments: z.array(
              z.object({ id: z.string(), publicKey: z.string(), online: z.boolean() }),
            ),
          })
          .parse(await res.json());
        envRecord = list.environments.find((e) => e.id === comp!.environmentId);
        expect(envRecord?.online).toBe(true);
      }).toPass({ timeout: 20_000 });

      const tokenRes = await service.fetch("/api/auth/token", {
        headers: { Authorization: `Bearer ${account.sessionToken}` },
      });
      const accountToken = z.object({ token: z.string() }).parse(await tokenRes.json()).token;
      const target: EnvironmentTarget = {
        relay: service.relayOrigin,
        webOrigin: service.webOrigin,
        environmentId: envRecord!.id,
        pin: envRecord!.publicKey,
        accountToken,
        account: { service: service.origin, session: account.sessionToken },
      };

      const device = await createDevice();
      const grantRes = await service.fetch(
        `/v1/account/environments/${target.environmentId}/grant`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${account.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ key: device.key }),
        },
      );
      expect(grantRes.status).toBe(200);
      const { grant } = z.object({ grant: z.string() }).parse(await grantRes.json());
      const grantProof = await proveGrant(target, device);
      const granted = await environmentRequest(target, "/api/grant", { ...grantProof, grant });
      expect(granted.status).toBe(200);
      const session = granted.session;
      if (!session) throw new Error("Expected trusted device session.");

      const pushKey = randomBytes(32);
      const registration = randomUUID();
      const laKey = randomBytes(32);
      const installation = randomUUID();
      const credential = randomBytes(32).toString("base64url");

      const regProof = await proveDevice(target, device, "push-register", session);
      const regReply = await environmentRequest(
        target,
        "/api/push/register",
        {
          ...regProof,
          registration,
          encryptionKey: pushKey.toString("base64"),
          token: "ExpoPushToken[bot-push-e2e]",
          platform: "ios",
          gatewayCredential: { gateway: gatewayOrigin, credential },
          liveActivity: { installation, displayKey: laKey.toString("base64") },
        },
        session,
      );
      expect(regReply.status).toBe(200);

      function decryptPush(raw: string) {
        const parsed = z
          .object({
            message: z.object({
              data: z.object({ registration: z.string(), sealed: z.string() }),
            }),
          })
          .parse(JSON.parse(raw));
        const packet = Buffer.from(parsed.message.data.sealed, "base64");
        const decipher = createDecipheriv("aes-256-gcm", pushKey, packet.subarray(0, 12));
        decipher.setAAD(Buffer.from(`Sigo push v1\n${registration}`));
        decipher.setAuthTag(packet.subarray(-16));
        return pushPayloadSchema.parse(
          JSON.parse(
            Buffer.concat([decipher.update(packet.subarray(12, -16)), decipher.final()]).toString(),
          ),
        );
      }

      function decryptLiveActivityFront(raw: string): {
        counts: { waiting: number; working: number; doneToday: number };
        front: { title: string } | null;
      } {
        const parsed = z
          .object({
            counts: z.object({ waiting: z.number(), working: z.number(), doneToday: z.number() }),
            front: z
              .object({
                since: z.number(),
                sealed: z.record(z.string(), z.string()),
              })
              .nullable(),
          })
          .parse(JSON.parse(raw));
        if (!parsed.front) return { counts: parsed.counts, front: null };
        const sealed = parsed.front.sealed[installation];
        if (!sealed) return { counts: parsed.counts, front: null };
        const packet = Buffer.from(sealed, "base64");
        const decipher = createDecipheriv("aes-256-gcm", laKey, packet.subarray(0, 12));
        decipher.setAAD(Buffer.from(`Sigo live activity v1\n${installation}`));
        decipher.setAuthTag(packet.subarray(-16));
        return {
          counts: parsed.counts,
          front: z
            .object({ title: z.string() })
            .parse(
              JSON.parse(
                Buffer.concat([
                  decipher.update(packet.subarray(12, -16)),
                  decipher.final(),
                ]).toString(),
              ),
            ),
        };
      }

      // 1. Create Bot and trigger a real DecisionCard (Error card via failing coding plan).
      const created = await createBot(comp.botTransport, {
        name: "AlertSentinel",
        preset: "blank",
        runtime: "local",
        avatar: { seed: 2, tone: 4 },
      });
      const botId = created.bot.id;

      await sendBotMessage(comp.botTransport, {
        botId,
        text: "SECRET_PROMPT_CHECK_BILLING",
        operationId: "op-fail-card-1",
      });
      await waitForBotIdle(comp.botTransport, botId);

      const detailAfterFail = await getBot(comp.botTransport, botId);
      const pendingCard = detailAfterFail.decisionCards.find((c) => c.status === "pending");
      expect(pendingCard).toBeTruthy();

      // 2. Create a Routine and fire it twice (first pushes, second suppressed by cooldown).
      const routine = await createRoutine(comp.routineTransport, {
        botId,
        name: "Nightly Billing Audit",
        trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 3_600_000 },
        instructions: "Check billing anomalies.",
        cooldownMs: 300_000,
      });
      const runFirst = await runRoutineNow(comp.routineTransport, {
        routineId: routine.routine.id,
        triggerSummary: "Scheduled check",
      });
      expect(runFirst.executed).toBe(true);
      const runSecond = await runRoutineNow(comp.routineTransport, {
        routineId: routine.routine.id,
        triggerSummary: "Cooldown check",
      });
      expect(runSecond.executed).toBe(true);

      // 3. Mark a BotTask `needs_you` so Live Activity reflects waiting Bot work.
      const task = await createBotTask(comp.botTransport, {
        botId,
        title: "Review billing patch",
        startSession: false,
      });
      await updateBotTask(comp.botTransport, {
        botId,
        taskId: task.task.id,
        action: "set_status",
        status: "needs_you",
      });

      const routinePrefix = `routine:${routine.routine.id}:`;
      await expect
        .poll(
          () => {
            const decrypted = pushedAlerts.map(decryptPush);
            const hasDecision = decrypted.some((d) => d.bot?.cardId === pendingCard!.id);
            const hasRoutine = decrypted.some((d) => d.bot?.cardId.startsWith(routinePrefix));
            return hasDecision && hasRoutine;
          },
          { timeout: 15_000 },
        )
        .toBe(true);

      for (const raw of pushedAlerts) {
        expect(raw).not.toContain("AlertSentinel");
        expect(raw).not.toContain("Nightly Billing Audit");
        expect(raw).not.toContain("SECRET_PROMPT_CHECK_BILLING");
      }

      const routinePushCount = pushedAlerts
        .map(decryptPush)
        .filter((d) => d.bot?.cardId.startsWith(routinePrefix)).length;
      expect(routinePushCount).toBe(1);

      await expect
        .poll(
          () =>
            liveActivityReports.some((raw) => {
              const decoded = decryptLiveActivityFront(raw);
              return (
                decoded.counts.waiting >= 1 &&
                decoded.front !== null &&
                decoded.front.title === "AlertSentinel"
              );
            }),
          { timeout: 15_000 },
        )
        .toBe(true);
      for (const raw of liveActivityReports) {
        expect(raw).not.toContain("AlertSentinel");
        expect(raw).not.toContain("Review billing patch");
      }

      // Muting the Bot withdraws previously delivered active alerts ("handled").
      await setBotRoutineMute(comp.routineTransport, { botId, muted: true });
      await expect
        .poll(() => pushedAlerts.map(decryptPush).some((d) => d.state === "handled"), {
          timeout: 15_000,
        })
        .toBe(true);
    } finally {
      await comp?.close();
      pushGateway.closeAllConnections();
      pushGateway.close();
      await service.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
