import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import { runHostDaemon } from "./host-daemon-fixture.ts";
import { localOwnerFetch } from "./local-environment.ts";
import { seedTerminalKeyboardCalibration } from "./terminal-keyboard-fixture.ts";

// SIGO-165 & SIGO-404: Environment capabilities in the local browser (ADR-0014, Decision 0080).
// Core selection, connection log, Host daemon status, and direct workbench entry all come from the
// local Host daemon's local-owner API, sharing DeskStateEmptyWork and DeskStateCoreLost with Desktop.
// Assert external outcomes: page accessible names, directory read via same-origin `/api`, and keys received by the core probe; do not inspect Host daemon internals.

test.setTimeout(150_000);

const hc = process.env.SIGO_TEST_HC;

/** A `sigo start` instance without HC_SOCKET: core is chosen by local scan (`$XDG_RUNTIME_DIR/herdr-core/*.sock`) and persisted selection. */
function hostDaemonEnv(root: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
}

async function printedUrl(hostDaemon: ReturnType<typeof runHostDaemon>) {
  const origin = await hostDaemon.origin;
  let url: URL | undefined;
  await expect
    .poll(() => {
      const match = new RegExp(`^(${origin}/\\?token=\\S+)$`, "m").exec(hostDaemon.output());
      url = match?.[1] ? new URL(match[1]) : undefined;
      return url;
    })
    .toBeDefined();
  return url!;
}

/** Node-side local owner reads the directory: probe name for each core (both fixture and real core name the probe Terminal t7). */
async function probeNames(stateDirectory: string, origin: string) {
  const owner = await localOwnerFetch(stateDirectory, origin);
  const response = await owner("/api/terminals");
  expect(response.status).toBe(200);
  const directory = (await response.json()) as {
    environmentId: string;
    cores: { coreId: string; terminals: { terminalId: string; name: string }[] }[];
  };
  return {
    environmentId: directory.environmentId,
    cores: directory.cores.map(({ coreId, terminals }) => ({
      coreId,
      probe: terminals.find(({ terminalId }) => terminalId === "t7")?.name,
    })),
  };
}

