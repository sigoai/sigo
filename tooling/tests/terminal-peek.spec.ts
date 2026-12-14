import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import {
  expect,
  test,
  type Browser,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { z } from "zod";

import { CoreRpcSession } from "#test-fixtures/hc-rpc";
import {
  FINISHED_TERMINAL_SCREEN_PATH,
  terminalDirectorySchema,
} from "#test-fixtures/terminals-contract";

import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import { coreRpc, layoutRpc, startCore, type ProbeReading } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";
import { startLinkedEnvironment } from "./linked-environment.ts";
import {
  localMounts,
  localPresizes,
  localTakes,
  startLocalEnvironment,
} from "./local-environment.ts";
import { decodePng } from "./png-pixels.ts";
import { loopbackOwner } from "./workbench-contract/loopback.ts";
import { relayDevice } from "./workbench-contract/relay.ts";

type Mode = "fullscreen" | "bracketed-paste" | "grid";
type RunChild = NonNullable<Awaited<ReturnType<typeof startCore>>["runChild"]>;

async function peekFixture(
  browserPage: Page | undefined,
  mode: Mode,
  exercise: (fixture: {
    root: string;
    page: Page;
    socketPath: string;
    runChild: RunChild;
    proxy?: CoreFaultProxy;
    probe: () => Promise<ProbeReading>;
    helper: Locator;
    parent: Locator;
    peek: Locator;
  }) => Promise<void>,
  {
    relayBrowser,
    secondPane,
    useProxy,
    beforeEnvironment,
    native,
    freshSize,
  }: {
    relayBrowser?: Browser;
    secondPane?: boolean;
    useProxy?: boolean;
    beforeEnvironment?: (root: string, runChild: RunChild) => void;
    native?: boolean;
    freshSize?: boolean;
  } = {},
) {
  const root = mkdtempSync("/tmp/sigo-terminal-peek-");
  let files: ReturnType<typeof createFilesRepoFixture> | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let proxy: CoreFaultProxy | undefined;
  let existingViewer: CoreRpcSession | undefined;
  try {
    files = createFilesRepoFixture();
    core = await startCore(join(root, "core"), "peek-parent", undefined, {
      probeReportsAgent: true,
      probeCwd: files.repoDir,
      extraTerminals: [
        { name: "peek-helper", childProbe: mode },
        ...(secondPane ? ["pin-anchor"] : []),
      ],
    });
    expect(
      (
        await layoutRpc(core.socketPath, "doc.set", {
          version: 0,
          value: {
            spaces: [
              {
                id: "peek-space",
                name: "Peek Space",
                folder: files.repoDir,
                tabs: [
                  {
                    id: "peek-tab",
                    name: "Peek Tab",
                    root: secondPane
                      ? {
                          id: "pin-row",
                          type: "row",
                          children: [
                            { id: "parent-pane", type: "block", content: { terminal: "t7" } },
                            {
                              id: "pin-anchor",
                              type: "block",
                              content: { terminal: core.extraAddresses[1] },
                            },
                          ],
                        }
                      : { id: "parent-pane", type: "block", content: { terminal: "t7" } },
                  },
                ],
              },
            ],
          },
        })
      ).result,
    ).toEqual({ version: 1 });
    if (!freshSize) {
      const session = await CoreRpcSession.connect(core.socketPath, { requireFramed: true });
      if (session.sizeControl) {
        existingViewer = session;
        const address = core.extraAddresses[0];
        if (!address) throw new Error("Missing Peek helper");
        const viewer = await session.attachTerminal({
          address,
          cols: 200,
          rows: 120,
          observe: false,
          resizeNotifications: false,
        });
        await viewer.nextFrame();
      } else session.close();
    }
    if (!core.runChild) throw new Error("Missing real-core launcher");
    beforeEnvironment?.(root, core.runChild);
    if (useProxy) proxy = await startCoreFaultProxy(core.socketPath, join(root, "proxy.sock"));
    const coreSocket = proxy?.socketPath ?? core.socketPath;
    const desktop = native
      ? await launchDesktop(root, undefined, { env: { HC_SOCKET: coreSocket } })
      : undefined;
    const environment = desktop
      ? undefined
      : relayBrowser
        ? await startLinkedEnvironment({ browser: relayBrowser, root, coreSocket })
        : await startLocalEnvironment({ root, coreSocket });
    try {
      const page = desktop ? await desktop.firstWindow() : browserPage;
      if (!page) throw new Error("Missing a workbench page");
      if (desktop) {
        const window = await desktop.browserWindow(page);
        await window.evaluate((window) => window.setContentSize(1440, 900));
      }
      if (environment) {
        await page.setViewportSize({ width: 1440, height: 900 });
        await environment.signIn(page);
        await page.goto("remoteHref" in environment ? environment.remoteHref : environment.href);
        if ("confirmDevices" in environment) await environment.confirmDevices(page);
      }
      const helper = page
        .getByRole("group", { name: "Helpers for peek-parent" })
        .getByRole("link", {
          name: "peek-helper",
        });
      await expect(helper).toBeVisible();
      const probe = core.probeExtra;
      if (!probe) throw new Error("Missing real-core probe");
      await exercise({
        root,
        page,
        runChild: core.runChild,
        ...(proxy && { proxy }),
        socketPath: core.socketPath,
        probe: () => probe(0),
        helper,
        parent: page.getByRole("link", { name: /peek-parent/ }),
        peek: page.getByRole("dialog", { name: "peek-helper peek" }),
      });
    } finally {
      if (desktop) await desktop.close();
      else await environment?.dispose();
    }
  } finally {
    try {
      try {
        await proxy?.stop();
      } finally {
        existingViewer?.close();
        await core?.stop();
      }
    } finally {
      try {
        files?.cleanup();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
}

async function openObserving(helper: Locator, peek: Locator) {
  await helper.click();
  await expect(peek).toBeVisible();
  await expect(peek.getByText("Observing · type to take control")).toBeVisible();
  await expect(peek.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
}

async function expectedPeekGrid(peek: Locator, grid: [number, number]): Promise<[number, number]> {
  const viewport = peek.getByRole("region", { name: "Terminal screen" });
  const surface = viewport.locator("[data-terminal-view] > div:first-child");
  // The observed grid calibrates unscaled cell dimensions before any takeover can resize the PTY.
  return surface.evaluate((element, [cols, rows]) => {
    const screen = element.closest('[role="region"]');
    if (
      !(element instanceof HTMLElement) ||
      !screen ||
      !element.offsetWidth ||
      !element.offsetHeight
    )
      throw new Error("The Peek terminal surface is not laid out.");
    return [
      Math.floor((screen.clientWidth - 16) / (element.offsetWidth / cols)),
      Math.floor((screen.clientHeight - 16) / (element.offsetHeight / rows)),
    ];
  }, grid);
}

async function expectCornerMarkers(page: Page, peek: Locator, [cols, rows]: [number, number]) {
  const marker = peek.locator("canvas[data-surface-pane]");
  const viewport = peek.getByRole("region", { name: "Terminal screen" });
  await expect
    .poll(async () => {
      const screen = await marker.boundingBox();
      const body = await viewport.evaluate((element) => {
        const { x, y } = element.getBoundingClientRect();
        return {
          x: x + element.clientLeft,
          y: y + element.clientTop,
          width: element.clientWidth,
          height: element.clientHeight,
        };
      });
      const sheet = await peek.boundingBox();
      if (!screen || !sheet) return null;
      const left = screen.x - body.x;
      const top = screen.y - body.y;
      const right = body.width - screen.width - left;
      const bottom = body.height - screen.height - top;
      const screenshot = (await page.screenshot()).toString("base64");
      const painted = await page.evaluate(
        async ({ screenshot, screen, cols, rows }) => {
          const image = await createImageBitmap(
            await (await fetch(`data:image/png;base64,${screenshot}`)).blob(),
          );
          const bitmap = new OffscreenCanvas(image.width, image.height);
          const context = bitmap.getContext("2d");
          if (!context) throw new Error("Missing screenshot context");
          context.drawImage(image, 0, 0);
          const cellWidth = screen.width / cols;
          const cellHeight = screen.height / rows;
          const matches = (x: number, y: number, color: number[]) => {
            const pixel = context.getImageData(
              Math.floor(x * devicePixelRatio),
              Math.floor(y * devicePixelRatio),
              1,
              1,
            ).data;
            return color.every((value, channel) => Math.abs((pixel[channel] ?? -1) - value) < 18);
          };
          return {
            first: matches(screen.x + cellWidth * 0.5, screen.y + cellHeight * 0.5, [220, 55, 73]),
            last: matches(
              screen.x + screen.width - cellWidth * 0.5,
              screen.y + screen.height - cellHeight * 0.5,
              [33, 185, 112],
            ),
          };
        },
        { screenshot, screen, cols, rows },
      );
      return {
        withinViewport: Math.min(left, right, top, bottom) >= -1,
        withinSheet: body.x >= sheet.x && body.x + body.width <= sheet.x + sheet.width,
        centered: Math.abs(left - right) <= 2 && Math.abs(top - bottom) <= 2,
        ...painted,
      };
    })
    .toEqual({ withinViewport: true, withinSheet: true, centered: true, first: true, last: true });
}

const hc = process.env.SIGO_TEST_HC;
test.skip(!hc, "Requires an isolated real hc");
test.use({
  deviceScaleFactor: 2,
  bypassCSP: true,
  // Full Chromium exposes real background tab visibility; headless shell keeps both pages visible.
  channel: "chromium",
});

test("Electron Peek observes, sends controlled Escape, and pins to the workbench @desktop", async () => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires a graphical Electron session");
  await peekFixture(
    undefined,
    "grid",
    async ({ page, helper, peek, probe }) => {
      await page.emulateMedia({ colorScheme: "dark" });
      const before = await probe();
      await openObserving(helper, peek);
      await capture(page, test.info(), "observing");
      expect(await probe()).toEqual(before);
      await page.keyboard.press("a");
      await expect(peek.getByText("You took control")).toBeVisible();
      await capture(page, test.info(), "control");
      await page.keyboard.press("Escape");
      await expect.poll(probe).toMatchObject({ keys: "611b" });
      await expect(peek).toBeVisible();
      await peek.getByRole("button", { name: "Open as pane" }).click();
      await expect(peek).toBeHidden();
      await expect(page.locator('[data-layout-pane] [data-scene-address="t8"]')).toHaveCount(1);
    },
    { native: true },
  );
});

function requireDesktopPeek() {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires a graphical Electron session");
}

test("Electron keeps the last styled frame when an open Peek finishes (dark) @desktop", async () => {
  requireDesktopPeek();
  await verifyLastFrame(undefined, test.info(), "dark");
});

test("Electron shows the Peek header before the first terminal frame (dark) @desktop", async () => {
  requireDesktopPeek();
  await verifyLoading(undefined, test.info(), "dark");
});

test("Electron browses an expanded branch with a nested helper (dark) @desktop", async () => {
  requireDesktopPeek();
  await verifyNested(undefined, test.info(), "dark");
});

test("Electron keeps the last styled frame when an open Peek finishes (light) @desktop", async () => {
  requireDesktopPeek();
  await verifyLastFrame(undefined, test.info(), "light");
});

test("Electron shows the Peek header before the first terminal frame (light) @desktop", async () => {
  requireDesktopPeek();
  await verifyLoading(undefined, test.info(), "light");
});

test("Electron browses an expanded branch with a nested helper (light) @desktop", async () => {
  requireDesktopPeek();
  await verifyNested(undefined, test.info(), "light");
});

async function verifyLastFrame(
  browserPage: Page | undefined,
  testInfo: TestInfo,
  theme: "dark" | "light",
  relayBrowser?: Browser,
) {
  await peekFixture(
    browserPage,
    "grid",
    async ({ root, page }) => {
      await page.emulateMedia({ colorScheme: theme });
      const gate = join(root, "finish");
      const peek = page.getByRole("dialog", { name: "exit-helper peek" });
      await openObserving(page.getByRole("link", { name: /exit-helper/ }), peek);
      const viewport = peek.getByRole("region", { name: "Terminal screen" });
      await expect.poll(() => visibleScreenText(viewport)).toContain("Ready to finish");
      writeFileSync(gate, "");
      await expect(peek.getByText(/Finished .*exit code 7/)).toBeVisible();
      await expect(peek.getByRole("textbox", { name: "Terminal input" })).toHaveCount(0);
      await expect(peek.locator("textarea")).toHaveAttribute("inert", "");
      await expect.poll(() => visibleScreenText(viewport)).toContain("FINAL MARKER");
      const takes = await localTakes(page);
      await page.keyboard.press("a");
      await expect(peek).toBeVisible();
      expect(await localTakes(page)).toEqual(takes);
      await capture(page, testInfo, "exited");
      await expect.poll(() => hasRedScreenMarker(viewport)).toBe(true);
    },
    {
      native: !browserPage,
      beforeEnvironment: startExitHelper,
      ...(relayBrowser && { relayBrowser }),
    },
  );
}

test("keeps the last styled frame when an open Peek finishes (dark)", async ({ page }, testInfo) =>
  verifyLastFrame(page, testInfo, "dark"));

test("keeps the last styled frame when an open Peek finishes (light)", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(60_000);
  await verifyLastFrame(page, testInfo, "light", browser);
});

function startExitHelper(root: string, runChild: RunChild) {
  runChild("t7", "exit-helper", [
    "/bin/sh",
    "-c",
    "printf '\\033]7501;state=working\\033\\\\Ready to finish\\n'; while [ ! -e \"$1\" ]; do sleep 0.05; done; printf '\\033[2J\\033[H\\033[48;2;220;55;73m  \\033[0mFINAL MARKER'; exit 7",
    "peek-fixture",
    join(root, "finish"),
  ]);
}

test("shows saved text if the helper finishes before the first Peek frame", async ({ page }) => {
  await peekFixture(
    page,
    "grid",
    async ({ root, proxy }) => {
      if (!proxy) throw new Error("Missing core proxy");
      const attach = proxy.holdNextTerminalAttach("t9");
      const peek = page.getByRole("dialog", { name: "exit-helper peek" });
      try {
        await page.getByRole("link", { name: /exit-helper/ }).click();
        await expect(
          peek.getByRole("status", { name: "Connecting to the terminal" }),
        ).toBeVisible();
        await attach.held;
        writeFileSync(join(root, "finish"), "");
        await expect(peek.getByRole("region", { name: "Terminal output" })).toHaveText(
          "FINAL MARKER",
        );
        await expect(peek.getByText(/Finished .*exit code 7/)).toBeVisible();
        await expect(peek.locator("textarea")).toHaveCount(0);
        expect((await localTakes(page)).filter(({ address }) => address === "t9")).toEqual([]);
      } finally {
        attach.release();
      }
    },
    { useProxy: true, beforeEnvironment: startExitHelper },
  );
});

test("delivers loading input once, in order, to the same Peek process", async ({ page }) => {
  await peekFixture(
    page,
    "bracketed-paste",
    async ({ helper, peek, proxy, probe }) => {
      if (!proxy) throw new Error("Missing core proxy");
      const before = await probe();
      const attach = proxy.holdNextTerminalAttach("t8");
      try {
        await helper.click();
        await expect(
          peek.getByRole("status", { name: "Connecting to the terminal" }),
        ).toBeVisible();
        await attach.held;
        await expect(peek).toBeFocused();
        await page.keyboard.press("a");
        await page.evaluate(() => {
          const data = new DataTransfer();
          data.setData("text/plain", "界");
          document.activeElement?.dispatchEvent(
            new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
          );
        });
        await page.keyboard.press("b");
        expect(await probe()).toEqual(before);
      } finally {
        attach.release();
      }
      await expect.poll(probe).toMatchObject({
        pid: before.pid,
        keys: "611b5b3230307ee7958c1b5b3230317e62",
      });
      expect((await localMounts(page)).filter(({ address }) => address === "t8")).toHaveLength(1);
    },
    { useProxy: true },
  );
});

for (const dismissal of ["closed", "replaced"] as const) {
  test(`discards loading input when Peek is ${dismissal} before painting`, async ({ page }) => {
    await peekFixture(
      page,
      "grid",
      async ({ helper, peek, proxy, probe }) => {
        if (!proxy) throw new Error("Missing core proxy");
        const before = await probe();
        const attach = proxy.holdNextTerminalAttach("t8");
        try {
          await helper.click();
          await attach.held;
          await expect(peek).toBeFocused();
          await page.keyboard.press("x");
          if (dismissal === "closed") await page.keyboard.press("Escape");
          else await page.getByRole("link", { name: /replacement-helper/ }).click();
          await expect(peek).toBeHidden();
        } finally {
          attach.release();
        }
        await openObserving(helper, peek);
        await page.keyboard.press("y");
        await expect.poll(probe).toMatchObject({ pid: before.pid, keys: "79" });
      },
      {
        useProxy: true,
        beforeEnvironment(_root, runChild) {
          if (dismissal === "replaced") runWorkingChild(runChild, "t7", "replacement-helper");
        },
      },
    );
  });
}

test("acknowledges an Inbox turn only after the foreground Peek displays its frame", async ({
  page,
}) => {
  const terminalFacts = z.object({
    turn: z.number().int().positive(),
    labels: z.record(z.string(), z.string()).optional(),
  });
  await peekFixture(
    page,
    "grid",
    async ({ page, proxy, socketPath }) => {
      if (!proxy) throw new Error("Missing core proxy");
      const row = page.getByRole("link", { name: /seen-helper/ });
      const peek = page.getByRole("dialog", { name: "seen-helper peek" });
      const facts = async () =>
        terminalFacts.parse((await coreRpc(socketPath, "terminal.get", { terminal: "t9" })).result);
      const attach = proxy.holdNextTerminalAttach("t9");
      const { turn } = await facts();
      const seen = async () => (await facts()).labels?.["herdr.seen"];
      const label = await coreRpc(socketPath, "terminal.label", {
        terminal: "t9",
        labels: { "herdr.seen": "0" },
      });
      expect(label.error).toBeUndefined();
      await expect.poll(seen).toBe("0");
      await expect(row).toHaveAttribute("data-unread", "true");
      try {
        await page.bringToFront();
        await row.click();
        await expect(
          peek.getByRole("status", { name: "Connecting to the terminal" }),
        ).toBeVisible();
        await attach.held;
        expect(await seen()).not.toBe(String(turn));
      } finally {
        attach.release();
      }
      await expect(peek.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
      await expect.poll(seen).toBe(String(turn));
    },
    {
      useProxy: true,
      beforeEnvironment(_root, runChild) {
        runChild("t7", "seen-helper", [
          "/bin/sh",
          "-c",
          "printf '\\033]7501;state=working\\033\\\\\\033]7501;state=done\\033\\\\'; exec sleep 60",
        ]);
      },
    },
  );
});

function visibleScreenText(viewport: Locator): Promise<string> {
  return viewport.locator("canvas[data-surface-pane]").evaluate(async (canvas) => {
    const hooks = Reflect.get(window, "sigoTerminalScreen") as {
      screenText(canvas: Element): Promise<string | undefined>;
    };
    return (await hooks.screenText(canvas)) ?? "";
  });
}

async function hasRedScreenMarker(viewport: Locator): Promise<boolean> {
  const screenshot = decodePng(await viewport.locator("canvas[data-surface-pane]").screenshot());
  // The terminal paints a two-cell RGB swatch. Desktop capture can vary slightly with color space.
  for (let y = 0; y < Math.min(36, screenshot.height); y += 1) {
    for (let x = 0; x < Math.min(36, screenshot.width); x += 1) {
      const [red, green, blue] = screenshot.at(x, y);
      if (Math.abs(red - 220) < 18 && Math.abs(green - 55) < 18 && Math.abs(blue - 73) < 18)
        return true;
    }
  }
  return false;
}

async function verifyLoading(
  browserPage: Page | undefined,
  testInfo: TestInfo,
  theme: "dark" | "light",
) {
  await peekFixture(
    browserPage,
    "grid",
    async ({ helper, peek, proxy, page }) => {
      await page.emulateMedia({ colorScheme: theme });
      if (!proxy) throw new Error("Missing core proxy");
      const attach = proxy.holdNextTerminalAttach("t8");
      try {
        await helper.click();
        await expect(peek.getByRole("heading", { name: "peek-helper peek" })).toBeVisible();
        await expect(
          peek.getByRole("status", { name: "Connecting to the terminal" }),
        ).toBeVisible();
        await attach.held;
        await capture(page, testInfo, "loading");
      } finally {
        attach.release();
      }
      await expect(peek.getByRole("status", { name: "Connecting to the terminal" })).toBeHidden();
      await expect(peek.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    },
    { native: !browserPage, useProxy: true },
  );
}

test("shows the Peek header before the first terminal frame (dark)", async ({ page }, testInfo) =>
  verifyLoading(page, testInfo, "dark"));

test("shows the Peek header before the first terminal frame (light)", async ({ page }, testInfo) =>
  verifyLoading(page, testInfo, "light"));

async function verifyNested(
  browserPage: Page | undefined,
  testInfo: TestInfo,
  theme: "dark" | "light",
) {
  await peekFixture(
    browserPage,
    "grid",
    async ({ helper, peek, runChild, probe, page }) => {
      await page.emulateMedia({ colorScheme: theme });
      runChild("t8", "nested-helper", [
        "/bin/sh",
        "-c",
        "printf '\\033]7501;state=working\\033\\\\Nested helper\\n'; sleep 30",
      ]);
      const child = page.getByRole("link", { name: /nested-helper/ });
      const nested = page.getByRole("dialog", { name: "nested-helper peek" });
      await expect(child).toBeVisible();
      const indent = async (row: Locator) => (await row.boundingBox())?.x ?? 0;
      expect(await indent(child)).toBeGreaterThan(await indent(helper));
      await openObserving(helper, peek);
      const before = await probe();
      await page.keyboard.press("ArrowDown");
      await expect(nested).toBeVisible();
      await expect(child).toHaveAttribute("data-selected", "true");
      await expect(helper).not.toHaveAttribute("data-selected", "true");
      await expect(nested.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
      await capture(page, testInfo, "nested");
      await nested.getByRole("link", { name: "from peek-helper" }).click();
      await expect(peek.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
      await expect(helper).toHaveAttribute("aria-current", "true");
      expect(await probe()).toEqual(before);
    },
    { native: !browserPage },
  );
}

test("browses an expanded branch with a nested helper (dark)", async ({ page }, testInfo) =>
  verifyNested(page, testInfo, "dark"));

test("browses an expanded branch with a nested helper (light)", async ({ page }, testInfo) =>
  verifyNested(page, testInfo, "light"));

for (const [label, transport] of [
  ["local", loopbackOwner],
  ["Relay", relayDevice],
] as const) {
  test(`reads a never-viewed finished screen through ${label}`, async ({ browser }) => {
    const root = mkdtempSync("/tmp/sigo-peek-cold-");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let environment: Awaited<ReturnType<typeof transport.start>> | undefined;
    try {
      core = await startCore(join(root, "core"), "cold-parent");
      if (!core.runChild) throw new Error("Missing real core child launcher");
      const { socketPath } = core;
      const address = core.runChild("t7", "cold-helper", [
        "/bin/sh",
        "-c",
        "printf '\\033[1;31mCOLD 宽\\033[0m\\n\\n  tail\\n'; exit 7",
      ]);
      await expect
        .poll(async () => (await coreRpc(socketPath, "terminal.get", { terminal: address })).result)
        .toMatchObject({ state: "finished", exit_code: 7 });
      environment = await transport.start({ root, core, browser });
      const client = await environment.client("Cold screen test");
      const directory = terminalDirectorySchema.parse(
        (await client.request("/api/terminals")).body,
      );
      const coreId = directory.cores[0]?.coreId;
      expect(coreId).toBeTruthy();
      const reference = { environmentId: environment.environmentId, coreId, address };
      if (transport.proofRequired)
        expect(await client.probe(FINISHED_TERMINAL_SCREEN_PATH, { reference })).toBe(403);
      const screen = await client.request(FINISHED_TERMINAL_SCREEN_PATH, { reference });
      expect(screen.status).toBe(200);
      expect(screen.body).toEqual({ text: "COLD 宽\n\n  tail" });
      for (const target of [
        { ...reference, address: "t7" },
        { ...reference, environmentId: "other" },
      ]) {
        expect(
          (await client.request(FINISHED_TERMINAL_SCREEN_PATH, { reference: target })).status,
        ).toBe(404);
      }
    } finally {
      try {
        await environment?.stop();
      } finally {
        try {
          await core?.stop();
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }
    }
  });
}

async function checkDialogAccessibility(page: Page) {
  await page.addScriptTag({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async () => {
    const { axe } = window as unknown as {
      axe: {
        run: (selector: string, options: unknown) => Promise<{ violations: { id: string }[] }>;
      };
    };
    return (
      await axe.run(".terminal-peek", {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] },
      })
    ).violations;
  });
  expect(violations.map(({ id }) => id)).toEqual([]);
}

async function capture(page: Page, testInfo: TestInfo, state: string) {
  if (!process.env.SIGO_EVIDENCE_DIR) return;
  const path = join(
    process.env.SIGO_EVIDENCE_DIR,
    `terminal-peek-${testInfo.project.name}-${testInfo.title.includes("light") ? "light" : "dark"}-${state}.png`,
  );
  await page.screenshot({ path, animations: "disabled" });
}

async function verifyFirstKey(page: Page, testInfo: TestInfo, theme: "dark" | "light") {
  await page.emulateMedia({ colorScheme: theme });
  await peekFixture(page, "fullscreen", async ({ socketPath, probe, helper, peek }) => {
    const url = page.url();
    const document = (await layoutRpc(socketPath, "doc.get")).result;
    const before = await probe();
    await openObserving(helper, peek);
    await expect(page).toHaveURL(url);
    await expect(page.getByRole("tab", { name: "Peek Tab" })).toBeVisible();
    expect((await layoutRpc(socketPath, "doc.get")).result).toEqual(document);
    expect(await probe()).toEqual(before);

    const grid = await expectedPeekGrid(peek, before.grid);
    const viewport = peek.getByRole("region", { name: "Terminal screen" });
    const observingBounds = await viewport.boundingBox();
    await capture(page, testInfo, "observing");
    expect(grid).not.toEqual(before.grid);
    await page.keyboard.press("a");
    await expect(peek.getByText("You took control")).toBeVisible();
    const first = { pid: before.pid, keys: "61", grid, winches: (before.winches ?? 0) + 1 };
    await expect.poll(probe).toMatchObject(first);
    expect(await viewport.boundingBox()).toEqual(observingBounds);
    expect((await localTakes(page)).filter(({ address }) => address === "t8")).toEqual([
      { address: "t8", cols: grid[0], rows: grid[1] },
    ]);
    await capture(page, testInfo, "control");
    await checkDialogAccessibility(page);
    await page.keyboard.press("Escape");
    await expect.poll(() => probe()).toMatchObject({ keys: "611b", grid });
    await expect(peek).toBeVisible();
    const evidence = JSON.stringify({ before, after: await probe(), expectedGrid: grid }, null, 2);
    if (process.env.SIGO_EVIDENCE_DIR)
      writeFileSync(join(process.env.SIGO_EVIDENCE_DIR, `probe-${theme}.json`), evidence);
    await testInfo.attach("probe.json", {
      body: evidence,
      contentType: "application/json",
    });
  });
}

test("observes an Inbox helper until the first key resizes its PTY and arrives once (dark)", async ({
  page,
}, testInfo) => verifyFirstKey(page, testInfo, "dark"));

test("opens an oversized helper at actual size and fits only on demand", async ({ page }) => {
  await peekFixture(page, "fullscreen", async ({ probe, helper, peek }) => {
    const before = await probe();
    await openObserving(helper, peek);
    const viewport = peek.getByRole("region", { name: "Terminal screen" });
    const surface = viewport.locator("[data-terminal-view] > div:first-child");
    const scale = () =>
      surface.evaluate((element) => element.getBoundingClientRect().width / element.clientWidth);
    await expect.poll(scale).toBeCloseTo(1);
    await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect
      .poll(() => viewport.evaluate((element) => element.scrollWidth - element.clientWidth))
      .toBeGreaterThan(0);
    const bottom = await viewport.evaluate((element) => element.scrollTop);
    await viewport.hover({ position: { x: 100, y: 100 } });
    await page.mouse.wheel(0, -160);
    await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeLessThan(bottom);
    await page.keyboard.down("Shift");
    await page.mouse.wheel(0, 160);
    await page.keyboard.up("Shift");
    await expect.poll(() => viewport.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    await peek.getByRole("button", { name: "Jump to latest" }).click();

    await peek.getByRole("button", { name: "Fit view" }).click();
    await expect.poll(scale).toBeLessThan(0.5);
    await expect(peek.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    await expectCornerMarkers(page, peek, before.grid);
    await peek.getByRole("button", { name: "Actual size" }).click();
    await expect.poll(scale).toBeCloseTo(1);
    expect(await probe()).toEqual(before);
    await page.keyboard.press("Escape");
    await expect(peek).toBeHidden();
  });
});

async function verifyInitialPeekGrid(browserPage?: Page, relayBrowser?: Browser) {
  test.setTimeout(60_000);
  await peekFixture(
    browserPage,
    "fullscreen",
    async ({ page, probe, helper, peek, socketPath }) => {
      const session = await CoreRpcSession.connect(socketPath, { requireFramed: true });
      const supported = session.sizeControl;
      session.close();
      test.skip(!supported, "Requires a core with size control");

      const before = await probe();
      await page.evaluate(() => {
        const observer = new MutationObserver(() => {
          const notice = document.querySelector(
            '.terminal-peek:not([inert]) .terminal-peek-observing[data-observing] [role="status"] + span',
          );
          if (!notice?.textContent) return;
          observer.disconnect();
          document.documentElement.dataset.firstPeekGrid = notice.textContent;
        });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      });
      await openObserving(helper, peek);
      await expect.poll(async () => (await probe()).grid[1]).toBeLessThan(80);
      const sized = await probe();
      expect(sized.grid[0]).toBeGreaterThan(60);
      expect(sized.keys).toBe(before.keys);
      expect(sized.winches).toBe((before.winches ?? 0) + 1);
      const viewport = peek.getByRole("region", { name: "Terminal screen" });
      const surface = viewport.locator("[data-terminal-view] > div:first-child");
      await expect
        .poll(() =>
          surface.evaluate(
            (element) => element.getBoundingClientRect().width / element.clientWidth,
          ),
        )
        .toBeCloseTo(1);
      await expect(page.locator("html")).toHaveAttribute(
        "data-first-peek-grid",
        `Size kept at ${sized.grid[0]}×${sized.grid[1]}`,
      );
      expect((await localTakes(page)).filter(({ address }) => address === "t8")).toEqual([]);
      await page.keyboard.press("a");
      await expect
        .poll(probe)
        .toMatchObject({ grid: sized.grid, keys: "61", winches: sized.winches });
    },
    { native: !browserPage, freshSize: true, ...(relayBrowser && { relayBrowser }) },
  );
}

test("sets the first Peek grid without taking input over loopback", async ({ page }) => {
  await verifyInitialPeekGrid(page);
});

test("sets the first Peek grid without taking input over relay", async ({ page, browser }) => {
  await verifyInitialPeekGrid(page, browser);
});

test("sets the first Peek grid without taking input in Electron @desktop", async () => {
  requireDesktopPeek();
  await verifyInitialPeekGrid();
});

test("preserves another core viewer's grid when opening a Peek", async ({ page }) => {
  await peekFixture(
    page,
    "fullscreen",
    async ({ helper, peek, probe, socketPath }) => {
      const session = await CoreRpcSession.connect(socketPath, { requireFramed: true });
      try {
        test.skip(!session.sizeControl, "Requires a core with size control");
        const viewer = await session.attachTerminal({
          address: "t8",
          cols: 92,
          rows: 30,
          observe: false,
          resizeNotifications: false,
        });
        await viewer.nextFrame();
        await expect.poll(async () => (await probe()).grid).toEqual([92, 30]);
        const before = await probe();
        await openObserving(helper, peek);
        await expect(peek.getByText("Size kept at 92×30")).toBeVisible();
        expect(await probe()).toEqual(before);
      } finally {
        session.close();
      }
    },
    { freshSize: true },
  );
});

test("simultaneous first Peek views settle on one PTY grid", async ({ page }) => {
  test.setTimeout(60_000);
  await peekFixture(
    page,
    "fullscreen",
    async ({ root, probe, helper, peek, socketPath }) => {
      const session = await CoreRpcSession.connect(socketPath, { requireFramed: true });
      const supported = session.sizeControl;
      session.close();
      test.skip(!supported, "Requires a core with size control");

      const secondEnvironment = await startLocalEnvironment({
        root: join(root, "second-viewer"),
        coreSocket: socketPath,
      });
      const second = await page.context().newPage();
      try {
        await second.setViewportSize({ width: 1080, height: 720 });
        await secondEnvironment.signIn(second);
        await second.goto(secondEnvironment.href);
        const secondHelper = second
          .getByRole("group", { name: "Helpers for peek-parent" })
          .getByRole("link", { name: "peek-helper" });
        const secondPeek = second.getByRole("dialog", { name: "peek-helper peek" });
        await expect(secondHelper).toBeVisible();
        const before = await probe();
        await Promise.all([helper.click(), secondHelper.click()]);
        await expect.poll(async () => (await probe()).grid[1]).toBeLessThan(80);
        const sized = await probe();
        const gridLabel = `Size kept at ${sized.grid[0]}×${sized.grid[1]}`;
        await expect(peek.getByText(gridLabel)).toBeVisible();
        await expect(secondPeek.getByText(gridLabel)).toBeVisible();
        expect(await probe()).toEqual({
          ...sized,
          keys: before.keys,
          winches: (before.winches ?? 0) + 1,
        });
      } finally {
        await second.close();
        await secondEnvironment.dispose();
      }
    },
    { freshSize: true },
  );
});

test("opens a helper's parent from its Peek header", async ({ page }) => {
  await peekFixture(page, "grid", async ({ helper, peek }) => {
    await openObserving(helper, peek);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await peek.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Copy address" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("t8");
    await expect(peek).toBeVisible();
    await peek.getByRole("link", { name: "from peek-parent" }).click({ timeout: 3_000 });
    await expect(peek).toBeHidden();
    await expect(page.getByRole("tab", { name: "Peek Tab" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
});

test("keeps a compact parent link when the parent has no Inbox entry", async ({ page }) => {
  await peekFixture(
    page,
    "grid",
    async ({ page }) => {
      await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await palette.getByPlaceholder("Search or run a command").fill("unlisted-child");
      await palette.getByRole("option", { name: /^unlisted-child/ }).click();
      const peek = page.getByRole("dialog", { name: "unlisted-child peek" });
      const parent = peek.getByRole("link", { name: "from …9", exact: true });
      await expect(parent).toBeVisible();
      await parent.click();
      await expect(page.getByRole("dialog", { name: "quiet-parent peek" })).toBeVisible();
    },
    {
      beforeEnvironment(_root, runChild) {
        const parent = runChild(null, "quiet-parent", ["/bin/sleep", "60"]);
        expect(parent).toBe("t9");
        runWorkingChild(runChild, parent, "unlisted-child");
      },
    },
  );
});

function runWorkingChild(runChild: RunChild, parent: string, name: string) {
  return runChild(parent, name, [
    "/bin/sh",
    "-c",
    "printf '\\033]7501;state=working\\033\\\\'; exec sleep 60",
  ]);
}

test("browses visible Inbox terminal rows while Observing", async ({ page }) => {
  await peekFixture(page, "grid", async ({ helper, parent, peek, probe }) => {
    await openObserving(helper, peek);
    await expect(helper).toHaveAttribute("aria-current", "true");
    const before = await probe();
    await page.keyboard.press("ArrowUp");
    await expect(peek).toBeHidden();
    await expect(parent).toHaveAttribute("aria-current", "true");
    expect(await probe()).toEqual(before);
  });
});

test("closing Peek restores the visible pane when another tab duplicates its terminal", async ({
  page,
}) => {
  await peekFixture(page, "grid", async ({ helper, peek, socketPath }) => {
    await addPeekTab(socketPath, "duplicate-tab", "t7");
    const active = page.locator('[data-layout-pane="parent-pane"]');
    const duplicate = page.getByRole("tab", { name: "duplicate-tab" });
    await duplicate.click();
    await expect(
      page
        .locator('[data-layout-pane="duplicate-tab-pane"]')
        .getByRole("textbox", { name: "Terminal input" }),
    ).toBeVisible();
    await page.getByRole("tab", { name: "Peek Tab" }).click();
    const input = active.getByRole("textbox", { name: "Terminal input" });
    await input.focus();
    await openObserving(helper, peek);
    await page.keyboard.press("Escape");
    await expect(input).toBeFocused();
  });
});

test("focuses the winning pane when another client pins the Peek during a split", async ({
  page,
}) => {
  await peekFixture(page, "grid", async ({ helper, peek, socketPath }) => {
    await openObserving(helper, peek);
    let reached = () => {};
    const intercepted = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/layout/edit", async (route) => {
      reached();
      await pending;
      await route.continue();
    });
    try {
      await peek.getByRole("button", { name: "Open as pane" }).click();
      await intercepted;
      await addPeekTab(socketPath, "winning-tab", "t8");
    } finally {
      release();
    }
    await expect(page.getByRole("tab", { name: "winning-tab" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(peek).toBeHidden();
    const winner = page.locator('[data-layout-pane="winning-tab-pane"]');
    await expect(winner.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    await expect(page.locator('[data-layout-pane] [data-scene-address="t8"]')).toHaveCount(1);
  });
});

async function addPeekTab(socketPath: string, tabId: string, address: string) {
  // This fixture starts with version 1 and one Space. A second writer shares the core CAS.
  expect(
    (
      await layoutRpc(socketPath, "doc.set", {
        version: 1,
        value: {
          spaces: [
            {
              id: "peek-space",
              name: "Peek Space",
              folder: "",
              tabs: [
                {
                  id: "peek-tab",
                  name: "Peek Tab",
                  root: { id: "parent-pane", type: "block", content: { terminal: "t7" } },
                },
                {
                  id: tabId,
                  name: tabId,
                  root: { id: `${tabId}-pane`, type: "block", content: { terminal: address } },
                },
              ],
            },
          ],
        },
      })
    ).result,
  ).toEqual({ version: 2 });
}

for (const action of ["button", "shortcut", "drag"] as const) {
  test(`pins a helper beside the last focused pane by ${action}`, async ({ page }) => {
    await peekFixture(
      page,
      "grid",
      async ({ helper, peek, socketPath, probe }) => {
        const anchor = page.locator('[data-layout-pane="pin-anchor"]');
        await anchor.getByRole("region", { name: "Terminal screen" }).click();
        await openObserving(helper, peek);
        if (action === "button") {
          await peek.getByRole("button", { name: /Open as pane/ }).click({ timeout: 3_000 });
        } else if (action === "shortcut") {
          await page.keyboard.press("Meta+Enter");
        } else {
          const header = await peek.locator("header").boundingBox();
          const pane = await anchor.boundingBox();
          if (!header || !pane) throw new Error("Missing pin geometry");
          await page.mouse.move(header.x + header.width / 2, header.y + header.height / 2);
          await page.mouse.down();
          await page.mouse.move(pane.x + pane.width * 0.75, pane.y + pane.height * 0.5, {
            steps: 8,
          });
          await page.mouse.up();
        }
        await expect(peek).toBeHidden();
        const pane = page
          .locator("[data-layout-pane]")
          .filter({ has: page.locator('[data-scene-address="t8"]') });
        await expect(pane).toHaveCount(1);
        await expect(pane.getByRole("region", { name: "Terminal screen" })).toBeFocused();
        const mounts = (await localMounts(page)).filter(({ address }) => address === "t8");
        expect(mounts).toHaveLength(2);
        const lifecycle = await page.evaluate(
          (ids) => {
            const value: unknown = Reflect.get(window, "sigoLocalMountLifecycle");
            if (!Array.isArray(value)) throw new Error("Missing mount lifecycle observation");
            return value.filter((event: { mountId: number }) => ids.includes(event.mountId));
          },
          mounts.map(({ mountId }) => mountId),
        );
        expect(lifecycle).toEqual([
          { kind: "mount", mountId: mounts[0]?.mountId },
          { kind: "unmount", mountId: mounts[0]?.mountId },
          { kind: "mount", mountId: mounts[1]?.mountId },
        ]);
        const pinBounds = await pane.boundingBox();
        const anchorBounds = await anchor.boundingBox();
        expect(pinBounds?.x).toBeGreaterThan(anchorBounds?.x ?? Infinity);
        const layout = JSON.stringify((await layoutRpc(socketPath, "doc.get")).result);
        expect(layout.match(/"terminal":"t8"/g)).toHaveLength(1);
        expect((await probe()).keys).toBe("");
        await helper.click();
        await expect(peek).toBeHidden();
      },
      { secondPane: true },
    );
  });
}

test("observes an Inbox helper until the first key resizes its PTY and arrives once (light)", async ({
  page,
}, testInfo) => verifyFirstKey(page, testInfo, "light"));

test("an Inbox helper can be observed and typed into through Relay", async ({ page, browser }) => {
  test.setTimeout(60_000);
  await peekFixture(
    page,
    "fullscreen",
    async ({ probe, helper, peek }) => {
      const before = await probe();
      const url = page.url();
      await openObserving(helper, peek);
      await expect(page).toHaveURL(url);
      expect(await probe()).toEqual(before);

      const grid = await expectedPeekGrid(peek, before.grid);
      await page.keyboard.press("b");
      await expect(peek.getByText("You took control")).toBeVisible();
      await expect.poll(probe).toMatchObject({ pid: before.pid, keys: "62", grid });
    },
    { relayBrowser: browser },
  );
});

test("first paste delivers bracketed UTF-8 at the Peek grid", async ({ page }) => {
  await peekFixture(page, "bracketed-paste", async ({ probe, helper, peek }) => {
    const before = await probe();
    await openObserving(helper, peek);
    const grid = await expectedPeekGrid(peek, before.grid);
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData("text/plain", "粘贴");
      document.activeElement?.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await expect
      .poll(() => probe())
      .toMatchObject({
        pid: before.pid,
        keys: Buffer.from("\x1b[200~粘贴\x1b[201~").toString("hex"),
        grid,
      });
    await expect(peek.getByText("You took control")).toBeVisible();
  });
});

for (const mode of ["fullscreen", "grid"] as const) {
  test(`a first screen click takes control (${mode})`, async ({ page }) => {
    await peekFixture(page, mode, async ({ probe, helper, peek }) => {
      const before = await probe();
      await openObserving(helper, peek);
      await peek.getByRole("button", { name: "Fit view" }).click();
      await expectCornerMarkers(page, peek, before.grid);
      const grid = await expectedPeekGrid(peek, before.grid);
      const screen = peek.locator("canvas[data-surface-pane]");
      const box = await screen.boundingBox();
      if (!box) throw new Error("Peek screen did not paint");
      const x = box.x + (2.5 * box.width) / before.grid[0];
      const y = box.y + (3.5 * box.height) / before.grid[1];
      await page.mouse.move(x, y);
      expect(await probe()).toEqual(before);
      await page.mouse.click(x, y);
      await expect(peek.getByText("You took control")).toBeVisible();
      const keys =
        mode === "fullscreen" ? Buffer.from("\x1b[<0;3;4M\x1b[<0;3;4m").toString("hex") : "";
      await expect.poll(() => probe()).toMatchObject({ pid: before.pid, keys, grid });
    });
  });
}

async function setVisibility(page: Page, state: DocumentVisibilityState) {
  await page.evaluate((state) => {
    Object.defineProperties(document, {
      visibilityState: { configurable: true, value: state },
      hidden: { configurable: true, value: state === "hidden" },
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
}

test("focus, foregrounding, and resize leave an Observing Peek passive", async ({
  page,
  context,
}, testInfo) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await peekFixture(page, "fullscreen", async ({ probe, helper, peek }) => {
    const before = await probe();
    await openObserving(helper, peek);
    const helperAddress = (await helper.getAttribute("href"))?.split("/").at(-1);
    expect(helperAddress).toMatch(/^t/);
    const devtools = await context.newCDPSession(page);
    await devtools.send("Emulation.setFocusEmulationEnabled", { enabled: false });
    const [other] = await Promise.all([
      page.waitForEvent("popup"),
      page.evaluate(() => {
        window.open("about:blank", "_blank");
      }),
    ]);
    try {
      await other.bringToFront();
      await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(false);
      await page.bringToFront();
      await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
      expect(await probe()).toEqual(before);
      // Headless Chromium exposes real focus but keeps background tabs visible.
      // Exercise the visibility event with the corresponding document state.
      await setVisibility(page, "hidden");
      await setVisibility(page, "visible");
    } finally {
      await other.close();
    }
    await page.setViewportSize({ width: 880, height: 900 });
    try {
      const surface = peek.locator("[data-terminal-view] > div:first-child");
      await expect
        .poll(() =>
          surface.evaluate(
            (element) => element.getBoundingClientRect().width / element.clientWidth,
          ),
        )
        .toBeCloseTo(1);
    } finally {
      await capture(page, testInfo, "observing-narrow");
    }
    expect((await localTakes(page)).filter(({ address }) => address === helperAddress)).toEqual([]);
    expect((await localPresizes(page)).filter(({ address }) => address === helperAddress)).toEqual(
      [],
    );
    await expect(peek.getByText("Observing · type to take control")).toBeVisible();
    expect(await probe()).toEqual(before);
  });
});

async function observePeekReplacement(page: Page) {
  await page.evaluate(() => {
    const root = document.documentElement;
    delete root.dataset.peekReplacementFrames;
    window.addEventListener(
      "click",
      () => {
        const frames: string[] = [];
        function capture() {
          const file = document.querySelector('[data-slot="file-peek"]')?.getClientRects().length;
          const terminal = document.querySelector(".terminal-peek")?.getClientRects().length;
          frames.push(file && terminal ? "both" : file ? "file" : terminal ? "terminal" : "none");
          if (frames.length < 4) requestAnimationFrame(capture);
          else root.dataset.peekReplacementFrames = frames.join(",");
        }
        requestAnimationFrame(capture);
      },
      { capture: true, once: true },
    );
  });
}

async function expectPeekReplacementFrames(page: Page, expected: "file" | "terminal") {
  await expect(page.locator("html")).toHaveAttribute(
    "data-peek-replacement-frames",
    Array.from({ length: 4 }, () => expected).join(","),
  );
}

test("File Peek and Terminal Peek replace each other and dismissal restores pane focus", async ({
  page,
}) => {
  await peekFixture(page, "fullscreen", async ({ helper, parent, peek }) => {
    const pane = page.locator('[data-layout-pane="parent-pane"]');
    const input = pane.getByRole("textbox", { name: "Terminal input" });
    await expect(input).toBeAttached();
    await parent.click();
    await expect(pane.locator(":focus")).toHaveCount(1);
    await expect(peek).toHaveCount(0);
    await openObserving(helper, peek);
    await page.keyboard.press("Escape");
    await expect(peek).toHaveCount(0);
    await expect(input).toBeFocused();
    await openObserving(helper, peek);
    await page.mouse.click(2, 2);
    await expect(peek).toHaveCount(0);
    await expect(input).toBeFocused();

    await page.getByRole("button", { name: "Show files" }).click();
    const readme = page
      .getByRole("complementary", { name: "Files" })
      .getByRole("treeitem", { name: "README.md" });
    const filePeek = page.locator('[data-slot="file-peek"]');
    await readme.click();
    await expect(filePeek).toBeVisible();
    await observePeekReplacement(page);
    await openObserving(helper, peek);
    await expect(filePeek).toHaveCount(0);
    await expectPeekReplacementFrames(page, "terminal");
    await observePeekReplacement(page);
    await readme.click();
    await expect(filePeek).toBeVisible();
    await expect(peek).toHaveCount(0);
    await expectPeekReplacementFrames(page, "file");
  });
});
