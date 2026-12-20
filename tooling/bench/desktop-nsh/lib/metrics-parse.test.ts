import { describe, expect, it } from "vitest";

import {
  collectDescendantPids,
  medianOf,
  parseLsAppInfoWebKitHelpers,
  parseMacPsMainThreadCpu,
  parsePsCpuTimeSeconds,
  parsePsTimeTable,
  percentileRank,
} from "./metrics-parse.ts";

describe("metrics-parse", () => {
  it("parses ps cumulative CPU time formats", () => {
    expect(parsePsCpuTimeSeconds("0:04.25")).toBeCloseTo(4.25, 2);
    expect(parsePsCpuTimeSeconds("12:30.50")).toBeCloseTo(750.5, 2);
    expect(parsePsCpuTimeSeconds("1:02:03")).toBe(3723);
    expect(parsePsCpuTimeSeconds("2-01:00:10")).toBe(176_410);
    expect(() => parsePsCpuTimeSeconds("invalid")).toThrow(/Unrecognized ps CPU time/);
  });

  it("parses ps time table and walks descendant trees", () => {
    const raw = [
      "10   1  5.0  0:10.00  40960 /Applications/Electron.app/Contents/MacOS/Electron",
      "11  10 12.5  0:25.50  81920 Electron Helper (Renderer)",
      "12  10  3.1  0:05.10  20480 Electron Helper (GPU)",
      "13  11  0.4  0:01.00   4096 Electron Worker",
      "99   1  0.0  0:00.50   2048 /usr/sbin/other",
    ].join("\n");
    const rows = parsePsTimeTable(raw);
    expect(rows).toHaveLength(5);
    expect(rows[1]?.cpuTimeSec).toBeCloseTo(25.5, 2);

    const tree = collectDescendantPids(rows, [10]);
    expect([...tree].sort((a, b) => a - b)).toEqual([10, 11, 12, 13]);
  });

  it("discovers launchd-parented WebKit XPC helper PIDs from lsappinfo output", () => {
    const sample = [
      '1) "Sigo" ASN:0x0-0x123:',
      '    bundleID="sh.sigo.desktop"',
      '    executable path="/Applications/Sigo.app/Contents/MacOS/Sigo"',
      "    pid = 1001",
      '2) "Sigo Web Content" ASN:0x0-0x124:',
      '    bundleID="com.apple.WebKit.WebContent"',
      '    executable path="com.apple.WebKit.WebContent"',
      "    pid = 1002",
      '3) "Sigo Graphics and Media" ASN:0x0-0x125:',
      '    bundleID="com.apple.WebKit.GPU"',
      '    bundle path="/System/Library/Frameworks/WebKit.framework/XPCServices/com.apple.WebKit.GPU.xpc"',
      "    pid = 1003",
      '4) "Sigo Networking" ASN:0x0-0x126:',
      '    bundleID="com.apple.WebKit.Networking"',
      "    pid = 1004",
      '5) "Safari Web Content" ASN:0x0-0x127:',
      '    bundleID="com.apple.WebKit.WebContent"',
      "    pid = 2001",
    ].join("\n");

    expect(parseLsAppInfoWebKitHelpers(sample, "Sigo")).toEqual([
      { pid: 1002, name: "Sigo Web Content" },
      { pid: 1003, name: "Sigo Graphics and Media" },
      { pid: 1004, name: "Sigo Networking" },
    ]);
  });

  it("parses macOS ps -M main thread CPU percentage", () => {
    const sample = [
      "USER   PID   TT   %CPU STAT PRI     STIME     UTIME COMMAND",
      "ziyi 43123 s002    3.4 S    31T   0:01.00   0:04.20 /Applications/Sigo.app/Contents/MacOS/Sigo",
      "                   1.2 S    31T   0:00.20   0:00.50",
    ].join("\n");
    expect(parseMacPsMainThreadCpu(sample)).toBeCloseTo(3.4, 1);
    expect(parseMacPsMainThreadCpu("USER PID TT %CPU\n")).toBe(0);
  });

  it("computes nearest-rank percentiles and medians accurately", () => {
    expect(percentileRank([10, 2, 8, 4, 6], 0.5)).toBe(6);
    expect(percentileRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95)).toBe(10);
    expect(medianOf([10, 2, 6])).toBe(6);
    expect(medianOf([10, 2, 6, 8])).toBe(7);
    expect(medianOf([])).toBe(0);
  });
});
