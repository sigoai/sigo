import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

import type { BotRuntime } from "./bot-runtime.ts";
import { reject, send } from "./http-io.ts";
import {
  DEFAULT_UPGRADE_DRAIN_MS,
  runtimeDrainInputSchema,
  type RuntimeDrainResult,
} from "./runtime-worker-contract.ts";

const MAX_DRAIN_BODY_BYTES = 4_096;

export interface RuntimeWorkerDrainDeps {
  readonly runtime: BotRuntime | undefined;
  readonly pending: ReadonlySet<Promise<void>>;
  readonly stopAccepting: () => void;
  readonly stopScheduler: () => void;
  readonly waitForLoops: () => Promise<void>;
}

type DrainPayloadParseResult =
  | { readonly ok: true; readonly timeoutMs: number }
  | { readonly ok: false };

async function parseDrainPayload(request: IncomingMessage): Promise<DrainPayloadParseResult> {
  let body = "";
  for await (const chunk of request.setEncoding("utf8").iterator({ destroyOnReturn: false })) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_DRAIN_BODY_BYTES) {
      request.resume();
      return { ok: false };
    }
  }
  if (body.trim() === "") {
    return { ok: true, timeoutMs: DEFAULT_UPGRADE_DRAIN_MS };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return { ok: false };
  }
  const parsed = runtimeDrainInputSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false };
  }
  return { ok: true, timeoutMs: parsed.data.timeoutMs };
}

/**
 * Drain active Bot turns, Routine ticks, and in-flight Runtime requests within a bounded window
 * before a planned Host daemon upgrade restart (ADR-0067).
 */
export async function drainRuntimeWorkerWork(
  deps: RuntimeWorkerDrainDeps,
  timeoutMs: number,
): Promise<RuntimeDrainResult> {
  deps.stopAccepting();
  deps.stopScheduler();
  const { runtime } = deps;
  if (!runtime) {
    return { drained: true, timedOut: false, interruptedTurns: 0, uncertainActionCount: 0 };
  }

  const deadline = Date.now() + Math.max(0, Math.floor(timeoutMs));
  const remainingMs = () => Math.max(0, deadline - Date.now());

  if (deps.pending.size > 0) {
    const budget = remainingMs();
    if (budget > 0) {
      await Promise.race([Promise.allSettled(deps.pending), delay(budget)]);
    }
  }

  while (runtime.routinesRuntime.isBusy() && remainingMs() > 0) {
    await delay(Math.min(25, remainingMs()));
  }

  const botDrain = await runtime.bots.drainForUpgrade(remainingMs());
  const loopGrace = Math.min(250, Math.max(50, remainingMs()));
  await Promise.race([deps.waitForLoops(), delay(loopGrace)]);

  const timedOut = !botDrain.completedCleanly || runtime.routinesRuntime.isBusy();
  return {
    drained: !timedOut,
    timedOut,
    interruptedTurns: botDrain.interruptedTurns,
    uncertainActionCount: botDrain.uncertainActionCount,
  };
}

export function handleRuntimeDrainRequest(
  request: IncomingMessage,
  response: ServerResponse,
  lifecycle: Promise<void>,
  deps: RuntimeWorkerDrainDeps,
): Promise<void> {
  const payloadPromise = parseDrainPayload(request);
  const transition = lifecycle.then(async () => {
    const parsed = await payloadPromise;
    if (!parsed.ok) return { kind: "invalid" as const };
    return {
      kind: "drained" as const,
      result: await drainRuntimeWorkerWork(deps, parsed.timeoutMs),
    };
  });
  void transition.then(
    (outcome) => {
      if (outcome.kind === "invalid") {
        reject(response, 400, "invalid_request");
        return;
      }
      send(response, 200, outcome.result);
    },
    (error: unknown) => {
      console.error("Runtime worker drain failed.", error);
      reject(response, 503, "runtime_unavailable");
    },
  );
  return transition.then(
    () => undefined,
    () => undefined,
  );
}
