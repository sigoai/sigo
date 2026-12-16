import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { runHostDaemon, startSigoCapture } from "./host-daemon-fixture.ts";

const publishedVersion = z.object({ id: z.uuid(), version: z.number().int() });

test("publishes from the CLI into the open private list and follows the returned address", async ({
  page,
}) => {
  const site = await startAccountSite({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const root = mkdtempSync("/tmp/sigo-explainer-cli-");
  const state = join(root, "state");
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_DATA_HOME: join(root, "data"),
    XDG_STATE_HOME: join(root, "local-state"),
    XDG_CACHE_HOME: join(root, "cache"),
    SIGO_STATE_DIR: state,
    SIGO_PORT: "0",
    HC_SOCKET: join(root, "missing-core.sock"),
    SIGO_SERVICE_ORIGIN: site.service.origin.origin,
  };
  const daemon = runHostDaemon(env, 15_000);
  try {
    await daemon.origin;
    const owner = await createTestAccount(await site.service.d1());
    const ownerHeaders = { Authorization: `Bearer ${owner.sessionToken}` };
    const issued = await site.service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: { ...ownerHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Explainer CLI test", expiresInDays: 7 }),
    });
    expect(issued.status).toBe(200);
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    const link = await startSigoCapture({ ...env, SIGO_TOKEN: token }, [
      "computer",
      "link",
      "--json",
    ]).exit;
    expect(link.code, link.output).toBe(0);
    await signInAs(page, site.service, owner.sessionToken);
    await page.goto(site.entry);
    await page.getByRole("link", { name: "Explainers", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Ask an agent to explain something" }),
    ).toBeVisible();

    const file = join(root, "explanation.html");
    writeFileSync(file, "<h1>Replica notes from the CLI</h1>");
    const note = "Based on the sync contract. Excludes history recovery.";
    const result = await startSigoCapture({ ...env, SIGO_TOKEN: token }, [
      "explainer",
      "publish",
      file,
      "--title",
      "CLI publication",
      "--source-note",
      note,
      "--json",
    ]).exit;
    expect(result.code, result.output).toBe(0);
    const receipt = z
      .object({
        ...publishedVersion.shape,
        type: z.literal("explainer_publish"),
        url: z.url(),
      })
      .parse(JSON.parse(result.stdout));
    expect(receipt.version).toBe(1);
    await expect(page.getByRole("link", { name: /CLI publication/ })).toBeVisible();

    const ownerVersion = await site.service.fetch(`/v1/explainers/${receipt.id}/versions/1`, {
      headers: ownerHeaders,
    });
    expect(await ownerVersion.json()).toMatchObject({
      sourceNote: note,
      origin: { environmentId: expect.any(String) },
    });
    const other = await createTestAccount(await site.service.d1());
    const otherHeaders = { Authorization: `Bearer ${other.sessionToken}` };
    const issuedOther = await site.service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: { ...otherHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Other Account Explainer CLI test", expiresInDays: 7 }),
    });
    expect(issuedOther.status).toBe(200);
    const otherToken = createdPersonalAccessTokenSchema.parse(await issuedOther.json()).token;
    const otherResult = await startSigoCapture({ ...env, SIGO_TOKEN: otherToken }, [
      "explainer",
      "publish",
      file,
      "--source-note",
      note,
      "--json",
    ]).exit;
    expect(otherResult.code, otherResult.output).toBe(0);
    const otherReceipt = publishedVersion.parse(JSON.parse(otherResult.stdout));
    const otherVersion = await site.service.fetch(`/v1/explainers/${otherReceipt.id}/versions/1`, {
      headers: otherHeaders,
    });
    const otherOrigin = z.object({ origin: z.object({ repository: z.unknown() }).strict() });
    expect(otherOrigin.safeParse(await otherVersion.json()).success).toBe(true);
    await page.goto(receipt.url);
    await expect(
      page
        .frameLocator('iframe[title="Explainer content"]')
        .getByRole("heading", { name: "Replica notes from the CLI" }),
    ).toBeVisible();
  } finally {
    await daemon.stop();
    await site.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
