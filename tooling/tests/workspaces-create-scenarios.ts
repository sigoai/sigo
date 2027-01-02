// Workspaces create/list scenarios extracted from workspaces.spec.ts.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

const reviewOut = process.env["SIGO_DESIGN_REVIEW_OUT"];

export async function createsWorkspaceScenario({ page }: { page: Page }) {
  const root = mkdtempSync("/tmp/sigo-workspaces-");
  const core = await startCore(join(root, "core"), "workspaces");
  let localEnv: LocalEnvironment | undefined;
  let disposeService: (() => Promise<void>) | undefined;
  try {
    localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const { service } = await startLocalService({ webOrigin: localEnv.origin });
    disposeService = () => service.dispose();
    const account = await createTestAccount(await service.d1(), { name: "Zio" });
    // A Workspace created through the API, so the dialog must avoid its key and color.
    const seeded = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${account.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    expect(seeded.status).toBe(201);

    await localEnv.signIn(page);
    await signInAs(page, service, account.sessionToken);
    await page.goto(`${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}`, {
      waitUntil: "domcontentloaded",
    });

    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await sidebar.getByRole("link", { name: "Tasks", exact: true }).click();
    const switcher = page.getByRole("button", { name: "Payments, switch Workspace" });
    await expect(switcher).toBeVisible();
    await expect(page.getByText("Only you", { exact: true })).toBeVisible();

    await switcher.click();
    const menu = page.getByRole("menu", { name: "Workspaces" });
    await expect(menu.getByRole("menuitemradio", { name: "Payments, private" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await menu.getByRole("menuitem", { name: "New Workspace…" }).click();

    const dialog = page.getByRole("dialog", { name: "New Workspace" });
    const name = dialog.getByRole("textbox", { name: "Workspace name" });
    const key = dialog.getByRole("textbox", { name: "Workspace key" });
    const create = dialog.getByRole("button", { name: "Create Workspace" });
    await expect(name).toBeFocused();
    await expect(create).toBeDisabled();
    // First unused color: Payments uses tone 1.
    await expect(dialog.getByRole("radio", { name: "Color 2, unused" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    const url = dialog.getByRole("textbox", { name: "Workspace URL" });
    await name.fill("Payments");
    await expect(url).toHaveValue("payments-2");
    await name.fill("Payments Team");
    await expect(url).toHaveValue("payments-team");
    await expect(dialog.getByText("Available", { exact: true })).toBeVisible();
    await name.fill("支付");
    await key.fill("ZF");
    await expect(url).toHaveValue("zf");
    await name.fill("Mobile app");
    await key.fill("MA");
    await expect(url).toHaveValue("mobile-app");
    await expect(key).toHaveValue("MA");
    await expect(dialog.getByText("Available", { exact: true })).toBeVisible();
    if (reviewOut) {
      mkdirSync(reviewOut, { recursive: true });
      await page.screenshot({ path: join(reviewOut, "new-workspace-suggested.png") });
    }

    await url.fill("payments");
    await expect(dialog.getByRole("button", { name: "Use payments-2" })).toBeVisible();
    await expect(create).toBeDisabled();
    await dialog.getByRole("button", { name: "Use payments-2" }).click();
    await expect(url).toHaveValue("payments-2");
    await url.fill("mobile-team");
    await expect(dialog.getByText("Available", { exact: true })).toBeVisible();
    await key.fill("mobile");
    await expect(key).toHaveValue("MOBILE");
    await expect(dialog.getByRole("alert")).toHaveText("Use 2–5 letters, A–Z.");
    await expect(create).toBeDisabled();

    await key.fill("PAY");
    await expect(dialog.getByRole("alert")).toHaveText(
      "You already use PAY for another Workspace or as a former key.",
    );

    await key.fill("MOB");
    await dialog.getByRole("radio", { name: "Color 3, unused" }).click();
    await create.click();
    await expect(dialog).toBeHidden();

    const created = page.getByRole("button", { name: "Mobile app, switch Workspace" });
    await expect(created).toBeVisible();
    await expect(page).toHaveURL(/[?&]workspaces=[0-9a-f-]{36}/);
    await created.click();
    await expect(menu.getByRole("menuitemradio")).toHaveText([
      /Payments\s*PAY/,
      /Mobile app\s*MOB/,
    ]);
    await expect(menu.getByRole("menuitemradio", { name: "Mobile app, private" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    if (reviewOut) await page.screenshot({ path: join(reviewOut, "workspace-switcher.png") });

    // The API agrees: the creator is the Owner of both Workspaces.
    const listed = await service.fetch("/v1/workspaces", {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    const workspaces: unknown = await listed.json();
    expect(workspaces).toEqual([
      expect.objectContaining({ key: "PAY", role: "owner" }),
      expect.objectContaining({
        key: "MOB",
        name: "Mobile app",
        address: "mobile-team",
        color: "tile-3",
        role: "owner",
      }),
    ]);
  } finally {
    await localEnv?.dispose();
    await disposeService?.();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
}

export async function explainsServiceWithoutWorkspacesScenario({ page }: { page: Page }) {
  const root = mkdtempSync("/tmp/sigo-workspaces-status-");
  const core = await startCore(join(root, "core"), "workspaces-status");
  let localEnv: LocalEnvironment | undefined;
  let disposeService: (() => Promise<void>) | undefined;
  try {
    localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const { service } = await startLocalService({ webOrigin: localEnv.origin });
    disposeService = () => service.dispose();
    const account = await createTestAccount(await service.d1(), { name: "Zio" });
    const isList = (url: URL) =>
      url.origin === service.origin.origin && url.pathname === "/v1/workspaces";
    // An older or self-hosted Service has no Workspace API at all.
    await page.route(isList, (route) => route.fulfill({ status: 404, body: "" }));

    await localEnv.signIn(page);
    await signInAs(page, service, account.sessionToken);
    const workspacesHref = `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}&workspaces=open`;
    await page.goto(workspacesHref, { waitUntil: "domcontentloaded" });
    const card = page.getByRole("region", { name: "Workspaces" });
    await expect(
      card.getByRole("heading", { name: "Workspaces are not available on this Service" }),
    ).toBeVisible();
    await expect(card.getByRole("button")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Workspaces", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "Workspaces, switch Workspace" })).toHaveCount(0);

    // A Service failure is retried in the background, then offered as Try again.
    await page.unroute(isList);
    await page.route(isList, (route) => route.fulfill({ status: 500, body: "boom" }));
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(card.getByRole("heading", { name: "Could not load Workspaces" })).toBeVisible({
      timeout: 15_000,
    });

    await page.unroute(isList);
    await card.getByRole("button", { name: "Try again" }).click();
    await expect(
      card.getByRole("heading", { name: "One place for your team’s work" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Workspaces, switch Workspace" })).toBeVisible();
  } finally {
    await localEnv?.dispose();
    await disposeService?.();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
}
