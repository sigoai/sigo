import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";

import type { PreviewProxyRequest, PreviewProxyResponse } from "@sigo/cloud-environments/contract";
import type { BotPushSource } from "@sigo/notifications/server";

import { AccessUnavailable } from "./access-authority.ts";
import type { AccessSupervisor, PreparedAccess } from "./access-supervisor.ts";
import type { ApiCaller, ApiOptions } from "./api-context.ts";
import { authorizeBotRoute, type BotScopeRoute } from "./bot-route-auth.ts";
import { ChannelResponse } from "./channel-io.ts";
import { onApiClose, reject, type ApiRequest, type ApiResponse } from "./http-io.ts";
import { RelayUnavailable, type PreparedRelay, type RelaySupervisor } from "./relay-supervisor.ts";
import {
  runtimeEventSchema,
  runtimePreviewReplySchema,
  runtimeSnapshotReplySchema,
} from "./runtime-worker-contract.ts";
import type { PreparedStreams, StreamsSupervisor } from "./streams-supervisor.ts";
import { MAX_WORKBENCH_BODY_BYTES } from "./workbench.ts";
import { prepareWorker, type WorkerProcess } from "./worker-process.ts";
import { requestWorkerJson, workerRequest, type WorkerConfig } from "./worker-transport.ts";
import { createReplicaSupervisor } from "./workspace-replica-supervisor.ts";

export interface RuntimeSupervisorOptions {
  readonly executable: string;
  readonly replica?: boolean;
  readonly currentExecutable?: () => Promise<string | undefined>;
  readonly watchCurrent?: boolean;
}

export interface RuntimeSupervisor {
  readonly pushSource: BotPushSource;
  nextWakeAt(): number | null;
  exhausted(
    subscriptionKey: string,
  ): { readonly exhaustedAt: number; readonly resetsAt: number | null } | undefined;
  reportQuota(subscriptionKey: string, resetsAt: number | null): void;
  publishSnapshots(): Promise<{
    readonly published: boolean;
    readonly presenceSeq: number | null;
    readonly botsPublished: number;
  }>;
  onCoreChanged(): void;
  onRelayReady(send: (frame: string) => void): void;
  onRelayFrame(frame: string): void;
  relayPreview(request: PreviewProxyRequest): Promise<PreviewProxyResponse>;
  previewHttp(request: IncomingMessage, response: ServerResponse): Promise<void>;
  serveRoute(
    request: ApiRequest,
    response: ApiResponse,
    route: BotScopeRoute,
    caller: ApiCaller,
    api: Pick<ApiOptions, "access" | "origin" | "watchCore">,
  ): Promise<void>;
  start(): Promise<void>;
  upgrade(): Promise<void>;
  stop(): Promise<void>;
}

interface RuntimeWorker {
  readonly process: WorkerProcess;
  forwardEvents(): void;
}

