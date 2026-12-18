import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { compiledSigo, runHostDaemon } from "../host-daemon-fixture.ts";
import { CORE_OWNER_ROUTES } from "../proto-backend/core-owner.ts";
import { connectProtoLocalDaemon } from "../proto-backend/index.ts";
import { rpcErrorResponse } from "../proto-backend/rpc-http-reply.ts";
import {
  workbenchClient,
  type ContractCore,
  type ContractEnvironment,
  type WorkbenchTransport,
} from "./harness.ts";
import { protoOwnerWire } from "./owner-wire.ts";

// Desktop transport (ADR-0011, ADR-0014, ADR-0072, ADR-0083): starts the compiled Rust `sigo`
// binary (`sigo daemon run`) and calls it with typed Protobuf RPCs over its local Unix domain
// socket (peer credentials + process start time, no Noise).

/**
 * Starts the Desktop workbench-contract environment backed by the compiled Rust `sigo` binary and
 * connected over the local Unix socket mux.
 */
export async function startRustDesktopContract({
  root,
  core,
  executable = compiledSigo(),
  stateDirectory = join(root, "desktop-state"),
}: {
  root: string;
  core: Pick<ContractCore, "socketPath">;
  executable?: string;
  stateDirectory?: string;
}): Promise<ContractEnvironment> {
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  const daemon = runHostDaemon(
    {
      PATH: process.env.PATH ?? "",
      HOME: root,
      XDG_RUNTIME_DIR: root,
      XDG_CONFIG_HOME: root,
      XDG_STATE_HOME: root,
      XDG_DATA_HOME: root,
      XDG_CACHE_HOME: root,
      SIGO_STATE_DIR: stateDirectory,
      HC_SOCKET: core.socketPath,
      SIGO_PORT: "0",
    },
    20_000,
    false,
    executable,
  );
  try {
    await daemon.origin;
    const client = await connectProtoLocalDaemon(stateDirectory);
    let environmentId: string | undefined;
    try {
      environmentId = (await client.status({ deadlineMs: 10_000 })).daemon?.environmentId;
    } finally {
      client.close();
    }
    if (!environmentId) {
      throw new Error("Rust Host daemon status did not report an environmentId.");
    }
    return {
      environmentId,
      async rpcCallers() {
        const { session } = await connectProtoLocalDaemon(stateDirectory);
        return [{ kind: "local-owner", session }];
      },
      async client() {
        return workbenchClient(
          protoOwnerWire(
            () => connectProtoLocalDaemon(stateDirectory),
            async (path, body, signal, { rpc }) => {
              const route = CORE_OWNER_ROUTES[path];
              if (!route) return Response.json({ error: "not_found" }, { status: 404 });
              const call = route(body ? JSON.parse(body) : {});
              if (!call) return Response.json({ error: "invalid_request" }, { status: 400 });
              try {
                return Response.json(await call(rpc, signal));
              } catch (error) {
                return rpcErrorResponse(error);
              }
            },
          ),
          { kind: "computer" },
        );
      },
      stop: () => daemon.stop(),
    };
  } catch (error: unknown) {
    await daemon.stop();
    throw error;
  }
}

export const desktopProtocol: WorkbenchTransport = {
  name: "桌面协议",
  identity: "本机主人",
  coreEventSessions: 1,
  multiClient: true,
  deviations: {},
  notApplicable: {
    "unknown-endpoint": "Typed RPCs have no unknown paths; desktop-hosting.spec.ts covers /api/*.",
    "oversized-body": "Typed RPCs over the Unix socket have no HTTP body limit (ADR-0083).",
  },
  async start({ root, core }) {
    return startRustDesktopContract({ root, core });
  },
};
