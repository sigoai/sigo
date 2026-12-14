import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { arch, cpus, platform, release } from "node:os";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import {
  ENVIRONMENT_STREAM_PATH,
  environmentStreamEventSchema,
} from "../../contexts/environment/src/contract.ts";
import { parseLayoutViews } from "../../contexts/layout/src/client.ts";
import {
  readTopicFrames,
  valueTopic,
  type TopicState,
} from "../../contexts/relay/src/channel-client.ts";
import {
  TERMINAL_PREVIEWS_PATH,
  terminalPreviewKey,
} from "../../contexts/terminals/src/contract.ts";
import { signInAs, startAccountWebHost } from "./account-fixture.ts";
import { captureScreen, coreRpc, layoutRpc, seedSinglePaneSpace } from "./core-fixture.ts";
import { createDevice } from "./environment-client.ts";
import { perfLane } from "./perf-lane.ts";
import { fixtureSecureChannel, withComputers } from "./remote-computer-fixture.ts";
import { shapeSecureInboxRelay } from "./secure-inbox-relay-proxy.ts";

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

test("resume after forced socket drop transfers no layout-sized snapshot for unchanged topics", async () => {
  const testInfo = test.info();
  test.skip(!process.env.SIGO_TEST_HC, "Requires isolated herdr-core.");
  test.setTimeout(90_000);
  await withComputers(
    async ({ service, account, id, destinationSocket, to, restartDestination }) => {
      const spaces = Array.from({ length: 150 }, (_, index) => ({
        id: `space-${index}`,
        name: randomBytes(64).toString("base64url"),
        folder: "",
        tabs: [],
      }));
      expect(
        (await layoutRpc(destinationSocket, "doc.set", { version: 0, value: { spaces } })).result,
      ).toEqual({ version: 1 });
      const proxy = await shapeSecureInboxRelay(service.relayOrigin, delayMs);
      const device = await createDevice();
      const client = await fixtureSecureChannel(
        { ...service, relayOrigin: new URL(proxy.origin) },
        account,
        id,
        device,
        true,
      );
      const off: (() => void)[] = [];
      try {
        let projection: TopicState<unknown> | undefined;
        off.push(
          client.subscribe(id, valueTopic(ENVIRONMENT_STREAM_PATH), (state) => {
            projection = state;
          }),
        );
        await expect.poll(() => projection?.live).toBe(true);
        const event = environmentStreamEventSchema.parse(projection?.value);
        if (event.kind !== "snapshot") throw new Error("Expected Environment snapshot.");
        const core = event.directory.cores[0]?.coreId;
        if (!core || !event.directory.cores[0]?.terminals.some(({ address }) => address === "t7"))
          throw new Error("Isolated core or terminal catalog unavailable.");
        const previewKey = terminalPreviewKey(core, "t7");
        const previewText = () =>
          z.record(z.string(), z.string()).parse(previews?.value)[previewKey];
        let previews: TopicState<unknown> | undefined;
        const previewParameters = {
          references: [{ environmentId: id, coreId: core, address: "t7" }],
          lines: 40,
        };
        off.push(
          client.subscribe(id, valueTopic(TERMINAL_PREVIEWS_PATH, previewParameters), (state) => {
            previews = state;
          }),
        );
        await expect.poll(() => previews?.live).toBe(true);
        await expect.poll(previewText).toContain("KEYS[");
        let layout: TopicState<unknown> | undefined;
        off.push(
          client.subscribe(id, valueTopic("/api/layout/watch", { coreIds: [core] }), (state) => {
            layout = state;
          }),
        );
        await expect.poll(() => layout?.live).toBe(true);
        expect(parseLayoutViews(layout?.value)[core]?.value?.spaces).toHaveLength(spaces.length);
        const before = {
          layout: layout?.cursor,
          environment: projection?.cursor,
          previews: previews?.cursor,
        };
        const previousPreview = previewText();
        const initial = proxy.flights.at(-1);
        if (!initial) throw new Error("Expected one established Relay flight.");
        const initialBytes = initial.toBrowser;

        proxy.drop();
        await expect.poll(() => layout?.live).toBe(false);
        await expect.poll(() => projection?.live).toBe(false);
        await expect.poll(() => previews?.live).toBe(false);
        expect(parseLayoutViews(layout?.value)[core]?.value?.spaces).toHaveLength(spaces.length);
        proxy.restore();
        await expect.poll(() => layout?.live).toBe(true);
        await expect.poll(() => projection?.live).toBe(true);
        await expect.poll(() => previews?.live).toBe(true);
        const resumed = proxy.flights.at(-1);
        if (!resumed || resumed === initial) throw new Error("Expected a new transport flight.");
        expect(layout?.cursor).toEqual(before.layout);
        expect(projection?.cursor).toEqual(before.environment);
        expect(previews?.cursor).toEqual(before.previews);
        const recoveryBytes = resumed.toBrowser;
        expect(recoveryBytes).toBeLessThan(initialBytes / 2);

        const previousBytes = resumed.toBrowser;
        const updated = [{ ...spaces[0]!, name: "External rename" }, ...spaces.slice(1)];
        expect(
          (
            await layoutRpc(destinationSocket, "doc.set", {
              version: 1,
              value: { spaces: updated },
            })
          ).result,
        ).toEqual({ version: 2 });
        await expect
          .poll(() => parseLayoutViews(layout?.value)[core]?.value?.spaces[0]?.name)
          .toBe("External rename");
        const editBytes = resumed.toBrowser - previousBytes;
        expect(editBytes).toBeLessThan(initialBytes / 2);
        const beforeChanges = layout?.cursor;
        proxy.drop();
        await expect.poll(() => layout?.live).toBe(false);
        await expect.poll(() => projection?.live).toBe(false);
        await expect.poll(() => previews?.live).toBe(false);
        await coreRpc(destinationSocket, "terminal.send", {
          terminal: "t7",
          text: "m",
          force: true,
          wait: false,
        });
        const launched = await coreRpc(destinationSocket, "terminal.run", {
          argv: ["/bin/sh", "-c", "sleep 60"],
          name: "topic-catalog-entry",
        });
        const address = z.object({ address: z.string() }).parse(launched.result).address;
        const changed = [{ ...updated[0]!, name: "Rename during drop" }, ...updated.slice(1)];
        expect(
          (
            await layoutRpc(destinationSocket, "doc.set", {
              version: 2,
              value: { spaces: changed },
            })
          ).result,
        ).toEqual({ version: 3 });

        proxy.restore();
        await expect.poll(() => layout?.live).toBe(true);
        await expect.poll(() => projection?.live).toBe(true);
        await expect.poll(() => previews?.live).toBe(true);
        await expect.poll(previewText).not.toBe(previousPreview);
        expect(previews?.cursor?.generation).toBe(before.previews?.generation);
        expect(previews?.cursor?.seq).toBeGreaterThan(before.previews?.seq ?? 0);
        expect(layout?.cursor?.generation).toBe(beforeChanges?.generation);
        expect(layout?.cursor?.seq).toBeGreaterThan(beforeChanges?.seq ?? 0);
        expect(parseLayoutViews(layout?.value)[core]?.value?.spaces[0]?.name).toBe(
          "Rename during drop",
        );

        await expect
          .poll(() => {
            const current = environmentStreamEventSchema.parse(projection?.value);
            return (
              current.kind === "snapshot" &&
              current.directory.cores.some(({ terminals }) =>
                terminals.some((terminal) => terminal.address === address),
              )
            );
          })
          .toBe(true);
        expect(projection?.cursor?.generation).toBe(before.environment?.generation);
        expect(projection?.cursor?.seq).toBeGreaterThan(before.environment?.seq ?? 0);

        const changedFlight = proxy.flights.at(-1);
        if (!changedFlight || changedFlight === resumed)
          throw new Error("Expected a catch-up flight.");
        const changedBytes = changedFlight.toBrowser;
        expect(changedBytes).toBeLessThan(initialBytes / 2);

        const read = await client.openRequest(id, TERMINAL_PREVIEWS_PATH, {
          ...previewParameters,
          subscription: true,
          cursor: before.previews,
        });
        const previewFrames = readTopicFrames(read.body);
        try {
          expect(read.head.status).toBe(200);
          expect((await previewFrames.next()).value).toMatchObject({
            kind: "changes",
            from: before.previews,
            cursor: previews?.cursor,
          });
          expect((await previewFrames.next()).value).toEqual({
            kind: "caught-up",
            cursor: previews?.cursor,
          });
        } finally {
          await previewFrames.return(undefined);
        }

        await restartDestination(to);
        await expect.poll(() => layout?.cursor?.generation).not.toBe(before.layout?.generation);
        await expect
          .poll(() => projection?.cursor?.generation)
          .not.toBe(before.environment?.generation);
        await expect.poll(() => previews?.cursor?.generation).not.toBe(before.previews?.generation);
        await expect.poll(() => layout?.live).toBe(true);
        await expect.poll(() => projection?.live).toBe(true);
        await expect.poll(() => previews?.live).toBe(true);
        expect(parseLayoutViews(layout?.value)[core]?.value?.spaces[0]?.name).toBe(
          "Rename during drop",
        );
        expect(previewText()).toContain("KEYS[");
        const bytes = JSON.stringify({ initialBytes, recoveryBytes, editBytes, changedBytes });
        console.log("Relay topic transfer bytes", bytes);
        await testInfo.attach("topic-transfer-bytes", {
          body: bytes,
          contentType: "application/json",
        });
      } finally {
        for (const stop of off) stop();
        client.dispose();
        await proxy.close();
      }
    },
    { destinationRequiresApproval: false },
  );
});

