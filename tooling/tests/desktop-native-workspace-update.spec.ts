import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite } from "./account-fixture.ts";
import { cleanUp, evidenceDir, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { expectViewVisible } from "./desktop-native-ui.ts";
import { startNativeUpdateFeedServer } from "./desktop-native-updates-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// A Workspace page and the updater of the Desktop app (decision 0228): the page of a version that the
// Service refuses runs the updater, and an update waits for changes that are not synced.

/**
 * Lets the page act as a version that the Service does not know (`refused`), and keeps what it writes
 * from the Service (`held`). The Service itself answers.
 */
const SYNC_CONTROL = `(() => {
  // The view starts on an empty document, which the page replaces.
  if (!document.querySelector('[data-slot="desktop-web-tab"]')) return false;
  const Socket = window.WebSocket;
  const sockets = new Set();
  const control = (window.syncControl = { refused: false, held: false, reconnect: () => {
    for (const socket of sockets) socket.close();
    sockets.clear();
  } });
  window.WebSocket = class extends Socket {
    constructor(url, protocols) {
      const offered = [protocols ?? []].flat();
      super(url, control.refused
        ? offered.map((name) => name.replace(/^(sigo-workspace-sync\\.v)\\d+$/, "$1999"))
        : offered);
      sockets.add(this);
    }
    send(data) {
      if (!control.held) super.send(data);
    }
  };
  const request = window.fetch;
  window.fetch = (input, init) =>
    control.held && String(input.url ?? input).includes("/mutate")
      ? Promise.reject(new TypeError("Held by the test"))
      : request(input, init);
  return true;
})()`;

type Stops = (() => unknown)[];

/** The Desktop app, signed in, on a page without a Workspace, with a Workspace that has one Task. */
async function startDesktopWorkspace(root: string, stops: Stops) {
  chmodSync(root, 0o700);
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const core = await startCore(join(root, "core"), "probe", join(root, "herdr-core", "core.sock"));
  stops.unshift(() => core.stop());
  await seedSinglePaneSpace(core.socketPath, "t7");
  const github = fakeGitHub();
  const site = await startAccountSite({ github });
  stops.unshift(() => site.dispose());
  const feed = await startNativeUpdateFeedServer({
    version: "0.2.0",
    mode: "auto",
    archiveBytes: Buffer.alloc(64 * 1024, 0x5a),
    delayArchiveMs: 2_000,
  });
  stops.unshift(() => feed.close());
  const dataDir = join(root, "app-data");
  const desktop = await launchNativeDesktop(root, {
    coreSocket: core.socketPath,
    serviceOrigin: site.service.origin.origin,
    daemon: true,
    env: {
      ...desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
      SIGO_TEST_UPDATE_FEED_URL: feed.feedUrl,
      SIGO_TEST_UPDATE_PUBLIC_KEY: feed.publicKeyPin,
      SIGO_TEST_UPDATE_DATA_DIR: dataDir,
      SIGO_TEST_APP_VERSION: "0.1.0",
      SIGO_TEST_UPDATE_STARTUP_DELAY_MS: "3600000",
    },
  });
  stops.unshift(() => desktop.close());
  await signInNativeDesktop(desktop, site.service, github);
  const { client } = desktop;

  const { token } = await client.accountMintJwt(false);
  const created = await site.service.fetch("/v1/workspaces", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
  });
  expect(created.status).toBe(201);
  const workspace = workspaceSchema.parse(await created.json());
  await createWorkspaceHttpClient({
    workspaceId: workspace.id,
    serviceOrigin: site.service.origin.origin,
    getToken: () => token,
  }).mutate({
    mutationId: crypto.randomUUID(),
    type: CREATE_TASK_MUTATION,
    payload: { id: "pay-click", title: "Fix Safari pay click" },
  });

  await client.webviewOpenTab({ tabId: "home", route: "/", title: "Home" });
  await expect(async () => {
    expect(await client.webviewEval(SYNC_CONTROL)).toBe(true);
  }).toPass({ timeout: 30_000 });
  const installs = () => {
    const log = join(dataDir, "test-installs.log");
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  };
  const statusText = async () =>
    z
      .string()
      .parse(
        await client.webviewEval(
          `document.querySelector('[data-slot="workspace-offline-status"]')?.textContent ?? ""`,
        ),
      );
  const press = (name: string) =>
    client.webviewEval(`(() => {
      const button = [...document.querySelectorAll("button")].find(
        (item) => item.textContent.trim() === ${JSON.stringify(name)} && item.offsetParent,
      );
      button?.click();
      return Boolean(button);
    })()`);
  const openTasks = () =>
    client.webviewOpenTab({
      tabId: "tasks",
      route: `/?workspaces=${workspace.id}`,
      title: "Payments",
    });
  return { client, installs, statusText, press, openTasks };
}

