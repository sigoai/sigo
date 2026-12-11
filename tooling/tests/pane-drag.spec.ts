// Pane drag-to-rearrange tracer bullet (SIGO-436, Decision 0082):
// Real pointer drag on a pane title bar swaps two panes in the core layout document while preserving
// block IDs, split weights in their original slots, DOM identity, terminal connections, and focus/control.
// Also verifies click-vs-drag (<4px), interactive controls exclusion, Esc cancel, self-drop noop,
// and disabled state when zoomed or single-pane.
// Uses the protocol fixture by default; when SIGO_TEST_HC is set, runs against a real isolated core.
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import {
  versionedLayoutSchema,
  type LayoutNode,
  type VersionedLayout,
} from "../../contexts/layout/src/contract.ts";
import { terminalDirectorySchema } from "../../contexts/terminals/src/contract.ts";
import { installApiProbe } from "./api-probe.ts";
import { cleanUp, layoutRpc, startCore } from "./core-fixture.ts";
import {
  localMounts,
  localTakes,
  startLocalEnvironment,
  type LocalEnvironment,
} from "./local-environment.ts";
import { waitForScene } from "./scene-fixture.ts";

function singleChildGroups(node: LayoutNode): string[] {
  if (node.type !== "row" && node.type !== "column") return [];
  const children = node.children ?? [];
  return [...(children.length < 2 ? [node.id] : []), ...children.flatMap(singleChildGroups)];
}

async function readDocument(socketPath: string): Promise<VersionedLayout> {
  return versionedLayoutSchema.parse((await layoutRpc(socketPath, "doc.get")).result);
}

/** Tag current pane leaf and terminal input elements so any DOM remount is detected. */
async function markPanes(page: Page, ids: readonly string[]) {
  await page.evaluate((paneIds) => {
    for (const id of paneIds) {
      const pane = document.querySelector(`[data-layout-pane="${CSS.escape(id)}"]`);
      if (!pane) throw new Error(`Missing pane ${id}`);
      Reflect.set(pane, "sigoDragMark", id);
      const input = pane.querySelector('textarea[aria-label="Terminal input"]');
      if (input) Reflect.set(input, "sigoDragMark", id);
    }
  }, ids);
}

async function checkMarked(page: Page, ids: readonly string[]) {
  return page.evaluate(
    (paneIds) =>
      paneIds.map((id) => {
        const pane = document.querySelector(`[data-layout-pane="${CSS.escape(id)}"]`);
        const input = pane?.querySelector('textarea[aria-label="Terminal input"]');
        return (
          Reflect.get(pane ?? {}, "sigoDragMark") === id &&
          Reflect.get(input ?? {}, "sigoDragMark") === id
        );
      }),
    ids,
  );
}

async function mountCount(page: Page, address: string) {
  return (await localMounts(page)).filter((mount) => mount.address === address).length;
}

