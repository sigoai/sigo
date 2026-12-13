import { mkdtemp, rm } from "node:fs/promises";
import type { ServerResponse } from "node:http";

import {
  deviceLabelSchema,
  ownerDeviceActionSchema,
  pendingApprovalSchema,
} from "@sigo/access/contract";
import { Access, checkAccessStorage } from "@sigo/access/server";
import { loadAccountLink, readAccountLinkStatus } from "@sigo/environment/server";
import {
  Notifications,
  pruneUntrustedRegistrations,
  PUSH_REGISTRATION_CASCADE,
} from "@sigo/notifications/server";
import { z } from "zod";

import { handleAccessWorkerCommand } from "./access-worker-commands.ts";
import { runAuxiliaryWorker } from "./auxiliary-worker.ts";
import { readJson, reject, send } from "./http-io.ts";
import { sendParent, type WorkerConfig } from "./worker-transport.ts";

interface AccessActivation {
  environmentKey: string;
  gatewayCredentials: boolean;
}

const activationSchema: z.ZodType<AccessActivation> = z.strictObject({
  // Raw uncompressed P-256 Environment public key, encoded as base64url.
  environmentKey: z.string().regex(/^B[A-Za-z0-9_-]{86}$/),
  gatewayCredentials: z.boolean(),
});

export type AccessWorkerActivation = z.infer<typeof activationSchema>;

export type AccessWorkerEvent =
  | { type: "new_device"; id: string; label?: z.infer<typeof deviceLabelSchema> | undefined }
  | { type: "approval_request"; request: z.infer<typeof pendingApprovalSchema> }
  | { type: "push_changed" };

export const accessWorkerEventSchema: z.ZodType<AccessWorkerEvent> = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("new_device"),
    id: ownerDeviceActionSchema.shape.deviceId,
    label: deviceLabelSchema.optional(),
  }),
  z.strictObject({ type: z.literal("approval_request"), request: pendingApprovalSchema }),
  z.strictObject({ type: z.literal("push_changed") }),
]);

function pushChanged(): void {
  sendParent({ type: "push_changed" });
}

function responseLifetime(response: ServerResponse, worker: AbortSignal): AbortSignal {
  const disconnected = new AbortController();
  response.once("close", () => disconnected.abort());
  if (response.destroyed) disconnected.abort();
  return AbortSignal.any([worker, disconnected.signal, AbortSignal.timeout(15_000)]);
}

async function checkStorage(environmentId: string): Promise<string> {
  const directory = await mkdtemp("/tmp/sigo-access-check-");
  try {
    // Access writes to the attached push database. Include the gateway schema even on a direct push host.
    const notifications = new Notifications(directory, {
      gateway: {
        environmentId,
        service: () => undefined,
        sign: () => Promise.reject(new Error("The Access storage probe cannot sign requests.")),
      },
    });
    notifications.close();
    return checkAccessStorage(directory, [PUSH_REGISTRATION_CASCADE]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function runAccessWorker(path: string, config: WorkerConfig): Promise<void> {
  const { stateDirectory, environmentId } = config;
  let active:
    | { access: Access; gatewayCredentials: boolean; lifetime: AbortController }
    | undefined;
  const pending = new Set<Promise<object | undefined>>();
  await runAuxiliaryWorker(path, {
    role: "access",
    storage: await checkStorage(environmentId),
    async activate(request) {
      if (active) return;
      const { environmentKey, gatewayCredentials } = activationSchema.parse(
        await readJson(request, 4096),
      );
      const access = new Access(
        stateDirectory,
        {
          environmentId,
          environmentKey,
          linkedAccount() {
            const link = loadAccountLink(stateDirectory);
            return link && !link.unlinkedAt
              ? { service: link.service, accountId: link.accountId }
              : undefined;
          },
          readLinkStatus: (link, signal) => readAccountLinkStatus(link, environmentId, signal),
          onNewDevice: ({ id, label }) => sendParent({ type: "new_device", id, label }),
          onApprovalRequest: (request) => sendParent({ type: "approval_request", request }),
          onDeviceRevoked: pushChanged,
        },
        [PUSH_REGISTRATION_CASCADE],
      );
      try {
        access.pruneNotificationRegistrations((database, trusted) =>
          pruneUntrustedRegistrations(database, "notifications", trusted),
        );
      } catch (error) {
        access.close();
        throw error;
      }
      active = { access, gatewayCredentials, lifetime: new AbortController() };
    },
    async quiesce() {
      const current = active;
      if (!current) return;
      active = undefined;
      current.lifetime.abort();
      await Promise.allSettled(pending);
      current.access.close();
    },
    async handle(request, response) {
      const current = active;
      if (!current) return reject(response, 503, "access_unavailable");
      const name = request.url?.match(/^\/access\/([A-Za-z]+)$/)?.[1];
      if (!name) return reject(response, 404, "not_found");
      const signal = responseLifetime(response, current.lifetime.signal);
      const body = await readJson(request, 8192);
      if (signal.aborted) return;
      const operation = handleAccessWorkerCommand(
        { ...current, syncPush: pushChanged },
        name,
        body,
        signal,
      );
      pending.add(operation);
      try {
        const result = await operation;
        if (signal.aborted) return;
        if (result === undefined) return reject(response, 400, "invalid_request");
        send(response, 200, result);
      } finally {
        pending.delete(operation);
      }
    },
  });
}
