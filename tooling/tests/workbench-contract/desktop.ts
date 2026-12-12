import { join } from "node:path";

import { HostDaemonClient } from "../../../apps/desktop/src/host-daemon-client.ts";
import {
  serveWorkbenchApi,
  type WorkbenchWindow,
} from "../../../apps/desktop/src/workbench-protocol.ts";
import { startHostDaemon } from "../../../apps/host-daemon/src/daemon.ts";
import { localOwnerClient, type WorkbenchTransport } from "./harness.ts";

// Desktop protocol (`sigo-local://workbench/api/...`, ADR-0011, ADR-0014): the protocol handler forwards requests
// over loopback to this Computer's single Host daemon as the Local owner. Driven directly from the same entry without Electron:
// window identity (exclusive partition, active window) is verified by the protocol handler, while the adapter only opens "windows" -
// each window is a Local owner session sharing the same arbiter with local browsers and the Relay.

export const desktopProtocol: WorkbenchTransport = {
  name: "桌面协议",
  identity: "本机主人",
  proofRequired: false,
  coreEventSessions: 1,
  multiClient: true,
  deviations: {},
  async start({ root, core }) {
    const stateDirectory = join(root, "desktop-state");
    const started = await startHostDaemon({
      host: "desktop",
      stateDirectory,
      coreSockets: [core.socketPath],
      // State directory has no account attached and no Relay URL: local listener only.
      port: 0,
    });
    if (started.kind !== "started") throw new Error("The Host daemon failed to start.");
    const { hostDaemon } = started;
    const hostDaemonClient = new HostDaemonClient({ stateDirectory });
    const environmentId = hostDaemon.environmentId;
    const windows: WorkbenchWindow[] = [];
    return {
      environmentId,
      async client() {
        const window: WorkbenchWindow = {
          lifetime: new AbortController(),
          hostDaemon: hostDaemonClient.session(),
        };
        windows.push(window);
        return localOwnerClient(
          {
            async post(path, body, _session, signal) {
              const request = new Request(`sigo-local://workbench${path}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body,
                signal,
              });
              return {
                response: await serveWorkbenchApi(request, window),
              };
            },
          },
          { kind: "computer" },
        );
      },
      async stop() {
        for (const window of windows) window.lifetime.abort();
        await hostDaemon.stop();
      },
    };
  },
};