function skipWithoutDesktop() {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+.",
  );
  test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
  test.skip(!existsSync(compiledSigo()), "Needs the compiled sigo binary: pnpm build:cli.");
  test.setTimeout(180_000);
}

test("a page that the Service refuses runs the updater of the app @desktop-native", async () => {
  skipWithoutDesktop();
  const root = mkdtempSync("/tmp/sigo-ws-update-");
  const stops: Stops = [() => rmSync(root, { recursive: true, force: true })];
  try {
    const { client, installs, statusText, press, openTasks } = await startDesktopWorkspace(
      root,
      stops,
    );
    await client.webviewEval("(window.syncControl.refused = true)");
    await openTasks();
    await expect.poll(statusText, { timeout: 30_000 }).toBe("Update required");
    const evidence = evidenceDir("SIGO-1098");
    await client.windowScreenshot({ path: join(evidence, "desktop-update-required.png") });

    expect(await press("Update")).toBe(true);
    await expect
      .poll(statusText, { timeout: 10_000, intervals: [50] })
      .toMatch(/^Downloading Sigo 0\.2\.0, \d+%$/);
    await client.windowScreenshot({ path: join(evidence, "desktop-update-downloading.png") });
    await expect.poll(statusText, { timeout: 30_000 }).toBe("Sigo 0.2.0 is ready");
    await client.windowScreenshot({ path: join(evidence, "desktop-update-ready.png") });

    expect(await press("Restart")).toBe(true);
    await expect.poll(installs, { timeout: 10_000 }).toEqual(["Front"]);
  } finally {
    await cleanUp(...stops);
  }
});

test("a restart waits for a change that is not synced, and then comes by itself @desktop-native", async () => {
  skipWithoutDesktop();
  const root = mkdtempSync("/tmp/sigo-ws-held-");
  const stops: Stops = [() => rmSync(root, { recursive: true, force: true })];
  try {
    const { client, installs, statusText, openTasks } = await startDesktopWorkspace(root, stops);
    await openTasks();
    await expect
      .poll(() => client.webviewEval(`document.body?.innerText.includes("Fix Safari pay click")`), {
        timeout: 30_000,
      })
      .toBe(true);

    await client.webviewEval("(window.syncControl.held = true)");
    // The status of a Task is changed by its own menu, as a person does it.
    await client.webviewEval(`(() => {
      const row = document.querySelector('[data-slot="task-row"]');
      row?.querySelector('button[aria-label^="Status:"]')?.click();
      return true;
    })()`);
    await expect
      .poll(
        () =>
          client.webviewEval(`(() => {
            const item = [...document.querySelectorAll('[role="option"], [role^="menuitem"]')]
              .find((option) => /In progress/.test(option.textContent));
            item?.click();
            return Boolean(item);
          })()`),
        { timeout: 10_000 },
      )
      .toBe(true);
    await expect.poll(statusText, { timeout: 10_000 }).toContain("1 change pending");

    await client.updaterCheck(true);
    await expect
      .poll(() => client.updaterSnapshot(), { timeout: 30_000 })
      .toMatchObject({ state: { kind: "ready" }, unsyncedChanges: 1, restartWaits: false });
    await client.updaterInstall(false);
    await expect.poll(() => client.updaterSnapshot()).toMatchObject({ restartWaits: true });
    await expectViewVisible(client, "desktop-update-standing");
    expect(installs()).toEqual([]);
    await client.windowScreenshot({
      path: join(evidenceDir("SIGO-1098"), "desktop-restart-waits.png"),
    });

    await client.webviewEval(
      "(window.syncControl.held = false, window.syncControl.reconnect(), true)",
    );
    await expect.poll(installs, { timeout: 30_000 }).toEqual(["Front"]);
  } finally {
    await cleanUp(...stops);
  }
});
