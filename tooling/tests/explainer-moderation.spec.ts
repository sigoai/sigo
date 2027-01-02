import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { pageUrl } from "./page-url.ts";

const origin = "https://pages.sigo.sh";
const queuePath = "/v1/operator/explainer-reports";

async function capture(page: Page, board: string, view: string) {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await recordDesignShot(page, { board, state: { view }, theme });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

test("reports a public Explainer from desktop and phone and shows the takedown to its owner", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const operatorId = crypto.randomUUID();
  const secret = crypto.randomUUID();
  const site = await startAccountSite({
    bindings: {
      SIGO_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ORIGIN: origin,
      SIGO_EXPLAINER_MODERATION_CREDENTIAL: JSON.stringify({
        operatorId,
        secret,
        expiresAt: Date.now() + 120_000,
      }),
    },
  });
  const outside = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  try {
    const { service } = site;
    const db = await service.d1();
    const [owner, operator] = await Promise.all([
      createTestAccount(db),
      createTestAccount(db, { accountId: operatorId }),
    ]);
    const ownerHeaders = {
      Authorization: `Bearer ${owner.sessionToken}`,
      Origin: new URL(site.entry).origin,
      "Content-Type": "application/json",
    };
    const title = "How a terminal reaches your phone";
    const created = await service.fetch("/v1/explainers", {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        title,
        html: `<style>:root{color-scheme:light dark}body{margin:0;font:16px/1.6 system-ui,sans-serif}main{max-width:46rem;margin:auto;padding:2rem 1.25rem}h1{font-size:2rem;line-height:1.12}h2{margin-top:2rem}</style><main><h1>${title}</h1><p>Your agent keeps running on your Mac. The phone is a second screen onto the same terminal.</p><h2>The path of one keystroke</h2><p>A key you press on the phone crosses the relay before it reaches your Mac.</p></main>`,
        sourceNote: "Based on the terminal architecture.",
      }),
    });
    expect(created.status).toBe(201);
    const { id } = z.object({ id: z.uuid() }).parse(await created.json());
    const linkPath = `/v1/explainers/${id}/public-link`;
    const reviewed = await service.fetch(linkPath, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ action: "review", author: false }),
    });
    const review = z.object({ token: z.uuid(), version: z.number() }).parse(await reviewed.json());
    const approved = await service.fetch(linkPath, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ action: "approve", ...review }),
    });
    const { slug } = z.object({ slug: z.uuid() }).parse(await approved.json());
    const address = `${origin}/e/${slug}`;

    const worker = await service.miniflare.getWorker("sigo-explainer-public");
    await outside.route(`${origin}/**`, async (route) => {
      const intercepted = route.request();
      const body = intercepted.postDataBuffer();
      const response = await worker.fetch(intercepted.url(), {
        method: intercepted.method(),
        headers: { ...(await intercepted.allHeaders()), "CF-Connecting-IP": "192.0.2.20" },
        ...(body && { body: new Uint8Array(body) }),
      });
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    const reader = await outside.newPage();
    const board = "WebExplainerPublic";
    const phone = "WebExplainerPublicPhone";
    for (const formFactor of [board, phone]) {
      if (formFactor === phone) await reader.setViewportSize({ width: 390, height: 844 });
      await reader.goto(address);
      await expect(
        reader.frameLocator("iframe").getByRole("heading", { name: title }),
      ).toBeVisible();
      const footer = reader.getByRole("contentinfo");
      await expect(footer).toBeInViewport();
      await expect(footer).toContainText("Content is not verified by Sigo");
      await footer.getByRole("link", { name: "Report", exact: true }).click();
      const form = reader.getByRole("dialog", { name: "What is wrong with this page?" });
      await expect(form).toBeVisible();
      await capture(reader, formFactor, "report");
      await form.getByRole("radio", { name: "It shows private information" }).check();
      await form.getByRole("textbox", { name: "Details, optional" }).fill("A report for review.");
      await form.getByRole("button", { name: "Send report" }).click();
      await expect(reader.getByRole("status")).toContainText("Thank you. We will look at it.");
      await capture(reader, formFactor, "reported");
    }

    const headers = {
      Authorization: `Bearer ${operator.sessionToken}`,
      "X-Sigo-Moderation-Credential": secret,
      "Content-Type": "application/json",
    };
    const queue = await service.fetch(queuePath, { headers });
    const reports = z
      .tuple([z.object({ id: z.uuid() }), z.object({ id: z.uuid() })])
      .parse(await queue.json());
    const action = await service.fetch(`${queuePath}/${reports[0].id}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "take_down" }),
    });
    expect(action.status).toBe(200);
    await reader.goto(address);
    await expect(reader).toHaveTitle("This page was removed");
    await expect(reader.locator("iframe")).toHaveCount(0);
    await capture(reader, phone, "removed");
    await reader.setViewportSize({ width: 1440, height: 900 });
    await capture(reader, board, "removed");

    await signInAs(page, service, owner.sessionToken);
    const entry = pageUrl(site.entry, service, { kind: "explainer", explainerId: id });
    await page.goto(entry);
    await page.evaluate(() => {
      localStorage.setItem("sigo.theme", "system");
      window.dispatchEvent(new StorageEvent("storage", { key: "sigo.theme", newValue: "system" }));
    });
    await page.getByRole("button", { name: "Only you Share" }).click();
    const share = page.getByRole("dialog", { name: "Share" });
    await expect(share.getByText(/Turned off by Sigo/)).toBeVisible();
    await expect(share.getByRole("link", { name: "Contact us" })).toBeVisible();
    await expect(share.getByRole("button", { name: "Review and turn on…" })).toHaveCount(0);
    await capture(page, "DeskExplainerShare", "taken-down");
  } finally {
    await outside.close();
    await site.dispose();
  }
});
