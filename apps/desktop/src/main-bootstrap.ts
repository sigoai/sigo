import { DESKTOP_WORKBENCH_SCHEME } from "@sigo/accounts/contract";
import { app, protocol } from "electron";

import { agentFailureMessage, readAgentLaunch } from "./agent-session.ts";
import { readDevWorkbench } from "./dev-workbench.ts";
import { findDeepLink, queueDeepLink, receiveDeepLink } from "./main-deep-links.ts";
import { start } from "./main-start.ts";

const scheme = DESKTOP_WORKBENCH_SCHEME;

protocol.registerSchemesAsPrivileged([
  {
    scheme,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      codeCache: true,
    },
  },
]);

// Unpackaged runs use a separate name so Electron's macOS keychain item ("<name> Safe Storage") is not
// created by the unsigned dev binary and later locked against the signed release app.
app.setName(app.isPackaged ? "Sigo" : "Sigo Dev");

// `pnpm dev:desktop` (SIGO-168): pages come from Vite and userData lives in the dev instance directory so single-instance lock does not collide with daily Sigo.
const dev = readDevWorkbench(process.env, app.isPackaged);
if (dev) {
  app.setPath("userData", dev.userData);
  // Electron only closes windows on SIGTERM and tray apps stay resident after closing windows; force quit when the dev runner stops Desktop.
  process.once("SIGTERM", () => app.quit());
}

// Agent mode (`pnpm dev:desktop --agent`, SIGO-538): unpackaged only. SIGO_TOKEN is read once into main-process memory and
// removed from the environment so the Host daemon utility process and any other child never inherit it.
const agentLaunch = readAgentLaunch(process.argv, process.env, app.isPackaged);
delete process.env["SIGO_TOKEN"];
if (agentLaunch && !agentLaunch.ok) {
  console.error(agentFailureMessage(agentLaunch.reason));
  app.exit(1);
} else if (agentLaunch && !app.commandLine.hasSwitch("remote-debugging-port")) {
  // Agents attach over CDP: let Chromium pick a free port and read it back from DevToolsActivePort.
  app.commandLine.appendSwitch("remote-debugging-port", "0");
}
const agent = agentLaunch?.ok ? agentLaunch : undefined;

function launch() {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on("open-url", (event, url) => {
    event.preventDefault();
    receiveDeepLink(url);
  });
  queueDeepLink(findDeepLink(process.argv));
  void app
    .whenReady()
    .then(() => start(agent, dev))
    .catch((error: unknown) => {
      console.error(error);
      app.exit(1);
    });
}

// A failed agent launch is already exiting above: it never takes the single-instance lock or starts.
if (agentLaunch?.ok !== false) launch();
