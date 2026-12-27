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

  it("parses Gate 10 idle/recovery options and candidate binding flags", () => {
    const commit = "a".repeat(40);
    const digest = "b".repeat(64);
    const parsed = parseCliArgs([
      "--gates",
      "gate10",
      "--steady-duration",
      "120",
      "--steady-warmup",
      "5",
      "--scenarios",
      "foreground-idle-terminal,menu-only-desktop",
      "--candidate-commit",
      commit,
      "--package-digest",
      digest,
      "--package-version",
      "0.1.27",
    ]);
    expect(expandGateSelection("gate10")).toEqual(["gate10-idle-recovery"]);
    expect(ALL_GATES).toContain("gate10-idle-recovery");
    expect(parsed.gates).toEqual(["gate10-idle-recovery"]);
    expect(parsed.steadyDurationSec).toBe(120);
    expect(parsed.recoveryDurationSec).toBe(60);
    expect(parsed.steadyWarmupSec).toBe(5);
    expect(parsed.scenarios).toEqual(["foreground-idle-terminal", "menu-only-desktop"]);
    expect(parsed.candidateCommit).toBe(commit);
    expect(parsed.packageDigest).toBe(digest);
    expect(parsed.packageVersion).toBe("0.1.27");
    expect(usageText()).toContain("--steady-duration");
    expect(usageText()).toContain("gate10");
    expect(() => parseCliArgs(["--gates", "gate10", "--scenarios", "nope"])).toThrow(
      /Unknown scenario/,
    );
    expect(() => parseCliArgs(["--steady-duration", "0"])).toThrow(/--steady-duration/);
    expect(() => parseCliArgs(["--recovery-duration", "0"])).toThrow(/--recovery-duration/);
    expect(() => parseCliArgs(["--candidate-commit", "abc"])).toThrow(/--candidate-commit/);
    expect(() => parseCliArgs(["--package-digest", "xyz"])).toThrow(/--package-digest/);
  });
});