test("local browser opens workbench directly, switches core in Settings, inspects connection log on disconnect, and shows computer status in General", async ({
  page,
}) => {
  const root = mkdtempSync("/tmp/hb-env-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const alpha = await startCore(
    join(root, "core-a"),
    "probe-alpha",
    join(root, "herdr-core", "alpha.sock"),
  );
  const beta = await startCore(
    join(root, "core-b"),
    "probe-beta",
    join(root, "herdr-core", "beta.sock"),
  );
  const hostDaemon = runHostDaemon(hostDaemonEnv(root));
  let betaRunning = true;
  try {
    const url = await printedUrl(hostDaemon);
    await page.goto(url.href);

    // First launch enters the workbench directly (no welcome page, no onboarding.json).
    await expect(page.getByRole("region", { name: "Tab bar" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole("main", { name: "Welcome to Sigo" })).toHaveCount(0);
    expect(existsSync(join(root, "state", "onboarding.json"))).toBe(false);

    // Switch to beta via Settings > General.
    await page.getByLabel("Footer").getByRole("link", { name: "Settings" }).click();
    await page
      .getByRole("navigation", { name: "Settings" })
      .getByRole("link", { name: "General" })
      .click();
    const coreCard = page.getByRole("region", { name: "Local core" });
    await expect(coreCard).toContainText("Connected to ");
    await expect(coreCard).toContainText("2 cores");
    await coreCard.getByRole("button", { name: "Change" }).click();
    const picker = page.getByRole("dialog", { name: "Choose core" });
    await picker
      .getByRole("listitem", { name: "beta" })
      .getByRole("button", { name: "Use" })
      .click();
    await expect(coreCard).toContainText("beta", { timeout: 20_000 });
    await expect(coreCard).not.toContainText("2 cores");
    const switched = await probeNames(join(root, "state"), url.origin);
    expect(switched.cores.map(({ probe }) => probe)).toEqual(["probe-beta"]);

    // Close Settings and reload: workbench stays open directly with no welcome page.
    await page.getByRole("button", { name: "Close settings" }).click();
    await expect(page.getByRole("region", { name: "Tab bar" })).toBeVisible({
      timeout: 20_000,
    });
    await page.reload();
    await expect(page.getByRole("region", { name: "Tab bar" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole("main", { name: "Welcome to Sigo" })).toHaveCount(0);

    // Input reaches beta's probe: first input takes control, and alpha receives zero bytes.
    const [beta0] = switched.cores;
    await seedTerminalKeyboardCalibration(page, url.origin);
    await page.goto(
      new URL(`/computers/${switched.environmentId}/terminals/${beta0!.coreId}/t7`, page.url())
        .href,
    );
    const input = page.getByRole("dialog", { name: "probe-beta peek" }).locator("textarea");
    await expect(input).toBeFocused({ timeout: 20_000 });
    await page.keyboard.type("B");
    await expect.poll(async () => (await beta.probe()).keys, { timeout: 20_000 }).toBe("42");
    expect((await alpha.probe()).keys).toBe("");
    if (hc) expect((await beta.probe()).pid).not.toBe((await alpha.probe()).pid);

    // When beta stops: top banner "Can't reach local core" appears in main area, and connection log records the switch and unreachable entries.
    await page.goto(new URL(`/computers/${switched.environmentId}`, page.url()).href);
    await expect(page.getByRole("region", { name: "Tab bar" })).toBeVisible({
      timeout: 20_000,
    });
    await page.clock.install();
    await beta.stop();
    betaRunning = false;
    const lost = page.getByRole("region", { name: "Can't reach local core" });
    const reconnecting = page.getByRole("status").filter({ hasText: /^Reconnecting…$/ });
    await expect(reconnecting).toHaveCount(1, { timeout: 20_000 });
    await page.clock.fastForward(30_000);
    await expect(lost).toBeVisible();
    await expect(lost).toContainText("beta.sock is not responding");
    await page.getByRole("button", { name: "View connection log" }).click();
    const log = page
      .getByRole("dialog", { name: "Connection log" })
      .getByRole("list", { name: "Connection entries" });
    await expect(log).toContainText("Switched core");
    await expect(log).toContainText("Unreachable", { timeout: 20_000 });
    await page.keyboard.press("Escape");

    // Use another socket: switch to alpha.
    await lost.getByRole("button", { name: "Use another socket" }).click();
    await page
      .getByRole("dialog", { name: "Choose core" })
      .getByRole("listitem", { name: "alpha" })
      .getByRole("button", { name: "Use" })
      .click();
    await expect(page.getByRole("region", { name: "Tab bar" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(lost).toHaveCount(0, { timeout: 30_000 });
    expect(
      (await probeNames(join(root, "state"), url.origin)).cores.map(({ probe }) => probe),
    ).toEqual(["probe-alpha"]);

    // General section: local browser sees CLI-run Host daemon and local core.
    await page.goto(new URL("/?settings=general", page.url()).href);
    await expect(
      page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "General" }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("status").filter({ hasText: "Computer service" })).toContainText(
      "Computer service is running from the CLI",
    );
    await expect(page.getByRole("region", { name: "Local core" })).toContainText("alpha");
  } finally {
    await cleanUp(
      () => hostDaemon.stop(),
      () => (betaRunning ? beta.stop() : undefined),
      () => alpha.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("local browser without core opens workbench directly with herdr-core not found and usable sidebar and Settings", async ({
  page,
}) => {
  const root = mkdtempSync("/tmp/hb-env-no-core-");
  const hostDaemon = runHostDaemon(hostDaemonEnv(root));
  try {
    const url = await printedUrl(hostDaemon);
    await page.goto(url.href);

    const empty = page.getByRole("region", { name: "herdr-core not found" });
    await expect(empty).toBeVisible({ timeout: 20_000 });
    await expect(empty).toContainText(
      "Sigo looks for the default core at ~/.local/state/herdr/core.sock. Start herdr-core, or choose another core in Settings.",
    );
    await expect(empty.getByRole("button", { name: "Find again" })).toBeVisible();
    await expect(empty.getByRole("button", { name: "Choose core in Settings" })).toBeVisible();
    await expect(page.getByRole("main", { name: "Welcome to Sigo" })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Can't reach local core" })).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
    expect(existsSync(join(root, "state", "onboarding.json"))).toBe(false);

    // Choose core in Settings opens Settings > General with unreachable Local core card.
    await empty.getByRole("button", { name: "Choose core in Settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await expect(dialog).toBeVisible();
    const coreCard = dialog.getByRole("region", { name: "Local core" });
    await expect(coreCard).toContainText("herdr-core not found");
    await expect(coreCard.getByRole("button", { name: "Find again" })).toBeVisible();
    await expect(coreCard.getByRole("button", { name: "Choose core" })).toBeVisible();
  } finally {
    await cleanUp(
      () => hostDaemon.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
