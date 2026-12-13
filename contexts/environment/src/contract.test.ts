import { describe, expect, test } from "vitest";

import { coreDisplayName, describeHostDaemonHolder, normalizeComputerName } from "./contract.ts";

describe("describeHostDaemonHolder", () => {
  test("formats desktop and CLI holders in English with an en-US 24-hour timestamp", () => {
    const startedAt = Date.UTC(2026, 11, 4, 15, 7, 9);

    const desktop = describeHostDaemonHolder({ host: "desktop", pid: 4242, startedAt });
    expect(desktop.headline).toBe("Computer service running via desktop app");
    expect(desktop.detail).toMatch(
      /^Desktop app \(PID 4242, since \d{1,2}\/\d{1,2}\/2026, \d{2}:\d{2}:\d{2}\)$/,
    );
    expect(desktop.detail).not.toMatch(/\b(?:AM|PM)\b/i);
    expect(`${desktop.headline} ${desktop.detail}`).not.toMatch(/\p{Script=Han}/u);

    const cli = describeHostDaemonHolder({ host: "cli", pid: 9001, startedAt });
    expect(cli.headline).toBe("Computer service running via CLI");
    expect(cli.detail).toMatch(
      /^CLI \(PID 9001, since \d{1,2}\/\d{1,2}\/2026, \d{2}:\d{2}:\d{2}\)$/,
    );
    expect(cli.detail).not.toMatch(/\b(?:AM|PM)\b/i);
    expect(`${cli.headline} ${cli.detail}`).not.toMatch(/\p{Script=Han}/u);
  });
});

describe("coreDisplayName", () => {
  test("labels default.sock as Default core and preserves custom socket names", () => {
    expect(coreDisplayName("/run/user/1000/herdr-core/default.sock")).toBe("Default core");
    expect(coreDisplayName("/tmp/herdr-core/dev-core.sock")).toBe("dev-core");
    expect(coreDisplayName("/tmp/herdr-core/herdr-core-user-dev.sock")).toBe("herdr-core-user-dev");
    expect(coreDisplayName("\\\\.\\pipe\\herdr-core-Runner-default.sock")).toBe("Default core");
  });
});

describe("normalizeComputerName", () => {
  test("keeps short hostnames and falls back for an empty one", () => {
    expect(normalizeComputerName("my-mac")).toBe("my-mac");
    expect(normalizeComputerName("")).toBe("Sigo");
  });

  test("truncates a hostname longer than 64 characters (GitHub macOS runner is 67)", () => {
    const long = "runner-".concat("x".repeat(60));
    expect(long).toHaveLength(67);
    expect(normalizeComputerName(long)).toBe(long.slice(0, 64));
    expect(normalizeComputerName(long)).toHaveLength(64);
  });
});
