import type { z } from "zod";

import {
  INVALID_REQUEST_DOMAIN_CODE,
  type DaemonRpcClient,
} from "../../../packages/daemon-protocol/src/index.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import type { ProtoBackendRegistry, ProtoLocalOwnerContext } from "./registry.ts";

/** Runs a typed context client function for a path-style test call; undefined means a bad body. */
export type TypedRoute = (
  body: unknown,
) => ((rpc: DaemonRpcClient, signal: AbortSignal | undefined) => Promise<object>) | undefined;

/** Bind a request schema to the context client function that the product uses for the same call. */
export function typedRoute<T>(
  schema: z.ZodType<T>,
  run: (rpc: DaemonRpcClient, input: T, signal?: AbortSignal) => Promise<object>,
): TypedRoute {
  return (body) => {
    const input = schema.safeParse(body);
    if (!input.success) return undefined;
    return (rpc, signal) => run(rpc, input.data, signal);
  };
}

/** Map a failed RPC to the status and error body that path-style specs assert. */
export type TypedRouteError = (error: unknown) => Response;

/** Answer one path-style test call with its typed context client function. */
export async function callTypedRoute(
  rpc: DaemonRpcClient,
  route: TypedRoute,
  body: unknown,
  toErrorResponse: TypedRouteError,
  signal?: AbortSignal,
): Promise<Response> {
  const call = route(body ?? {});
  if (!call) return Response.json({ error: INVALID_REQUEST_DOMAIN_CODE }, { status: 400 });
  try {
    return Response.json(await call(rpc, signal));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** Register path-style test calls that run typed context clients over the local daemon socket. */
export function registerTypedRoutes(
  registry: ProtoBackendRegistry,
  routes: Readonly<Record<string, TypedRoute>>,
  toErrorResponse: TypedRouteError,
): void {
  async function handle(
    route: TypedRoute,
    context: ProtoLocalOwnerContext,
    body: unknown,
  ): Promise<Response> {
    const client = await connectProtoLocalDaemon(context.stateDirectory);
    try {
      return await callTypedRoute(client.rpc, route, body, toErrorResponse, context.signal);
    } finally {
      client.close();
    }
  }
  for (const [path, route] of Object.entries(routes))
    registry.registerLocalOwnerRoute(path, (context, body) => handle(route, context, body));
}
