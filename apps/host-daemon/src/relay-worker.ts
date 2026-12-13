import { ServiceDiscovery } from "@sigo/access/server";
import { RELAY_PREVIEW_REQUEST, RELAY_WEBHOOK_DELIVER } from "@sigo/cloud-environments/contract";
import { loadRelayIdentity, runRelayConnector } from "@sigo/environment/server";
import { relayEnvironmentPath, type StreamTunnelRoute } from "@sigo/relay/contract";
import type { Carrier } from "@sigo/secure-channel";
import { z } from "zod";

import { runAuxiliaryWorker } from "./auxiliary-worker.ts";
import { readJson, reject, send } from "./http-io.ts";
import {
  forwardRelayChannel,
  relayChannelBridgeSchema,
  type RelayChannelBridgeAddress,
} from "./relay-channel-bridge.ts";
import { MAX_INTERNAL_BODY_BYTES, sendParent, type WorkerConfig } from "./worker-transport.ts";

export interface RelayWorkerActivation {
  readonly service?: string | undefined;
  readonly port: number;
  readonly tunnelKey: string;
  readonly streamRoutes: readonly StreamTunnelRoute[];
  readonly standby?: boolean | undefined;
  readonly channelBridge?: RelayChannelBridgeAddress | undefined;
}

const activationSchema: z.ZodType<RelayWorkerActivation> = z.object({
  service: z.url().optional(),
  port: z.number().int().positive().max(65535),
  tunnelKey: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  standby: z.boolean().optional(),
  channelBridge: relayChannelBridgeSchema.optional(),
  streamRoutes: z.array(
    z
      .object({
        path: z.string(),
        protocol: z.string(),
        contentType: z.string().optional(),
        maxMessageBytes: z.number().positive().optional(),
        maxPendingDownstreamBytes: z.number().positive().optional(),
        unavailableError: z.string().optional(),
        downstreamFraming: z.enum(["raw", "message"]).optional(),
      })
      .transform((route): StreamTunnelRoute => ({
        path: route.path,
        protocol: route.protocol,
        ...(route.contentType !== undefined && { contentType: route.contentType }),
        ...(route.maxMessageBytes !== undefined && { maxMessageBytes: route.maxMessageBytes }),
        ...(route.maxPendingDownstreamBytes !== undefined && {
          maxPendingDownstreamBytes: route.maxPendingDownstreamBytes,
        }),
        ...(route.unavailableError !== undefined && { unavailableError: route.unavailableError }),
        ...(route.downstreamFraming !== undefined && {
          downstreamFraming: route.downstreamFraming,
        }),
      })),
  ),
});

const outgoingSchema = z.object({ frame: z.string(), epoch: z.number().int().positive() });

interface StandbyRegistration {
  readonly prepared: Latch;
  readonly accepted: Latch;
  readonly promotion: Latch;
  commit?: () => void;
  signal?: AbortSignal;
  published: boolean;
}

interface Latch {
  readonly promise: Promise<void>;
  resolve(): void;
}

