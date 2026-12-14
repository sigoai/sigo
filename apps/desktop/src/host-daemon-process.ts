import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { startHostDaemon } from "@sigo/host-daemon/daemon";

import { ELECTRON_EXEC_ENV, hostMessageSchema } from "./host-daemon-messages.ts";
import { serveRecordPort } from "./record-port.ts";
import { secureChannelPort } from "./secure-channel-port.ts";

// Desktop-managed Host daemon: runs inside an Electron utility process, stays online after the
// window closes, and is asked to stop by the main process when the app quits.
// Before each connection, core is re-resolved in order: HC_SOCKET -> saved selection -> local scan;
// switching selection goes through the Local owner API (`/api/core/select`).
// Device management and "Add phone" tickets are called by the workbench window via the API
// (as Local owner), not through host messages.

function post(message: unknown) {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Electron ParentPort is not window.postMessage and has no targetOrigin parameter.
  process.parentPort.postMessage(message);
}

const started = await startHostDaemon({
  host: "desktop",
  appVersion: process.env.SIGO_HOST_APP_VERSION ?? "0.0.0",
  stateDirectory: process.env.SIGO_STATE_DIR || join(homedir(), ".sigo"),
  // The create menu's Antigravity runs chat-bridge.js with the app's own binary acting as Node; `env` sets that on any
  // login shell. The main process passes its binary, as this utility process runs a helper.
  ...(process.env[ELECTRON_EXEC_ENV] && {
    chatBridgeCommand: [
      "env",
      "ELECTRON_RUN_AS_NODE=1",
      process.env[ELECTRON_EXEC_ENV],
      fileURLToPath(new URL("./chat-bridge.js", import.meta.url)),
    ],
  }),
  // Local listener serves the desktop window (main process forwards over loopback as Local owner,
  // ADR-0014) and incoming Relay tunnels; the port is OS-assigned and the main process reads the
  // address from local credentials in the state directory.
  port: 0,
});
// State directory is already held by another Host daemon (e.g., CLI sigo): do not start a second
// one; report the holder to the main process so HostDaemonManager enters external mode (Desktop
// connects as a client), asks this process to stop, and takes over once the holder exits.
const hostDaemon = started.kind === "started" ? started.hostDaemon : undefined;
if (started.kind === "already_running") post({ kind: "already-running", holder: started.holder });

process.parentPort.on("message", ({ data, ports }) => {
  const message = hostMessageSchema.safeParse(data);
  const [port] = ports;
  if (!message.success) {
    for (const extra of ports) extra.close();
    return;
  }
  // Stream channel ports (SIGO-289 terminal records, SIGO-420 Files channel, SIGO-490 Chat channel): bytes flow directly
  // between this port and the renderer without passing through the main process.
  if (message.data !== "stop") {
    if (!port) return;
    const { kind, cookie } = message.data;
    if (!hostDaemon) port.close();
    else if (kind === "secure-channel") {
      const carrier = secureChannelPort(port);
      void hostDaemon
        .openLocalChannel(cookie, carrier)
        .catch((error: unknown) => carrier.close(error));
    } else if (kind === "files") {
      serveRecordPort(port, (transport) => hostDaemon.openLocalFiles(cookie, transport));
    } else if (kind === "conversations") {
      serveRecordPort(port, (transport) => hostDaemon.openLocalConversations(cookie, transport));
    } else {
      serveRecordPort(port, (transport) => hostDaemon.openLocalRecords(cookie, transport));
    }
    return;
  }
  void (hostDaemon?.stop() ?? Promise.resolve()).then(() => {
    process.exit(0);
  });
});
if (hostDaemon) post("ready");
