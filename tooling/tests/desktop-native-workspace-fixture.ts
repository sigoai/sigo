import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite } from "./account-fixture.ts";
import { seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

export function skipWithoutDesktop() {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+.",
  );
  test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
  test.skip(!existsSync(compiledSigo()), "Needs the compiled sigo binary: pnpm build:cli.");
  test.setTimeout(180_000);
}

export type Stops = (() => unknown)[];

export async function startDesktopWorkspace(root: string, stops: Stops) {
  chmodSync(root, 0o700);
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const core = await startCore(join(root, "core"), "probe", join(root, "herdr-core", "core.sock"));
  stops.unshift(() => core.stop());
  await seedSinglePaneSpace(core.socketPath, "t7");
  const github = fakeGitHub();
  const site = await startAccountSite({ github });
  stops.unshift(() => site.dispose());
  const downloads = join(root, "downloads");
  mkdirSync(downloads);
  const launch = () =>
    launchNativeDesktop(root, {
      coreSocket: core.socketPath,
      serviceOrigin: site.service.origin.origin,
      daemon: true,
      env: {
        ...desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
        SIGO_AUTOMATION_DOWNLOADS: downloads,
      },
    });
  const desktop = await launch();
  stops.unshift(() => desktop.close());
  await signInNativeDesktop(desktop, site.service, github);
  // Keys go to the window through its pane, which is there once the app reached the core. On a busy Mac that took more
  // than 15 seconds.
  await expect
    .poll(async () => (await desktop.client.layoutSnapshot()).focusedPaneId, { timeout: 60_000 })
    .toBeTruthy();

  const { token } = await desktop.client.accountMintJwt(false);
  const created = await site.service.fetch("/v1/workspaces", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
  });
  expect(created.status).toBe(201);
  const workspace = workspaceSchema.parse(await created.json());
  const service = createWorkspaceHttpClient({
    workspaceId: workspace.id,
    serviceOrigin: site.service.origin.origin,
    getToken: () => token,
  });
  const mutate = (type: string, payload: Record<string, unknown>) =>
    service.mutate({ mutationId: crypto.randomUUID(), type, payload });
  return { desktop, launch, site, github, workspace, service, mutate, downloads };
}
