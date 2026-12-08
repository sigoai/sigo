import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildAgentSpinnerScript,
  buildNeighborWorkloadScript,
  computeEffectiveWorkloadRates,
  FOREGROUND_CJK_PROBE_TOKEN,
  readAgentCounterFile,
  verifyForegroundCjkOutput,
  WORKBENCH_94_WORKLOADS,
} from "./workloads.ts";

function readAgentCountSafe(path: string): number {
  return readAgentCounterFile(path);
}

describe("workloads", () => {
  it("computes effective output and OSC title event rates from counter deltas", () => {
    expect(WORKBENCH_94_WORKLOADS).toEqual([
      "idle",
      "neighbor-10hz",
      "agent-title-churn",
      "neighbor-cjk-flood",
    ]);

    const churn = computeEffectiveWorkloadRates({
      elapsedMs: 5_000,
      neighborFramesDelta: 0,
      neighborBytesDelta: 0,
      agentTitleEventsDelta: 250,
    });
    expect(churn.durationSec).toBe(5);
    expect(churn.agentTitleEventsPerSec).toBe(50);
    expect(churn.neighborFramesPerSec).toBe(0);
    expect(churn.neighborBytesPerSec).toBe(0);
    expect(churn.neighborMiBPerSec).toBe(0);

    const flood = computeEffectiveWorkloadRates({
      elapsedMs: 2_000,
      neighborFramesDelta: 160,
      neighborBytesDelta: 10 * 1024 * 1024,
      agentTitleEventsDelta: 0,
    });
    expect(flood.neighborFramesPerSec).toBe(80);
    expect(flood.neighborBytesPerSec).toBe(5 * 1024 * 1024);
    expect(flood.neighborMiBPerSec).toBe(5);
  });

  it("verifies foreground CJK + ASCII mixed token delivery across PTY and renderer screen text", () => {
    expect(
      verifyForegroundCjkOutput({
        ptyText: `prompt% echo ${FOREGROUND_CJK_PROBE_TOKEN}\n${FOREGROUND_CJK_PROBE_TOKEN}\n`,
        screenText: `prompt% echo ${FOREGROUND_CJK_PROBE_TOKEN}\n${FOREGROUND_CJK_PROBE_TOKEN}`,
      }),
    ).toEqual({
      token: FOREGROUND_CJK_PROBE_TOKEN,
      ptyMatched: true,
      screenMatched: true,
      passed: true,
    });

    expect(
      verifyForegroundCjkOutput({
        ptyText: FOREGROUND_CJK_PROBE_TOKEN,
        screenText: "missing wide chars",
      }).passed,
    ).toBe(false);

    expect(
      verifyForegroundCjkOutput({
        ptyText: `prompt% echo ${FOREGROUND_CJK_PROBE_TOKEN}\n${FOREGROUND_CJK_PROBE_TOKEN}\n`,
        screenText: `prompt% echo ${FOREGROUND_CJK_PROBE_TOKEN}\n${FOREGROUND_CJK_PROBE_TOKEN}`,
        imePreeditVerified: true,
      }),
    ).toEqual({
      token: FOREGROUND_CJK_PROBE_TOKEN,
      ptyMatched: true,
      screenMatched: true,
      imePreeditVerified: true,
      passed: true,
    });

    expect(
      verifyForegroundCjkOutput({
        ptyText: FOREGROUND_CJK_PROBE_TOKEN,
        screenText: FOREGROUND_CJK_PROBE_TOKEN,
        imePreeditVerified: false,
      }).passed,
    ).toBe(false);
  });

  it("drives agent OSC 7501 working status + 10 Hz OSC 0 spinner titles via control file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wb94-agent-test-"));
    try {
      const controlPath = join(dir, "mode.txt");
      const counterPath = join(dir, "agent-count.txt");
      const scriptPath = join(dir, "agent.py");
      writeFileSync(controlPath, "churn", "utf8");
      writeFileSync(
        scriptPath,
        buildAgentSpinnerScript({
          controlPath,
          counterPath,
          agentIndex: 1,
          intervalSec: 0.02,
        }),
        "utf8",
      );

      let stdout = "";
      const child = spawn("python3", ["-u", scriptPath], { stdio: ["ignore", "pipe", "pipe"] });
      child.stdout.setEncoding("utf8");
      await new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.stdout.on("data", (chunk: string) => {
          stdout += chunk;
          if (readAgentCountSafe(counterPath) >= 3) resolve();
        });
      });

      writeFileSync(controlPath, "stop", "utf8");
      await new Promise<void>((resolve, reject) => {
        if (child.exitCode === 0) {
          resolve();
          return;
        }
        child.once("error", reject);
        child.once("close", (code) => {
          if (code === 0) resolve();
          else reject(new Error(`agent script exited with ${code}`));
        });
      });

      expect(stdout).toContain("\x1b]7501;state=working:app=claude\x1b\\");
      expect(stdout).toContain("\x1b]0;⠋ Implementing benchmark module 1\x07");
      const emitted = Number(readFileSync(counterPath, "utf8").trim());
      expect(emitted).toBeGreaterThanOrEqual(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("drives neighbor 10 Hz and SGR+CJK flood modes via control file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wb94-neighbor-test-"));
    try {
      const controlPath = join(dir, "mode.txt");
      const counterPath = join(dir, "neighbor-count.json");
      const payloadPath = join(dir, "payload.txt");
      const scriptPath = join(dir, "neighbor.py");
      writeFileSync(controlPath, "10hz", "utf8");
      writeFileSync(payloadPath, "\x1b[38;2;120;180;255m中文_日本語_한국어_ASCII\x1b[0m\n", "utf8");
      writeFileSync(
        scriptPath,
        buildNeighborWorkloadScript({
          controlPath,
          counterPath,
          cjkPayloadPath: payloadPath,
          intervalSec: 0.02,
          floodMiBPerSec: 1,
        }),
        "utf8",
      );

      let stdout = "";
      const child = spawn("python3", ["-u", scriptPath], { stdio: ["ignore", "pipe", "pipe"] });
      child.stdout.setEncoding("utf8");
      let switchedToFlood = false;
      await new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.stdout.on("data", (chunk: string) => {
          stdout += chunk;
          if (!switchedToFlood && stdout.includes("WB94_10HZ_FRAME")) {
            switchedToFlood = true;
            writeFileSync(controlPath, "cjk-flood", "utf8");
          } else if (switchedToFlood && stdout.includes("中文_日本語_한국어_ASCII")) {
            resolve();
          }
        });
      });
      writeFileSync(controlPath, "stop", "utf8");

      await new Promise<void>((resolve, reject) => {
        if (child.exitCode === 0) {
          resolve();
          return;
        }
        child.once("error", reject);
        child.once("close", (code) => {
          if (code === 0) resolve();
          else reject(new Error(`neighbor script exited with ${code}`));
        });
      });

      expect(stdout).toContain("WB94_10HZ_FRAME");
      expect(stdout).toContain("中文_日本語_한국어_ASCII");
      const stats = JSON.parse(readFileSync(counterPath, "utf8")) as {
        frames: number;
        bytes: number;
      };
      expect(stats.frames).toBeGreaterThanOrEqual(2);
      expect(stats.bytes).toBeGreaterThan(50);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
