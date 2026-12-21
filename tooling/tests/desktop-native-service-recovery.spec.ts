import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";

import { expect, test } from "@playwright/test";

import { seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { computerClient } from "./desktop-native-computer-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

const leaveRefusedSocket = `
import pathlib, socket, sys
endpoint = pathlib.Path(sys.argv[1])
endpoint.unlink()
with socket.socket(socket.AF_UNIX) as stale:
    stale.bind(str(endpoint))
    endpoint.chmod(0o600)
`;

function socketStatus(endpoint: string): Promise<string> {
  return new Promise((resolve) => {
    const client = createConnection(endpoint);
    client.once("connect", () => {
      client.destroy();
      resolve("connected");
    });
    client.once("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
  });
}

test("NSH Desktop recovers a registered service with a refused socket @desktop-native", async () => {
  test.skip(process.platform !== "darwin" || process.arch !== "arm64", "Requires macOS arm64.");
  test.skip(!process.env["SIGO_TEST_HC"], "Requires real herdr-core.");
  test.setTimeout(120_000);

  const sigo = compiledSigo();
  const uid = process.getuid?.();
  expect(uid).toBeDefined();
  const domain = `gui/${uid}`;
  const root = mkdtempSync("/tmp/sigo-service-recovery-");
  const state = join(root, "state");
  const coreSocket = join(root, "core.sock");
  const endpoint = join(state, "daemon.sock");
  const origin = "http://127.0.0.1:9";
  const hash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 24);
  mkdirSync(state, { mode: 0o700 });
  const label = `sh.sigo.host.${hash(origin)}.${hash(realpathSync(state))}`;
  const definition = join(root, "Library", "LaunchAgents", `${label}.plist`);
  mkdirSync(dirname(definition), { recursive: true });
  execFileSync("/usr/bin/plutil", ["-convert", "xml1", "-o", definition, "-"], {
    input: JSON.stringify({
      Label: label,
      RunAtLoad: true,
      ProgramArguments: [sigo, "daemon", "run"],
      EnvironmentVariables: {
        HOME: root,
        PATH: process.env["PATH"] ?? "/usr/bin:/bin",
        HC_SOCKET: coreSocket,
        SIGO_STATE_DIR: state,
        SIGO_SERVICE_ORIGIN: origin,
        SIGO_DAEMON_HOST: "service",
      },
    }),
  });

  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let session: NativeDesktopSession | undefined;
  let registered = false;
  try {
    core = await startCore(join(root, "core"), "service-recovery-probe", coreSocket);
    await seedSinglePaneSpace(coreSocket);
    const before = await core.probe();
    execFileSync("/bin/launchctl", ["bootstrap", domain, definition]);
    registered = true;
    await expect.poll(() => socketStatus(endpoint)).toBe("connected");
    // Preserve the running service and the state-directory lock while replacing its socket path.
    execFileSync("/usr/bin/python3", ["-c", leaveRefusedSocket, endpoint]);
    expect(await socketStatus(endpoint)).toBe("ECONNREFUSED");

    const start = performance.now();
    session = await launchNativeDesktop(root, { coreSocket, serviceOrigin: origin });
    const desktop = session.client;
    await expect
      .poll(async () => (await desktop.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    await expect
      .poll(async () => (await desktop.paneGridText("probe-pane")).text, { timeout: 20_000 })
      .toContain("KEYS[]");
    await expect
      .poll(async () => (await desktop.paneMetrics("probe-pane")).controlState)
      .toMatch(/^(Controlled|Observing)$/);
    await desktop.dispatchIntent({ type: "sendPaneInput", paneId: "probe-pane", text: "x" });
    const liveCore = core;
    await expect.poll(async () => (await liveCore.probe()).keys).toBe("78");
    expect((await liveCore.probe()).pid).toBe(before.pid);
    await expect
      .poll(async () => (await computerClient(desktop).computerSnapshot()).daemonHolder)
      .toBe("service");
    await test.info().attach("recovery-time", {
      body: `${Math.round(performance.now() - start)} ms from launch to live input`,
      contentType: "text/plain",
    });
  } finally {
    await session?.close();
    if (registered) spawnSync("/bin/launchctl", ["bootout", `${domain}/${label}`]);
    await core?.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
