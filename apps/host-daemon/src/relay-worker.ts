import { ServiceDiscovery } from "@sigo/access/server";
import { RELAY_PREVIEW_REQUEST, RELAY_WEBHOOK_DELIVER } from "@sigo/cloud-environments/contract";
import { loadRelayIdentity, runRelayConnector } from "@sigo/environment/server";
import type { StreamTunnelRoute } from "@sigo/relay/contract";
import { z } from "zod";

import { runAuxiliaryWorker } from "./auxiliary-worker.ts";
import { readJson, reject, send } from "./http-io.ts";
import { MAX_INTERNAL_BODY_BYTES, sendParent, type WorkerConfig } from "./worker-transport.ts";

export interface RelayWorkerActivation {
  readonly service?: string | undefined;
  readonly port: number;
  readonly tunnelKey: string;
  readonly streamRoutes: readonly StreamTunnelRoute[];
}

const activationSchema: z.ZodType<RelayWorkerActivation> = z.object({
  service: z.url().optional(),
  port: z.number().int().positive().max(65535),
  tunnelKey: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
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

export async function runRelayWorker(path: string, config: WorkerConfig): Promise<void> {
  const discovery = new ServiceDiscovery();
  let controller: AbortController | undefined;
  let serving: Promise<void> | undefined;
  let connection: AbortSignal | undefined;
  let sendFrame: ((frame: string) => void) | undefined;
  let epoch = 0;

  async function quiesce() {
    controller?.abort();
    controller = undefined;
    await serving;
    sendFrame = undefined;
  }

  return runAuxiliaryWorker(path, {
    role: "relay",
    async activate(request) {
      const { service, port, tunnelKey, streamRoutes } = activationSchema.parse(
        await readJson(request, MAX_INTERNAL_BODY_BYTES),
      );
      await quiesce();
      if (!service) return;
      const identity = await loadRelayIdentity(config.stateDirectory);
      controller = new AbortController();
      const { signal } = controller;
      serving = runRelayConnector(
        {
          relay: (signal) => discovery.relay(service, signal),
          environmentId: config.environmentId,
          identity,
          local: { port, origin: new URL(`http://127.0.0.1:${port}`), tunnelKey },
          streamRoutes,
          onReady(send, connected) {
            connection = connected;
            sendFrame = send;
            epoch++;
            sendParent({ type: "ready", epoch });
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
    },
    quiesce,
    async handle(request, response) {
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