test("a previously seen Computer paints its offline snapshot before live confirmation", async ({
  browser,
}, testInfo) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires isolated herdr-core.");
  test.setTimeout(150_000);
  const web = startAccountWebHost();
  const readings: number[] = [];
  try {
    const webOrigin = await web.ready;
    await withComputers(
      async ({
        id,
        service,
        destinationSocket,
        browserAccountSession,
        stopDestination,
        restartDestination,
      }) => {
        await seedSinglePaneSpace(destinationSocket);
        const catalog = new URL("/", webOrigin);
        catalog.searchParams.set("service", service.origin.origin);
        const linkSelector = `a[href^="/computers/${id}"]`;
        const marker = '[data-slot="offline-snapshot"]';
        for (let sample = 0; sample < samples; sample++) {
          const page = await browser.newPage();
          try {
            await signInAs(page, service, browserAccountSession);
            await page.goto(catalog.href);
            const link = page.locator(linkSelector).first();
            const screen = await captureScreen(page);
            await link.click();
            await expect(workbenchMark(page, id, "live:environment")).toBeVisible();
            await expect.poll(screen).toContain("KEYS[");
            const snapshots = () =>
              page.evaluate(async () => {
                if (
                  !(await indexedDB.databases()).some(
                    ({ name }) => name === "sigo.offline-snapshots.v1",
                  )
                )
                  return [];
                return new Promise<{ topic: string; encoded: string }[]>((resolve, reject) => {
                  const opened = indexedDB.open("sigo.offline-snapshots.v1", 1);
                  opened.addEventListener("error", () => reject(opened.error), { once: true });
                  opened.addEventListener(
                    "success",
                    () => {
                      const db = opened.result;
                      const transaction = db.transaction("snapshot", "readonly");
                      const read = transaction.objectStore("snapshot").getAll();
                      transaction.addEventListener(
                        "complete",
                        () => {
                          db.close();
                          resolve(read.result);
                        },
                        { once: true },
                      );
                      transaction.addEventListener(
                        "abort",
                        () => {
                          db.close();
                          reject(transaction.error);
                        },
                        { once: true },
                      );
                    },
                    { once: true },
                  );
                });
              });
            await expect
              .poll(async () =>
                (await snapshots())
                  .filter(({ encoded }) => "cursor" in JSON.parse(encoded))
                  .map(({ topic }) => topic),
              )
              .toEqual(expect.arrayContaining(["environment", "inbox"]));
            expect(JSON.stringify(await snapshots())).not.toContain("KEYS[");
            await stopDestination();
            try {
              await page.goto(catalog.href);
              await expect(link).toBeVisible();
              const measurement = page.evaluate(
                ({ linkSelector, marker }) =>
                  new Promise<number>((resolve, reject) => {
                    let intent: number;
                    const timeout = window.setTimeout(() => {
                      observer.disconnect();
                      reject(new Error("No offline snapshot appeared after open intent."));
                    }, 8000);
                    document.querySelector(linkSelector)?.addEventListener(
                      "click",
                      () => {
                        intent = performance.now();
                      },
                      { once: true, capture: true },
                    );
                    const observer = new MutationObserver(() => {
                      if (intent === undefined || !document.querySelector(marker)) return;
                      observer.disconnect();
                      window.clearTimeout(timeout);
                      requestAnimationFrame(() =>
                        requestAnimationFrame(() => resolve(performance.now() - intent)),
                      );
                    });
                    observer.observe(document, { subtree: true, childList: true });
                  }),
                { linkSelector, marker },
              );
              await link.click();
              readings.push(await measurement);
              await expect(page.locator(marker)).toBeVisible();
              await expect(workbenchMark(page, id, "live:environment")).toHaveCount(0);
              if (sample === 0)
                await page.screenshot({ path: testInfo.outputPath("offline-snapshot.png") });
            } finally {
              await restartDestination();
            }
            await expect(workbenchMark(page, id, "live:environment")).toBeVisible({
              timeout: 30_000,
            });
            await expect(page.locator(marker)).toHaveCount(0);
            if (sample === samples - 1) {
              await page.goto(catalog.href);
              await page.getByRole("button", { name: "Sign out", exact: true }).click();
              await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
              await expect.poll(snapshots).toEqual([]);
            }
          } finally {
            await page.close();
          }
        }
      },
      { webOrigin, destinationRequiresApproval: false },
    );
  } finally {
    await web.dispose();
  }
  const p95 = percentile(readings, 0.95);
  await testInfo.attach("offline-snapshot", {
    body: JSON.stringify({ mode: "record", samples: readings, p95 }, null, 2),
    contentType: "application/json",
  });
  if (perfLane) expect(p95).toBeLessThan(100);
});
