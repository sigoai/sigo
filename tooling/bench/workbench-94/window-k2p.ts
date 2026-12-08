// Background-safe ScreenCaptureKit `key-to-pixel` runner using `SCContentFilter(desktopIndependentWindow:)` (SIGO-458).
// Emits standard `tooling/bench/key-to-pixel/run-file.ts` JSON files without stealing macOS frontmost focus or switching OS IME.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";

import type { Page } from "@playwright/test";
import { z } from "zod";

import { parseRunFile, sampleSchema, type RunFile } from "../key-to-pixel/run-file.ts";

const HERE = import.meta.dirname;
const BIN_CACHE_DIR = resolve(HERE, "../../../.scratch/workbench-94/bin");

const envReplySchema = z.object({
  type: z.literal("env"),
  refreshHz: z.number().positive(),
  display: z.string(),
  window: z.object({ width: z.number().positive(), height: z.number().positive() }),
});

const begunReplySchema = z.object({
  type: z.literal("begun"),
  keyDownAt: z.number().nonnegative(),
  changeCount: z.number().int().nonnegative(),
});

const endedReplySchema = z.object({
  type: z.literal("ended"),
  frames: sampleSchema.shape.frames,
  changeCount: z.number().int().nonnegative(),
});

const quietOrChangedSchema = z.object({
  type: z.enum(["quiet", "changed", "stopped"]),
  nowNs: z.number().nonnegative().optional(),
});

async function ensureWindowK2pBinary(): Promise<string> {
  const sourcePath = join(HERE, "window-k2p.swift");
  const hash = createHash("sha256")
    .update(await readFile(sourcePath))
    .digest("hex")
    .slice(0, 12);
  const binaryPath = join(BIN_CACHE_DIR, `window-k2p-${hash}`);
  if (!existsSync(binaryPath)) {
    await mkdir(BIN_CACHE_DIR, { recursive: true });
    execFileSync("swiftc", ["-O", "-parse-as-library", sourcePath, "-o", binaryPath], {
      stdio: ["ignore", "ignore", "inherit"],
    });
  }
  return binaryPath;
}

export async function runWindowKeyToPixelCapture(params: {
  readonly page: Page;
  readonly mainPid: number;
  readonly roi: string;
  readonly samples: number;
  readonly warmup: number;
  readonly appVersion: string;
  readonly font: string;
  readonly outputJsonPath: string;
  readonly settleMs?: number;
  readonly timeoutMs?: number;
}): Promise<RunFile> {
  const settleMs = params.settleMs ?? 140;
  const timeoutMs = params.timeoutMs ?? 480;
  const binary = await ensureWindowK2pBinary();

  const child = spawn(binary, ["--pid", String(params.mainPid), "--roi", params.roi], {
    stdio: ["pipe", "pipe", "inherit"],
  });

  const rl = createInterface({ input: child.stdout });
  const lineIterator = rl[Symbol.asyncIterator]();

  const nextJsonLine = async (): Promise<unknown> => {
    const step = await lineIterator.next();
    if (step.done || typeof step.value !== "string") {
      throw new Error("window-k2p helper closed stdout unexpectedly.");
    }
    return JSON.parse(step.value) as unknown;
  };

  const sendCmd = (cmd: string): void => {
    child.stdin.write(`${cmd}\n`);
  };

  const cdp = await params.page.context().newCDPSession(params.page);
  try {
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });

    const env = envReplySchema.parse(await nextJsonLine());
    const samples: RunFile["samples"] = [];
    const totalRounds = params.warmup + params.samples;

    for (let index = 0; index < totalRounds; index += 1) {
      sendCmd(`quiet ${settleMs} 0`);
      quietOrChangedSchema.parse(await nextJsonLine());

      sendCmd("begin");
      const begun = begunReplySchema.parse(await nextJsonLine());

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

      await new Promise((r) => setTimeout(r, timeoutMs));

      sendCmd("end");
      const ended = endedReplySchema.parse(await nextJsonLine());

      if (index >= params.warmup) {
        samples.push({
          index: index - params.warmup,
          keyDownAt: begun.keyDownAt,
          frames: ended.frames,
        });
      }

      const beforeEraseCount = ended.changeCount;
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Backspace",
        code: "Backspace",
        windowsVirtualKeyCode: 8,
      });
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Backspace",
        code: "Backspace",
        windowsVirtualKeyCode: 8,
      });

      sendCmd(`wait_change ${beforeEraseCount} 450`);
      const changed = quietOrChangedSchema.parse(await nextJsonLine());
      sendCmd(`quiet ${settleMs} ${changed.nowNs ?? 0}`);
      quietOrChangedSchema.parse(await nextJsonLine());
    }

    sendCmd("stop");
    quietOrChangedSchema.parse(await nextJsonLine());
    child.stdin.end();

    const exitCode = await new Promise<number | null>((resolveClose) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolveClose(child.exitCode);
        return;
      }
      child.once("close", resolveClose);
    });
    if (exitCode !== 0) {
      throw new Error(`window-k2p helper exited with code ${exitCode}.`);
    }

    const run: RunFile = {
      meta: {
        terminal: "sigo",
        appVersion: params.appVersion,
        refreshHz: env.refreshHz,
        display: env.display,
        window: env.window,
        font: params.font,
        command: `window-k2p --pid ${params.mainPid} --roi ${params.roi} --samples ${params.samples} --warmup ${params.warmup}`,
        startedAt: new Date().toISOString(),
      },
      samples,
    };

    const serialized = `${JSON.stringify(run)}\n`;
    await mkdir(dirname(params.outputJsonPath), { recursive: true });
    await writeFile(params.outputJsonPath, serialized, "utf8");
    return parseRunFile(serialized);
  } finally {
    rl.close();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
    }
    await cdp.detach().catch(() => {
      // Ignore if page or CDP session already closed.
    });
  }
}
