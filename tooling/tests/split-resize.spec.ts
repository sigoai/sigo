import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { installApiProbe } from "./api-probe.ts";
import { layoutRpc } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// G4 (SIGO-105): Drag the split divider between panes. The UI tracks the pointer smoothly during the drag
// without changing the core layout version (no intent sent); on release, resize-split is written once,
// weights are persisted to core's herdr-app document, and both a second client and a reloaded page render
// at the same ratio. Expected values come from independent sources: version and weights directly from the core
// document, pane sizes from browser layout, and layout-write request counts from actual `/api` requests.
// Uses the local page (Local owner, ADR-0014); Desktop uses the same Host daemon API, and window close/reopen is covered by desktop.spec.

/** Environment request paths sent by the page in order. */
type RequestLog = () => Promise<string[]>;

const hc = process.env.SIGO_TEST_HC;

function isolatedCore(root: string, socket: string) {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const core = (...args: string[]) =>
    execFileSync(hc!, args, { env, cwd: root, encoding: "utf8", timeout: 15_000 });
  const run = (name: string) =>
    (
      JSON.parse(
        core("run", "--bg", "--no-parent", "--no-notify", "--name", name, "/bin/sleep", "600"),
      ) as { address: string }
    ).address;
  return {
    start() {
      core("server", "start");
      return { left: run("left"), right: run("right") };
    },
    stop() {
      core("server", "stop");
    },
  };
}

/** One tab, left and right panes, with no weights (50/50 split). */
async function writeLayout(socket: string, left: string, right: string) {
  const { version } = (await layoutRpc(socket, "doc.get")).result as { version: number };
  const value = {
    spaces: [
      {
        id: "sp-split",
        name: "split",
        folder: "",
        tabs: [
          {
            id: "tb-split",
            name: "Main",
            root: {
              type: "row",
              id: "tb-split",
              children: [
                { id: "p-left", type: "block", content: { terminal: left } },
                { id: "p-right", type: "block", content: { terminal: right } },
              ],
            },
          },
        ],
      },
    ],
  };
  expect((await layoutRpc(socket, "doc.set", { version, value })).result).toEqual({
    version: version + 1,
  });
}

async function readDocument(socket: string) {
  const { version, value } = (await layoutRpc(socket, "doc.get")).result as {
    version: number;
    value: {
      spaces: { tabs: { root: { children: { id: string; size?: { weight?: number } }[] } }[] }[];
    };
  };
  const children = value.spaces[0]?.tabs[0]?.root.children ?? [];
  return { version, weights: children.map(({ size }) => size?.weight ?? null) };
}

async function paneWidths(page: Page) {
  const frames = page.locator('[data-slot="pane-card"]');
  const [left, right] = [await frames.first().boundingBox(), await frames.last().boundingBox()];
  if (!left || !right) throw new Error("窗格不可见。");
  return { left: left.width, right: right.width, ratio: left.width / (left.width + right.width) };
}

/** Drag the divider: move in steps while holding, verify smooth tracking and unchanged core doc version, then release. */
async function dragDivider(page: Page, socket: string, distance: number, requests: RequestLog) {
  const count = async (suffix: string) =>
    (await requests()).filter((path) => path.endsWith(suffix)).length;
  const edits = () => count("/api/layout/edit");
  const reads = () => count("/api/layout");
  const editsBefore = await edits();
  const divider = page.getByRole("separator", { name: "Resize pane" });
  await expect(divider).toHaveCount(1, { timeout: 20_000 });
  await expect(divider).toHaveAttribute("aria-valuenow", "50");
  const line = await divider.boundingBox();
  if (!line) throw new Error("分隔线不可见。");
  const before = await paneWidths(page);
  const { version } = await readDocument(socket);
  const x = line.x + line.width / 2;
  const y = line.y + line.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + distance / 2, y, { steps: 8 });
  // Smooth tracking: left pane widens with pointer while right pane narrows by the same amount.
  await expect
    .poll(async () => Math.abs((await paneWidths(page)).left - before.left - distance / 2))
    .toBeLessThanOrEqual(1);
  await page.mouse.move(x + distance, y, { steps: 8 });
  await expect
    .poll(async () => Math.abs((await paneWidths(page)).left - before.left - distance))
    .toBeLessThanOrEqual(1);
  const during = await paneWidths(page);
  expect(Math.abs(during.right - (before.right - distance))).toBeLessThanOrEqual(1);
  // Use the page's next layout read (3s poll) as a barrier while held: no layout-write requests sent during drag and core doc version stays unchanged.
  const readsHeld = await reads();
  await expect.poll(reads, { timeout: 10_000 }).toBeGreaterThan(readsHeld);
  expect(await edits()).toBe(editsBefore);
  expect((await readDocument(socket)).version).toBe(version);
  await page.mouse.up();
  // Single write on release: page sends one layout-write request and core version increments by 1.
  await expect.poll(edits).toBe(editsBefore + 1);
  await expect.poll(async () => (await readDocument(socket)).version).toBe(version + 1);
  const written = await readDocument(socket);
  // Use the next layout read after writeback as a barrier: no duplicate second write sent.
  const readsWritten = await reads();
  await expect.poll(reads, { timeout: 10_000 }).toBeGreaterThan(readsWritten);
  expect(await edits()).toBe(editsBefore + 1);
  expect((await readDocument(socket)).version).toBe(version + 1);
  const [left, right] = written.weights;
  if (typeof left !== "number" || typeof right !== "number") throw new Error("没有写回权重。");
  expect(left + right).toBeCloseTo(2, 3);
  // Persisted ratio matches the visual ratio at release.
  expect(left / (left + right)).toBeCloseTo(during.ratio, 2);
  await expect(divider).toHaveAttribute("aria-valuenow", String(Math.round(during.ratio * 100)));
  return { before, during, weights: written.weights, version: version + 1 };
}

async function expectRatio(page: Page, ratio: number) {
  await expect(page.locator('[data-slot="pane-card"]')).toHaveCount(2, { timeout: 20_000 });
  await expect
    .poll(async () => Math.round((await paneWidths(page)).ratio * 100), { timeout: 15_000 })
    .toBe(Math.round(ratio * 100));
}

test("本机页面：拖动分隔线跟手、松手写回一次，第二个浏览器和刷新后比例一致", async ({
  page,
  browser,
}) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(180_000);
  const root = mkdtempSync("/tmp/sigo-split-");
  const socket = join(root, "hc.sock");
  const core = isolatedCore(root, socket);
  const other = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const terminals = core.start();
    started = true;
    await writeLayout(socket, terminals.left, terminals.right);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await page.setViewportSize({ width: 1440, height: 900 });
    const probe = await installApiProbe(page);
    for (const client of [page, other]) {
      await local.signIn(client);
      await client.goto(local.href);
    }
    await expectRatio(page, 0.5);
    await expectRatio(other, 0.5);

    const result = await dragDivider(page, socket, 200, async () =>
      (await probe.requests()).map(({ path }) => path),
    );
    // Second browser (with a different window width) renders at the same ratio.
    await expectRatio(other, result.during.ratio);
    // Reloading preserves the same ratio.
    await page.reload();
    await expectRatio(page, result.during.ratio);
    await page.screenshot({ path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "web-split.png") });
    console.log("本机页面分隔线拖动", result);
  } finally {
    await other.close();
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) core.stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
