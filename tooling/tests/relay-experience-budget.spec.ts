import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { arch, cpus, platform, release } from "node:os";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { environmentTopic } from "../../contexts/environment/src/client.ts";
import { environmentStreamEventSchema } from "../../contexts/environment/src/contract.ts";
import { layoutsTopic, parseLayoutViews } from "../../contexts/layout/src/client.ts";
import { type TopicState } from "../../contexts/relay/src/channel-client.ts";
import { bootstrapGrantPath } from "../../contexts/relay/src/contract.ts";
import { terminalPreviewsTopic } from "../../contexts/terminals/src/client.ts";
import { terminalPreviewKey } from "../../contexts/terminals/src/contract.ts";
import { TerminalDirectoryService } from "../../packages/daemon-protocol/src/index.ts";
import { signInAs, startAccountWebHost } from "./account-fixture.ts";
import { captureScreen, coreRpc, layoutRpc, seedSinglePaneSpace } from "./core-fixture.ts";
import { createDevice } from "./environment-client.ts";
import { fixtureSecureChannel, withComputers } from "./remote-computer-fixture.ts";
import { shapeSecureInboxRelay, useRelayProxy } from "./secure-inbox-relay-proxy.ts";

// Playwright's DOM snapshots and trace recording add work during the timed render.
test.use({ trace: "off" });

const delayMs = 10;
const realCore = Boolean(process.env.SIGO_TEST_HC);
const samples = realCore ? 7 : 1;
const budget = {
  offlinePaint: 100,
  enrollmentLivePaint: 1800,
  trustedLivePaint: 1400,
  terminalFirstFrame: 2000,
};
const activeSpace = '[data-scene-role="active"] [data-scene-space="probe-space"]:not([hidden])';
const cachedSpaceRow = '[data-slot="space-row"][data-space-id="probe-space"]';
const offlineMarker = '[data-slot="offline-snapshot"]';

const listed = z.object({
  computers: z.array(z.object({ id: z.string(), local: z.boolean(), online: z.boolean() })),
});
const deviceList = z.object({
  devices: z.array(z.object({ id: z.string(), kind: z.string().nullable() })),
});

function phaseSelector(environmentId: string, phase: string) {
  return `[aria-label="Relay timing"][data-environment="${environmentId}"] [data-phase="${phase}"]`;
}

function workbenchMark(page: Page, environmentId: string, phase: string) {
  return page.locator(phaseSelector(environmentId, phase));
}

