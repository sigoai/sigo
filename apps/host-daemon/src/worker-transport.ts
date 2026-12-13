import { chmod } from "node:fs/promises";
import {
  createServer,
  request as requestHttp,
  type ClientRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";

import { hostDaemonStatusSchema, type HostDaemonHolder } from "@sigo/environment/contract";
import { z } from "zod";

export { INTERNAL_WORKER_ARGUMENT } from "./worker-argument.ts";
export const WORKER_PROTOCOL = 1;
export const MAX_INTERNAL_BODY_BYTES: number = 24 * 1024 * 1024;

export interface WorkerConfig {
  stateDirectory: string;
  environmentId: string;
  coreSockets?: string[] | undefined;
  serviceOrigin?: string | undefined;
  streams?:
    | {
        bridgePath: string;
        nativeCaller?: boolean | undefined;
        nativePath: string;
        diagnostics?: boolean | undefined;
        agentCommand?: boolean | undefined;
        remoteComputer?: boolean | undefined;
        ownerWorkbench?: boolean | undefined;
        terminalWrite?: boolean | undefined;
        ownerAttach?: boolean | undefined;
        ownerDevice?: boolean | undefined;
        holder: HostDaemonHolder;
      }
    | undefined;
}

export const workerConfigSchema: z.ZodType<WorkerConfig> = z.object({
  stateDirectory: z.string().min(1),
  environmentId: z.string().min(1),
  coreSockets: z.array(z.string()).optional(),
  serviceOrigin: z.url().optional(),
  streams: z
    .object({
      bridgePath: z.string(),
      nativeCaller: z.boolean().optional(),
      nativePath: z.string(),
      diagnostics: z.boolean().optional(),
      agentCommand: z.boolean().optional(),
      terminalWrite: z.boolean().optional(),
      ownerAttach: z.boolean().optional(),
      ownerDevice: z.boolean().optional(),
      ownerWorkbench: z.boolean().optional(),
      remoteComputer: z.boolean().optional(),
      holder: hostDaemonStatusSchema,
    })
    .optional(),
});

export interface WorkerHealth {
  protocol: typeof WORKER_PROTOCOL;
  role: "runtime" | "streams" | "relay" | "replica" | "access";
  storage: string;
}

export const workerHealthSchema: z.ZodType<WorkerHealth> = z.object({
  protocol: z.literal(WORKER_PROTOCOL),
  role: z.enum(["runtime", "streams", "relay", "replica", "access"]),
  storage: z.string(),
});

export function sendParent(message: object | "listening"): void {
  if (process.connected) process.send?.(message);
}

export function workerRequest(
  socketPath: string,
  path: string,
  options?: { readonly signal?: AbortSignal; readonly body?: unknown },
): { request: ClientRequest; response: Promise<IncomingMessage> } {
  const body = options?.body !== undefined ? JSON.stringify(options.body) : undefined;
  const request = requestHttp({
    socketPath,
    path,
    method: "POST",
    agent: false,
    ...(options?.signal && { signal: options.signal }),
    ...(body !== undefined && {
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
    }),
  });
  const response = new Promise<IncomingMessage>((resolve, reject) => {
    request.once("response", resolve);
    request.on("error", reject);
  });
  request.end(body);
  return { request, response };
}

export async function requestWorkerJson(
  socketPath: string,
  path: string,
  body?: unknown,
  signal: AbortSignal = AbortSignal.timeout(10_000),
): Promise<unknown> {
  const { response } = workerRequest(socketPath, path, { signal, body });
  const reply = await response;
  let data = "";
  for await (const chunk of reply.setEncoding("utf8")) {
    data += chunk;
    if (Buffer.byteLength(data) > MAX_INTERNAL_BODY_BYTES) {
      reply.destroy();
      throw new Error("Worker reply exceeded its size limit.");
    }
  }
  if (reply.statusCode !== 200) throw new Error(`Worker ${path} failed (${reply.statusCode}).`);
  return JSON.parse(data);
}

export async function listenPrivateWorkerSocket(
  socketPath: string,
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<ReturnType<typeof createServer>> {
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 5_000 }, handler);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.off("error", reject);
        resolve();
      });
    });
    await chmod(socketPath, 0o600);
  } catch (error) {
    server.close();
    server.closeAllConnections();
    throw error;
  }
  return server;
}

export function waitForParentDisconnect(onStop: () => Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      process.off("disconnect", stop);
      process.off("SIGTERM", stop);
      process.off("SIGINT", stop);
      void onStop().then(resolve, reject);
    };
    process.once("disconnect", stop);
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    if (!process.connected) stop();
  });
}
