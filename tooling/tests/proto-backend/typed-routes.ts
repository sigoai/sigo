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

/** Register path-style test calls that run typed context clients over the local daemon socket. */
export function registerTypedRoutes(
  registry: ProtoBackendRegistry,
  routes: Readonly<Record<string, TypedRoute>>,
  toErrorResponse: (error: unknown) => Response,
): void {
  async function handle(
    route: TypedRoute,
    context: ProtoLocalOwnerContext,
    body: unknown,
  ): Promise<Response> {
    const call = route(body ?? {});
    if (!call) return Response.json({ error: INVALID_REQUEST_DOMAIN_CODE }, { status: 400 });
    const client = await connectProtoLocalDaemon(context.stateDirectory);
    try {
      return Response.json(await call(client.rpc, context.signal));
    } catch (error) {
      return toErrorResponse(error);
    } finally {
      client.close();
    }
  }
  for (const [path, route] of Object.entries(routes))
    registry.registerLocalOwnerRoute(path, (context, body) => handle(route, context, body));
}
