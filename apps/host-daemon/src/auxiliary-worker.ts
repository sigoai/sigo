import type { IncomingMessage, ServerResponse } from "node:http";

import { reject, send } from "./http-io.ts";
import {
  listenPrivateWorkerSocket,
  sendParent,
  waitForParentDisconnect,
  WORKER_PROTOCOL,
  type WorkerHealth,
} from "./worker-transport.ts";

interface AuxiliaryWorkerAdapter {
  readonly role: "relay" | "replica" | "access";
  readonly storage?: string;
  activate(request: IncomingMessage): Promise<void>;
  quiesce(): Promise<void>;
  handle?(request: IncomingMessage, response: ServerResponse): Promise<void>;
}

/** An auxiliary role can bind its private control socket before it opens any authoritative store or connector. */
export async function runAuxiliaryWorker(
  path: string,
  adapter: AuxiliaryWorkerAdapter,
): Promise<void> {
  let accepting = false;
  let transition = Promise.resolve();
  const health: WorkerHealth = {
    protocol: WORKER_PROTOCOL,
    role: adapter.role,
    storage: adapter.storage ?? "",
  };
  const server = await listenPrivateWorkerSocket(path, (request, response) => {
    if (request.method !== "POST") return reject(response, 405, "method_not_allowed");
    if (request.url === "/health") return send(response, 200, health);

    if (request.url === "/activate" || request.url === "/quiesce") {
      const activation = request.url === "/activate";
      const operation = transition.then(async () => {
        accepting = false;
        if (activation) {
          await adapter.activate(request);
          accepting = true;
        } else await adapter.quiesce();
      });
      transition = operation.catch(() => undefined);
      void operation.then(
        () => send(response, 200, {}),
        (error: unknown) => {
          console.error(`${adapter.role} worker lifecycle failed.`, error);
          reject(response, 503, "worker_unavailable");
        },
      );
      return;
    }
    if (!accepting) return reject(response, 503, "worker_unavailable");
    if (!adapter.handle) return reject(response, 404, "not_found");
    void adapter.handle(request, response).catch(() => reject(response, 400, "invalid_request"));
  });
  sendParent("listening");
  await waitForParentDisconnect(async () => {
    await transition;
    await adapter.quiesce();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });
}