export function createRuntimeSupervisor(
  options: RuntimeSupervisorOptions,
  config: WorkerConfig,
  log: (message: string) => void,
  streams: StreamsSupervisor,
  access: Pick<AccessSupervisor, "prepareUpgrade">,
  relay: Pick<RelaySupervisor, "start" | "prepare">,
): RuntimeSupervisor {
  const shutdown = new AbortController();
  let active: RuntimeWorker | undefined;
  let cutover: Promise<void> | undefined;
  let executable = options.executable;
  let operations = Promise.resolve();
  let rejectedExecutable: string | undefined;
  let pendingUpgrade: Promise<void> | undefined;
  let watch: NodeJS.Timeout | undefined;
  let relaySend: ((frame: string) => void) | undefined;
  let alerts: ReturnType<BotPushSource["listAlerts"]> = [];
  let activity: ReturnType<BotPushSource["liveActivity"]> = { running: 0, waiting: 0 };
  let runtimeState:
    | Extract<ReturnType<typeof runtimeEventSchema.parse>, { type: "state" }>
    | undefined;
  const pushListeners = new Set<() => void>();

  function enqueue(operation: () => Promise<void>): Promise<void> {
    const running = operations.then(() => {
      shutdown.signal.throwIfAborted();
      return operation();
    });
    operations = running.catch(() => undefined);
    return running;
  }

  const replica = options.replica
    ? createReplicaSupervisor({
        config,
        signal: shutdown.signal,
        log,
        onExit(process) {
          void enqueue(async () => {
            await process.stop();
            while (!shutdown.signal.aborted) {
              if (replica?.current) return;
              await delay(250, undefined, { signal: shutdown.signal });
              try {
                await startReplica(executable);
                return;
              } catch {
                log("Replica worker restart failed; retrying.");
                await delay(750, undefined, { signal: shutdown.signal });
              }
            }
          }).catch(() => undefined);
        },
      })
    : undefined;

  async function startReplica(file: string) {
    if (!replica) return;
    const candidate = await replica.prepare(file);
    try {
      await candidate.activate();
      replica.publish(candidate);
    } catch (error) {
      await candidate.stop();
      throw error;
    }
  }

  function worker() {
    const current = active?.process;
    if (!current || current.signal.aborted) throw new Error("Runtime worker is unavailable.");
    return current;
  }

  function rpc(path: string, body?: unknown) {
    return requestWorkerJson(worker().path, path, body);
  }

  function notifyWorker(path: string, body?: unknown) {
    void Promise.resolve()
      .then(() => rpc(path, body))
      .catch(() => undefined);
  }

  async function prepare(file: string): Promise<RuntimeWorker> {
    let current: RuntimeWorker | undefined;
    let push: Extract<ReturnType<typeof runtimeEventSchema.parse>, { type: "push" }> | undefined;
    let state: Extract<ReturnType<typeof runtimeEventSchema.parse>, { type: "state" }> | undefined;
    const process = await prepareWorker({
      executable: file,
      config,
      role: "runtime",
      signal: shutdown.signal,
      onMessage(message) {
        const event = runtimeEventSchema.safeParse(message);
        if (!event.success) return;
        switch (event.data.type) {
          case "push":
            push = event.data;
            break;
          case "state":
            state = event.data;
            break;
          case "relay":
            if (current && current === active) relaySend?.(event.data.frame);
            return;
        }
        if (current && current === active) current.forwardEvents();
      },
    });
    current = {
      process,
      forwardEvents() {
        runtimeState = state;
        if (push) {
          alerts = push.alerts;
          activity = push.activity;
          push = undefined;
          for (const notify of pushListeners) notify();
        }
      },
    };
    return current;
  }

  function publish(next: RuntimeWorker) {
    active = next;
    executable = next.process.executable;
    next.forwardEvents();
    log(`Runtime worker active (pid ${next.process.pid}).`);
    if (relaySend) notifyWorker("/relay-ready");
    void next.process.exited.then((reason) => {
      if (active !== next || shutdown.signal.aborted) return;
      active = undefined;
      runtimeState = undefined;
      log(`Runtime worker exited (${reason}); restarting.`);
      void enqueue(async () => {
        await next.process.stop();
        while (!shutdown.signal.aborted) {
          await delay(250, undefined, { signal: shutdown.signal });
          if (active) return;
          try {
            await startWorker(executable);
            return;
          } catch {
            log("Runtime worker restart failed; retrying.");
            await delay(750, undefined, { signal: shutdown.signal });
          }
        }
      }).catch(() => undefined);
    });
  }

  async function startWorker(file: string) {
    const candidate = await prepare(file);
    try {
      await candidate.process.activate();
      publish(candidate);
    } catch (error) {
      await candidate.process.stop();
      throw error;
    }
  }

  class RuntimeSelectionChanged extends Error {}

  async function rollForward() {
    const previous = active;
    const target = await options.currentExecutable?.();
    if (!previous || !target || target === executable || target === rejectedExecutable) return;
    const roles = replica
      ? "Runtime, Streams, Access, and Replica"
      : "Runtime, Streams, and Access";
    log(`Checking the candidate ${roles} workers and Relay readiness.`);
    let candidate: RuntimeWorker | undefined;
    let candidateStreams: PreparedStreams | undefined;
    let candidateAccess: PreparedAccess | undefined;
    let candidateReplica: WorkerProcess | undefined;
    let candidateRelay: PreparedRelay | undefined;
    const previousReplica = replica?.current;
    let transferring = false;
    let releaseCutover: (() => void) | undefined;
    try {
      candidate = await prepare(target);
      if (candidate.process.health.storage !== previous.process.health.storage)
        throw new Error(
          "The Runtime schema changed and requires a new installed service executable.",
        );
      candidateStreams = await streams.prepare(target);
      candidateAccess = await access.prepareUpgrade(target);
      candidateReplica = await replica?.prepare(target);
      candidateRelay = await relay.prepare(target);
      if ((await options.currentExecutable?.()) !== target)
        throw new RuntimeSelectionChanged("The selected runtime changed during readiness.");
      transferring = true;
      cutover = new Promise((resolve) => {
        releaseCutover = resolve;
      });
      // Stop admission while the old generation drains. The old workers retain their stores until quiesce acknowledges.
      active = undefined;
      await previous.process.quiesce();
      await previousReplica?.quiesce();
      await candidate.process.activate();
      await candidateReplica?.activate();
      await candidateAccess.activate();
      if ((await options.currentExecutable?.()) !== target)
        throw new RuntimeSelectionChanged("The selected runtime changed during activation.");
      // Relay keeps the previous registration until the state owners have activated.
      await candidateRelay?.commit();
      if ((await options.currentExecutable?.()) !== target)
        throw new RuntimeSelectionChanged("The selected runtime changed during Relay commit.");
      candidateAccess.assertReady();
      candidateRelay?.assertReady();
      candidate.process.signal.throwIfAborted();
      candidateReplica?.signal.throwIfAborted();
      candidateStreams.promote();
      candidateAccess.publish();
      publish(candidate);
      if (candidateReplica) replica?.publish(candidateReplica);
      candidateRelay?.publish();
      rejectedExecutable = undefined;
    } catch (error) {
      if (
        !(
          error instanceof AccessUnavailable ||
          error instanceof RelayUnavailable ||
          error instanceof RuntimeSelectionChanged
        )
      )
        rejectedExecutable = target;
      for (const result of await Promise.allSettled([
        candidate?.process.stop(),
        candidateStreams?.dispose(),
        candidateAccess?.rollback(),
        candidateReplica?.stop(),
        candidateRelay?.rollback(),
      ])) {
        if (result.status === "rejected") log(String(result.reason));
      }
      log(
        `Runtime worker upgrade rolled back: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (!transferring) return;
      await Promise.all([
        previous.process
          .activate()
          .then(() => publish(previous))
          .catch(async () => {
            await previous.process.stop();
            await startWorker(executable);
          }),
        previousReplica?.signal.aborted
          ? undefined
          : previousReplica?.activate().catch(() => previousReplica.stop()),
      ]);
      return;
    } finally {
      if (releaseCutover) {
        cutover = undefined;
        releaseCutover();
      }
    }
    log(`Promoted the candidate ${roles} workers.`);
    for (const result of await Promise.allSettled([
      previous.process.stop(),
      candidateAccess?.retire(),
      previousReplica?.stop(),
      candidateRelay?.retire(),
    ])) {
      if (result.status === "rejected") log(String(result.reason));
    }
  }

  async function forward(
    path: string,
    response: ApiResponse,
    body: unknown,
    authorization?: { readonly signal: AbortSignal; readonly active: () => boolean },
  ) {
    const closed = new AbortController();
    const abort = () => closed.abort();
    const unwatchResponse = onApiClose(response, abort);
    if (response.destroyed) abort();
    const signal = AbortSignal.any([
      closed.signal,
      shutdown.signal,
      ...(authorization ? [authorization.signal] : []),
    ]);
    try {
      if (authorization && cutover) {
        // Wait only before first dispatch. The Access watch and the final check fence any request
        // whose session is revoked while the old Runtime releases its writer.
        await Promise.race([cutover, delay(1500, undefined, { signal, ref: false })]);
      }
      signal.throwIfAborted();
      if (authorization && !authorization.active())
        return reject(response, 401, "session_required");
      const current = worker();
      const upstream = await workerRequest(current.path, path, {
        body,
        signal: AbortSignal.any([signal, current.signal]),
      }).response;
      response.writeHead(upstream.statusCode ?? 502, upstream.headers);
      if (response instanceof ChannelResponse) {
        for await (const chunk of upstream) await response.writeChunk(chunk);
        response.end();
        await response.finished();
      } else await pipeline(upstream, response);
    } catch {
      if (!response.headersSent && !response.destroyed)
        reject(response, 503, "runtime_unavailable");
      else response.destroy();
    } finally {
      unwatchResponse();
    }
  }

  function upgrade() {
    pendingUpgrade ??= enqueue(rollForward).finally(() => {
      pendingUpgrade = undefined;
    });
    return pendingUpgrade;
  }
  return {
    pushSource: {
      listAlerts: () => alerts,
      liveActivity: () => activity,
      subscribe(listener) {
        pushListeners.add(listener);
        return () => {
          pushListeners.delete(listener);
        };
      },
    },
    nextWakeAt: () => runtimeState?.nextWakeAt ?? null,
    exhausted(subscriptionKey) {
      const window = runtimeState?.exhausted.find(
        (entry) => entry.subscriptionKey === subscriptionKey,
      );
      if (!window) return undefined;
      return {
        exhaustedAt: window.exhaustedAt ?? Date.now(),
        resetsAt: window.probeCount === 0 ? window.resetsAt : null,
      };
    },
    reportQuota: (subscriptionKey, resetsAt) =>
      notifyWorker("/quota", { subscriptionKey, resetsAt }),
    publishSnapshots: async () => runtimeSnapshotReplySchema.parse(await rpc("/publish-snapshots")),
    onCoreChanged: () => notifyWorker("/core-changed"),
    onRelayReady(send) {
      relaySend = send;
      notifyWorker("/relay-ready");
    },
    onRelayFrame: (frame) => notifyWorker("/relay-frame", { frame }),
    relayPreview: async (request) =>
      runtimePreviewReplySchema.parse(await rpc("/preview-relay", request)),
    previewHttp: (request, response) =>
      forward("/preview-http", response, { url: request.url, method: request.method }),
    async serveRoute(request, response, route, caller, api) {
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        return reject(response, 405, "method_not_allowed");
      }
      if (
        Number(request.headers["content-length"]) > (route.maxBodyBytes ?? MAX_WORKBENCH_BODY_BYTES)
      ) {
        request.resume();
        return reject(response, 413, "payload_too_large");
      }
      const authorized = await authorizeBotRoute(
        request,
        response,
        api,
        caller,
        route.maxBodyBytes,
      );
      if (!authorized) return;
      const { access, body } = authorized;
      const lifetime = new AbortController();
      const unwatch = access.watch(lifetime);
      if (!access.active()) lifetime.abort();
      try {
        await forward(
          request.url ?? "/",
          response,
          { actorId: access.actorId, actorLabel: access.actorLabel, body },
          { signal: lifetime.signal, active: () => access.active() },
        );
      } finally {
        unwatch();
      }
    },
    async start() {
      await enqueue(async () => {
        await streams.start(executable);
        await startWorker(executable);
        await startReplica(executable);
        await relay.start();
      });
      if (options.watchCurrent) {
        await upgrade();
        watch = setInterval(() => void upgrade().catch(() => undefined), 1_000);
        watch.unref();
      }
    },
    upgrade,
    async stop() {
      shutdown.abort();
      clearInterval(watch);
      await operations;
      await Promise.all([active?.process.stop(), streams.stop(), replica?.stop()]);
    },
  };
}
