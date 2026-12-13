import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { arch, cpus, platform, release } from "node:os";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { signInAs, startAccountWebHost } from "./account-fixture.ts";
import { captureScreen, seedSinglePaneSpace } from "./core-fixture.ts";
import { perfLane } from "./perf-lane.ts";
import { withComputers } from "./remote-computer-fixture.ts";

const delayMs = 10;
const samples = perfLane ? 7 : 1;

const listed = z.object({
  computers: z.array(z.object({ id: z.string(), local: z.boolean(), online: z.boolean() })),
});

function workbenchMark(page: Page, environmentId: string, phase: string) {
  return page.locator(
    `[aria-label="Relay timing"][data-environment="${environmentId}"] [data-phase="${phase}"]`,
  );
}

async function phaseTime(page: Page, environmentId: string, phase: string, after: number) {
  let at = -1;
  const locator = workbenchMark(page, environmentId, phase);
  await expect
    .poll(
      async () => {
        at = Number(
          (await locator.all()).length === 1 ? await locator.getAttribute("data-at") : -1,
        );
        return at;
      },
      { timeout: 20_000, message: `${phase} after interaction` },
    )
    .toBeGreaterThanOrEqual(after);
  return at;
}

const now = (page: Page) => page.evaluate(() => performance.now());

function afterPaint(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now())));
      }),
  );
}

async function project(page: Page, environmentId: string, started: number) {
  const carrier = await phaseTime(page, environmentId, "carrier-connected", started);
  const handshake = await phaseTime(page, environmentId, "handshake-complete", carrier);
  const snapshot = await phaseTime(page, environmentId, "first-snapshot:environment", handshake);
  const live = await phaseTime(page, environmentId, "live:environment", snapshot);
  return {
    "carrier-connected": carrier - started,
    "handshake-complete": handshake - carrier,
    "first-snapshot:environment": snapshot - handshake,
    "live:environment": live - started,
  };
}

