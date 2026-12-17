import { join } from "node:path";

import { runHostDaemon } from "../host-daemon-fixture.ts";
import { CORE_OWNER_ROUTES } from "../proto-backend/core-owner.ts";
import { connectProtoLoopbackDaemon, redeemProtoLocalOwnerCookie } from "../proto-backend/index.ts";
import { rpcErrorResponse } from "../proto-backend/rpc-http-reply.ts";
import { workbenchClient, type WorkbenchTransport, type WorkbenchWire } from "./harness.ts";
import { protoOwnerWire } from "./owner-wire.ts";

// Host daemon's loopback listener (`127.0.0.1`; Host and Origin must be a local page). Direct local connections only accept the Local owner (ADR-0014):
// just like `sigo open`, read the local credential in the state directory to sign a one-time token and exchange it for a cookie at `/api/local/session`.
// Trusted devices only enter through the Relay tunnel, covered by the Relay transport.

/** Proto loopback transport: uses authenticated loopback WS mux for typed RPCs and HTTP loopback for gateway routes. */
function protoLoopbackWire(origin: string, cookie: string): WorkbenchWire {
  const gateway = (path: string, body: string, signal: AbortSignal) =>
    fetch(new URL(path, origin), {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body,
      signal,
    });
  const owner = protoOwnerWire(
    (signal) => connectProtoLoopbackDaemon(origin, cookie, signal),
    async (path, body, signal, { rpc }) => {
      const route = CORE_OWNER_ROUTES[path];
      if (!route) return gateway(path, body, signal);
      const call = route(body ? JSON.parse(body) : {});
      if (!call) return Response.json({ error: "invalid_request" }, { status: 400 });
      try {
        return Response.json(await call(rpc, signal));
      } catch (error) {
        return rpcErrorResponse(error);
      }
    },
  );
  return {
    async post(path, body, signal) {
      // Loopback HTTP enforces the 4096-byte JSON body limit on `/api/local/session` (ADR-0083/0084 removed other `/api/*` HTTP POST routes).
      if (path.startsWith("/api/layout") && Buffer.byteLength(body, "utf8") > 4096)
        return { response: await gateway("/api/local/session", body, signal) };
      return owner.post(path, body, signal);
    },
  };
}

export const loopbackOwner: WorkbenchTransport = {
  name: "loopback",
  identity: "本机主人",
  coreEventSessions: 1,
  multiClient: true,
  deviations: {},
  async start({ root, core }) {
    const stateDirectory = join(root, "loopback-state");
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: root,
      SIGO_STATE_DIR: stateDirectory,
      HC_SOCKET: core.socketPath,
      SIGO_PORT: "0",
      XDG_RUNTIME_DIR: root,
      XDG_CONFIG_HOME: root,
      XDG_STATE_HOME: root,
      XDG_DATA_HOME: root,
      XDG_CACHE_HOME: root,
    };
    const daemon = runHostDaemon(env, 10_000, false);
    try {
      const origin = await daemon.origin;
      const cookie = await redeemProtoLocalOwnerCookie(stateDirectory, origin);
      const client = await connectProtoLoopbackDaemon(origin, cookie);
      let environmentId: string;
      try {
        const hello = await client.hello();
        environmentId = hello.daemon?.environmentId ?? "";
        if (!environmentId) {
          throw new Error("Rust loopback daemon HelloResponse omitted daemon.environmentId.");
        }
      } finally {
        client.close();
      }
      return {
        environmentId,
        async rpcCallers() {
          const { session } = await connectProtoLoopbackDaemon(origin, cookie);
          return [{ kind: "local-owner", session }];
        },
        async client() {
          const clientCookie = await redeemProtoLocalOwnerCookie(stateDirectory, origin);
          return workbenchClient(protoLoopbackWire(origin, clientCookie), { kind: "computer" });
        },
        stop: () => daemon.stop(),
      };
    } catch (error) {
      await daemon.stop();
      throw error;
    }
  },
};
