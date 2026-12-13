import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

import { BOT_API_PATHS } from "@sigo/bots/contract";
import {
  CoreSessions,
  coreSocketSource,
  loadAccountLink,
  loadRelayIdentity,
} from "@sigo/environment/server";
import { readRelayOrigin } from "@sigo/relay/contract";
import { loadProgramResolver } from "@sigo/terminals/server";

import { botRuntimeRoute, BOT_ROUTE_GROUPS } from "./bot-runtime-routes.ts";
import { checkBotRuntimeStorage, createBotRuntime, type BotRuntime } from "./bot-runtime.ts";
import { hasPendingDurableRuntimeWork } from "./bot-state.ts";
import type { HostDaemonOptions } from "./daemon.ts";
import { readJson, reject, send } from "./http-io.ts";
import { createLivePreviewBroker, type LivePreviewBroker } from "./live-preview.ts";
import { findBotsUsingSubscription } from "./model-access-runtime.ts";
import {
  runtimeActivateInputSchema,
  runtimePreviewHttpSchema,
  runtimePreviewRequestSchema,
  runtimeQuotaInputSchema,
  runtimeRelayFrameSchema,
  runtimeRequestSchema,
} from "./runtime-worker-contract.ts";
import {
  listenPrivateWorkerSocket,
  MAX_INTERNAL_BODY_BYTES,
  sendParent,
  waitForParentDisconnect,
  WORKER_PROTOCOL,
  type WorkerConfig,
} from "./worker-transport.ts";

export interface RuntimeWorkerOptions {
  readonly openBotStore: NonNullable<HostDaemonOptions["openBotStore"]>;
}

/** The Runtime projection supports Bot and coding plan lifecycle; terminal byte replay stays in the supervisor. */
async function connectProjection(
  projection: NonNullable<CoreSessions["projection"]>,
  signal: AbortSignal,
): Promise<void> {
  let retry = 500;
  while (!signal.aborted) {
    try {
      await projection.ensureReady(signal);
      return;
    } catch {
      await delay(retry, undefined, { signal }).catch(() => undefined);
      retry = Math.min(retry * 2, 10_000);
    }
  }
}

function publishPush(current: BotRuntime) {
  sendParent({
    type: "push",
    alerts: current.botPushSource.listAlerts(),
    activity: current.botPushSource.liveActivity(),
  });
}

function nextWakeAtOf(current: BotRuntime): number | null {
  const wakeTimes = [
    current.botBrainEngine.getWakeState().nextWakeAt,
    current.routines.getNextScheduledWakeAt(),
    current.modelAccess.getNextWakeAt(),
  ].filter((time): time is number => typeof time === "number" && Number.isFinite(time));
  return wakeTimes.length ? Math.min(...wakeTimes) : null;
}

