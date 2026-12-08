import type { Page } from "@playwright/test";

import { captureWorkbench } from "./space-switch-frames.ts";

export type Stamp = {
  phase: string;
  at: number;
  target: string;
  tabId?: string;
  trusted?: boolean;
  generation?: number;
};

export function watchSwitch() {
  const held: (() => void)[] = [];
  Reflect.set(window, "releaseHotReceipt", () => {
    Reflect.set(window, "holdHotReceipt", false);
    for (const run of held.splice(0)) run();
  });
  Reflect.set(window, "heldSceneReceipts", () => held.length);
  const NativeWorker = Worker;
  window.Worker = class extends NativeWorker {
    constructor(...args: ConstructorParameters<typeof Worker>) {
      super(...args);
      this.addEventListener(
        "message",
        (event) => {
          if (
            !event.isTrusted ||
            (!Reflect.get(window, "delayHotReceipt") && !Reflect.get(window, "holdHotReceipt")) ||
            event.data?.kind !== "rendered"
          )
            return;
          event.stopImmediatePropagation();
          const deliver = () => {
            this.dispatchEvent(new MessageEvent("message", { data: event.data }));
          };
          if (Reflect.get(window, "holdHotReceipt")) held.push(deliver);
          else setTimeout(deliver, 200);
        },
        { capture: true },
      );
    }
  };
  const stamps: Stamp[] = [];
  Reflect.set(window, "switchStamps", stamps);
  document.addEventListener(
    "click",
    (event) => {
      const target =
        event.target instanceof Element &&
        event.target.closest<HTMLElement>("[data-space-id]")?.dataset.spaceId;
      if (target)
        stamps.push({
          phase: "click",
          target,
          trusted: event.isTrusted,
          at: performance.timeOrigin + performance.now(),
        });
    },
    true,
  );
  document.addEventListener("sigo:test:scene-timing", (event) => {
    if (event instanceof CustomEvent) stamps.push(event.detail);
  });
  new MutationObserver((records) => {
    for (const record of records) {
      if (
        record.attributeName === "aria-pressed" &&
        record.oldValue === "false" &&
        record.target instanceof HTMLElement &&
        record.target.dataset.spaceId
      ) {
        stamps.push({
          phase: "selected",
          target: record.target.dataset.spaceId,
          at: performance.timeOrigin + performance.now(),
        });
        continue;
      }
      const staged =
        record.type === "attributes" && record.oldValue === null
          ? [record.target]
          : [...record.addedNodes];
      for (const el of staged) {
        if (!(el instanceof HTMLElement)) continue;
        const panel = el.matches(".workspace-tree[data-preparing]")
          ? el
          : el.querySelector<HTMLElement>(".workspace-tree[data-preparing]");
        if (panel)
          stamps.push({
            phase: "prepare",
            target: panel.dataset.sceneSpace ?? "",
            at: performance.timeOrigin + performance.now(),
          });
      }
    }
  }).observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-preparing", "aria-pressed"],
    attributeOldValue: true,
  });
}

export async function switchTo(page: Page, target: string) {
  await page.evaluate(() => {
    (Reflect.get(window, "switchStamps") as Stamp[]).length = 0;
  });
  await page.locator(`[data-slot=space-row][data-space-id="${target}"]`).press("Enter");
  await page
    .waitForFunction(
      (id) =>
        (Reflect.get(window, "switchStamps") as Stamp[]).some(
          (s) => s.target === id && s.phase === "interactive",
        ),
      target,
      { timeout: 15_000 },
    )
    .catch(async (error: unknown) => {
      console.info(
        "交接未完成",
        await page.locator(".workbench-panes").innerText(),
        await page.evaluate(() => Reflect.get(window, "switchStamps")),
      );
      throw error;
    });
  return page.evaluate(() => Reflect.get(window, "switchStamps") as Stamp[]);
}

export async function referenceFrame(page: Page) {
  const stop = await captureWorkbench(page);
  await page.waitForTimeout(200);
  const frame = (await stop()).at(-1);
  if (!frame) throw new Error("没有采到静止的整窗模板");
  return frame.png;
}

export function summarize(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (p: number) => sorted[Math.ceil(p * sorted.length) - 1];
  return { count: sorted.length, p50: at(0.5), p95: at(0.95), max: sorted.at(-1) };
}
