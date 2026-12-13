// Foreground echo-pane focus, PTY echo proof, key stages, and CJK/IME verification.
import type { Page } from "@playwright/test";

import { summarizeLatencies, type LatencySummary } from "../../key-to-pixel/stats.ts";
import {
  FOREGROUND_CJK_PROBE_TOKEN,
  verifyForegroundCjkOutput,
  type ForegroundCjkCheckResult,
} from "../workloads.ts";
import { resetInPageStageProbe } from "./stage.ts";

export interface ImeProbeRecord {
  sawStart: boolean;
  updateValues: string[];
  sawEnd: boolean;
  endData: string;
  cleanup?: () => void;
}

interface ProbeGlobal {
  __sigoWb94StageProbe?: {
    submits: {
      at: number;
      submitCallMs: number;
      gpuDoneAt?: number;
      gpuMs?: number;
    }[];
  };
  __sigoWb94ImeProbe?: ImeProbeRecord;
  sigoTerminalScreen?: {
    screenText?: (canvas: Element) => unknown;
  };
}

export async function readEchoFocusState(page: Page, echoPaneId: string) {
  return page.evaluate((paneId) => {
    const active = document.activeElement;
    const label = active?.getAttribute("aria-label") ?? "";
    const inPane = active?.closest("[data-layout-pane]")?.getAttribute("data-layout-pane") ?? "";
    return {
      ok: active instanceof HTMLTextAreaElement && label === "Terminal input" && inPane === paneId,
      element: active
        ? `${active.tagName.toLowerCase()}[aria-label="${label}"] in pane "${inPane}"`
        : "none",
    };
  }, echoPaneId);
}

/** Click the foreground echo pane canvas and verify DOM focus lands on its `Terminal input` textarea. */
export async function focusEchoPaneInput(page: Page, echoPaneId: string): Promise<void> {
  const echoCanvas = page
    .locator(
      `.workbench-tree:not([hidden]):not([data-layer-hidden] *) [data-layout-pane="${echoPaneId}"] .terminal-viewport canvas`,
    )
    .first();
  await echoCanvas.waitFor({ state: "visible", timeout: 15_000 });
  await echoCanvas.click();
  await page.waitForTimeout(120);
  const state = await readEchoFocusState(page, echoPaneId);
  if (!state.ok) {
    throw new Error(`Foreground echo pane input did not receive DOM focus: ${state.element}`);
  }
}

/** Send one probe key through Playwright keyboard input and confirm the isolated PTY shell echoes it. */
export async function proveEchoPtyPath(
  page: Page,
  echoPaneId: string,
  readEchoPty: () => string,
): Promise<void> {
  await focusEchoPaneInput(page, echoPaneId);
  await page.keyboard.press("q");
  const deadline = Date.now() + 5_000;
  while (true) {
    const tail = readEchoPty().trimEnd().split("\n").at(-1) ?? "";
    if (tail.endsWith("q")) break;
    if (Date.now() >= deadline) {
      throw new Error("Probe keystroke did not echo through the isolated foreground PTY.");
    }
    await page.waitForTimeout(80);
  }
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(180);
}

/** Measure in-page `keydown -> GPUQueue.submit -> GPU done -> next rAF` latencies on the foreground echo pane. */
export async function measureForegroundKeyStages(
  page: Page,
  echoPaneId: string,
  samples: number,
): Promise<{
  readonly samplesAttempted: number;
  readonly samplesHit: number;
  readonly keydownToGpuSubmitMs: LatencySummary | null;
  readonly keydownToGpuDoneMs: LatencySummary | null;
  readonly keydownToNextRafMs: LatencySummary | null;
}> {
  if (samples <= 0) {
    return {
      samplesAttempted: 0,
      samplesHit: 0,
      keydownToGpuSubmitMs: null,
      keydownToGpuDoneMs: null,
      keydownToNextRafMs: null,
    };
  }

  await focusEchoPaneInput(page, echoPaneId);
  const toSubmitMs: number[] = [];
  const toGpuDoneMs: number[] = [];
  const toNextRafMs: number[] = [];

  const cdp = await page.context().newCDPSession(page);
  try {
    for (let i = 0; i < samples; i += 1) {
      await resetInPageStageProbe(page);
      const t0 = await page.evaluate(() => performance.now());
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        text: "x",
        key: "x",
        code: "KeyX",
        windowsVirtualKeyCode: 88,
      });
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "x",
        code: "KeyX",
        windowsVirtualKeyCode: 88,
      });

      const deadline = Date.now() + 600;
      let hit: { at: number; gpuDoneAt: number } | undefined;
      while (Date.now() < deadline) {
        const found = await page.evaluate((since) => {
          const probe = (window as unknown as ProbeGlobal).__sigoWb94StageProbe;
          const match = probe?.submits.find((s) => s.at >= since && s.gpuDoneAt !== undefined);
          return match && match.gpuDoneAt !== undefined
            ? { at: match.at, gpuDoneAt: match.gpuDoneAt }
            : null;
        }, t0);
        if (found) {
          hit = found;
          break;
        }
        await page.waitForTimeout(4);
      }

      if (hit) {
        const rafAt = await page.evaluate(
          () => new Promise<number>((r) => requestAnimationFrame(() => r(performance.now()))),
        );
        toSubmitMs.push(Math.max(0, hit.at - t0));
        toGpuDoneMs.push(Math.max(0, hit.gpuDoneAt - t0));
        toNextRafMs.push(Math.max(0, rafAt - t0));
      }

      await page.keyboard.press("Backspace");
      await page.waitForTimeout(70);
    }
  } finally {
    await cdp.detach().catch(() => {
      // Ignore if session already detached.
    });
  }

  return {
    samplesAttempted: samples,
    samplesHit: toGpuDoneMs.length,
    keydownToGpuSubmitMs: toSubmitMs.length > 0 ? summarizeLatencies(toSubmitMs) : null,
    keydownToGpuDoneMs: toGpuDoneMs.length > 0 ? summarizeLatencies(toGpuDoneMs) : null,
    keydownToNextRafMs: toNextRafMs.length > 0 ? summarizeLatencies(toNextRafMs) : null,
  };
}

