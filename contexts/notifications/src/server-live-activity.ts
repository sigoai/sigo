import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { compareInboxEntries } from "@sigo/terminals/contract";
import { z } from "zod";

import {
  formatBotLiveActivityText,
  liveActivityAssociatedData,
  MAX_LIVE_ACTIVITY_INSTALLATIONS,
  pushGatewayPath,
  type LiveActivityFront,
  type LiveActivityReport,
} from "./contract.ts";
import { GatewayCredentials, LIVE_ACTIVITY_HEARTBEAT_MS } from "./gateway-credentials.ts";
import type { InboxSource } from "./inbox-marks.ts";
import type { PushGatewayClient } from "./push-gateway-client.ts";
import {
  fitLiveActivityFront,
  localDay,
  referenceKey,
  sealWith,
  type BotPushSource,
} from "./server-types.ts";

export interface LiveActivityReporterOptions {
  db: DatabaseSync;
  gateway: PushGatewayClient | undefined;
  credentials: GatewayCredentials | undefined;
}

/** Tracks and reports this computer's Live Activity counts; unchanged payloads re-report only on heartbeat. */
export class LiveActivityReporter {
  private readonly db: DatabaseSync;
  private readonly gateway: PushGatewayClient | undefined;
  private readonly credentials: GatewayCredentials | undefined;
  /** Last Live Activity payload reported to the gateway (in-memory only). */
  private reported: { service: string; signature: string; at: number } | undefined;

  constructor(options: LiveActivityReporterOptions) {
    this.db = options.db;
    this.gateway = options.gateway;
    this.credentials = options.credentials;
  }

  /**
   * Reports this computer's current Live Activity counts to the gateway: Needs you (excluding snoozed), In progress, and Done today, omitting muted terminals;
   * the top Needs you entry is sealed individually for each phone with a registered display key. Re-reports only on heartbeat when unchanged.
   */
  async report(
    source: InboxSource,
    trusted: ReadonlySet<string>,
    botSource: BotPushSource | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const gateway = this.gateway;
    const service = gateway?.service();
    const projected = source.current();
    const botLive = botSource?.liveActivity();
    const botRunning = botLive?.running ?? 0;
    const botWaiting = botLive?.waiting ?? 0;
    const hasBots = botRunning > 0 || botWaiting > 0;
    if (!gateway || (!projected && !hasBots && !this.reported)) return;
    const now = Date.now();
    const entries = (projected?.inbox.entries ?? []).filter(({ mark }) => !mark.muted);
    const today = localDay(now);
    this.db.prepare("DELETE FROM done_turns WHERE day <> ?").run(today);
    const done = this.db.prepare("INSERT OR IGNORE INTO done_turns (day, turn) VALUES (?, ?)");
    for (const entry of entries)
      if (entry.state === "done")
        done.run(
          today,
          createHash("sha256")
            .update(JSON.stringify([...referenceKey(entry.reference), entry.createdAt, entry.turn]))
            .digest("base64url")
            .slice(0, 22),
        );
    const doneToday = this.db
      .prepare("SELECT COUNT(*) AS count FROM done_turns WHERE day = ?")
      .get(today)?.count;
    const waiting = entries
      .filter(({ group, mark }) => group === "attention" && mark.snoozedUntil === null)
      .toSorted(compareInboxEntries);
    const counts = {
      waiting: Math.min(waiting.length + botWaiting, 9999),
      working: Math.min(
        entries.filter(({ group }) => group === "active").length + botRunning,
        9999,
      ),
      doneToday: Math.min(typeof doneToday === "number" ? doneToday : 0, 9999),
    };
    const first = waiting[0];
    const baseFront: LiveActivityFront | undefined = first
      ? {
          title: first.title,
          message: first.message,
          ...(hasBots && { bots: { running: botRunning, waiting: botWaiting } }),
        }
      : hasBots
        ? {
            title: botLive?.frontTitle ?? "Bots",
            message: botLive?.frontMessage ?? formatBotLiveActivityText(botRunning, botWaiting),
            bots: { running: botRunning, waiting: botWaiting },
          }
        : undefined;
    const front = baseFront && fitLiveActivityFront(baseFront);
    const frontSince = first?.since ?? botLive?.frontSince ?? (hasBots ? now : 0);
    const keys = this.db
      .prepare(
        `SELECT k.device, k.installation, k.key, r.registration FROM live_activity_keys k
         JOIN registrations r ON r.device = k.device ORDER BY k.device`,
      )
      .all()
      .map((row) =>
        z
          .object({
            device: z.string(),
            installation: z.uuid(),
            key: z.string(),
            registration: z.string(),
          })
          .parse(row),
      )
      .filter(({ device }) => trusted.has(device))
      .slice(0, MAX_LIVE_ACTIVITY_INSTALLATIONS);
    const report = (only?: string): LiveActivityReport => ({
      counts,
      front: front
        ? {
            since: frontSince,
            sealed: Object.fromEntries(
              keys
                .filter(({ installation }) => only === undefined || installation === only)
                .map(({ installation, key }) => [
                  installation,
                  sealWith(key, liveActivityAssociatedData(installation), JSON.stringify(front)),
                ]),
            ),
          }
        : null,
    });
    // Report once per credentialed phone, carrying only its own ciphertext (SIGO-83).
    await this.credentials?.reportLiveActivity(
      keys,
      report,
      JSON.stringify([counts, frontSince, front]),
      signal,
    );
    if (!service) return;
    const signature = JSON.stringify([counts, frontSince, front, keys]);
    const reported = this.reported;
    if (
      reported?.service === service.origin &&
      reported.signature === signature &&
      now - reported.at < LIVE_ACTIVITY_HEARTBEAT_MS
    )
      return;
    const reply = await gateway.request(
      service,
      "PUT",
      pushGatewayPath(gateway.environmentId, "live-activity"),
      report(),
      signal,
    );
    this.reported =
      reply.kind === "ok" ? { service: service.origin, signature, at: now } : undefined;
  }

  /** When the push loop stops (Host daemon exits), remove this computer's counts from the gateway. Best-effort; expired entries are ignored by the gateway anyway. */
  /** Next heartbeat time for the last reported payload, if any. */
  nextHeartbeatAt(): number | undefined {
    return this.reported && this.reported.at + LIVE_ACTIVITY_HEARTBEAT_MS;
  }

  /** Clear the last reported payload so the next pass reports even if counts are unchanged. */
  reset(): void {
    this.reported = undefined;
  }

  async retire(): Promise<void> {
    await this.credentials?.retireLiveActivity();
    const gateway = this.gateway;
    const reported = this.reported;
    if (!gateway || !reported) return;
    this.reported = undefined;
    await gateway
      .request(
        new URL(reported.service),
        "DELETE",
        pushGatewayPath(gateway.environmentId, "live-activity"),
        undefined,
        AbortSignal.timeout(2000),
      )
      .catch(() => undefined);
  }
}