async function phaseTime(page: Page, environmentId: string, phase: string, after: number) {
  let at = -1;
  await expect
    .poll(
      async () => {
        at = await page.evaluate(
          (selector) => {
            const value = document.querySelector(selector)?.getAttribute("data-at");
            return value === null || value === undefined ? -1 : Number(value);
          },
          phaseSelector(environmentId, phase),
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

function computerLink(environmentId: string) {
  return `a[href^="/computers/${environmentId}"]`;
}

async function trackWorkbenchPaint(
  page: Page,
  environmentId: string,
  scenario: string,
  offline = false,
) {
  const trigger = computerLink(environmentId);
  await page.evaluate(
    ({ trigger, ready, scene, cachedSpaceRow, offlineMarker, offline, scenario }) => {
      const start = `${scenario}:open`;
      const painted = `${scenario}:painted`;
      performance.clearMarks(start);
      performance.clearMarks(painted);
      document.querySelector(trigger)?.addEventListener("click", () => performance.mark(start), {
        capture: true,
        once: true,
      });
      const visible = (selector: string) =>
        Boolean(document.querySelector(selector)?.getClientRects().length);
      const readyToPaint = () =>
        offline
          ? visible(offlineMarker) && visible(cachedSpaceRow)
          : document.querySelector(ready) && visible(scene) && !visible(offlineMarker);
      const observer = new MutationObserver(() => {
        const clickStart = performance.getEntriesByName(start).at(-1)?.startTime ?? 0;
        if (!clickStart || !readyToPaint()) return;
        observer.disconnect();
        requestAnimationFrame((frameStart) => {
          if (!readyToPaint()) return;
          // Confirm the milestone survived a render opportunity before reporting that frame.
          // If an offline snapshot mounts synchronously inside the click's vsync, frameStart precedes clickStart.
          requestAnimationFrame((confirmStart) => {
            if (readyToPaint()) {
              performance.mark(painted, {
                startTime: frameStart > clickStart ? frameStart : confirmStart,
              });
            }
          });
        });
      });
      observer.observe(document, { childList: true, subtree: true, attributes: true });
    },
    {
      trigger,
      ready: phaseSelector(environmentId, "live:environment"),
      scene: activeSpace,
      cachedSpaceRow,
      offlineMarker,
      offline,
      scenario,
    },
  );
}

const reading = (page: Page, mark: string) =>
  page.evaluate((mark) => performance.getEntriesByName(mark).at(-1)?.startTime ?? -1, mark);

async function openForPaint(page: Page, id: string, scenario: string, offline = false) {
  const link = page.locator(computerLink(id)).first();
  await expect(link).toBeVisible();
  await trackWorkbenchPaint(page, id, scenario, offline);
  if (offline) await link.click();
  // Activate a live link without a preceding hover or focus prewarm.
  else await link.evaluate<void, undefined, HTMLAnchorElement>((anchor) => anchor.click());
  const started = await reading(page, `${scenario}:open`);
  expect(started, `${scenario} click captured`).toBeGreaterThan(0);
  let painted = -1;
  await expect
    .poll(
      async () => {
        painted = await reading(page, `${scenario}:painted`);
        return painted;
      },
      { timeout: 20_000, message: `${scenario} DOM ready across a paint` },
    )
    .toBeGreaterThan(started);
  return { started, painted };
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

function percentile(values: number[], fraction: number) {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * fraction) - 1] ?? Number.NaN;
}

test("Relay experience stays within live and terminal budgets over a fixed browser Relay link", async ({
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
    // A sample owns its Relay and Computers so earlier socket drops and device grants cannot affect enrollment.
    for (let sample = 0; sample < samples; sample += 1) {
      await withComputers(
        async (fixture) => {
          const { from, id, run, service, to } = fixture;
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
          const devices = () =>
            deviceList
              .parse(JSON.parse(run(to, "device", "list").stdout))
              .devices.filter(({ kind }) => kind === "browser")
              .map(({ id }) => id);
          const relay = await shapeSecureInboxRelay(service.relayOrigin, delayMs);
          const targetFlights = () => relay.flights.filter((flight) => flight.environmentId === id);
          try {
            const context = await browser.newContext();
            try {
              await useRelayProxy(context, service.origin, relay);
              const isGrant = (request: { method(): string; url(): string }) =>
                request.method() === "POST" &&
                request.url() === new URL(bootstrapGrantPath(id), service.origin).href;
              let requestedGrants = 0;
              let successfulGrants = 0;
              context.on("request", (request) => {
                if (isGrant(request)) requestedGrants += 1;
              });
              context.on("response", (response) => {
                if (response.ok() && isGrant(response.request())) successfulGrants += 1;
              });
              const enrolledBefore = devices();
              const enrollmentFlights = targetFlights().length;
              const enroll = await context.newPage();
              await enroll.bringToFront();
              await signInAs(enroll, service, fixture.browserAccountSession);
              await enroll.goto(catalog.href);
              const pairing = await openForPaint(enroll, id, "first-enrollment");
              record("first-enrollment", {
                ...(await project(enroll, id, pairing.started)),
                "live-painted": pairing.painted - pairing.started,
              });
              expect(requestedGrants).toBe(1);
              expect(successfulGrants).toBe(1);
              const newlyEnrolled = devices().filter((device) => !enrolledBefore.includes(device));
              expect(newlyEnrolled).toHaveLength(1);
              const admitted = targetFlights().slice(enrollmentFlights);
              expect(admitted).toHaveLength(1);
              await enroll.close();
              await expect.poll(() => admitted[0]?.browser.destroyed).toBe(true);

              const page = await context.newPage();
              await page.bringToFront();
              const screen = await captureScreen(page);
              await page.goto(catalog.href);
              const beforeCold = targetFlights().length;
              const cold = await openForPaint(page, id, "trusted-cold-open");
              expect(targetFlights()).toHaveLength(beforeCold + 1);
              record("trusted-cold-open", {
                ...(await project(page, id, cold.started)),
                "live-painted": cold.painted - cold.started,
              });
              expect(requestedGrants).toBe(1);
              expect(devices().filter((device) => !enrolledBefore.includes(device))).toEqual(
                newlyEnrolled,
              );

              const input = page.getByRole("textbox", { name: "Terminal input" });
              await input.focus();
              const coldControl = await phaseTime(page, id, "terminal-control", cold.started);
              record("terminal-open-control", { "terminal-control": coldControl - cold.started });
              const terminal = await phaseTime(page, id, "terminal-first-frame", cold.started);
              await expect.poll(screen).toContain("KEYS[");
              record("terminal-first-frame", {
                "terminal-first-frame": terminal - cold.started,
                "terminal-painted": (await afterPaint(page)) - cold.started,
              });

              const writer = await context.newPage();
              try {
                await writer.goto(catalog.href);
                await openForPaint(writer, id, "second-viewer");
                const writerInput = writer.getByRole("textbox", { name: "Terminal input" });
                const beforeWriter = await fixture.destinationProbe();
                await writerInput.press("b");
                await expect
                  .poll(fixture.destinationProbe)
                  .toMatchObject({ pid: beforeWriter.pid, keys: beforeWriter.keys + "62" });
                await expect(page.getByText(/just typed in this terminal/)).toBeVisible();
                await page.bringToFront();

                const before = await fixture.destinationProbe();
                await input.evaluate((element) => {
                  document.addEventListener(
                    "keydown",
                    (event) => {
                      if (event.target === element && event.key === "a")
                        performance.mark("terminal-input-intent");
                    },
                    { capture: true, once: true },
                  );
                });
                await input.press("a");
                const inputIntent = await reading(page, "terminal-input-intent");
                expect(inputIntent).toBeGreaterThan(terminal);
                await expect
                  .poll(fixture.destinationProbe)
                  .toMatchObject({ pid: before.pid, keys: before.keys + "61" });
                const control = await phaseTime(page, id, "terminal-control", inputIntent);
                record("terminal-control", { "terminal-control": control - inputIntent });
              } finally {
                await writer.close();
              }

              const recover = await now(page);
              relay.drop();
              await expect(page.locator('[data-slot="workbench-connection-banner"]')).toBeVisible();
              await expect(page.locator(activeSpace)).toBeVisible();
              await expect.poll(screen).toContain("KEYS[");
              relay.restore();
              await page.evaluate(() => window.dispatchEvent(new Event("online")));
              const resumed = await phaseTime(page, id, "resumed", recover);
              await expect(page.locator(activeSpace)).toBeVisible();
              record("socket-recovery", {
                resumed: resumed - recover,
                "live-painted": (await afterPaint(page)) - recover,
              });

              await page.goBack();
              await openForPaint(page, sourceId, "warm-up-source");
              await page.goBack();
              const warmFlights = targetFlights();
              const retained = warmFlights.at(-1);
              expect(retained?.browser.destroyed).toBe(false);
              const warm = await openForPaint(page, id, "warm-switch");
              expect(targetFlights()).toEqual(warmFlights);
              expect(retained?.browser.destroyed).toBe(false);
              const warmCarrier = await phaseTime(page, id, "carrier-connected", 0);
              expect(warmCarrier).toBeLessThan(warm.started);
              record("warm-switch", { "live-painted": warm.painted - warm.started });
              if (sample === 0)
                await page.screenshot({ path: testInfo.outputPath("relay-timing-overlay.png") });
            } finally {
              relay.restore();
              await context.close();
            }
          } finally {
            await relay.close();
          }
        },
        { webOrigin, destinationRequiresApproval: false },
      );
    }
  } finally {
    await web.dispose();
  }

  const report = {
    mode: realCore ? "enforced" : "fixture",
    protocol: "v2 Secure channel",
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
      core: realCore ? "isolated herdr-core" : "protocol fixture",
      unit: "ms",
    },
    budget,
    scenarios: Object.fromEntries(
      [...readings].map(([scenario, phases]) => [
        scenario,
        Object.fromEntries(
          [...phases].map(([name, values]) => [
            name,
            {
              samples: values.map((value) => Number(value.toFixed(2))),
              p50: Number(percentile(values, 0.5).toFixed(2)),
              p95: Number(percentile(values, 0.95).toFixed(2)),
            },
          ]),
        ),
      ]),
    ),
  };
  const path = testInfo.outputPath("relay-experience.json");
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
  await testInfo.attach("relay-experience", { path, contentType: "application/json" });
  if (realCore) {
    const p95 = (scenario: string, phase: string) =>
      percentile(readings.get(scenario)?.get(phase) ?? [], 0.95);
    expect(p95("first-enrollment", "live-painted"), "enrollment live paint p95").toBeLessThan(
      budget.enrollmentLivePaint,
    );
    expect(p95("trusted-cold-open", "live-painted"), "trusted cold live paint p95").toBeLessThan(
      budget.trustedLivePaint,
    );
    expect(
      p95("terminal-first-frame", "terminal-first-frame"),
      "terminal first-frame p95",
    ).toBeLessThan(budget.terminalFirstFrame);
  }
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
          client.subscribe(id, environmentTopic, (state) => {
            projection = state;
          }),
        );
        await expect.poll(() => projection?.live).toBe(true);
        const event = environmentStreamEventSchema.parse(projection?.value);
        if (event.kind !== "snapshot") throw new Error("Expected Environment snapshot.");
        const core = event.directory.cores[0]?.coreId;
        if (
          !core ||
          !event.directory.cores[0]?.terminals.some(({ terminalId: address }) => address === "t7")
        )
          throw new Error("Isolated core or terminal catalog unavailable.");
        const previewKey = terminalPreviewKey(core, "t7");
        const previewText = () =>
          z.record(z.string(), z.string()).parse(previews?.value)[previewKey];
        let previews: TopicState<unknown> | undefined;
        const previewParameters = {
          references: [{ environmentId: id, coreId: core, terminalId: "t7" }],
          lines: 40,
        };
        off.push(
          client.subscribe(id, terminalPreviewsTopic(previewParameters), (state) => {
            previews = state;
          }),
        );
        await expect.poll(() => previews?.live).toBe(true);
        await expect.poll(previewText).toContain("KEYS[");
        let layout: TopicState<unknown> | undefined;
        off.push(
          client.subscribe(id, layoutsTopic([core]), (state) => {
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
                terminals.some((terminal) => terminal.terminalId === address),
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

        const previewStream = client.rpc.serverStream(
          TerminalDirectoryService.method.streamTerminalPreviews,
          {
            references: previewParameters.references,
            lines: previewParameters.lines,
            resumeCursor: before.previews,
          },
        );
        const previewFrames = previewStream[Symbol.asyncIterator]();
        try {
          const first = await previewFrames.next();
          expect(first.done).toBe(false);
          expect(first.value?.event.case).toBe("delta");
          expect(first.value?.cursor).toMatchObject({
            generation: previews?.cursor?.generation,
            seq: previews?.cursor?.seq,
          });
          const second = await previewFrames.next();
          expect(second.done).toBe(false);
          expect(second.value?.event.case).toBe("caughtUp");
          expect(second.value?.cursor).toMatchObject({
            generation: previews?.cursor?.generation,
            seq: previews?.cursor?.seq,
          });
        } finally {
          await previewFrames.return?.(undefined);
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
  test.setTimeout(240_000);
  const web = startAccountWebHost();
  const readings: number[] = [];
  const sceneReadings: number[] = [];
  try {
    const webOrigin = await web.ready;
    for (let sample = 0; sample < samples; sample++) {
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
          const proxy = await shapeSecureInboxRelay(service.relayOrigin, delayMs);
          try {
            const context = await browser.newContext();
            try {
              await useRelayProxy(context, service.origin, proxy);
              const page = await context.newPage();
              await page.bringToFront();
              await signInAs(page, service, browserAccountSession);
              await page.goto(catalog.href);
              const link = page.locator(computerLink(id)).first();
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
                await expect(link).toHaveText("Open snapshot");
                const { started, painted } = await openForPaint(page, id, "offline-snapshot", true);
                readings.push(painted - started);
                await expect(page.locator(activeSpace)).toBeVisible();
                sceneReadings.push((await afterPaint(page)) - started);
                await expect(page.locator(offlineMarker)).toContainText(
                  "This snapshot is not live.",
                );
                await expect(workbenchMark(page, id, "live:environment")).toHaveCount(0);
                expect(await screen()).not.toContain("KEYS[");
                if (sample === 0)
                  await page.screenshot({ path: testInfo.outputPath("offline-snapshot.png") });
              } finally {
                await restartDestination();
              }
              await page.evaluate(() => window.dispatchEvent(new Event("online")));
              await expect(workbenchMark(page, id, "live:environment")).toBeVisible({
                timeout: 30_000,
              });
              await expect(page.locator(offlineMarker)).toHaveCount(0);
              if (sample === samples - 1) {
                await page.goto(catalog.href);
                await page.getByRole("button", { name: "Sign out", exact: true }).click();
                await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
                await expect.poll(snapshots).toEqual([]);
              }
            } finally {
              await context.close();
            }
          } finally {
            await proxy.close();
          }
        },
        { webOrigin, destinationRequiresApproval: false },
      );
    }
  } finally {
    await web.dispose();
  }
  const p95 = percentile(readings, 0.95);
  const report = {
    mode: "enforced",
    browserRelayDelayMsPerDirection: delayMs,
    samples: readings.map((value) => Number(value.toFixed(2))),
    sceneSamples: sceneReadings.map((value) => Number(value.toFixed(2))),
    sceneP95: Number(percentile(sceneReadings, 0.95).toFixed(2)),
    p50: Number(percentile(readings, 0.5).toFixed(2)),
    p95: Number(p95.toFixed(2)),
    budget: budget.offlinePaint,
  };
  const path = testInfo.outputPath("offline-snapshot.json");
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
  await testInfo.attach("offline-snapshot", { path, contentType: "application/json" });
  expect(p95, "offline snapshot paint p95").toBeLessThan(budget.offlinePaint);
});
