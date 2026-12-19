import { describe, expect, it } from "vitest";

import { ALL_GATES, expandGateSelection, parseCliArgs, usageText } from "./cli.ts";

describe("desktop-nsh CLI parser", () => {
  it("expands gate aliases and rejects unknown gates", () => {
    expect(expandGateSelection("all")).toEqual(ALL_GATES);
    expect(expandGateSelection("gate2")).toEqual(["gate2-startup", "gate2-throughput"]);
    expect(expandGateSelection("gate1,gate2,gate9")).toEqual([
      "gate1",
      "gate2-startup",
      "gate2-throughput",
      "gate9",
    ]);
    expect(() => expandGateSelection("gate1,gate99")).toThrow(/Unknown gate "gate99"/);
  });

  it("parses dry-run, dp088, and release mode flags cleanly", () => {
    const parsed = parseCliArgs([
      "--dry-run",
      "--gates",
      "gate1,gate5,gate9",
      "--mode",
      "release",
      "--dp088",
      "--max-load",
      "3.5",
      "--no-display-lock",
    ]);
    expect(parsed.dryRun).toBe(true);
    expect(parsed.appMode).toBe("release");
    expect(parsed.dp088).toBe(true);
    expect(parsed.maxLoad).toBe(3.5);
    expect(parsed.noDisplayLock).toBe(true);
    expect(parsed.gates).toEqual(["gate1", "gate5", "gate9"]);
    expect(usageText()).toContain("--dp088");
  });

  it("rejects invalid mode or non-positive numeric flags", () => {
    expect(() => parseCliArgs(["--mode", "invalid"])).toThrow(/--mode must be/);
    expect(() => parseCliArgs(["--max-load", "0"])).toThrow(/--max-load/);
    expect(() => parseCliArgs(["--samples", "-5"])).toThrow(/--samples/);
  });
});
