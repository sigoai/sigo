import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";
import { z } from "zod";

import { cleanUp, coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { localPresizes } from "./local-environment.ts";
import { decodePng } from "./png-pixels.ts";
import { captureWorkbench, type WorkbenchFrame } from "./space-switch-frames.ts";
import { referenceFrame } from "./space-switch-timing.ts";

for (const entry of [
  "Tab",
  "Tab from small grid",
  "Spaces",
  "Inbox",
  "Command palette Peek",
] as const) {
  test(`real Vim preserves terminal row height after first paint · ${entry} @desktop`, async () => {
    const info = test.info();
    test.skip(
      !process.env.SIGO_TEST_HC || process.env.SIGO_TEST_DESKTOP !== "1",
      "Requires desktop and real core.",
    );
    test.skip(!existsSync("/usr/bin/vim"), "Requires Vim.");
    const growing = entry === "Tab from small grid";
    const tabEntry = entry === "Tab" || growing;
    const peekEntry = entry === "Command palette Peek";
    // Use a grid that requires fitting in Peek and leaves the fitted marker tall enough to sample.
    const original = growing
      ? { cols: 64, rows: 19 }
      : peekEntry
        ? { cols: 120, rows: 56 }
        : { cols: 200, rows: 120 };
    const root = mkdtempSync("/tmp/sigo-real-tui-");
    mkdirSync(join(root, "herdr-core"));
    const socket = join(root, "herdr-core", "default.sock");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let app: ElectronApplication | undefined;
    const file = join(root, "lines.txt");
    writeFileSync(
      file,
      Array.from({ length: growing ? 1 : 160 }, (_, i) =>
        i === 0 ? "VIM-MARKER".repeat(14) : `第 ${i} 行 ${"终端真实绘制 ".repeat(20)}`,
      ).join("\n"),
    );
    try {
      core = await startCore(join(root, "core"), "source", socket);
      const opened = await coreRpc(socket, "terminal.run", {
        name: "real-vim",
        argv: [
          "/bin/sh",
          "-c",
          "printf '\\033]7501;state=working\\007'; exec \"$@\"",
          "vim",
          "/usr/bin/vim",
          "-Nu",
          "NONE",
          "-i",
          "NONE",
          "-n",
          "-R",
          "-c",
          "set nowrap",
          "-c",
          growing
            ? "highlight StatusLine ctermfg=Red ctermbg=Red cterm=NONE"
            : "highlight SceneMarker ctermfg=Red ctermbg=Red",
          "-c",
          growing
            ? "set laststatus=2 statusline=VIM-STATUS | autocmd VimResized * sleep 150m"
            : "match SceneMarker /VIM-MARKER/",
          file,
        ],
        cwd: root,
        size: original,
        no_parent: true,
        no_notify: true,
      });
      const { address } = z.object({ address: z.string() }).parse(opened.result);
      const grid = () =>
        coreRpc(socket, "terminal.get", { terminal: address }).then(({ result }) => {
          const reply = z.object({ terminal: z.unknown().optional() }).parse(result);
          return z.object({ cols: z.number(), rows: z.number() }).parse(reply.terminal ?? result);
        });
      expect(await grid()).toEqual(original);
      const { version } = z
        .object({ version: z.number() })
        .parse((await layoutRpc(socket, "doc.get")).result);
      const tabs = [
        ["源", "t7"],
        ["Vim", address],
      ].map(([name, terminal], index) => ({
        id: `tab-${index}`,
        name,
        root: { type: "block", id: `pane-${index}`, content: { terminal } },
      }));
      await layoutRpc(socket, "doc.set", {
        version,
        value: {
          spaces: [
            {
              id: "space",
              name: "TUI",
              folder: "",
              tabs: tabEntry ? tabs : tabs.slice(0, 1),
            },
            ...(entry === "Spaces" || entry === "Inbox"
              ? [{ id: "target", name: "目标 Space", folder: "", tabs: tabs.slice(1) }]
              : []),
          ],
        },
      });
      app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
      const page = await app.firstWindow();
      if (peekEntry) await page.setViewportSize({ width: 1280, height: 900 });
      const source = page.locator(
        '.workbench-tree[data-scene-tab="tab-0"]:not([hidden]) .terminal-viewport',
      );
      await expect(source).toBeVisible();
      const sourceBox = await source.boundingBox({ timeout: 5_000 });
      if (!sourceBox) throw new Error("Missing source terminal viewport.");
      if (peekEntry) {
        // The terminal has no pane and keeps its grid when the palette opens an observing Peek.
        expect(await grid()).toEqual(original);
      } else {
        // Wait for SIGO-299 to pre-size the background pane while the source tab is still visible.
        await expect
          .poll(async () => {
            const presize = (await localPresizes(page)).findLast(
              (item) => item.address === address,
            );
            if (!presize) return undefined;
            const { cols, rows } = presize;
            const current = await grid();
            return current.cols === cols && current.rows === rows ? current : undefined;
          })
          .toBeDefined();
        const presized = await grid();
        expect(presized).not.toEqual(original);
        if (growing) {
          // Core can report the new grid before Vim moves its status line. Wait for the hidden
          // renderer to receive the redraw at the new bottom row before measuring the switch.
          // Hidden Tabs have no DOM (ADR-0049): read the runtime-mounted terminal of tab-1.
          await expect
            .poll(() =>
              page.evaluate(async (row) => {
                const runtime: { tabScreenText(tab: string): Promise<string | undefined> } =
                  Reflect.get(window, "sigoTerminalRuntime");
                return (await runtime.tabScreenText("tab-1"))?.split("\n")[row];
              }, presized.rows - 2),
            )
            .toContain("VIM-STATUS");
        }
        await expect(source).toBeVisible();
      }
      await info.attach("Pre-click PTY grid", {
        body: JSON.stringify({ original, beforeClick: await grid() }),
        contentType: "application/json",
      });
      const marker = (png: Buffer, box: { x: number; y: number; height: number }) => {
        const frame = decodePng(png);
        const rows: number[] = [];
        for (let y = Math.ceil(box.y); y < box.y + (growing ? box.height : 60); y++) {
          let pixels = 0;
          for (let x = Math.ceil(box.x); x < box.x + 64; x++) {
            const [r, g, b] = frame.at(x, y);
            if (r > 130 && r > g + 40 && r > b + 40) pixels++;
          }
          if (pixels >= 8) rows.push(y);
        }
        return rows;
      };
      const palette = page.getByRole("dialog", { name: "Command palette" });
      if (peekEntry) {
        await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
        await palette.getByPlaceholder("Search or run a command").fill("real-vim");
      }
      await page.evaluate(() => {
        const overlays: string[] = [];
        const observer = new MutationObserver((records) => {
          for (const { addedNodes } of records)
            for (const node of addedNodes)
              if (node instanceof Element && node.matches(".workbench-scene-canvas"))
                overlays.push(node.className);
        });
        observer.observe(document.body, { childList: true, subtree: true });
        Reflect.set(window, "sceneOverlays", overlays);
      });
      const frames: WorkbenchFrame[] = [];
      const stop = await captureWorkbench(page, frames);
      const target = tabEntry
        ? page.getByRole("tab", { name: "Vim", exact: true })
        : entry === "Spaces"
          ? page.locator('[data-slot="space-row"][data-space-id="target"]')
          : entry === "Inbox"
            ? page
                .getByRole("region", { name: "In progress" })
                .getByRole("link", { name: /real-vim/ })
            : palette.getByRole("option", { name: /real-vim/ });
      await target.click({ timeout: 8_000 });
      const peek = page.getByRole("dialog", { name: "real-vim peek" });
      await expect(
        peekEntry
          ? peek
          : page
              .locator('[data-scene-role="active"] [data-slot="pane-title"]')
              .filter({ hasText: "real-vim" }),
      ).toBeVisible({ timeout: 12_000 });
      if (peekEntry) {
        await expect(
          peek.getByText(`Size kept at ${original.cols}×${original.rows}`),
        ).toBeVisible();
        expect(await grid()).toEqual(original);
      } else await expect.poll(grid).not.toEqual(original);
      await expect(page.locator("[data-scene-handoff], [data-scene-sizing]")).toHaveCount(0);
      const box = peekEntry
        ? await peek
            .getByRole("region", { name: "Terminal screen" })
            .boundingBox({ timeout: 5_000 })
        : sourceBox;
      if (!box) throw new Error("Missing Vim terminal viewport.");
      // Keep the same screencast running until it has captured the target, even if the DOM already switched.
      try {
        await expect.poll(() => frames.some(({ png }) => marker(png, box).length > 0)).toBe(true);
        // Compositor may skip refreshes with no pixel changes; allow time to capture the final live frame.
        await page.waitForTimeout(200);
      } finally {
        await stop();
      }
      const settled = await referenceFrame(page);
      await info.attach("Settled frame", { body: settled, contentType: "image/png" });
      const expected = marker(settled, box);
      const actual = frames.map(({ png }) => marker(png, box)).filter((rows) => rows.length);
      await info.attach("Marker rows by frame", {
        body: JSON.stringify({ expected, actual }),
        contentType: "application/json",
      });
      for (const [index, { png }] of frames.entries()) {
        const rows = marker(png, box);
        if (rows.length && (rows.length !== expected.length || rows[0] !== expected[0]))
          await info.attach(`Transition frame ${index}`, { body: png, contentType: "image/png" });
      }
      expect(expected.length).toBeGreaterThan(5);
      expect(actual.length).toBeGreaterThan(0);
      expect(actual).toEqual(actual.map(() => expected));
      if (peekEntry) expect(await grid()).toEqual(original);
      if (entry === "Inbox") {
        // Clicking an entry already in the foreground repeatedly must not overlay the live terminal with even a single frozen frame.
        const baseline = await page.evaluate(() => history.length);
        for (let click = 0; click < 3; click++) {
          await target.click();
          await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
          await expect(page.locator("[data-scene-handoff], [data-scene-sizing]")).toHaveCount(0);
        }
        expect(await page.evaluate(() => history.length)).toBe(baseline);
      }
      expect(await page.evaluate(() => Reflect.get(window, "sceneOverlays"))).toEqual([]);
    } finally {
      await cleanUp(
        () => app?.close(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
}
