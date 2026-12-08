// Flat pane leaf rendering (SIGO-339): when layout changes elsewhere (Herdr App removes a pane after a program exits, or another device closes/splits a pane),
// collapsing a split, splitting, or removing a cell from a nested split only adds/removes changed panes without remounting remaining ones:
// card elements keep identity, terminals are not mounted again (data channel mount hook `sigoLocalMounts`), focus stays in the original input, and the next key reaches the PTY.
// Uses the protocol fixture by default; when SIGO_TEST_HC is set, the same test runs against a real isolated core (probe verifies t7 keystrokes).
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { cleanUp, layoutRpc, startCore } from "./core-fixture.ts";
import { localMounts, startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { waitForScene } from "./scene-fixture.ts";

type Node = Record<string, unknown>;

const leaf = (id: string, terminal: string): Node => ({ id, type: "block", content: { terminal } });
const split = (id: string, type: "row" | "column", children: Node[]): Node => ({
  id,
  type,
  children,
});

/** Tag the current card elements and inputs: remounted elements are new instances without tags. */
async function mark(page: Page, paneIds: readonly string[]) {
  await page.evaluate((ids) => {
    for (const id of ids) {
      const pane = document.querySelector(`[data-layout-pane="${CSS.escape(id)}"]`);
      if (!pane) throw new Error(`没有窗格 ${id}`);
      Reflect.set(pane, "sigoMark", id);
      const input = pane.querySelector('textarea[aria-label="Terminal input"]');
      if (input) Reflect.set(input, "sigoMark", id);
    }
  }, paneIds);
}

/** Check whether each pane's card and input are still the exact elements tagged earlier. */
async function marked(page: Page, paneIds: readonly string[]) {
  return page.evaluate(
    (ids) =>
      ids.map((id) => {
        const pane = document.querySelector(`[data-layout-pane="${CSS.escape(id)}"]`);
        const input = pane?.querySelector('textarea[aria-label="Terminal input"]');
        return (
          Reflect.get(pane ?? {}, "sigoMark") === id && Reflect.get(input ?? {}, "sigoMark") === id
        );
      }),
    paneIds,
  );
}

async function mountCount(page: Page, address: string) {
  return (await localMounts(page)).filter((mount) => mount.address === address).length;
}

test("分栏折叠、拆分、嵌套分栏移走一格时，其余窗格不重新挂载，焦点与输入不断", async ({ page }) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-flat-mount-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "flat-probe", undefined, {
      extraTerminals: ["right-probe", "mid-probe", "low-probe"],
    });
    const { probe, socketPath } = core;
    const [right, mid, low] = core.extraAddresses;
    if (!right || !mid || !low) throw new Error("缺少相邻终端");
    let version = 0;
    const write = async (tabRoot: Node) => {
      const result = await layoutRpc(socketPath, "doc.set", {
        version,
        value: {
          spaces: [
            {
              id: "flat-space",
              name: "平铺",
              folder: "",
              tabs: [{ id: "flat-tab", name: "平铺", root: tabRoot }],
            },
          ],
        },
      });
      version += 1;
      expect(result.result).toEqual({ version });
    };
    await write(split("outer", "row", [leaf("left", "t7"), leaf("right", right)]));
    local = await startLocalEnvironment({ root, coreSocket: socketPath });
    await local.signIn(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(local.href);
    const pane = (id: string) => page.locator(`[data-layout-pane="${id}"]`);
    const input = (id: string) => pane(id).getByRole("textbox", { name: "Terminal input" });
    await waitForScene(page, { until: "interactive", target: pane("left") });
    await pane("left").locator("canvas").first().click();
    await expect(input("left")).toBeFocused();
    await page.keyboard.type("a");
    await expect.poll(async () => (await probe()).keys).toBe("61");
    await mark(page, ["left"]);
    const leftMounts = await mountCount(page, "t7");
    expect(leftMounts).toBeGreaterThan(0);

    // Split collapse: right pane is removed, collapsing the single-child split into a single pane and promoting left pane to root.
    await write(leaf("left", "t7"));
    await expect(pane("right")).toHaveCount(0);
    expect(await marked(page, ["left"])).toEqual([true]);
    expect(await mountCount(page, "t7")).toBe(leftMounts);
    await expect(input("left")).toBeFocused();
    await page.keyboard.type("b");
    await expect.poll(async () => (await probe()).keys).toBe("6162");

    // Split: left pane moves from root into a new split alongside a nested split.
    await write(
      split("outer", "column", [
        leaf("left", "t7"),
        split("inner", "row", [leaf("mid", mid), leaf("low", low)]),
      ]),
    );
    await waitForScene(page, { until: "interactive", target: pane("mid") });
    await expect(pane("low")).toHaveCount(1);
    expect(await marked(page, ["left"])).toEqual([true]);
    expect(await mountCount(page, "t7")).toBe(leftMounts);
    await expect(input("left")).toBeFocused();
    await page.keyboard.type("c");
    await expect.poll(async () => (await probe()).keys).toBe("616263");

    // Remove one cell from a nested split: inner split collapses and mid pane moves into the outer split; neither left nor mid remounts.
    await mark(page, ["mid"]);
    const midMounts = await mountCount(page, mid);
    expect(midMounts).toBeGreaterThan(0);
    await write(split("outer", "column", [leaf("left", "t7"), leaf("mid", mid)]));
    await expect(pane("low")).toHaveCount(0);
    expect(await marked(page, ["left", "mid"])).toEqual([true, true]);
    expect(await mountCount(page, "t7")).toBe(leftMounts);
    expect(await mountCount(page, mid)).toBe(midMounts);
    await expect(input("left")).toBeFocused();
    await page.keyboard.type("d");
    await expect.poll(async () => (await probe()).keys).toBe("61626364");
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