/**
 * Verify IME preedit composition (`compositionstart` -> `compositionupdate` -> `compositionend`)
 * withholds uncommitted preedit bytes from the PTY, and committed CJK + ASCII text renders on canvas.
 */
export async function verifyForegroundCjkInteractive(
  page: Page,
  echoPaneId: string,
  readEchoPty: () => string,
): Promise<ForegroundCjkCheckResult> {
  await focusEchoPaneInput(page, echoPaneId);

  const tokenPrefix = "SIGO458_CJK_";
  const committedCjk = FOREGROUND_CJK_PROBE_TOKEN.slice(tokenPrefix.length);
  const preeditOnly = "zhongwen_preedit_uncommitted";

  await page.evaluate(() => {
    const g = window as unknown as ProbeGlobal;
    g.__sigoWb94ImeProbe?.cleanup?.();
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) {
      throw new Error("Expected focused terminal input element before IME composition probe.");
    }
    const record: ImeProbeRecord = {
      sawStart: false,
      updateValues: [],
      sawEnd: false,
      endData: "",
    };
    const onStart = () => {
      record.sawStart = true;
    };
    const onUpdate = (event: CompositionEvent) => {
      record.updateValues.push(event.data);
    };
    const onEnd = (event: CompositionEvent) => {
      record.sawEnd = true;
      record.endData = event.data;
    };
    active.addEventListener("compositionstart", onStart);
    active.addEventListener("compositionupdate", onUpdate);
    active.addEventListener("compositionend", onEnd);
    record.cleanup = () => {
      active.removeEventListener("compositionstart", onStart);
      active.removeEventListener("compositionupdate", onUpdate);
      active.removeEventListener("compositionend", onEnd);
    };
    g.__sigoWb94ImeProbe = record;
  });

  let preeditWithheld = false;
  const cdp = await page.context().newCDPSession(page);
  try {
    await page.keyboard.insertText(`echo ${tokenPrefix}`);
    await page.waitForTimeout(80);

    await cdp.send("Input.imeSetComposition", {
      text: preeditOnly,
      selectionStart: preeditOnly.length,
      selectionEnd: preeditOnly.length,
    });
    await page.waitForTimeout(150);
    const ptyDuringPreedit = readEchoPty();
    preeditWithheld = !ptyDuringPreedit.includes(preeditOnly);

    await cdp.send("Input.insertText", { text: committedCjk });
    await page.keyboard.press("Enter");
  } finally {
    await cdp.detach().catch(() => {
      // Ignore if session already detached.
    });
  }

  const imeEvents = await page.evaluate(() => {
    const g = window as unknown as ProbeGlobal;
    const rec = g.__sigoWb94ImeProbe;
    rec?.cleanup?.();
    delete g.__sigoWb94ImeProbe;
    return {
      sawStart: rec?.sawStart ?? false,
      updateValues: rec?.updateValues ?? [],
      sawEnd: rec?.sawEnd ?? false,
      endData: rec?.endData ?? "",
    };
  });

  const deadline = Date.now() + 6_000;
  let ptyText = "";
  while (Date.now() < deadline) {
    ptyText = readEchoPty();
    if (ptyText.includes(FOREGROUND_CJK_PROBE_TOKEN)) break;
    await page.waitForTimeout(80);
  }

  // Wait one frame for parser worker -> SAB -> WebGPU canvas commit.
  await page.waitForTimeout(160);

  const echoCanvas = page
    .locator(
      `.workbench-tree:not([hidden]):not([data-layer-hidden] *) [data-layout-pane="${echoPaneId}"] .terminal-viewport canvas`,
    )
    .first();

  const screenText = await echoCanvas.evaluate(async (canvas) => {
    const g = window as unknown as ProbeGlobal;
    const fn = g.sigoTerminalScreen?.screenText;
    if (typeof fn !== "function") return "";
    const out = await fn(canvas);
    return typeof out === "string" ? out : "";
  });

  await page.keyboard.type("clear");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);

  const imePreeditVerified =
    preeditWithheld &&
    !ptyText.includes(preeditOnly) &&
    imeEvents.sawStart &&
    imeEvents.updateValues.includes(preeditOnly) &&
    imeEvents.sawEnd &&
    imeEvents.endData === committedCjk;

  return verifyForegroundCjkOutput({ ptyText, screenText, imePreeditVerified });
}
