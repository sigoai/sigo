import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import { createDevice } from "./environment-client.ts";
import { runDevices } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";

test.setTimeout(120_000);

async function capture(page: Page, name: string) {
  const dir = process.env.SIGO_EVIDENCE_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, name + ".png") });
}

const settings = (page: Page) => page.getByRole("dialog", { name: "Settings", exact: true });
const connected = (page: Page) =>
  page.locator('[data-slot="computer-surface"][data-connected="true"]');

test("each computer manages its own devices, policy, approvals and sign-out", async ({
  browser,
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const root = mkdtempSync("/tmp/sigo-devices-settings-");
  const cores: Awaited<ReturnType<typeof startCore>>[] = [];
  const computers: LinkedEnvironment[] = [];
  async function start(name: string) {
    const core = await startCore(join(root, name + "-core"), name.toLowerCase());
    cores.push(core);
    const account = computers[0];
    const computer = await startLinkedEnvironment({
      browser,
      root: join(root, name),
      coreSocket: core.socketPath,
      env: { SIGO_COMPUTER_NAME: name },
      ...(account && { account: { site: account.site, owner: account.owner } }),
    });
    computers.push(computer);
    return computer;
  }
  try {
    const studio = await start("Studio");
    const laptop = await start("Laptop");
    await studio.trust(await createDevice(), { name: "Studio phone", kind: "phone" });
    await laptop.trust(await createDevice(), { name: "Laptop phone", kind: "phone" });
    await studio.signIn(page);
    const dialog = settings(page);
    await page.goto(laptop.remoteHref + "&settings=devices");
    await expect(connected(page)).toBeAttached({ timeout: 20_000 });
    await dialog.getByRole("button", { name: "Studio", exact: true }).click();
    await expect(dialog.getByRole("link", { name: "Open Studio" })).toBeVisible();
    await dialog.getByRole("button", { name: "Back to Devices" }).click();
    await dialog.getByRole("button", { name: "More", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Server without a screen…" })).toBeVisible();
    await page.keyboard.press("Escape");
    expect(runDevices(studio.env).output).toContain("Devices that can access this computer (1)");
    expect(runDevices(studio.env).output).not.toContain("Verification code");
    for (const computer of [studio, laptop]) {
      await page.goto(computer.remoteHref);
      await expect(connected(page)).toBeVisible({ timeout: 20_000 });
      await computer.confirmDevices(page);
    }
    await page.goto(laptop.remoteHref + "&settings=devices");
    await dialog.getByRole("button", { name: "Studio", exact: true }).click();
    await expect(dialog.getByText("Studio phone", { exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await expect(dialog.getByText("Laptop phone", { exact: true })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Remove…" })).toHaveCount(0);
    const policy = dialog.getByRole("switch", { name: "Ask before a new device connects" });
    await expect(policy).not.toBeChecked();
    await capture(page, "DeskDevices--web-computer");
    await policy.click();
    await expect(policy).toBeChecked();

    const second = await (await browser.newContext()).newPage();
    try {
      await studio.signIn(second);
      await second.goto(studio.remoteHref);
      const code = second.getByLabel("Verification code");
      await expect(code).toBeVisible({ timeout: 20_000 });
      const shown = (await code.textContent())?.trim() ?? "";
      const incoming = page.getByRole("dialog", { name: /wants to connect to Studio$/ });
      await expect(incoming).toContainText(shown, { timeout: 20_000 });
      await incoming.getByRole("button", { name: "Close" }).click();
      const request = dialog.getByRole("status").filter({ hasText: shown });
      await expect(request).toBeVisible({ timeout: 20_000 });
      const waiting = dialog
        .getByRole("link", { name: /Devices/ })
        .getByRole("img", { name: "A device waits for you" });
      await expect(waiting).toBeVisible({ timeout: 20_000 });
      await capture(page, "DeskDevices--web-approval");
      await request.getByRole("button", { name: "Approve" }).click({ timeout: 20_000 });
      await expect(connected(second)).toBeVisible({ timeout: 20_000 });
      await expect(waiting).toHaveCount(0, { timeout: 20_000 });
    } finally {
      await second.context().close();
    }
    await dialog.getByRole("button", { name: "More for Studio phone" }).click();
    await page.getByRole("menuitem", { name: "Revoke…" }).click();
    await page
      .getByRole("alertdialog", { name: "Revoke Studio phone?" })
      .getByRole("button", { name: "Revoke device" })
      .click();
    await expect(dialog.getByText("Studio phone", { exact: true })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Back to Devices" }).click();
    await dialog.getByRole("button", { name: "Laptop", exact: true }).click();
    await expect(dialog.getByText("Laptop phone", { exact: true })).toBeVisible();
    await expect(policy).not.toBeChecked();
    await dialog.getByRole("button", { name: "Back to Devices" }).click();
    await dialog.getByRole("button", { name: "Studio", exact: true }).click();
    await expect(policy).toBeChecked();
    await dialog.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(dialog.getByText("Signed out of Studio")).toBeVisible();
    await dialog.getByRole("button", { name: "Close Settings" }).click();
    await expect(connected(page)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(laptop.target.environmentId));
  } finally {
    await cleanUp(
      ...computers.toReversed().map((computer) => () => computer.dispose()),
      ...cores.map((core) => () => core.stop()),
    );
    rmSync(root, { recursive: true, force: true });
  }
});