async function shapeBrowserRelay(page: Page, service: URL, relay: URL) {
  const sockets = new Set<Socket>();
  const proxy = createServer((browser) => {
    const host = connect(Number(relay.port), relay.hostname);
    for (const socket of [browser, host]) {
      socket.setNoDelay(true);
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.on("close", () => sockets.delete(socket));
    }
    browser.on("close", () => host.destroy());
    host.on("close", () => browser.destroy());
    function forward(from: Socket, to: Socket) {
      from.on("data", (data: Buffer) => {
        setTimeout(() => {
          if (!to.destroyed) to.write(data);
        }, delayMs);
      });
    }
    forward(browser, host);
    forward(host, browser);
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const address = proxy.address();
  if (!address || typeof address === "string") throw new Error("Missing Relay fixture address.");
  const discovery = new URL("/.well-known/sigo", service);
  await page.route(discovery.href, async (route) => {
    const response = await route.fetch();
    const metadata = z.looseObject({ relay: z.url() }).parse(await response.json());
    await route.fulfill({
      response,
      json: { ...metadata, relay: `http://127.0.0.1:${address.port}` },
    });
  });
  const drop = () => {
    for (const socket of sockets) socket.destroy();
  };
  return {
    drop() {
      expect(sockets.size).toBeGreaterThan(0);
      drop();
    },
    close() {
      drop();
      return new Promise<void>((resolve, reject) => {
        proxy.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

function percentile(values: number[], fraction: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.ceil(sorted.length * fraction) - 1]?.toFixed(1));
}

test("Relay experience records phase timings over a fixed browser Relay link", async ({
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  const web = startAccountWebHost();
  const readings = new Map<string, Map<string, number[]>>();
  function record(scenario: string, phases: Record<string, number>) {
    const recorded = readings.get(scenario) ?? new Map<string, number[]>();
    for (const [phase, ms] of Object.entries(phases)) {
      const values = recorded.get(phase) ?? [];
      values.push(ms);
      recorded.set(phase, values);
    }
    readings.set(scenario, recorded);
  }
  try {
    const webOrigin = await web.ready;
    await withComputers(
      async (fixture) => {
        const { from, id, run, service } = fixture;
        let sourceId = "";
        await expect
          .poll(() => {
            const source = listed
              .parse(JSON.parse(run(from, "computer", "list").stdout))
              .computers.find((computer) => computer.local);
            sourceId = source?.id ?? "";
            return source?.online;
          })
          .toBe(true);
        await seedSinglePaneSpace(fixture.sourceSocket);
        await seedSinglePaneSpace(fixture.destinationSocket);
        const catalog = new URL("/", webOrigin);
        catalog.searchParams.set("service", service.origin.origin);
        for (let sample = 0; sample < samples; sample += 1) {
          const page = await browser.newPage();
          const relay = await shapeBrowserRelay(page, service.origin, service.relayOrigin);
          try {
            const screen = await captureScreen(page);
            let grants = 0;
            page.on("request", (request) => {
              if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/grant"))
                grants += 1;
            });
            await signInAs(page, service, fixture.browserAccountSession);
            const link = (environmentId: string) =>
              page.locator(`a[href^="/computers/${environmentId}"]`).first();
            const activeSpace = page
              .locator('[data-scene-role="active"] [data-scene-space="probe-space"]:not([hidden])')
              .first();
            await page.goto(catalog.href);
            await expect(link(id)).toBeVisible();
            const pairing = await now(page);
            await link(id).click();
            const pairedProjection = await project(page, id, pairing);
            await expect(activeSpace).toBeVisible();
            record("first-enrollment", {
              ...pairedProjection,
              "live-painted": (await afterPaint(page)) - pairing,
            });
            await expect.poll(screen).toContain("KEYS[");

            expect(grants).toBe(1);
            await page.goto(catalog.href);
            await expect(link(id)).toBeVisible();
            const cold = await now(page);
            await link(id).click();
            const coldProjection = await project(page, id, cold);
            await expect(activeSpace).toBeVisible();
            record("trusted-cold-open", {
              ...coldProjection,
              "live-painted": (await afterPaint(page)) - cold,
            });
            expect(grants).toBe(1);
            const terminal = await phaseTime(page, id, "terminal-first-frame", cold);
            await expect.poll(screen).toContain("KEYS[");
            record("terminal-first-frame", {
              "terminal-first-frame": terminal - cold,
              "terminal-painted": (await afterPaint(page)) - cold,
            });

            const before = (await fixture.destinationProbe()).keys;
            await page.getByRole("textbox", { name: "Terminal input" }).fill("a");
            await expect
              .poll(async () => (await fixture.destinationProbe()).keys)
              .toBe(before + "61");
            record("terminal-control", {
              "terminal-control": (await phaseTime(page, id, "terminal-control", cold)) - cold,
            });

            const recover = await now(page);
            relay.drop();
            const recovered = await project(page, id, recover);
            record("socket-recovery", {
              ...recovered,
              resumed: (await phaseTime(page, id, "resumed", recover)) - recover,
              "live-painted": (await afterPaint(page)) - recover,
            });

            // Hosted Web has one Computer per workbench. Return through browser history so
            // the second open keeps the same browser runtime and previously trusted device.
            await page.goBack();
            await expect(link(sourceId)).toBeVisible();
            await link(sourceId).click();
            await project(page, sourceId, 0);
            await expect(activeSpace).toBeVisible();
            await page.goBack();
            await expect(link(id)).toBeVisible();
            await link(id).click();
            await expect(workbenchMark(page, id, "live:environment")).toBeVisible();
            await expect(activeSpace).toBeVisible();
            await page.goBack();
            await expect(link(sourceId)).toBeVisible();
            const switchStarted = await now(page);
            await link(sourceId).click();
            await expect(workbenchMark(page, sourceId, "live:environment")).toBeVisible();
            await expect(activeSpace).toBeVisible();
            record("warm-switch", { "live-painted": (await afterPaint(page)) - switchStarted });
            if (sample === 0)
              await page.screenshot({ path: testInfo.outputPath("relay-timing-overlay.png") });
          } finally {
            await page.close();
            await relay.close();
          }
        }
      },
      { webOrigin, destinationRequiresApproval: false },
    );
  } finally {
    await web.dispose();
  }

  const report = {
    mode: "record",
    protocol: "v1 per-request Relay tunnels",
    commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    machine: {
      arch: arch(),
      os: platform(),
      release: release(),
      cpu: cpus()[0]?.model,
      browser: browser.version(),
    },
    method: {
      browserRelayDelayMsPerDirection: delayMs,
      samples,
      percentile: "nearest rank",
      core: process.env.SIGO_TEST_HC ? "isolated herdr-core" : "protocol fixture",
    },
    scenarios: Object.fromEntries(
      [...readings].map(([scenario, phases]) => [
        scenario,
        Object.fromEntries(
          [...phases].map(([name, values]) => [
            name,
            {
              samples: values.length,
              p50: percentile(values, 0.5),
              p95: percentile(values, 0.95),
            },
          ]),
        ),
      ]),
    ),
  };
  await writeFile(
    testInfo.outputPath("relay-experience.json"),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  await testInfo.attach("relay-experience", {
    body: JSON.stringify(report),
    contentType: "application/json",
  });
});
