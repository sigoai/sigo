import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { arch, cpus, platform } from "node:os";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { signInAs, startAccountWebHost } from "./account-fixture.ts";
import { seedSinglePaneSpace } from "./core-fixture.ts";
import { PERF_LANE_SKIP, perfLane } from "./perf-lane.ts";
import { withComputers } from "./remote-computer-fixture.ts";
import { shapeSecureInboxRelay } from "./secure-inbox-relay-proxy.ts";

const delayMs = 10;
const title = "destination-terminal";
const row = (page: Page) =>
  page.locator('[data-slot="inbox-row"]').filter({ has: page.getByText(title, { exact: true }) });
async function phase(page: Page, name: string) {
  const mark = page.locator(`[aria-label="Relay timing"] [data-phase="${name}"]`);
  await expect(mark).toBeAttached();
  return Number(await mark.getAttribute("data-at"));
}

function trackPaint(page: Page, environmentId: string) {
  return page.evaluate(
    ({ name, environmentId }) => {
      let opened = false;
      const listener = (event: MouseEvent) => {
        const target = event.target instanceof Element ? event.target.closest("a") : null;
        if (
          !(target instanceof HTMLAnchorElement) ||
          !target.pathname.startsWith(`/computers/${environmentId}`)
        )
          return;
        opened = true;
        performance.mark("secure-inbox-open-intent");
        document.removeEventListener("click", listener, true);
      };
      document.addEventListener("click", listener, true);
      const observer = new MutationObserver(() => {
        if (!opened) return;
        const visible = [...document.querySelectorAll('[data-slot="inbox-title"]')].some(
          (node) => node.textContent === name && node.getClientRects().length > 0,
        );
        if (!visible) return;
        observer.disconnect();
        requestAnimationFrame(() =>
          requestAnimationFrame(() => performance.mark("secure-inbox-painted")),
        );
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    },
    { name: title, environmentId },
  );
}

function percentile(values: number[], fraction: number) {
  return Number(
    values.toSorted((a, b) => a - b)[Math.ceil(values.length * fraction) - 1]?.toFixed(1),
  );
}

test("a trusted Web Inbox paints through Relay in one exchange and keeps rows during recovery @perf", async ({
  browser,
}, testInfo) => {
  test.skip(!perfLane, PERF_LANE_SKIP);
  test.setTimeout(240_000);
  const web = startAccountWebHost();
  const readings: Record<string, number>[] = [];
  try {
    const webOrigin = await web.ready;
    await withComputers(
      async ({
        service,
        destinationSocket,
        id,
        browserAccountSession,
        run,
        to,
        stopDestination,
        restartDestination,
      }) => {
        await seedSinglePaneSpace(destinationSocket);
        const proxy = await shapeSecureInboxRelay(service.relayOrigin, delayMs);
        try {
          const count = z.coerce
            .number()
            .int()
            .positive()
            .parse(process.env.SIGO_TEST_SECURE_INBOX_SAMPLES ?? 7);
          function deviceIds() {
            return z
              .object({
                devices: z.array(z.object({ id: z.string(), kind: z.string().nullable() })),
              })
              .parse(JSON.parse(run(to, "device", "list").stdout)).devices;
          }
          for (let index = 0; index < count; index++) {
            const beforeDeviceIds = new Set(deviceIds().map(({ id }) => id));
            const context = await browser.newContext();
            try {
              const catalog = new URL("/", webOrigin);
              catalog.searchParams.set("service", service.origin.origin);
              await context.route(
                new URL("/.well-known/sigo", service.origin).href,
                async (route) => {
                  const response = await route.fetch();
                  const metadata = z.looseObject({ relay: z.url() }).parse(await response.json());
                  await route.fulfill({ response, json: { ...metadata, relay: proxy.origin } });
                },
              );
              const link = (page: Page) => page.locator(`a[href^="/computers/${id}"]`).first();
              const enroll = await context.newPage();
              await signInAs(enroll, service, browserAccountSession);
              await enroll.goto(catalog.href);
              await link(enroll).click();
              await expect(row(enroll)).toBeVisible({ timeout: 30_000 });
              await enroll.close();

              const page = await context.newPage();
              await page.goto(catalog.href);
              await expect(link(page)).toBeVisible();
              proxy.holdAck();
              const previous = proxy.flights.length;
              await trackPaint(page, id);
              await link(page).click();
              const start = await page.evaluate(
                () => performance.getEntriesByName("secure-inbox-open-intent")[0]?.startTime ?? -1,
              );
              expect(start).toBeGreaterThan(0);
              await expect(row(page)).toBeVisible({ timeout: 20_000 });
              const first = proxy.flights.at(-1);
              expect(proxy.flights).toHaveLength(previous + 1);
              expect(first?.fromBrowser).toBe(1);
              expect(first?.held.length).toBeGreaterThanOrEqual(1);
              const carrier = await phase(page, "carrier-connected");
              const handshake = await phase(page, "handshake-complete");
              const snapshot = await phase(page, "first-snapshot:inbox");
              const painted = () =>
                page.evaluate(
                  () => performance.getEntriesByName("secure-inbox-painted")[0]?.startTime ?? -1,
                );
              await expect.poll(painted).toBeGreaterThan(start);
              const paint = (await painted()) - start;
              const snapshotBytes = first?.toBrowser ?? 0;
              if (index === count - 1) {
                // The first row can accept an update while the proxy is still holding the catch-up acknowledgement.
                await expect(row(page)).toHaveAttribute("data-unread", "true");
                await row(page).hover();
                await page.getByRole("button", { name: `More actions for ${title}` }).click();
                await page.getByRole("menuitem", { name: "Mark as read" }).click();
              }
              proxy.releaseAck();
              await phase(page, "live:inbox");
              if (index === count - 1)
                await expect(row(page)).toHaveAttribute("data-unread", "false");

              proxy.drop();
              const notice = page.locator('[data-slot="inbox-connection"]');
              await expect(notice).toContainText("Reconnecting");
              await expect(row(page)).toBeVisible();
              proxy.restore();
              await page.evaluate(() => window.dispatchEvent(new Event("online")));
              await phase(page, "resumed");
              await expect(notice).toHaveCount(0);
              await expect(row(page)).toHaveCount(1);
              const unchangedResumeBytes = proxy.flights.at(-1)?.toBrowser ?? 0;
              expect(unchangedResumeBytes).toBeLessThan(snapshotBytes);
              readings.push({
                carrier: carrier - start,
                handshake: handshake - carrier,
                inbox: snapshot - carrier,
                paint,
                snapshotBytes,
                unchangedResumeBytes,
              });

              if (index === count - 1) {
                // The Host still publishes to the abandoned Relay leg while the replacement reconnects.
                const oldSnapshot = await phase(page, "first-snapshot:inbox");
                const abandoned = proxy.drop(true);
                if (!abandoned) throw new Error("No channel to interrupt.");
                await expect(notice).toContainText("Reconnecting");
                await page.screenshot({
                  path: testInfo.outputPath("secure-inbox-reconnecting.png"),
                });
                const abandonedBytes = abandoned.toBrowser;
                await row(page).hover();
                await page.getByRole("button", { name: `More actions for ${title}` }).click();
                await page.getByRole("menuitem", { name: "Mute this terminal" }).click();
                await expect.poll(() => abandoned.toBrowser).toBeGreaterThan(abandonedBytes);
                await expect(row(page).getByText("Muted", { exact: true })).toHaveCount(0);
                proxy.restore();
                await page.evaluate(() => window.dispatchEvent(new Event("online")));
                await expect(notice).toHaveCount(0);
                await expect(row(page).getByText("Muted", { exact: true })).toHaveCount(1);
                await expect(row(page)).toHaveCount(1);
                expect(await phase(page, "first-snapshot:inbox")).toBe(oldSnapshot);
                expect(abandoned.host.destroyed).toBe(false);
                await page.screenshot({ path: testInfo.outputPath("secure-inbox-live.png") });
                abandoned.host.destroy();

                await stopDestination();
                await expect(notice).toContainText("Reconnecting");
                await expect(row(page)).toBeVisible();
                await restartDestination();
                await page.evaluate(() => window.dispatchEvent(new Event("online")));
                await expect
                  .poll(() => phase(page, "first-snapshot:inbox"), { timeout: 20_000 })
                  .toBeGreaterThan(oldSnapshot);
                await expect(notice).toHaveCount(0);
                await expect(row(page).getByText("Muted", { exact: true })).toHaveCount(1);

                const device = deviceIds().find(
                  ({ kind, id }) => kind === "browser" && !beforeDeviceIds.has(id),
                );
                if (!device) throw new Error("Browser device was not enrolled.");
                const active = proxy.flights.at(-1);
                const revoked = run(to, "device", "revoke", device.id, "--yes");
                expect(revoked.code, revoked.output).toBe(0);
                await expect.poll(() => active?.browser.destroyed, { timeout: 1000 }).toBe(true);
                await expect(row(page)).toHaveCount(0, { timeout: 15_000 });
              }
            } finally {
              proxy.releaseAck();
              proxy.restore();
              await context.close();
            }
          }
        } finally {
          await proxy.close();
        }
      },
      { destinationRequiresApproval: false, destinationInboxProbe: true, webOrigin },
    );
    const summary = Object.fromEntries(
      Object.keys(readings[0] ?? {}).map((name) => {
        const values = readings.map((sample) => sample[name] ?? Number.NaN);
        return [name, { p50: percentile(values, 0.5), p95: percentile(values, 0.95) }];
      }),
    );
    const path = testInfo.outputPath("secure-inbox-timings.json");
    await writeFile(
      path,
      JSON.stringify(
        {
          at: new Date().toISOString(),
          commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
          platform: platform(),
          arch: arch(),
          cpu: cpus()[0]?.model,
          delayMs,
          protocolRoundTrips: 1,
          readings,
          summary,
        },
        null,
        2,
      ),
    );
    await testInfo.attach("secure-inbox-timings", { path, contentType: "application/json" });
  } finally {
    await web.dispose();
  }
});
