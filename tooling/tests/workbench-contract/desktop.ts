import { join } from "node:path";

import { startCompanion } from "../../../apps/companion/src/daemon.ts";
import { CompanionClient } from "../../../apps/desktop/src/companion-client.ts";
import {
  serveWorkbenchApi,
  type WorkbenchWindow,
} from "../../../apps/desktop/src/workbench-protocol.ts";
import { localOwnerClient, type WorkbenchTransport } from "./harness.ts";

// Desktop protocol (`sigo-local://workbench/api/...`, ADR-0011, ADR-0014): the protocol handler forwards requests
// over loopback to this Computer's single Companion as the Local owner. Driven directly from the same entry without Electron:
// window identity (exclusive partition, active window) is verified by the protocol handler, while the adapter only opens "windows" -
// each window is a Local owner session sharing the same arbiter with local browsers and the Relay.

export const desktopProtocol: WorkbenchTransport = {
  name: "桌面协议",
  identity: "本机主人",
  proofRequired: false,
  multiClient: true,
  deviations: {},
  async start({ root, core }) {
    const stateDirectory = join(root, "desktop-state");
    const started = await startCompanion({
      host: "desktop",
      stateDirectory,
      coreSockets: [core.socketPath],
      // State directory has no account attached and no Relay URL: local listener only.
      port: 0,
    });
    if (started.kind !== "started") throw new Error("Companion 没有启动。");
    const { companion } = started;
    const companionClient = new CompanionClient({ stateDirectory });
    const environmentId = companion.environmentId;
    const windows: WorkbenchWindow[] = [];
    return {
      environmentId,
      async client() {
        const window: WorkbenchWindow = {
          lifetime: new AbortController(),
          companion: companionClient.session(),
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
        await companion.stop();
      },
    };
  },
};