function latch(): Latch {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export async function runRelayWorker(path: string, config: WorkerConfig): Promise<void> {
  const discovery = new ServiceDiscovery();
  let controller: AbortController | undefined;
  let serving: Promise<void> | undefined;
  let connection: AbortSignal | undefined;
  let sendFrame: ((frame: string) => void) | undefined;
  let epoch = 0;
  let standbyStatus: "unconfigured" | "unsupported" | "prepared" = "unconfigured";
  let registration: StandbyRegistration | undefined;

  async function quiesce() {
    controller?.abort();
    controller = undefined;
    await serving;
    serving = undefined;
    connection = undefined;
    sendFrame = undefined;
    registration = undefined;
    standbyStatus = "unconfigured";
  }

  return runAuxiliaryWorker(path, {
    role: "relay",
    async activate(request) {
      const { service, port, tunnelKey, streamRoutes, standby, channelBridge } =
        activationSchema.parse(await readJson(request, MAX_INTERNAL_BODY_BYTES));
      await quiesce();
      if (!service) return;
      const identity = await loadRelayIdentity(config.stateDirectory);
      controller = new AbortController();
      const { signal } = controller;
      let standbyRelay: URL | undefined;
      let candidate: StandbyRegistration | undefined;
      if (standby) {
        const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(4_000)]);
        standbyRelay = await discovery.relay(service, probeSignal);
        const path = relayEnvironmentPath(config.environmentId) + "/companion-standby";
        const response = await fetch(new URL(path, standbyRelay), {
          redirect: "error",
          signal: probeSignal,
        });
        await response.body?.cancel();
        if (response.status === 404) {
          standbyStatus = "unsupported";
          return;
        }
        if (response.status !== 426) throw new Error("Relay standby discovery failed.");
        candidate = {
          prepared: latch(),
          accepted: latch(),
          promotion: latch(),
          published: false,
        };
        registration = candidate;
      }
      const staged = candidate;
      serving = runRelayConnector(
        {
          relay: (signal) =>
            staged?.published || !standbyRelay
              ? discovery.relay(service, signal)
              : Promise.resolve(standbyRelay),
          environmentId: config.environmentId,
          identity,
          channelKeyPublication: {
            service: new URL(service),
            directory: config.stateDirectory,
            ...(staged && { promoted: staged.promotion.promise }),
          },
          local: { port, origin: new URL(`http://127.0.0.1:${port}`), tunnelKey },
          streamRoutes,
          // A running pre-v2 supervisor cannot accept an encrypted carrier.
          ...(channelBridge && {
            acceptChannel: (carrier: Carrier, signal: AbortSignal) =>
              forwardRelayChannel(channelBridge, carrier, signal),
          }),
          ...(staged && {
            standby: {
              onPrepared(commit, signal) {
                staged.commit = commit;
                staged.signal = signal;
                staged.prepared.resolve();
              },
              isPublished: () => staged.published,
            },
          }),
          onReady(send, connected) {
            connection = connected;
            sendFrame = send;
            epoch++;
            sendParent({ type: "ready", epoch });
            staged?.accepted.resolve();
          },
          onControlFrame(frame) {
            if (
              !frame.startsWith(RELAY_PREVIEW_REQUEST) &&
              !frame.startsWith(RELAY_WEBHOOK_DELIVER)
            )
              return false;
            sendParent({ type: "frame", frame, epoch });
            return true;
          },
        },
        signal,
      ).catch((error: unknown) => {
        if (!signal.aborted) console.error("Relay worker connector failed.", error);
      });
      if (staged) {
        await Promise.race([
          staged.prepared.promise,
          serving.then(() => {
            throw new Error("Relay standby registration did not become ready.");
          }),
        ]);
        standbyStatus = "prepared";
      }
    },
    quiesce,
    async handle(request, response) {
      if (request.url === "/standby-status") {
        if (standbyStatus === "prepared" && registration?.signal?.aborted !== false)
          return reject(response, 503, "relay_unavailable");
        return send(response, 200, { status: standbyStatus });
      }
      if (request.url === "/commit") {
        if (standbyStatus === "unconfigured") return send(response, 200, {});
        const staged = registration;
        if (!staged?.commit || staged.signal?.aborted !== false || !serving)
          return reject(response, 503, "relay_unavailable");
        staged.commit();
        await Promise.race([
          staged.accepted.promise,
          serving.then(() => {
            throw new Error("Relay closed before acknowledging cutover.");
          }),
        ]);
        if (connection?.aborted !== false) return reject(response, 503, "relay_unavailable");
        return send(response, 200, {});
      }
      if (request.url === "/publish") {
        if (standbyStatus === "prepared") {
          if (!registration || connection?.aborted !== false)
            return reject(response, 503, "relay_unavailable");
          registration.published = true;
          registration.promotion.resolve();
        }
        return send(response, 200, {});
      }
      if (request.url === "/diagnostics") {
        const status =
          connection && !connection.aborted
            ? "connected"
            : controller
              ? "disconnected"
              : "unconfigured";
        return send(response, 200, { status });
      }
      if (request.url !== "/send") return reject(response, 404, "not_found");
      const outgoing = outgoingSchema.parse(await readJson(request, MAX_INTERNAL_BODY_BYTES));
      if (outgoing.epoch === epoch) sendFrame?.(outgoing.frame);
      return send(response, 200, {});
    },
  });
}
