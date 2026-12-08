import { createHash, randomUUID } from "node:crypto";

import {
  cloudEnvironmentHeartbeatPath,
  cloudEnvironmentHibernatePath,
} from "@sigo/cloud-environments/contract";
import { ENVIRONMENT_REQUEST_SCHEME, environmentRequestMessage } from "@sigo/relay/contract";
import { z } from "zod";

const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;

const heartbeatReplySchema = z.object({
  warning80: z.boolean().optional(),
  quotaExhausted: z.boolean().optional(),
});

export interface CloudReporterOptions {
  readonly environmentId: string;
  readonly serviceOrigin: () => URL | undefined;
  readonly signEnvironmentMessage: (message: string) => Promise<string>;
  readonly getNextScheduledWakeAt: () => number | null;
  readonly onQuotaExhausted?: () => Promise<void> | void;
  readonly intervalMs?: number | undefined;
  readonly fetchFn?: typeof globalThis.fetch | undefined;
  readonly now?: (() => number) | undefined;
}

export interface CloudHeartbeatReportResult {
  readonly sent: boolean;
  readonly quotaExhausted: boolean;
  readonly warning80: boolean;
}

export interface CloudReporter {
  start(signal: AbortSignal): Promise<void>;
  reportHeartbeatNow(runtimeSecondsDelta?: number): Promise<CloudHeartbeatReportResult>;
  reportHibernateNow(reason?: string): Promise<boolean>;
}

/**
 * Companion-to-CloudEnvironmentDO lifecycle reporter (ADR-0030, SIGO-379):
 * - Periodically reports signed `/v1/cloud/environments/:id/heartbeat` with elapsed runtime seconds and `nextWakeAt`.
 * - Reports `getNextScheduledWakeAt()` on hibernation (`POST /v1/cloud/environments/:id/hibernate`).
 * - Triggers immediate hibernation + snapshot flush when monthly cloud quota hits 100% exhaustion.
 */
export function createCloudReporter(options: CloudReporterOptions): CloudReporter {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const clock = options.now ?? (() => Date.now());
  const intervalMs = Math.max(100, options.intervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS);

  let lastReportedAt = clock();
  let hibernated = false;

  async function signedPost(
    path: string,
    payload: Record<string, unknown>,
  ): Promise<Response | undefined> {
    const origin = options.serviceOrigin();
    if (!origin) return undefined;
    const body = JSON.stringify(payload);
    const timestamp = clock();
    const bodyDigest = createHash("sha256").update(body).digest("base64url");
    const message = environmentRequestMessage({
      method: "POST",
      path,
      timestamp,
      bodyDigest,
    });
    const signature = await options.signEnvironmentMessage(message);
    return fetchFn(new URL(path, origin), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `${ENVIRONMENT_REQUEST_SCHEME} ${timestamp}.${signature}`,
      },
      body,
      signal: AbortSignal.timeout(5_000),
    });
  }

  async function reportHibernateNow(): Promise<boolean> {
    if (hibernated) return true;
    const now = clock();
    const elapsedSeconds = Math.max(0, Math.floor((now - lastReportedAt) / 1000));
    lastReportedAt = now;
    const nextWakeAt = options.getNextScheduledWakeAt();
    try {
      const response = await signedPost(cloudEnvironmentHibernatePath(options.environmentId), {
        nextWakeAt,
        runtimeSecondsDelta: elapsedSeconds,
        settlementId: `hib-${options.environmentId}-${randomUUID().slice(0, 12)}`,
      });
      if (response?.ok) {
        hibernated = true;
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  async function reportHeartbeatNow(
    explicitDeltaSeconds?: number,
  ): Promise<CloudHeartbeatReportResult> {
    const now = clock();
    const deltaSeconds =
      explicitDeltaSeconds !== undefined
        ? Math.max(0, Math.floor(explicitDeltaSeconds))
        : Math.max(0, Math.floor((now - lastReportedAt) / 1000));
    lastReportedAt = now;
    const nextWakeAt = options.getNextScheduledWakeAt();

    try {
      const response = await signedPost(cloudEnvironmentHeartbeatPath(options.environmentId), {
        runtimeSecondsDelta: deltaSeconds,
        settlementId: `hb-${options.environmentId}-${randomUUID().slice(0, 12)}`,
        nextWakeAt,
      });
      if (!response || !response.ok) {
        return { sent: false, quotaExhausted: false, warning80: false };
      }
      const parsed = heartbeatReplySchema.safeParse(await response.json().catch(() => ({})));
      const quotaExhausted = parsed.success && parsed.data.quotaExhausted === true;
      const warning80 = parsed.success && parsed.data.warning80 === true;
      if (quotaExhausted) {
        await options.onQuotaExhausted?.();
        await reportHibernateNow();
      }
      return { sent: true, quotaExhausted, warning80 };
    } catch {
      return { sent: false, quotaExhausted: false, warning80: false };
    }
  }

  async function start(signal: AbortSignal): Promise<void> {
    let ticking = false;
    const tick = async () => {
      if (ticking || signal.aborted || hibernated) return;
      ticking = true;
      try {
        await reportHeartbeatNow();
      } finally {
        ticking = false;
      }
    };

    return new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const timer = setInterval(() => {
        void tick();
      }, intervalMs);
      timer.unref();
      signal.addEventListener(
        "abort",
        () => {
          clearInterval(timer);
          resolve();
        },
        { once: true },
      );
    });
  }

  return {
    start,
    reportHeartbeatNow,
    reportHibernateNow,
  };
}
