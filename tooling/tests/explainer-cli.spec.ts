import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import {
  DecidePublicationConsentRequest_Choice,
  ExplainerPublicationService,
} from "../../packages/daemon-protocol/src/index.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { runHostDaemon, startSigoCapture } from "./host-daemon-fixture.ts";
import { connectProtoLoopbackDaemon, redeemProtoLocalOwnerCookie } from "./proto-backend/index.ts";

const publishedVersion = z.object({ id: z.uuid(), version: z.number().int() });

test("publishes from the CLI into the open private list and follows the returned address", async ({
  page,
}) => {
  const site = await startAccountSite({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const root = mkdtempSync("/tmp/sigo-explainer-cli-");
  const state = join(root, "state");
  const env = {
    PATH: process.env.PATH,
    ...(process.platform === "darwin" ? { HOME: process.env.HOME } : { HOME: root }),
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
    const localOrigin = await daemon.origin;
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
    const login = await startSigoCapture(env, ["login", "--token", token, "--json"]).exit;
    expect(login.code, login.output).toBe(0);
    await signInAs(page, site.service, owner.sessionToken);
    await page.goto(site.entry);
    await page.getByRole("link", { name: "Explainers", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Ask an agent to explain something" }),
    ).toBeVisible();

    const file = join(root, "explanation.html");
    writeFileSync(file, "<h1>Replica notes from the CLI</h1>");
    const note = "Based on the sync contract. Excludes history recovery.";
    const pending = await startSigoCapture(env, [
      "explainer",
      "publish",
      file,
      "--title",
      "CLI publication",
      "--source-note",
      note,
      "--json",
    ]).exit;
    expect(pending.code, pending.output).toBe(0);
    expect(JSON.parse(pending.stdout)).toMatchObject({
      type: "explainer_publish_queued",
      status: "waiting_for_owner",
    });

    const cookie = await redeemProtoLocalOwnerCookie(state, localOrigin);
    const localOwner = await connectProtoLoopbackDaemon(localOrigin, cookie);
    try {
      const publication = ExplainerPublicationService.method;
      const consent = (await localOwner.rpc.unary(publication.getPublicationConsent, {})).pending;
      if (!consent) throw new Error("Fixture publication consent missing");
      await localOwner.rpc.unary(publication.decidePublicationConsent, {
        id: consent.id,
        choice: DecidePublicationConsentRequest_Choice.KEEP_ON_SIGO,
      });
    } finally {
      localOwner.close();
    }

    await expect(page.getByRole("link", { name: /CLI publication/ })).toBeVisible({
      timeout: 25_000,
    });

    const listing = z.object({ items: z.array(publishedVersion) });
    const listResponse = await site.service.fetch("/v1/explainers", { headers: ownerHeaders });
    const [firstItem] = listing.parse(await listResponse.json()).items;
    if (!firstItem) throw new Error("First CLI publication missing from list");
    const ownerVersion = await site.service.fetch(
      `/v1/explainers/${firstItem.id}/versions/${firstItem.version}`,
      { headers: ownerHeaders },
    );
    expect(await ownerVersion.json()).toMatchObject({
      sourceNote: note,
      origin: { environmentId: expect.any(String) },
    });

    // After consent is recorded, subsequent CLI publications upload immediately and return a receipt URL.
    const secondFile = join(root, "second-explanation.html");
    writeFileSync(secondFile, "<h1>Second CLI publication</h1>");
    const secondResult = await startSigoCapture(env, [
      "explainer",
      "publish",
      secondFile,
      "--title",
      "Immediate CLI publication",
      "--source-note",
      note,
      "--json",
    ]).exit;
    expect(secondResult.code, secondResult.output).toBe(0);
    const receipt = z
      .object({
        ...publishedVersion.shape,
        type: z.literal("explainer_publish"),
        url: z.url(),
      })
      .parse(JSON.parse(secondResult.stdout));
    expect(receipt.version).toBe(1);
    await page.goto(receipt.url);
    await expect(
      page
        .frameLocator('iframe[title="Explainer content"]')
        .getByRole("heading", { name: "Second CLI publication" }),
    ).toBeVisible();
  } finally {
    await startSigoCapture(env, ["logout", "--json"]).exit.catch(() => undefined);
    await daemon.stop();
    await site.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
