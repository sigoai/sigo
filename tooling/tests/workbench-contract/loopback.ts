import { join } from "node:path";

import { startHostDaemon } from "../../../apps/host-daemon/src/daemon.ts";
import { issueLocalOwnerToken, readLocalCredential } from "../../../contexts/access/src/server.ts";
import { localOwnerClient, type WorkbenchTransport, type WorkbenchWire } from "./harness.ts";

// Host daemon's loopback listener (`127.0.0.1`; Host and Origin must be a local page). Direct local connections only accept the Local owner (ADR-0014):
// just like `sigo open`, read the local credential in the state directory to sign a one-time token and exchange it for a cookie at `/api/local/session`.
// Trusted devices only enter through the Relay tunnel, covered by the Relay transport.

/** loopback transport: Node fetch against the local listener with Origin and Local owner cookie. */
function loopbackWire(origin: string, cookie: string): WorkbenchWire {
  return {
    async post(path, body, _session, signal) {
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

export const loopbackOwner: WorkbenchTransport = {
  name: "loopback",
  identity: "本机主人",
  proofRequired: false,
  coreEventSessions: 1,
  multiClient: true,
  deviations: {},
  async start({ root, core }) {
    const stateDirectory = join(root, "loopback-state");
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
        return localOwnerClient(loopbackWire(origin, cookie), { kind: "computer" });
      },
      stop: () => hostDaemon.stop(),
    };
  },
};
