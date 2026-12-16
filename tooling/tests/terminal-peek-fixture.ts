// Terminal Peek fixture: probe scenes, Peek observers, frame checks, and accessibility captures.
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import {
  expect,
  test,
  type Browser,
  type ElectronApplication,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import { layoutRpc, startCore, type ProbeReading } from "./core-fixture.ts";
import { connectFramedCoreViewer, type FramedCoreViewer } from "./core-fixture/framed-viewer.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";
import { startLinkedEnvironment } from "./linked-environment.ts";
import { startLocalEnvironment } from "./local-environment.ts";
import { decodePng } from "./png-pixels.ts";

export type Mode = "fullscreen" | "bracketed-paste" | "grid";
export type RunChild = NonNullable<Awaited<ReturnType<typeof startCore>>["runChild"]>;

export async function peekFixture(
  browserPage: Page | undefined,
  mode: Mode,
  exercise: (fixture: {
    root: string;
    page: Page;
    socketPath: string;
    desktop?: ElectronApplication;
    stopHostDaemon?: () => Promise<void>;
    parentProbe: () => Promise<ProbeReading>;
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
  let existingViewer: FramedCoreViewer | undefined;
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
      const session = await connectFramedCoreViewer(core.socketPath);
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
        ...(desktop && { desktop }),
        ...(environment && { stopHostDaemon: () => environment.hostDaemon.stop() }),
        parentProbe: core.probe,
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

export async function openObserving(helper: Locator, peek: Locator) {
  await helper.click();
  await expect(peek).toBeVisible();
  await expect(peek.getByText("Observing · type to take control")).toBeVisible();
  await expect(peek.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
}

export async function expectedPeekGrid(
  peek: Locator,
  grid: [number, number],
): Promise<[number, number]> {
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

export async function expectCornerMarkers(
  page: Page,
  peek: Locator,
  [cols, rows]: [number, number],
) {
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
          const matchesCell = (
            left: number,
            top: number,
            width: number,
            height: number,
            color: number[],
          ) => {
            const startX = Math.max(0, Math.floor((left - 1) * devicePixelRatio));
            const endX = Math.min(image.width, Math.ceil((left + width + 1) * devicePixelRatio));
            const startY = Math.max(0, Math.floor((top - 1) * devicePixelRatio));
            const endY = Math.min(image.height, Math.ceil((top + height + 1) * devicePixelRatio));
            for (let y = startY; y < endY; y += 1) {
              for (let x = startX; x < endX; x += 1) {
                const pixel = context.getImageData(x, y, 1, 1).data;
                if (color.every((value, channel) => Math.abs((pixel[channel] ?? -1) - value) < 28))
                  return true;
              }
            }
            return false;
          };
          return {
            first: matchesCell(screen.x, screen.y, cellWidth, cellHeight, [220, 55, 73]),
            last: matchesCell(
              screen.x + screen.width - cellWidth,
              screen.y + screen.height - cellHeight,
              cellWidth,
              cellHeight,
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

export function requireDesktopPeek() {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires a graphical Electron session");
}

export function visibleScreenText(viewport: Locator): Promise<string> {
  return viewport.locator("canvas[data-surface-pane]").evaluate(async (canvas) => {
    const hooks = Reflect.get(window, "sigoTerminalScreen") as {
      screenText(canvas: Element): Promise<string | undefined>;
    };
    return (await hooks.screenText(canvas)) ?? "";
  });
}

export async function hasRedScreenMarker(viewport: Locator): Promise<boolean> {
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

export async function checkDialogAccessibility(page: Page) {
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

export async function capture(page: Page, testInfo: TestInfo, state: string) {
  if (!process.env.SIGO_EVIDENCE_DIR) return;
  const path = join(
    process.env.SIGO_EVIDENCE_DIR,
    `terminal-peek-${testInfo.project.name}-${testInfo.title.includes("light") ? "light" : "dark"}-${state}.png`,
  );
  await page.screenshot({ path, animations: "disabled" });
}

export function runWorkingChild(runChild: RunChild, parent: string, name: string) {
  return runChild(parent, name, [
    "/bin/sh",
    "-c",
    "printf '\\033]7501;state=working\\033\\\\'; exec sleep 60",
  ]);
}

export async function setVisibility(page: Page, state: DocumentVisibilityState) {
  await page.evaluate((state) => {
    Object.defineProperties(document, {
      visibilityState: { configurable: true, value: state },
      hidden: { configurable: true, value: state === "hidden" },
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
}

export async function addPeekTab(socketPath: string, tabId: string, address: string) {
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