export async function runRuntimeWorker(
  path: string,
  config: WorkerConfig,
  workerOptions: RuntimeWorkerOptions,
): Promise<void> {
  const { stateDirectory, environmentId, coreSockets } = config;
  const storage = checkBotRuntimeStorage(workerOptions.openBotStore);
  let runtime: BotRuntime | undefined;
  let loops: readonly Promise<unknown>[] = [];
  let sessions: CoreSessions | undefined;
  let shutdown: AbortController | undefined;
  let projectionRefresh: AbortController | undefined;
  let projecting: Promise<void> | undefined;
  let unsubscribePush: (() => void) | undefined;
  let unsubscribeBotState: (() => void) | undefined;
  let livePreview: Promise<LivePreviewBroker> | undefined;
  let resolvedPreview: LivePreviewBroker | undefined;
  let stateTimer: NodeJS.Timeout | undefined;
  let lastState = "";
  let accepting = false;
  let lifecycle = Promise.resolve();
  const pending = new Set<Promise<void>>();
  const streams = new Set<ServerResponse>();

  function serviceOrigin() {
    if (config.serviceOrigin) return new URL(config.serviceOrigin);
    const link = loadAccountLink(stateDirectory);
    return link && readRelayOrigin(link.service);
  }

  function isBusy(current: BotRuntime): boolean {
    if (pending.size > 0 || streams.size > 0) return true;
    if (current.botBrainEngine.getWakeState().active) return true;
    if (current.routinesRuntime.isBusy()) return true;
    if (current.codingPlanSignIn.hasActiveSignIn()) return true;
    if (livePreview !== undefined && (!resolvedPreview || resolvedPreview.hasActiveSessions())) {
      return true;
    }
    if (current.bots.listBots().some((bot) => current.bots.isBotBusy(bot.id))) return true;
    if (current.bots.taskStore.listActiveRuns().length > 0) return true;
    const exhaustedBotIds = new Set<string>();
    for (const window of current.modelAccess.getQuotaSnapshot().windows) {
      if (window.status !== "exhausted") continue;
      for (const botId of window.affectedBotIds) exhaustedBotIds.add(botId);
    }
    return hasPendingDurableRuntimeWork(current.botsSqlite, exhaustedBotIds);
  }

  function publishState(current: BotRuntime) {
    const state = {
      type: "state",
      busy: isBusy(current),
      nextWakeAt: nextWakeAtOf(current),
      exhausted: current.modelAccess
        .getQuotaSnapshot()
        .windows.filter(({ status }) => status === "exhausted")
        .map(({ subscriptionKey, exhaustedAt, resetsAt, probeCount }) => ({
          subscriptionKey,
          exhaustedAt,
          resetsAt: resetsAt ?? null,
          probeCount,
        })),
    };
    const serialized = JSON.stringify(state);
    if (lastState === serialized) return;
    lastState = serialized;
    sendParent(state);
  }

  function refreshCoreProjection() {
    const projection = sessions?.projection;
    if (!projection) return;
    projectionRefresh?.abort();
    projectionRefresh = new AbortController();
    projecting = connectProjection(projection, projectionRefresh.signal);
  }

  async function activate(resetConditionBaselines?: boolean) {
    if (runtime) return;
    const resolveProgram = await loadProgramResolver();
    sessions = new CoreSessions(coreSockets ?? coreSocketSource(stateDirectory), {
      persistent: true,
      environmentId,
      projection: { resolveProgram },
    });
    if (!sessions.projection) throw new Error("Runtime worker requires an Environment projection.");
    const current = await createBotRuntime({
      options: {
        host: "cli",
        port: 0,
        stateDirectory,
        openBotStore: workerOptions.openBotStore,
      },
      environmentId,
      coreSessions: sessions,
      projection: sessions.projection,
      identity: await loadRelayIdentity(stateDirectory),
      serviceOrigin,
      ...(resetConditionBaselines !== undefined && { resetConditionBaselines }),
      onRoutineActivityChanged: () => {
        if (runtime) publishState(runtime);
      },
    });
    runtime = current;
    shutdown = new AbortController();
    const { signal } = shutdown;
    loops = [
      current.botRunSupervisor.start(signal),
      current.codingPlanSignIn.start(signal),
      current.routinesRuntime.startScheduler(signal),
    ].map((loop) =>
      loop.catch((error: unknown) => {
        if (!signal.aborted) console.error("Runtime loop failed.", error);
      }),
    );
    refreshCoreProjection();
    unsubscribePush = current.botPushSource.subscribe(() => publishPush(current));
    unsubscribeBotState = current.bots.subscribe(() => publishState(current));
    publishPush(current);
    publishState(current);
    stateTimer = setInterval(() => publishState(current), 1_000);
    stateTimer.unref();
    accepting = true;
  }

  async function quiesce() {
    accepting = false;
    for (const stream of streams) stream.destroy();
    await Promise.allSettled(pending);
    clearInterval(stateTimer);
    unsubscribePush?.();
    unsubscribeBotState?.();
    shutdown?.abort();
    projectionRefresh?.abort();
    sessions?.close();
    await Promise.allSettled([...loops, projecting]);
    await runtime?.close();
    runtime = undefined;
    (await livePreview?.catch(() => undefined))?.close();
    livePreview = undefined;
    resolvedPreview = undefined;
  }

  async function preview() {
    livePreview ??= (async () => {
      const broker = createLivePreviewBroker();
      try {
        await broker.startIsolatedServer();
        resolvedPreview = broker;
        return broker;
      } catch (error) {
        broker.close();
        livePreview = undefined;
        resolvedPreview = undefined;
        throw error;
      }
    })();
    return livePreview;
  }

  async function serveRuntime(
    request: IncomingMessage,
    response: ServerResponse,
    current: BotRuntime,
  ) {
    switch (request.url) {
      case "/core-changed":
        projectionRefresh?.abort();
        sessions?.reset();
        refreshCoreProjection();
        return send(response, 200, {});
      case "/tick":
        await current.routinesRuntime.tickNow();
        publishState(current);
        return send(response, 200, {});
      case "/relay-ready":
        current.routinesRuntime.onRelayReady((frame) => sendParent({ type: "relay", frame }));
        current.botSnapshots.schedulePublish();
        return send(response, 200, {});
      case "/relay-frame": {
        const { frame } = runtimeRelayFrameSchema.parse(
          await readJson(request, MAX_INTERNAL_BODY_BYTES),
        );
        current.routinesRuntime.onRelayControlFrame(frame, (reply) =>
          sendParent({ type: "relay", frame: reply }),
        );
        return send(response, 200, {});
      }
      case "/publish-snapshots":
        return send(response, 200, await current.botSnapshots.publishAllNow());
      case "/quota": {
        const { subscriptionKey, resetsAt } = runtimeQuotaInputSchema.parse(
          await readJson(request),
        );
        const window = current.modelAccess
          .getQuotaSnapshot()
          .windows.find((candidate) => candidate.subscriptionKey === subscriptionKey);
        if (window?.status !== "exhausted" || window.resetsAt !== resetsAt) {
          current.modelAccess.reportQuotaExhausted({
            subscriptionKey,
            ...(resetsAt !== null && { resetsAt }),
            reason: "Agent limit used up",
            affectedBotIds: findBotsUsingSubscription(
              current.bots,
              current.modelAccess,
              subscriptionKey,
              [],
            ),
          });
          publishState(current);
        }
        return send(response, 200, {});
      }
      case "/preview-relay": {
        const parsed = runtimePreviewRequestSchema.parse(
          await readJson(request, MAX_INTERNAL_BODY_BYTES),
        );
        return send(response, 200, await (await preview()).handleTunneledRequest(parsed));
      }
      case "/preview-http": {
        const { url, method } = runtimePreviewHttpSchema.parse(await readJson(request));
        request.url = url;
        request.method = method;
        return (await preview()).handleMainOriginHttp(request, response);
      }
    }
    const route = botRuntimeRoute(request.url ?? "");
    if (!route) return reject(response, 404, "not_found");

    const { actorId, actorLabel, body } = runtimeRequestSchema.parse(
      await readJson(request, MAX_INTERNAL_BODY_BYTES),
    );
    const lifecycle = new AbortController();
    const abort = () => lifecycle.abort();
    response.once("close", abort);
    if (response.destroyed) abort();

    try {
      const usesPreview = BOT_ROUTE_GROUPS.some(
        ({ routes, needs }) =>
          request.url !== undefined &&
          routes[request.url] === route &&
          needs.includes("livePreview"),
      );
      const broker = usesPreview ? await preview() : undefined;
      await route.action(
        request,
        response,
        {
          ...current,
          environmentId,
          get livePreview() {
            if (!broker) throw new Error("Live Preview is unavailable.");
            return broker;
          },
          runBotMigrationTransaction: (run) => current.botsSqlite.transaction(run),
        },
        body,
        {
          actorId,
          actorLabel,
          active: () => !lifecycle.signal.aborted,
          watch(controller) {
            const close = () => controller.abort();
            if (lifecycle.signal.aborted) close();
            else lifecycle.signal.addEventListener("abort", close, { once: true });
            return () => lifecycle.signal.removeEventListener("abort", close);
          },
        },
      );
    } finally {
      response.off("close", abort);
    }
  }

  const server = await listenPrivateWorkerSocket(path, (request, response) => {
    if (request.method !== "POST") return reject(response, 405, "method_not_allowed");
    if (request.url === "/health") {
      return send(response, 200, {
        protocol: WORKER_PROTOCOL,
        role: "runtime",
        storage,
      });
    }
    if (request.url === "/idle-check") {
      if (!accepting || !runtime) {
        return send(response, 200, { idle: false, nextWakeAt: null });
      }
      const nextWakeAt = nextWakeAtOf(runtime);
      if (isBusy(runtime)) {
        publishState(runtime);
        return send(response, 200, { idle: false, nextWakeAt });
      }
      accepting = false;
      return send(response, 200, { idle: true, nextWakeAt });
    }
    if (request.url === "/activate" || request.url === "/quiesce") {
      const url = request.url;
      const transition = lifecycle.then(async () => {
        if (url === "/quiesce") {
          await quiesce();
          return;
        }
        const rawBody = await readJson(request).catch(() => ({}));
        const parsed = runtimeActivateInputSchema.safeParse(rawBody);
        await activate(parsed.success ? parsed.data.resetConditionBaselines : undefined);
      });
      lifecycle = transition.catch(() => undefined);
      void transition.then(
        () => send(response, 200, {}),
        (error: unknown) => {
          console.error("Runtime worker lifecycle failed.", error);
          reject(response, 503, "runtime_unavailable");
        },
      );
      return;
    }
    if (!accepting || !runtime) return reject(response, 503, "runtime_unavailable");
    const activeRuntime = runtime;
    if (request.url === BOT_API_PATHS.stream) streams.add(response);
    const handled = serveRuntime(request, response, activeRuntime).catch((error: unknown) => {
      console.error("Runtime request failed.", error);
      if (!response.headersSent) reject(response, 500, "runtime_failed");
      else response.destroy();
    });
    pending.add(handled);
    publishState(activeRuntime);
    void handled.then(() => {
      pending.delete(handled);
      streams.delete(response);
      if (runtime === activeRuntime) publishState(activeRuntime);
    });
  });
  sendParent("listening");
  await waitForParentDisconnect(async () => {
    await lifecycle.catch(() => undefined);
    await quiesce();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });
}
