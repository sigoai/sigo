import { join } from "node:path";

import { issueLocalOwnerToken, readLocalCredential } from "../../../contexts/access/src/server.ts";
import {
  callProtoAccessOrCatalogRoute,
  isProtoAccessOrCatalogPath,
} from "../../../contexts/environment/src/client/proto-access.ts";
import { ENVIRONMENT_STREAM_PATH } from "../../../contexts/environment/src/contract.ts";
import { runHostDaemon } from "../host-daemon-fixture.ts";
import {
  callProtoLayoutHttpRoute,
  callProtoNotificationsAsResponse,
  callProtoTerminalDirectoryHttpRoute,
  connectProtoLoopbackDaemon,
  getProtoInboxAsResponse,
  isProtoNotificationsPath,
  isProtoTerminalDirectoryPath,
  isProtoTestBackend,
  markProtoInboxAsResponse,
  redeemProtoLocalOwnerCookie,
  streamProtoEnvironmentAsNdjsonResponse,
  streamProtoInboxAsNdjsonResponse,
  streamProtoLayoutWatchAsNdjsonResponse,
  streamProtoTerminalPreviewsAsNdjsonResponse,
} from "../proto-backend/index.ts";
import {
  workbenchClient,
  type ContractCaseId,
  type WorkbenchTransport,
  type WorkbenchWire,
} from "./harness.ts";

// Host daemon's loopback listener (`127.0.0.1`; Host and Origin must be a local page). Direct local connections only accept the Local owner (ADR-0014):
// just like `sigo open`, read the local credential in the state directory to sign a one-time token and exchange it for a cookie at `/api/local/session`.
// Trusted devices only enter through the Relay tunnel, covered by the Relay transport.

/** loopback transport: Node fetch against the local listener with Origin and Local owner cookie. */
function loopbackWire(origin: string, cookie: string): WorkbenchWire {
  return {
    async post(path, body, signal) {
      const response = await fetch(new URL(path, origin), {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
        body,
        signal,
      });
      return { response };
    },
  };
}

