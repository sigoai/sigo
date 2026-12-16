import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { z } from "zod";

import { cleanUp, coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { readServingHolder, withLocalDaemon } from "./desktop-daemon-client.ts";
import { launchDesktop } from "./desktop-fixture.ts";

// SIGO-985 (ADR-0083): a planned restart replaces the Host daemon under a running Desktop. The window keeps its
// MessagePort and its screens, shows no interruption, and draws every byte a program writes during the restart once.

const TOKENS = 300;

/** Waits for the trigger file, then writes TOKENS four-digit numbers over about three seconds. */
const emitter = `
import os, sys, time
print("ready", end="", flush=True)
while not os.path.exists(sys.argv[1]):
    time.sleep(0.02)
for index in range(${TOKENS}):
    print(f"{index:04d}", end="", flush=True)
    time.sleep(0.01)
print("<END>", end="", flush=True)
time.sleep(600)
`;

const expected = `ready${Array.from({ length: TOKENS }, (_, index) => String(index).padStart(4, "0")).join("")}<END>`;

function screenText(window: Page) {
  return window.evaluate(async () => {
    const host = Reflect.get(globalThis, "sigoTerminalScreen") as
      | { screenText(element: Element): Promise<string | undefined> }
      | undefined;
    const canvas = document.querySelector('[data-slot="pane-card"] .terminal-viewport canvas');
    return ((canvas && (await host?.screenText(canvas))) ?? "").replaceAll(/\s/g, "");
  });
}

/** Records every connection state and every interruption notice the window shows from now on. */
function watchInterruptions(window: Page) {
  return window.evaluate(() => {
    const seen = { states: [] as unknown[], serving: [] as unknown[], notices: [] as string[] };
    Reflect.set(globalThis, "sigoRestartSeen", seen);
    const bridge = Reflect.get(globalThis, "desktopWorkbench") as {
      onDaemonStateChange(listener: (state: unknown) => void): void;
      onHostDaemonChange(listener: (serving: unknown) => void): void;
    };
    bridge.onDaemonStateChange((state) => seen.states.push(state));
    bridge.onHostDaemonChange((serving) => seen.serving.push(serving));
    const notice = /Reconnecting|Can't reach|Computer offline|Connection lost/;
    const check = () => {
      const found = notice.exec(document.body.innerText)?.[0];
      if (found) seen.notices.push(found);
    };
    new MutationObserver(check).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
  });
}

test("a planned Host daemon restart shows no interruption and neither loses nor repeats terminal output @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  test.skip(!process.env.SIGO_TEST_HC, "Requires SIGO_TEST_HC for real PTY bytes.");
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-planned-");
  const stateDirectory = join(root, "state");
  const trigger = join(root, "go");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const socket = join(root, "herdr-core", "default.sock");
  const core = await startCore(join(root, "core"), "planned-probe", socket);
  let app: ElectronApplication | undefined;
  try {
    const started = await coreRpc(socket, "terminal.run", {
      argv: ["python3", "-c", emitter, trigger],
      name: "emitter",
      no_parent: true,
      no_notify: true,
    });
    const terminal = z.object({ result: z.object({ address: z.string() }) }).parse(started)
      .result.address;
    const layout = await layoutRpc(socket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "space",
            name: "Planned restart",
            folder: "",
            tabs: [
              {
                id: "tab",
                name: "Emitter",
                root: { id: "pane", type: "block", content: { terminal } },
              },
            ],
          },
        ],
      },
    });
    expect(layout.result).toEqual({ version: 1 });
    app = await launchDesktop(root);
    const window = await app.firstWindow({ timeout: 10_000 });
    await expect.poll(() => screenText(window), { timeout: 20_000 }).toBe("ready");
    const before = await readServingHolder(stateDirectory);
    expect(before?.host).toBe("desktop");
    await app.evaluate(({ ipcMain }) => {
      Reflect.set(globalThis, "sigoChannelRequests", 0);
      ipcMain.on("secure-channel-connect", () => {
        const count = Reflect.get(globalThis, "sigoChannelRequests") as number;
        Reflect.set(globalThis, "sigoChannelRequests", count + 1);
      });
    });
    await watchInterruptions(window);

    writeFileSync(trigger, "");
    await expect.poll(() => screenText(window)).toContain("0050");
    const restarted = await withLocalDaemon(stateDirectory, (client) => client.prepareRestart());
    expect(restarted.newPid).not.toBe(before?.pid);

    await expect.poll(() => screenText(window), { timeout: 20_000 }).toContain("<END>");
    expect(await screenText(window)).toBe(expected);
    await expect
      .poll(async () => (await readServingHolder(stateDirectory))?.pid)
      .toBe(restarted.newPid);
    const seen = await window.evaluate(
      () =>
        Reflect.get(globalThis, "sigoRestartSeen") as {
          states: { status: string; generation?: number }[];
          serving: boolean[];
          notices: string[];
        },
    );
    expect(seen.states.map(({ status }) => status)).toEqual(["reconnecting", "connected"]);
    expect(seen.states[1]?.generation).toBe(2);
    expect(seen.serving).not.toContain(false);
    expect(seen.notices).toEqual([]);
    expect(await app.evaluate(() => Reflect.get(globalThis, "sigoChannelRequests"))).toBe(0);

    // Desktop still owns the replacement: quitting the app ends it.
    await app.close();
    app = undefined;
    await expect.poll(() => readServingHolder(stateDirectory), { timeout: 10_000 }).toBeUndefined();
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
