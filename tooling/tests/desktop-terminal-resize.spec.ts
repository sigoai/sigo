import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { cleanUp, coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { decodePng } from "./png-pixels.ts";
import { captureWorkbench } from "./space-switch-frames.ts";

// Real process clears the screen upon SIGWINCH, then draws a new color marker 110 ms later.
const probe = String.raw`
import os, signal, sys, time
from pathlib import Path

os.write(1, b"\x1b[?1049h\x1b[?25l")

def paint(color):
    os.write(1, ("\x1b[2J\x1b[H\x1b[48;2;" + color + "m" + " " * 12 + "\x1b[0m").encode())

def resize(_signal, _frame):
    if not Path(sys.argv[1]).exists():
        paint("220;45;80")
        return
    os.write(1, b"\x1b[2J\x1b[H")
    time.sleep(0.11)
    paint("30;200;90")

signal.signal(signal.SIGWINCH, resize)
paint("220;45;80")
while True:
    signal.pause()
`;

function marker(png: Buffer, point: { x: number; y: number }) {
  const image = decodePng(png);
  const [r, g, b] = image.at(point.x, point.y);
  if (r > 160 && g < 100 && b < 130) return "旧色标";
  if (r < 100 && g > 150 && b < 140) return "新色标";
  return "缺少色标";
}

async function dragAndCapture(
  page: Page,
  address: string,
  readGrid: () => Promise<number>,
  arm: string,
) {
  const scene = page.locator('.workbench-tree[data-scene-tab="resize"]:not([hidden])');
  const viewport = scene.locator(`[data-scene-address="${address}"]`);
  const canvas = viewport.locator("canvas").first();
  await expect(canvas).toBeVisible();
  const line = await scene.getByRole("separator").boundingBox();
  const box = await canvas.boundingBox();
  if (!line || !box) throw new Error("终端画布或分隔线不可见");
  const point = { x: Math.round(box.x + 24), y: Math.round(box.y + 6) };
  const visibleMarker = async () => marker(await page.screenshot({ scale: "css" }), point);
  await expect.poll(visibleMarker, { message: "初始合成画面显示旧色标" }).toBe("旧色标");

  const cols = await readGrid();
  const x = line.x + line.width / 2;
  const y = line.y + line.height / 2;
  await page.mouse.move(x, y);
  const stop = await captureWorkbench(page);
  writeFileSync(arm, "");
  let frames;
  try {
    await page.mouse.down();
    await page.mouse.move(x + 112, y);
    await expect.poll(readGrid, { message: "松手前真实 PTY 已跨过整格" }).toBeGreaterThan(cols);
    await expect.poll(visibleMarker, { message: "松手前显示重绘后的新色标" }).toBe("新色标");
  } finally {
    frames = await stop();
    await page.mouse.up();
  }
  const markers = frames.map(({ png }) => marker(png, point));
  expect(markers, "逐帧采样覆盖重绘前后的合成画面").toContain("旧色标");
  expect(markers, "逐帧采样覆盖重绘前后的合成画面").toContain("新色标");
  // ADR-0028 removed redraw waiting: clear-screen and repaint from the process after SIGWINCH render as normal incremental updates, so intermediate blank frames are the process's own output.
  // Once the new frame appears it never flashes back to the old frame, settling on the newly drawn marker.
  const redrawn = markers.indexOf("新色标");
  expect(markers.slice(redrawn), "程序重画后不闪回旧画面").not.toContain("旧色标");
  expect(markers.at(-1), "合成画面停在程序重画的新色标").toBe("新色标");
}

test("real PTY divider drag redraws incrementally without flashing back to the previous frame @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !process.env.SIGO_TEST_HC,
    "Requires a graphical session able to run Electron and an isolated core.",
  );
  test.setTimeout(60_000);
  const root = mkdtempSync("/tmp/sigo-terminal-resize-");
  const socket = join(root, "hc.sock");
  const arm = join(root, "armed");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(join(root, "core"), "neighbor", socket);
    const { result } = await coreRpc(socket, "terminal.run", {
      name: "resize-marker",
      argv: ["python3", "-c", probe, arm],
      cwd: root,
      no_parent: true,
      no_notify: true,
      size: { cols: 54, rows: 16 },
    });
    const { address } = z.object({ address: z.string() }).parse(result);
    const leaf = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });
    const { version } = z
      .object({ version: z.number() })
      .parse((await layoutRpc(socket, "doc.get")).result);
    expect(
      (
        await layoutRpc(socket, "doc.set", {
          version,
          value: {
            spaces: [
              {
                id: "space",
                name: "终端尺寸",
                folder: root,
                tabs: [
                  {
                    id: "resize",
                    name: "分屏",
                    root: {
                      id: "row",
                      type: "row",
                      children: [leaf("sample", address), leaf("right", "t7")],
                    },
                  },
                ],
              },
            ],
          },
        })
      ).error,
    ).toBeUndefined();
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    await page.getByRole("tab", { name: "分屏" }).click();
    const dimensions = z.object({ cols: z.number(), rows: z.number() });
    const readGrid = async () => {
      const { result } = await coreRpc(socket, "terminal.get", { terminal: address });
      const { terminal } = z.object({ terminal: z.unknown().optional() }).parse(result);
      return dimensions.parse(terminal ?? result).cols;
    };
    await dragAndCapture(page, address, readGrid, arm);
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