test("pane title bar drag swaps two panes keeping ids, weights, terminal connections, and focus", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-pane-drag-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "drag-left", undefined, {
      extraTerminals: ["drag-right"],
    });
    const { probe, socketPath } = core;
    const [rightAddress] = core.extraAddresses;
    if (!rightAddress) throw new Error("Missing second terminal address");

    const writeRoot = async (version: number, tabRoot: Record<string, unknown>) => {
      const reply = await layoutRpc(socketPath, "doc.set", {
        version,
        value: {
          spaces: [
            {
              id: "sp-drag",
              name: "Drag",
              folder: "",
              tabs: [{ id: "tb-drag", name: "Main", root: tabRoot }],
            },
          ],
        },
      });
      expect(reply.result).toEqual({ version: version + 1 });
      return version + 1;
    };

    let version = await writeRoot(0, {
      id: "tb-drag",
      type: "row",
      children: [
        {
          id: "p-left",
          type: "block",
          title: "Left Pane",
          size: { weight: 3 },
          content: { terminal: "t7" },
        },
        {
          id: "p-right",
          type: "block",
          title: "Right Pane",
          size: { weight: 1 },
          content: { terminal: rightAddress },
        },
      ],
    });

    local = await startLocalEnvironment({ root, coreSocket: socketPath });
    await page.setViewportSize({ width: 1440, height: 900 });
    const apiProbe = await installApiProbe(page);
    await local.signIn(page);
    await page.goto(local.href);

    const pane = (id: string) => page.locator(`[data-layout-pane="${id}"]`);
    const card = (id: string) => pane(id).locator('[data-slot="pane-card"]');
    const head = (id: string) => pane(id).locator('[data-slot="pane-card-head"]');
    const input = (id: string) => pane(id).getByRole("textbox", { name: "Terminal input" });
    const editRequests = async () =>
      (await apiProbe.requests()).filter(({ path }) => path.endsWith("/api/layout/edit")).length;

    await waitForScene(page, { until: "interactive", target: pane("p-left") });
    await expect(pane("p-right")).toBeVisible();

    // Hovering a draggable header reveals the grip; clicking < 4px focuses the pane without starting a drag.
    const rightHeadBox = await head("p-right").boundingBox();
    if (!rightHeadBox) throw new Error("Right pane header not visible");
    await page.mouse.move(rightHeadBox.x + 80, rightHeadBox.y + rightHeadBox.height / 2);
    await expect(pane("p-right").locator('[data-slot="pane-drag-grip"]')).toHaveCSS("opacity", "1");

    // Click right pane title (< 4px travel): focuses right pane without triggering drag or layout edit.
    const editsBeforeClick = await editRequests();
    await page.mouse.down();
    await page.mouse.move(rightHeadBox.x + 82, rightHeadBox.y + rightHeadBox.height / 2);
    await expect(page.locator('[data-slot="pane-drag-ghost"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="pane-drop-zone"]')).toHaveCount(0);
    await page.mouse.up();
    await expect(card("p-right")).toHaveAttribute("data-focused", "true");
    await expect(card("p-left")).toHaveAttribute("data-focused", "false");
    expect(await editRequests()).toBe(editsBeforeClick);

    // Clicking the pane menu button never starts a drag and opens the menu.
    const menuBtn = pane("p-right").locator("[data-pane-menu]");
    await menuBtn.click();
    await expect(page.getByRole("menuitem", { name: /Zoom pane/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menuitem", { name: /Zoom pane/ })).toHaveCount(0);

    // Focus left pane terminal input, prove live PTY delivery, and tag DOM + mount counts.
    await pane("p-left").locator("canvas").first().click();
    await expect(input("p-left")).toBeFocused();
    await expect(card("p-left")).toHaveAttribute("data-focused", "true");
    await expect(card("p-right")).toHaveAttribute("data-focused", "false");
    await page.keyboard.type("a");
    await expect.poll(async () => (await probe()).keys).toBe("61");
    await markPanes(page, ["p-left", "p-right"]);
    const leftMounts = await mountCount(page, "t7");
    const rightMounts = await mountCount(page, rightAddress);
    expect(leftMounts).toBeGreaterThan(0);
    expect(rightMounts).toBeGreaterThan(0);

    // Drag the UNFOCUSED right pane onto the center of the left pane: focus must stay on left pane.
    const leftBoxBefore = await pane("p-left").boundingBox();
    const rightBoxBefore = await pane("p-right").boundingBox();
    const rightTitleBox = await head("p-right").boundingBox();
    if (!leftBoxBefore || !rightBoxBefore || !rightTitleBox) {
      throw new Error("Pane geometry unavailable before drag");
    }
    expect(leftBoxBefore.x).toBeLessThan(rightBoxBefore.x);

    const startX = rightTitleBox.x + 80;
    const startY = rightTitleBox.y + rightTitleBox.height / 2;
    const targetX = leftBoxBefore.x + leftBoxBefore.width / 2;
    const targetY = leftBoxBefore.y + leftBoxBefore.height / 2;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(targetX, targetY, { steps: 10 });

    // Visual indicators during drag: ghost label, swap drop zone, global grabbing cursor, unchanged focus.
    await expect(page.locator('[data-slot="pane-drag-ghost"]')).toBeVisible();
    await expect(page.locator('[data-slot="pane-drag-ghost"]')).toContainText("Right Pane");
    await expect(
      page.locator('[data-slot="pane-drop-zone"][aria-label="Swap with this pane"]'),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-pane-dragging", "");
    await expect(pane("p-right").locator('[data-slot="pane-drag-grip"]')).toHaveCSS("opacity", "0");
    await expect(card("p-left")).toHaveAttribute("data-focused", "true");
    await expect(card("p-right")).toHaveAttribute("data-focused", "false");

    // Drop to swap.
    await page.mouse.up();
    await expect(page.locator('[data-slot="pane-drag-ghost"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="pane-drop-zone"]')).toHaveCount(0);
    await expect(page.locator("html")).not.toHaveAttribute("data-pane-dragging", "");

    // Core layout document updates once: swapped order, same block IDs, weights stayed at [3, 1].
    version += 1;
    await expect.poll(async () => (await readDocument(socketPath)).version).toBe(version);
    const afterSwap = await readDocument(socketPath);
    const children = afterSwap.value?.spaces[0]?.tabs[0]?.root.children ?? [];
    expect(children.map(({ id }) => id)).toEqual(["p-right", "p-left"]);
    expect(children.map(({ size }) => size?.weight)).toEqual([3, 1]);
    expect(children.map(({ content }) => content?.terminal)).toEqual([rightAddress, "t7"]);

    // Browser boxes swapped horizontally (p-right is now on the left, p-left on the right).
    await expect
      .poll(async () => {
        const left = await pane("p-left").boundingBox();
        const right = await pane("p-right").boundingBox();
        return Boolean(left && right && right.x < left.x);
      })
      .toBe(true);

    // Zero DOM remount, zero terminal reconnect, focus unchanged on p-left, and next key reaches t7 PTY.
    expect(await checkMarked(page, ["p-left", "p-right"])).toEqual([true, true]);
    expect(await mountCount(page, "t7")).toBe(leftMounts);
    expect(await mountCount(page, rightAddress)).toBe(rightMounts);
    await expect(card("p-left")).toHaveAttribute("data-focused", "true");
    await expect(card("p-right")).toHaveAttribute("data-focused", "false");
    await expect(input("p-left")).toBeFocused();
    await page.keyboard.type("b");
    await expect.poll(async () => (await probe()).keys).toBe("6162");

    // Esc cancels an active drag without writing layout or sending Escape (0x1b) to the focused terminal.
    const editsBeforeCancel = await editRequests();
    const leftHeadNow = await head("p-left").boundingBox();
    const rightBoxNow = await pane("p-right").boundingBox();
    if (!leftHeadNow || !rightBoxNow) throw new Error("Pane geometry unavailable after swap");

    await page.mouse.move(leftHeadNow.x + 80, leftHeadNow.y + leftHeadNow.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      rightBoxNow.x + rightBoxNow.width / 2,
      rightBoxNow.y + rightBoxNow.height / 2,
      { steps: 8 },
    );
    await expect(page.locator('[data-slot="pane-drag-ghost"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(page.locator('[data-slot="pane-drag-ghost"]')).toHaveCount(0);
    await expect(page.locator("html")).not.toHaveAttribute("data-pane-dragging", "");
    expect((await readDocument(socketPath)).version).toBe(version);
    expect(await editRequests()).toBe(editsBeforeCancel);
    expect((await probe()).keys).toBe("6162");

    // Dropping on self does not write layout.
    await page.mouse.move(leftHeadNow.x + 80, leftHeadNow.y + leftHeadNow.height / 2);
    await page.mouse.down();
    await page.mouse.move(leftHeadNow.x + 120, leftHeadNow.y + 80, { steps: 6 });
    await expect(page.locator('[data-slot="pane-drag-ghost"]')).toBeVisible();
    await expect(page.locator('[data-slot="pane-drop-zone"]')).toHaveCount(0);
    await page.mouse.up();
    expect((await readDocument(socketPath)).version).toBe(version);
    expect(await editRequests()).toBe(editsBeforeCancel);

    // Zoomed pane hides grip and cannot be dragged.
    await pane("p-left").locator("[data-pane-menu]").click();
    await page.getByRole("menuitem", { name: /Zoom pane/ }).click();
    await expect(pane("p-left").locator('[data-slot="pane-drag-grip"]')).toHaveCount(0);
    await expect(head("p-left")).not.toHaveAttribute("data-draggable", "true");
    const zoomedHead = await head("p-left").boundingBox();
    if (!zoomedHead) throw new Error("Zoomed header unavailable");
    await page.mouse.move(zoomedHead.x + 80, zoomedHead.y + zoomedHead.height / 2);
    await page.mouse.down();
    await page.mouse.move(zoomedHead.x + 200, zoomedHead.y + 120, { steps: 6 });
    await expect(page.locator('[data-slot="pane-drag-ghost"]')).toHaveCount(0);
    await page.mouse.up();

    // Restore split, then collapse to a single pane: grip hidden and dragging disabled.
    await pane("p-left").locator("[data-pane-menu]").click();
    await page.getByRole("menuitem", { name: /Restore split/ }).click();
    await expect(pane("p-left").locator('[data-slot="pane-drag-grip"]')).toHaveCount(1);

    version = await writeRoot(version, {
      id: "p-left",
      type: "block",
      title: "Left Pane",
      content: { terminal: "t7" },
    });
    await expect(pane("p-right")).toHaveCount(0);
    await expect(pane("p-left").locator('[data-slot="pane-drag-grip"]')).toHaveCount(0);
    await expect(head("p-left")).not.toHaveAttribute("data-draggable", "true");
    const singleHead = await head("p-left").boundingBox();
    if (!singleHead) throw new Error("Single pane header unavailable");
    await page.mouse.move(singleHead.x + 80, singleHead.y + singleHead.height / 2);
    await page.mouse.down();
    await page.mouse.move(singleHead.x + 200, singleHead.y + 120, { steps: 6 });
    await expect(page.locator('[data-slot="pane-drag-ghost"]')).toHaveCount(0);
    await page.mouse.up();
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("pane title bar drag inserts onto pane edges and layout outer edges without single-child groups or terminal reconnect", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-pane-drag-edges-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "drag-edge-left", undefined, {
      extraTerminals: ["drag-edge-mid", "drag-edge-right"],
    });
    const { probe, socketPath } = core;
    const [midAddress, rightAddress] = core.extraAddresses;
    if (!midAddress || !rightAddress) throw new Error("Missing extra terminal addresses");

    const reply = await layoutRpc(socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-edge",
            name: "EdgeDrag",
            folder: "",
            tabs: [
              {
                id: "tb-edge",
                name: "Main",
                root: {
                  id: "tb-edge",
                  type: "row",
                  children: [
                    {
                      id: "p-left",
                      type: "block",
                      title: "Left Pane",
                      size: { weight: 2 },
                      content: { terminal: "t7" },
                    },
                    {
                      id: "p-mid",
                      type: "block",
                      title: "Middle Pane",
                      size: { weight: 2 },
                      content: { terminal: midAddress },
                    },
                    {
                      id: "p-right",
                      type: "block",
                      title: "Right Pane",
                      size: { weight: 2 },
                      content: { terminal: rightAddress },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    expect(reply.result).toEqual({ version: 1 });
    let version = 1;

    local = await startLocalEnvironment({ root, coreSocket: socketPath });
    await page.setViewportSize({ width: 1440, height: 900 });
    await local.signIn(page);
    await page.goto(local.href);

    const pane = (id: string) => page.locator(`[data-layout-pane="${id}"]`);
    const head = (id: string) => pane(id).locator('[data-slot="pane-card-head"]');
    const input = (id: string) => pane(id).getByRole("textbox", { name: "Terminal input" });
    const dropZone = page.locator('[data-slot="pane-drop-zone"]');

    await waitForScene(page, { until: "interactive", target: pane("p-left") });
    await expect(pane("p-mid")).toBeVisible();
    await expect(pane("p-right")).toBeVisible();

    // Focus p-left, prove live PTY delivery, and tag all 3 panes to catch any remount or reconnect.
    await pane("p-left").locator("canvas").first().click();
    await expect(input("p-left")).toBeFocused();
    await page.keyboard.type("a");
    await expect.poll(async () => (await probe()).keys).toBe("61");
    await markPanes(page, ["p-left", "p-mid", "p-right"]);
    const leftMounts = await mountCount(page, "t7");
    const midMounts = await mountCount(page, midAddress);
    const rightMounts = await mountCount(page, rightAddress);

    // 1. Different-direction edge insert: drag p-right onto p-mid's bottom 25% strip (clear of 24px outer edge).
    const rightHead = await head("p-right").boundingBox();
    const midBox = await pane("p-mid").boundingBox();
    if (!rightHead || !midBox) throw new Error("Pane geometry unavailable before bottom-edge drag");
    await page.mouse.move(rightHead.x + 80, rightHead.y + rightHead.height / 2);
    await page.mouse.down();
    await page.mouse.move(midBox.x + midBox.width / 2, midBox.y + midBox.height - 60, {
      steps: 10,
    });
    const bottomZone = page.locator('[data-slot="pane-drop-zone"][data-zone="bottom"]');
    await expect(bottomZone).toBeVisible();
    await expect(bottomZone).toHaveAttribute("aria-label", "Drop below this pane");
    await expect(bottomZone).not.toHaveAttribute("data-outer", /.+/);
    await expect(dropZone).toHaveCount(1);
    await page.mouse.up();

    version += 1;
    await expect.poll(async () => (await readDocument(socketPath)).version).toBe(version);
    const afterBottom = (await readDocument(socketPath)).value?.spaces[0]?.tabs[0]?.root;
    if (!afterBottom) throw new Error("Missing tab root after bottom-edge drop");
    expect(afterBottom.type).toBe("row");
    expect(afterBottom.children?.length).toBe(2);
    expect(afterBottom.children?.[0]?.id).toBe("p-left");
    expect(afterBottom.children?.[1]?.type).toBe("column");
    expect(afterBottom.children?.[1]?.children?.map(({ id }) => id)).toEqual(["p-mid", "p-right"]);
    expect(singleChildGroups(afterBottom)).toEqual([]);

    // Wait for browser geometry to reflect stacked p-mid above p-right.
    await expect
      .poll(async () => {
        const mid = await pane("p-mid").boundingBox();
        const right = await pane("p-right").boundingBox();
        return Boolean(mid && right && mid.y < right.y);
      })
      .toBe(true);

    // 2. Same-direction edge insert + source parent collapse: drag p-right onto p-left's right 25% strip.
    const rightHead2 = await head("p-right").boundingBox();
    const leftBox2 = await pane("p-left").boundingBox();
    if (!rightHead2 || !leftBox2) {
      throw new Error("Pane geometry unavailable before right-edge drag");
    }
    await page.mouse.move(rightHead2.x + 80, rightHead2.y + rightHead2.height / 2);
    await page.mouse.down();
    await page.mouse.move(leftBox2.x + leftBox2.width - 40, leftBox2.y + leftBox2.height / 2, {
      steps: 10,
    });
    const rightZone = page.locator('[data-slot="pane-drop-zone"][data-zone="right"]');
    await expect(rightZone).toBeVisible();
    await expect(rightZone).toHaveAttribute("aria-label", "Drop to the right of this pane");
    await expect(dropZone).toHaveCount(1);
    await page.mouse.up();

    version += 1;
    await expect.poll(async () => (await readDocument(socketPath)).version).toBe(version);
    const afterSibling = (await readDocument(socketPath)).value?.spaces[0]?.tabs[0]?.root;
    if (!afterSibling) throw new Error("Missing tab root after sibling drop");
    expect(afterSibling.type).toBe("row");
    expect(afterSibling.children?.map(({ id }) => id)).toEqual(["p-left", "p-right", "p-mid"]);
    expect(afterSibling.children?.map(({ size }) => size?.weight)).toEqual([1, 1, 2]);
    expect(singleChildGroups(afterSibling)).toEqual([]);

    // 3. Layout outer edge insert: drag p-mid into the top 24px outer edge strip of the layout.
    await expect
      .poll(async () => {
        const mid = await pane("p-mid").boundingBox();
        const right = await pane("p-right").boundingBox();
        return Boolean(mid && right && right.x < mid.x);
      })
      .toBe(true);
    const midHead3 = await head("p-mid").boundingBox();
    const leftBox3 = await pane("p-left").boundingBox();
    if (!midHead3 || !leftBox3) throw new Error("Pane geometry unavailable before outer-edge drag");
    await page.mouse.move(midHead3.x + 80, midHead3.y + midHead3.height / 2);
    await page.mouse.down();
    await page.mouse.move(leftBox3.x + leftBox3.width / 2, leftBox3.y + 8, { steps: 10 });
    const outerZone = page.locator('[data-slot="pane-drop-zone"][data-outer="top"]');
    await expect(outerZone).toBeVisible();
    await expect(outerZone).toHaveAttribute(
      "aria-label",
      "Drop as a full-width row above the layout",
    );
    await expect(outerZone).toHaveAttribute("data-zone", "top");
    await expect(outerZone).toHaveCSS("border-radius", "0px");
    await expect(dropZone).toHaveCount(1);
    await page.mouse.up();

    version += 1;
    await expect.poll(async () => (await readDocument(socketPath)).version).toBe(version);
    const afterOuter = (await readDocument(socketPath)).value?.spaces[0]?.tabs[0]?.root;
    if (!afterOuter) throw new Error("Missing tab root after outer-edge drop");
    expect(afterOuter.type).toBe("column");
    expect(afterOuter.children?.length).toBe(2);
    expect(afterOuter.children?.[0]?.id).toBe("p-mid");
    expect(afterOuter.children?.[1]?.type).toBe("row");
    expect(afterOuter.children?.[1]?.children?.map(({ id }) => id)).toEqual(["p-left", "p-right"]);
    expect(singleChildGroups(afterOuter)).toEqual([]);

    // Verify p-mid visually spans full width above p-left and p-right.
    await expect
      .poll(async () => {
        const mid = await pane("p-mid").boundingBox();
        const left = await pane("p-left").boundingBox();
        const right = await pane("p-right").boundingBox();
        return Boolean(
          mid && left && right && mid.y < left.y && mid.width > left.width + right.width * 0.8,
        );
      })
      .toBe(true);

    // Zero DOM remount, zero terminal reconnect, focus stayed on p-left, and PTY still receives keys.
    expect(await checkMarked(page, ["p-left", "p-mid", "p-right"])).toEqual([true, true, true]);
    expect(await mountCount(page, "t7")).toBe(leftMounts);
    expect(await mountCount(page, midAddress)).toBe(midMounts);
    expect(await mountCount(page, rightAddress)).toBe(rightMounts);
    await expect(input("p-left")).toBeFocused();
    await page.keyboard.type("b");
    await expect.poll(async () => (await probe()).keys).toBe("6162");
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("controller drag-rearrange with FLIP animation resizes PTY exactly once on settle (SIGO-439)", async ({
  page,
}) => {
  test.skip(
    !process.env.SIGO_TEST_HC,
    "Real isolated herdr-core (SIGO_TEST_HC) is required for PTY SIGWINCH probe counting",
  );
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-pane-drag-probe-ctrl-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "drag-probe-left", undefined, {
      extraTerminals: ["drag-probe-mid", "drag-probe-right"],
    });
    const { probe, socketPath } = core;
    const [midAddress, rightAddress] = core.extraAddresses;
    if (!midAddress || !rightAddress) throw new Error("Missing extra terminal addresses");

    const reply = await layoutRpc(socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-probe",
            name: "ProbeCtrl",
            folder: "",
            tabs: [
              {
                id: "tb-probe",
                name: "Main",
                root: {
                  id: "tb-probe",
                  type: "row",
                  children: [
                    {
                      id: "p-left",
                      type: "block",
                      title: "Probe Pane",
                      size: { weight: 2 },
                      content: { terminal: "t7" },
                    },
                    {
                      id: "p-mid",
                      type: "block",
                      title: "Middle Pane",
                      size: { weight: 2 },
                      content: { terminal: midAddress },
                    },
                    {
                      id: "p-right",
                      type: "block",
                      title: "Right Pane",
                      size: { weight: 2 },
                      content: { terminal: rightAddress },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    expect(reply.result).toEqual({ version: 1 });

    // Enable real FLIP animations (playwright.config.ts defaults to reducedMotion: "reduce").
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.setViewportSize({ width: 1440, height: 900 });
    local = await startLocalEnvironment({ root, coreSocket: socketPath });
    await local.signIn(page);
    await page.goto(local.href);

    const pane = (id: string) => page.locator(`[data-layout-pane="${id}"]`);
    const head = (id: string) => pane(id).locator('[data-slot="pane-card-head"]');
    const input = (id: string) => pane(id).getByRole("textbox", { name: "Terminal input" });

    await waitForScene(page, { until: "interactive", target: pane("p-left") });
    await expect(pane("p-mid")).toBeVisible();
    await expect(pane("p-right")).toBeVisible();

    // Ensure this workbench holds control of t7 and its initial PTY size has settled.
    await pane("p-left").locator("canvas").first().click();
    await expect(input("p-left")).toBeFocused();
    await page.keyboard.type("a");
    await expect.poll(async () => (await probe()).keys).toBe("61");
    await expect
      .poll(async () => {
        const reading = await probe();
        const label = await pane("p-left").locator('[data-slot="pane-grid"]').textContent();
        return label === `${reading.grid[0]}×${reading.grid[1]}`;
      })
      .toBe(true);

    const before = await probe();
    expect(before.pid).toBeDefined();
    expect(before.winches).toBeDefined();
    const beforeWinches = before.winches!;

    // Drag p-right onto the top outer edge: p-left changes from 1/3 width x full height to 1/2 width x 1/2 height.
    const rightHead = await head("p-right").boundingBox();
    const leftBox = await pane("p-left").boundingBox();
    if (!rightHead || !leftBox) throw new Error("Pane geometry unavailable before drag");

    await page.mouse.move(rightHead.x + 80, rightHead.y + rightHead.height / 2);
    await page.mouse.down();
    await page.mouse.move(leftBox.x + leftBox.width / 2, leftBox.y + 8, { steps: 10 });
    await expect(page.locator('[data-slot="pane-drop-zone"][data-outer="top"]')).toBeVisible();
    await page.mouse.up();

    // Layout document updates to column([p-right, row([p-left, p-mid])]).
    await expect.poll(async () => (await readDocument(socketPath)).version).toBe(2);

    // Wait for the 300ms FLIP animation to settle and the single final PTY resize to land.
    await expect
      .poll(async () => {
        const reading = await probe();
        return reading.grid[0] > before.grid[0] && reading.grid[1] < before.grid[1];
      })
      .toBe(true);
    // Allow a brief post-settle window to verify no secondary SIGWINCH burst follows.
    await page.waitForTimeout(250);

    const after = await probe();
    expect(after.pid).toBe(before.pid);
    expect(after.grid[0]).toBeGreaterThan(before.grid[0]);
    expect(after.grid[1]).toBeLessThan(before.grid[1]);
    expect(after.winches).toBe(beforeWinches + 1);
    expect(after.winchGrids?.at(-1)).toBe(`${after.grid[0]}x${after.grid[1]}`);
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("observing device drag-rearrange updates layout document with zero PTY resize (SIGO-439)", async ({
  page,
  browser,
}) => {
  test.skip(
    !process.env.SIGO_TEST_HC,
    "Real isolated herdr-core (SIGO_TEST_HC) is required for PTY SIGWINCH probe counting",
  );
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-pane-drag-probe-obs-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  let controllerPage: Page | undefined;
  try {
    core = await startCore(join(root, "core"), "drag-obs-left", undefined, {
      extraTerminals: ["drag-obs-mid", "drag-obs-right"],
    });
    const { probe, socketPath } = core;
    const [midAddress, rightAddress] = core.extraAddresses;
    if (!midAddress || !rightAddress) throw new Error("Missing extra terminal addresses");

    const reply = await layoutRpc(socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-obs",
            name: "ProbeObs",
            folder: "",
            tabs: [
              {
                id: "tb-obs",
                name: "Main",
                root: {
                  id: "tb-obs",
                  type: "row",
                  children: [
                    {
                      id: "p-left",
                      type: "block",
                      title: "Probe Pane",
                      size: { weight: 2 },
                      content: { terminal: "t7" },
                    },
                    {
                      id: "p-mid",
                      type: "block",
                      title: "Middle Pane",
                      size: { weight: 2 },
                      content: { terminal: midAddress },
                    },
                    {
                      id: "p-right",
                      type: "block",
                      title: "Right Pane",
                      size: { weight: 2 },
                      content: { terminal: rightAddress },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    expect(reply.result).toEqual({ version: 1 });

    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.setViewportSize({ width: 1440, height: 900 });
    local = await startLocalEnvironment({ root, coreSocket: socketPath });
    await local.signIn(page);
    await page.goto(local.href);

    const pane = (id: string) => page.locator(`[data-layout-pane="${id}"]`);
    const head = (id: string) => pane(id).locator('[data-slot="pane-card-head"]');

    await waitForScene(page, { until: "interactive", target: pane("p-left") });
    await expect(pane("p-mid")).toBeVisible();
    await expect(pane("p-right")).toBeVisible();

    // Locate coreId via the local owner directory so a second independent client can focus the pinned probe.
    const owner = await local.owner();
    const dirReply = await owner("/api/terminals", {});
    expect(dirReply.status).toBe(200);
    const directory = terminalDirectorySchema.parse(await dirReply.json());
    const coreId = directory.cores.find(({ terminals }) =>
      terminals.some(({ address }) => address === "t7"),
    )?.coreId;
    if (!coreId) throw new Error("Missing coreId for probe terminal t7");

    // An independent client focuses the probe pane from a smaller viewport and takes control.
    controllerPage = await browser.newPage({ viewport: { width: 640, height: 720 } });
    await local.signIn(controllerPage);
    await controllerPage.goto(
      `${local.origin}/computers/${local.environmentId}/terminals/${coreId}/t7`,
    );
    await expect(controllerPage).toHaveURL((url) => !url.pathname.includes("/terminals/"));
    const controller = controllerPage.locator('[data-layout-pane="p-left"]');
    await expect(controller.locator("textarea")).toBeFocused();
    await controller.locator("textarea").press("q");
    await expect
      .poll(
        async () =>
          (await localTakes(controllerPage!)).filter(({ address }) => address === "t7").length,
      )
      .toBeGreaterThan(0);
    await expect(pane("p-left").locator('[data-slot="pane-other-input"]')).toContainText(
      "just typed",
    );
    const controllerTake = (await localTakes(controllerPage)).findLast(
      ({ address }) => address === "t7",
    )!;
    await expect
      .poll(async () => (await probe()).grid)
      .toEqual([controllerTake.cols, controllerTake.rows]);

    const before = await probe();
    expect(before.winches).toBeDefined();
    const beforeWinches = before.winches!;

    // Rearrange panes on the Observing workbench: layout updates, FLIP animates, and PTY receives ZERO SIGWINCH.
    const rightHead = await head("p-right").boundingBox();
    const leftBox = await pane("p-left").boundingBox();
    if (!rightHead || !leftBox) throw new Error("Pane geometry unavailable before observing drag");

    await page.mouse.move(rightHead.x + 80, rightHead.y + rightHead.height / 2);
    await page.mouse.down();
    await page.mouse.move(leftBox.x + leftBox.width / 2, leftBox.y + 8, { steps: 10 });
    await expect(page.locator('[data-slot="pane-drop-zone"][data-outer="top"]')).toBeVisible();
    await page.mouse.up();

    await expect.poll(async () => (await readDocument(socketPath)).version).toBe(2);
    const afterDoc = (await readDocument(socketPath)).value?.spaces[0]?.tabs[0]?.root;
    expect(afterDoc?.type).toBe("column");
    expect(afterDoc?.children?.[0]?.id).toBe("p-right");

    // Wait for FLIP settle on the Observing workbench and verify zero PTY resize occurred.
    await expect
      .poll(async () => {
        const right = await pane("p-right").boundingBox();
        const left = await pane("p-left").boundingBox();
        return Boolean(right && left && right.y < left.y && right.width > left.width * 1.5);
      })
      .toBe(true);
    await page.waitForTimeout(450);

    const after = await probe();
    expect(after.pid).toBe(before.pid);
    expect(after.winches).toBe(beforeWinches);
    expect(after.grid).toEqual(before.grid);
  } finally {
    await cleanUp(
      () => controllerPage?.close(),
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("reduced motion drag-rearrange cross-fades zones and settles immediately without positional interpolation (SIGO-439)", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-pane-drag-reduced-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "drag-rm-left", undefined, {
      extraTerminals: ["drag-rm-right"],
    });
    const { probe, socketPath } = core;
    const [rightAddress] = core.extraAddresses;
    if (!rightAddress) throw new Error("Missing second terminal address");

    const reply = await layoutRpc(socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-rm",
            name: "ReducedMotion",
            folder: "",
            tabs: [
              {
                id: "tb-rm",
                name: "Main",
                root: {
                  id: "tb-rm",
                  type: "row",
                  children: [
                    {
                      id: "p-left",
                      type: "block",
                      title: "Left Pane",
                      size: { weight: 3 },
                      content: { terminal: "t7" },
                    },
                    {
                      id: "p-right",
                      type: "block",
                      title: "Right Pane",
                      size: { weight: 1 },
                      content: { terminal: rightAddress },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    expect(reply.result).toEqual({ version: 1 });

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    local = await startLocalEnvironment({ root, coreSocket: socketPath });
    await local.signIn(page);
    await page.goto(local.href);

    const pane = (id: string) => page.locator(`[data-layout-pane="${id}"]`);
    const head = (id: string) => pane(id).locator('[data-slot="pane-card-head"]');

    await waitForScene(page, { until: "interactive", target: pane("p-left") });
    await expect(pane("p-right")).toBeVisible();
    await pane("p-left").locator("canvas").first().click();
    await page.keyboard.type("a");
    await expect.poll(async () => (await probe()).keys).toBe("61");
    await markPanes(page, ["p-left", "p-right"]);

    const before = await probe();
    const beforeGridLabel = await pane("p-left").locator('[data-slot="pane-grid"]').textContent();
    const leftBoxBefore = await pane("p-left").boundingBox();
    const rightBoxBefore = await pane("p-right").boundingBox();
    const rightHead = await head("p-right").boundingBox();
    if (!leftBoxBefore || !rightBoxBefore || !rightHead) {
      throw new Error("Pane geometry unavailable before reduced-motion drag");
    }

    // Drag across top edge -> center swap (verifies overlay cross-fade transitions cleanly under reduced motion), then drop.
    await page.mouse.move(rightHead.x + 80, rightHead.y + rightHead.height / 2);
    await page.mouse.down();
    await page.mouse.move(leftBoxBefore.x + leftBoxBefore.width / 2, leftBoxBefore.y + 40, {
      steps: 8,
    });
    await expect(
      page.locator('[data-slot="pane-drop-zone"][aria-label="Drop above this pane"]'),
    ).toBeVisible();
    await page.mouse.move(
      leftBoxBefore.x + leftBoxBefore.width / 2,
      leftBoxBefore.y + leftBoxBefore.height / 2,
      { steps: 8 },
    );
    await expect(
      page.locator('[data-slot="pane-drop-zone"][aria-label="Swap with this pane"]'),
    ).toBeVisible();
    await page.mouse.up();

    // Under reduced motion, pane rects snap immediately to their swapped positions with zero remount.
    await expect
      .poll(async () => {
        const left = await pane("p-left").boundingBox();
        const right = await pane("p-right").boundingBox();
        return Boolean(
          left &&
          right &&
          Math.abs(right.x - leftBoxBefore.x) < 2 &&
          Math.abs(left.x - rightBoxBefore.x) < 2 &&
          Math.abs(right.width - leftBoxBefore.width) < 2 &&
          Math.abs(left.width - rightBoxBefore.width) < 2,
        );
      })
      .toBe(true);
    await expect.poll(async () => (await readDocument(socketPath)).version).toBe(2);
    expect(await checkMarked(page, ["p-left", "p-right"])).toEqual([true, true]);
    await expect
      .poll(() => pane("p-left").locator('[data-slot="pane-grid"]').textContent())
      .not.toBe(beforeGridLabel);

    if (before.winches !== undefined) {
      await expect.poll(async () => (await probe()).grid[0]).toBeLessThan(before.grid[0]);
      await page.waitForTimeout(150);
      const after = await probe();
      expect(after.winches).toBe(before.winches + 1);
    }
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
