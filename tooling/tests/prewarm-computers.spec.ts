import { expect, test } from "@playwright/test";
import { z } from "zod";

import { signInAs, startAccountWebHost } from "./account-fixture.ts";
import { seedSinglePaneSpace } from "./core-fixture.ts";
import { withComputers } from "./remote-computer-fixture.ts";
import { shapeSecureInboxRelay } from "./secure-inbox-relay-proxy.ts";

const computerList = z.object({
  computers: z.array(z.object({ id: z.string(), local: z.boolean(), online: z.boolean() })),
});

test("returning to a warm Computer reuses its existing Relay admission", async ({ browser }) => {
  test.setTimeout(120_000);
  const web = startAccountWebHost();
  try {
    const webOrigin = await web.ready;
    await withComputers(
      async (fixture) => {
        const { from, id, run, service, browserAccountSession } = fixture;
        await seedSinglePaneSpace(fixture.sourceSocket);
        await seedSinglePaneSpace(fixture.destinationSocket);
        let sourceId = "";
        await expect
          .poll(() => {
            const source = computerList
              .parse(JSON.parse(run(from, "computer", "list").stdout))
              .computers.find(({ local }) => local);
            sourceId = source?.id ?? "";
            return source?.online;
          })
          .toBe(true);

        const proxy = await shapeSecureInboxRelay(service.relayOrigin, 10);
        const context = await browser.newContext();
        try {
          await context.route(new URL("/.well-known/sigo", service.origin).href, async (route) => {
            const response = await route.fetch();
            const metadata = z.looseObject({ relay: z.url() }).parse(await response.json());
            await route.fulfill({ response, json: { ...metadata, relay: proxy.origin } });
          });
          const page = await context.newPage();
          const catalog = new URL("/", webOrigin);
          catalog.searchParams.set("service", service.origin.origin);
          await signInAs(page, service, browserAccountSession);
          await page.goto(catalog.href);
          const link = (environmentId: string) =>
            page.locator(`a[href^="/computers/${environmentId}"]`).first();
          const live = (environmentId: string) =>
            page.locator(
              `[aria-label="Relay timing"][data-environment="${environmentId}"] [data-phase="live:environment"]`,
            );
          const activeSpace = page
            .locator('[data-scene-role="active"] [data-scene-space="probe-space"]:not([hidden])')
            .first();
          const open = async (environmentId: string) => {
            await link(environmentId).click();
            await expect(live(environmentId)).toBeAttached({ timeout: 30_000 });
            await expect(activeSpace).toBeVisible();
          };

          await open(id);
          await page.goBack();
          await open(sourceId);
          await page.goBack();
          const admitted = proxy.flights.filter(({ environmentId }) => environmentId === id);
          expect(admitted).toHaveLength(1);
          expect(admitted[0]?.browser.destroyed).toBe(false);

          await open(id);
          expect(proxy.flights.filter(({ environmentId }) => environmentId === id)).toEqual(
            admitted,
          );
          expect(admitted[0]?.browser.destroyed).toBe(false);
        } finally {
          await context.close();
          await proxy.close();
        }
      },
      { webOrigin, destinationRequiresApproval: false },
    );
  } finally {
    await web.dispose();
  }
});
