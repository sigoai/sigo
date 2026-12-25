import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { cleanUp, startCore } from "./core-fixture.ts";
import { runDevicesAsync, runSigoCapture } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { sidebarOf, signOutFromSidebar } from "./web-shell-page.ts";

// Web is released before people update their computers (ADR-0098): a computer on Environment protocol 2
// keeps all that Web offered before the workbench. The stand-in is this build speaking protocol 2. Set
// SIGO_TEST_RELEASED_CLI to the `sigo` of a release that speaks it to run the same steps against that.

const released = process.env.SIGO_TEST_RELEASED_CLI;
const executable =
  released ??
  fileURLToPath(new URL("../../target/debug/examples/incompatible_daemon", import.meta.url));

const listSchema = z.object({
  devices: z.array(z.object({ id: z.string() })),
  pending: z.array(z.object({ deviceId: z.string(), code: z.string() })),
});

test.skip(
  !existsSync(executable),
  "Build sigo and cargo build -p sigo-daemon --example incompatible_daemon, or set SIGO_TEST_RELEASED_CLI.",
);
test.setTimeout(120_000);

let root: string;
let core: Awaited<ReturnType<typeof startCore>> | undefined;
let linked: LinkedEnvironment | undefined;

test.beforeEach(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-protocol-2-");
  core = await startCore(join(root, "core"), "protocol-2-probe");
  linked = await startLinkedEnvironment({
    browser,
    root,
    coreSocket: core.socketPath,
    hostDaemonExecutable: executable,
    env: { SIGO_FIXTURE_PROTOCOL_VERSION: "2" },
  });
});

test.afterEach(async () => {
  await cleanUp(
    () => linked?.dispose(),
    () => core?.stop(),
  );
  linked = undefined;
  core = undefined;
  rmSync(root, { recursive: true, force: true });
});

function environment(): LinkedEnvironment {
  if (!linked) throw new Error("The computer did not start.");
  return linked;
}

function devices() {
  const listed = runSigoCapture(environment().env, ["device", "list", "--json"]);
  expect(listed.code, listed.output).toBe(0);
  return listSchema.parse(JSON.parse(listed.stdout));
}

async function open(page: Page) {
  await environment().signIn(page);
  await page.goto(environment().remoteHref);
}

const connected = (page: Page) =>
  page.locator('[data-slot="computer-surface"][data-connected="true"]');
const update = (page: Page) => page.getByRole("heading", { name: /^Update Sigo on / });

test("the workbench names the update, and Bots and Explainers open", async ({ page }) => {
  await open(page);
  await expect(connected(page)).toBeVisible({ timeout: 20_000 });
  await expect(update(page)).toBeVisible();
  await expect(page.getByText("sigo update")).toBeVisible();
  await expect(page.locator("canvas")).toHaveCount(0);

  await sidebarOf(page).locator('[data-slot="bots-empty-new"]').click();
  const dialog = page.locator('[data-slot="new-bot-dialog"]');
  await dialog.getByLabel("Name").fill("Iris");
  await dialog.getByRole("button", { name: /^Create/ }).click();
  await expect(page).toHaveURL(/\/bots\/bot_[a-f0-9]+(?:\?|$)/);
  await expect(page.locator('[data-slot="bot-header-capsule"]')).toBeVisible();
  await expect(update(page)).toHaveCount(0);

  await page.goto(`${environment().remoteHref}&explainers=open`);
  await expect(page.locator(".workbench-cover")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a trusted browser approves another one by its code, and signing out says what stays", async ({
  page,
  browser,
}) => {
  await open(page);
  await expect(connected(page)).toBeVisible({ timeout: 20_000 });
  const asking = await runDevicesAsync(environment().env, "approval", "on");
  expect(asking.code, asking.output).toBe(0);

  const second = await (await browser.newContext()).newPage();
  await open(second);
  const shown = second.getByLabel("Verification code");
  await expect(shown).toBeVisible({ timeout: 15_000 });
  const code = (await shown.textContent())?.trim() ?? "";
  expect(devices().pending.map((request) => request.code)).toEqual([code]);
  const banner = connected(page).getByRole("status").filter({ hasText: code });
  await banner.getByRole("button", { name: "Approve", exact: true }).click({ timeout: 15_000 });
  await expect(connected(second)).toBeVisible({ timeout: 15_000 });
  expect(devices().devices).toHaveLength(2);

  await signOutFromSidebar(second);
  await expect(second.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible({
    timeout: 20_000,
  });
  // A released computer refuses to let a device remove itself, so the page says that it stays listed.
  await expect(second.getByText("stays in the device list")).toHaveCount(released ? 1 : 0);
  expect(devices().devices).toHaveLength(released ? 2 : 1);
  await second.context().close();
});
