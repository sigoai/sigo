import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { HostDaemonClient } from "../../../apps/desktop/src/host-daemon-client.ts";
import {
  serveWorkbenchApi,
  type WorkbenchWindow,
} from "../../../apps/desktop/src/workbench-protocol.ts";
import { startHostDaemon } from "../../../apps/host-daemon/src/daemon.ts";
import { compiledSigo, runHostDaemon } from "../host-daemon-fixture.ts";
import {
  callProtoLayoutHttpRoute,
  connectProtoLocalDaemon,
  streamProtoLayoutWatchAsNdjsonResponse,
} from "../proto-backend/index.ts";
import {
  workbenchClient,
  type ContractCore,
  type ContractEnvironment,
  type WorkbenchTransport,
} from "./harness.ts";

// Desktop protocol (`sigo-local://workbench/api/...`, ADR-0011, ADR-0014, ADR-0072):
// - Under the Rust proto lane (`VITE_SIGO_DAEMON_PROTOCOL=proto` or `SIGO_TEST_CLI` set), starts
//   the compiled Rust `sigo` binary (`sigo daemon run`) and connects `HostDaemonClient` directly
//   over its local Unix domain socket (peer credentials + process start time, no Noise).
// - Under default `orpc` mode (neither env var set), keeps the existing in-process Host daemon
//   loopback path untouched until cutover.

export function isRustDesktopContractMode(): boolean {
  return process.env.VITE_SIGO_DAEMON_PROTOCOL === "proto" || Boolean(process.env.SIGO_TEST_CLI);
}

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
  const hostDaemonClient = new HostDaemonClient({
    stateDirectory,
    appVersion: "0.1.0",
    protocol: "proto",
  });
  const windows: WorkbenchWindow[] = [];
  try {
    await daemon.origin;
    const status = await hostDaemonClient.protoStatus(AbortSignal.timeout(10_000));
    const environmentId = status.daemon?.environmentId;
    if (!environmentId) {
      throw new Error("Rust Host daemon status did not report an environmentId.");
    }
    return {
      environmentId,
      async client() {
        const window: WorkbenchWindow = {
          lifetime: new AbortController(),
          hostDaemon: hostDaemonClient.session(),
        };
        windows.push(window);
        return workbenchClient(
          {
            async post(path, body, signal) {
              if (
                (path === "/api/layout" ||
                  path === "/api/layout/edit" ||
                  path === "/api/layout/watch") &&
                Buffer.byteLength(body, "utf8") <= 4096
              ) {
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
                const client = await connectProtoLocalDaemon(stateDirectory);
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
                  return {
                    response: await callProtoLayoutHttpRoute(client.rpc, path, parsed, signal),
                  };
                } finally {
                  client.close();
                }
              }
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
        hostDaemonClient.close();
        await daemon.stop();
      },
    };
  } catch (error: unknown) {
    hostDaemonClient.close();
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
  async start({ root, core }) {
    if (isRustDesktopContractMode()) {
      return startRustDesktopContract({ root, core });
    }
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
        return workbenchClient(
          {
            async post(path, body, signal) {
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