/** Proto loopback transport: uses authenticated loopback WS mux for Environment/Inbox RPCs and HTTP loopback for gateway routes. */
function protoLoopbackWire(origin: string, cookie: string): WorkbenchWire {
  return {
    async post(path, body, signal) {
      if (path === ENVIRONMENT_STREAM_PATH) {
        const client = await connectProtoLoopbackDaemon(origin, cookie, signal);
        const response = await streamProtoEnvironmentAsNdjsonResponse(
          client.session,
          () => client.close(),
          signal,
        );
        return { response };
      }
      if (path === "/api/inbox") {
        const client = await connectProtoLoopbackDaemon(origin, cookie, signal);
        try {
          const response = await getProtoInboxAsResponse(client.session, signal);
          return { response };
        } finally {
          client.close();
        }
      }
      if (path === "/api/inbox/stream") {
        const client = await connectProtoLoopbackDaemon(origin, cookie, signal);
        let parsedBody: unknown = {};
        if (body) {
          try {
            parsedBody = JSON.parse(body);
          } catch {
            client.close();
            return { response: Response.json({ error: "invalid_request" }, { status: 400 }) };
          }
        }
        const response = await streamProtoInboxAsNdjsonResponse(
          client.session,
          () => client.close(),
          parsedBody,
          signal,
        );
        return { response };
      }
      if (path === "/api/inbox/mark") {
        const client = await connectProtoLoopbackDaemon(origin, cookie, signal);
        try {
          let parsedBody: unknown = {};
          if (body) {
            try {
              parsedBody = JSON.parse(body);
            } catch {
              return { response: Response.json({ error: "invalid_request" }, { status: 400 }) };
            }
          }
          const response = await markProtoInboxAsResponse(client.session, parsedBody, signal);
          return { response };
        } finally {
          client.close();
        }
      }
      if (isProtoNotificationsPath(path)) {
        const client = await connectProtoLoopbackDaemon(origin, cookie, signal);
        try {
          let parsedBody: unknown = {};
          if (body.length > 0) {
            try {
              parsedBody = JSON.parse(body);
            } catch {
              return { response: Response.json({ error: "invalid_request" }, { status: 400 }) };
            }
          }
          const response = await callProtoNotificationsAsResponse(
            client.session,
            path,
            parsedBody,
            signal,
          );
          return { response };
        } finally {
          client.close();
        }
      }
      if (isProtoTerminalDirectoryPath(path)) {
        let parsed: unknown = {};
        if (body.length > 0) {
          try {
            parsed = JSON.parse(body);
          } catch {
            return {
              response: Response.json({ error: "invalid_request" }, { status: 400 }),
            };
          }
        }
        const client = await connectProtoLoopbackDaemon(origin, cookie, signal);
        if (
          path === "/api/terminal/previews" &&
          typeof parsed === "object" &&
          parsed !== null &&
          "subscription" in parsed
        ) {
          const response = await streamProtoTerminalPreviewsAsNdjsonResponse(
            client.session,
            parsed,
            () => client.close(),
            signal,
          );
          return { response };
        }
        try {
          const response = await callProtoTerminalDirectoryHttpRoute(
            client.rpc,
            path,
            parsed,
            signal,
          );
          return { response };
        } finally {
          client.close();
        }
      }
      if (isProtoAccessOrCatalogPath(path)) {
        const client = await connectProtoLoopbackDaemon(origin, cookie, signal);
        try {
          let parsedBody: unknown = {};
          if (body.length > 0) {
            try {
              parsedBody = JSON.parse(body);
            } catch {
              return { response: Response.json({ error: "invalid_request" }, { status: 400 }) };
            }
          }
          const reply = await callProtoAccessOrCatalogRoute(
            client.session,
            path,
            parsedBody,
            signal,
          );
          if (reply) {
            return { response: Response.json(reply.body ?? {}, { status: reply.status }) };
          }
        } finally {
          client.close();
        }
      }
      if (
        (path === "/api/layout" || path === "/api/layout/edit" || path === "/api/layout/watch") &&
        Buffer.byteLength(body, "utf8") <= 4096
      ) {
        let parsed: unknown;
        try {
          parsed = body ? JSON.parse(body) : {};
        } catch {
          return {
            response: Response.json({ error: "invalid_request" }, { status: 400 }),
          };
        }
        const client = await connectProtoLoopbackDaemon(origin, cookie, signal);
        if (path === "/api/layout/watch") {
          const response = await streamProtoLayoutWatchAsNdjsonResponse(
            client.session,
            parsed,
            () => client.close(),
            signal,
          );
          return { response };
        }
        try {
          const response = await callProtoLayoutHttpRoute(client.rpc, path, parsed, signal);
          return { response };
        } finally {
          client.close();
        }
      }
      const response = await fetch(new URL(path, origin), {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
        body,
        signal,
      });
      return { response };
    },
  };
}

// All loopback workbench contract cases are served over the Rust proto backend.
const PROTO_LOOPBACK_DEVIATIONS: Partial<Record<ContractCaseId, string>> = {};

const useProtoRustDaemon = isProtoTestBackend();

export const loopbackOwner: WorkbenchTransport = {
  name: "loopback",
  identity: "本机主人",
  coreEventSessions: 1,
  multiClient: true,
  deviations: useProtoRustDaemon ? PROTO_LOOPBACK_DEVIATIONS : {},
  async start({ root, core }) {
    const stateDirectory = join(root, "loopback-state");
    if (useProtoRustDaemon) {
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
    }

    const { startHostDaemon } = await import("../../../apps/host-daemon/src/daemon.ts");
    const started = await startHostDaemon({
      host: "cli",
      stateDirectory,
      coreSockets: [core.socketPath],
      // State directory has no account attached and no Relay URL: local listener only.
      port: 0,
    });
    if (started.kind !== "started") throw new Error("The Host daemon failed to start.");
    const { hostDaemon } = started;
    const origin = `http://127.0.0.1:${hostDaemon.port}`;
    return {
      environmentId: hostDaemon.environmentId,
      async client() {
        // Each client (browser tab, window) redeems once for its own independent session.
        const credential = readLocalCredential(stateDirectory);
        if (!credential) throw new Error("没有本机凭据。");
        const redeemed = await fetch(new URL("/api/local/session", origin), {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify({ token: issueLocalOwnerToken(credential) }),
        });
        if (redeemed.status !== 200) throw new Error(`本机 token 兑换失败：${redeemed.status}`);
        const [set] = redeemed.headers.getSetCookie();
        const cookie = set?.split(";")[0];
        if (!cookie) throw new Error("兑换没有下发 cookie。");
        return workbenchClient(loopbackWire(origin, cookie), { kind: "computer" });
      },
      stop: () => hostDaemon.stop(),
    };
  },
};
