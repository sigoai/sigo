import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { arch, cpus, platform } from "node:os";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { inboxEntryIdentity, terminalInboxSchema } from "../../contexts/terminals/src/contract.ts";
import { signInAs, startAccountWebHost } from "./account-fixture.ts";
import { seedSinglePaneSpace } from "./core-fixture.ts";
import { createDevice } from "./environment-client.ts";
import { fixtureSecureChannel, withComputers } from "./remote-computer-fixture.ts";
import { shapeSecureInboxRelay, useRelayProxy } from "./secure-inbox-relay-proxy.ts";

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

test("a trusted Web Inbox receives authenticated data in one Relay exchange and keeps rows during recovery", async ({
  browser,
}, testInfo) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires isolated herdr-core.");
  test.setTimeout(240_000);
  const web = startAccountWebHost();
  const readings: Record<string, number>[] = [];
  try {
    const webOrigin = await web.ready;
    await withComputers(
      async ({
        service,
        account,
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
            .parse(process.env.SIGO_TEST_SECURE_INBOX_SAMPLES ?? 1);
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
              await useRelayProxy(context, service.origin, proxy);
              const link = (page: Page) => page.locator(`a[href^="/computers/${id}"]`).first();
              const enroll = await context.newPage();
              await signInAs(enroll, service, browserAccountSession);
              await enroll.goto(catalog.href);
              await link(enroll).click();
              await expect(row(enroll)).toBeVisible({ timeout: 30_000 });
              const device = deviceIds().find(
                ({ kind, id }) => kind === "browser" && !beforeDeviceIds.has(id),
              );
              if (!device) throw new Error("Browser device was not enrolled.");
              await enroll.close();
              const enrollment = proxy.flights.at(-1);
              await expect.poll(() => enrollment?.browser.destroyed).toBe(true);

              const page = await context.newPage();
              await page.goto(catalog.href);
              await expect(link(page)).toBeVisible();
              proxy.holdAck();
              const previous = proxy.flights.length;
              await trackPaint(page, id);
              // Do not prewarm from a preceding pointer or focus event.
              await link(page).evaluate<void, undefined, HTMLAnchorElement>((anchor) =>
                anchor.click(),
              );
              const start = await page.evaluate(
                () => performance.getEntriesByName("secure-inbox-open-intent")[0]?.startTime ?? -1,
              );
              expect(start).toBeGreaterThan(0);
              const carrier = await phase(page, "carrier-connected");
              const handshake = await phase(page, "handshake-complete");
              const snapshot = await phase(page, "first-snapshot:inbox");
              expect(carrier).toBeGreaterThan(start);
              expect(handshake).toBeGreaterThanOrEqual(carrier);
              expect(snapshot).toBeGreaterThanOrEqual(handshake);
              const first = proxy.flights.at(-1);
              expect(proxy.flights).toHaveLength(previous + 1);
              expect(first?.environmentId).toBe(id);
              expect(first?.fromBrowser).toBe(1);
              await expect.poll(() => first?.held.length ?? 0).toBeGreaterThan(0);
              const snapshotBytes = first?.toBrowser ?? 0;

              // Release after authenticated Inbox arrival. The workbench also needs its
              // Environment subscription to complete before the Inbox row can paint.
              proxy.releaseAck();
              await expect(row(page)).toBeVisible({ timeout: 20_000 });
              await phase(page, "live:inbox");
              const painted = () =>
                page.evaluate(
                  () => performance.getEntriesByName("secure-inbox-painted")[0]?.startTime ?? -1,
                );
              await expect.poll(painted).toBeGreaterThan(start);
              const paint = (await painted()) - start;
              if (index === count - 1) {
                await expect(row(page)).toHaveAttribute("data-unread", "true");
                // The row can move while the sidebar loads, and its menu is reachable only while hovered.
                await expect(async () => {
                  await row(page).hover();
                  await page
                    .getByRole("button", { name: `More actions for ${title}` })
                    .click({ timeout: 1_000 });
                }).toPass({ timeout: 15_000 });
                await page.getByRole("menuitem", { name: "Mark as read" }).click();
                await expect(row(page)).toHaveAttribute("data-unread", "false");
              }

              const initialConnectionBytes = first?.toBrowser ?? 0;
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
              expect(await phase(page, "first-snapshot:inbox")).toBe(snapshot);
              expect(unchangedResumeBytes).toBeGreaterThan(0);
              readings.push({
                carrier: carrier - start,
                handshake: handshake - carrier,
                inbox: snapshot - carrier,
                paint,
                snapshotBytes,
                initialConnectionBytes,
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
                const writer = await fixtureSecureChannel(
                  service,
                  account,
                  id,
                  await createDevice(),
                  true,
                );
                try {
                  const latest = await writer.request(id, "/api/inbox", {});
                  expect(latest.status).toBe(200);
                  const entry = terminalInboxSchema
                    .parse(latest.body)
                    .entries.find((entry) => entry.title === title);
                  if (!entry) throw new Error("Writer did not observe the probe Inbox entry.");
                  const muted = await writer.request(id, "/api/inbox/mark", {
                    mark: { action: "mute", entry: inboxEntryIdentity(entry) },
                  });
                  expect(muted.status).toBe(200);
                } finally {
                  writer.dispose();
                }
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
