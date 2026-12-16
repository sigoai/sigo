import {
  callProtoWorktreeRoute,
  PROTO_WORKTREE_PATHS,
} from "../../../apps/web/src/features/workbench/worktree-proto.ts";
import { createDaemonRpcClient } from "../../../packages/daemon-protocol/src/index.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import { createDevice, openTestChannel, type EnvironmentTarget } from "../environment-client.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import type { ProtoBackendRegistry, ProtoLocalOwnerContext } from "./registry.ts";

function isSession(value: unknown): value is Session {
  return (
    typeof value === "object" &&
    value !== null &&
    "openStream" in value &&
    typeof value.openStream === "function" &&
    "close" in value &&
    typeof value.close === "function"
  );
}

async function handleLocalOwnerWorktreeRoute(
  path: string,
  context: ProtoLocalOwnerContext,
  body: unknown,
): Promise<Response> {
  const client = await connectProtoLocalDaemon(context.stateDirectory);
  try {
    const reply = (await callProtoWorktreeRoute(client.rpc, path, body, context.signal)) ?? {
      status: 404,
      body: { error: "not_found" },
    };
    return Response.json(reply.body, { status: reply.status });
  } finally {
    client.close();
  }
}

async function handleDeviceWorktreeRoute(
  target: unknown,
  path: string,
  body: unknown,
  existingSession?: unknown,
): Promise<{ status: number; body: unknown; session: unknown }> {
  const provided = isSession(existingSession) ? existingSession : undefined;
  if (!provided) {
    const temporary = await openTestChannel(target as EnvironmentTarget, await createDevice());
    const rpc = createDaemonRpcClient(temporary.session, { acceptServerStreams: false });
    try {
      const reply = (await callProtoWorktreeRoute(rpc, path, body)) ?? {
        status: 404,
        body: { error: "not_found" },
      };
      return { status: reply.status, body: reply.body, session: undefined };
    } finally {
      rpc.dispose();
      temporary.session.close();
    }
  }
  const rpc = createDaemonRpcClient(provided, { acceptServerStreams: false });
  try {
    const reply = (await callProtoWorktreeRoute(rpc, path, body)) ?? {
      status: 404,
      body: { error: "not_found" },
    };
    return { status: reply.status, body: reply.body, session: provided };
  } finally {
    rpc.dispose();
  }
}

/**
 * Register SIGO-843 Worktree catalog/entry, Scratch summon/remove, Agent availability,
 * and local Agent limits Protobuf routes onto the shared proto test-helper registry.
 */
export function registerProtoWorktreeRoutes(registry: ProtoBackendRegistry): void {
  for (const path of PROTO_WORKTREE_PATHS) {
    registry.registerLocalOwnerRoute(path, (context, body) =>
      handleLocalOwnerWorktreeRoute(path, context, body),
    );
    registry.registerDeviceRequestHandler(path, (target, reqPath, body, session) =>
      handleDeviceWorktreeRoute(target, reqPath, body, session),
    );
  }
}
