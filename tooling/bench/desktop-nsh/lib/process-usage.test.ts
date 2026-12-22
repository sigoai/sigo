import { describe, expect, it } from "vitest";

import { parseProcessUsageOutput } from "./process-usage.ts";

describe("process-usage parser", () => {
  it("parses proc_pid_rusage rows and combines interrupt and package idle wakeups", () => {
    const raw = [
      "100 1500000000 500000000 12 3 104857600 204857600 4 8192 4096 2",
      "200 0 0 0 0 1 2 0 0 0 0",
      "bad line",
      "300 nope 0 0 0 0 0",
      "",
    ].join("\n");
    const parsed = parseProcessUsageOutput(raw);
    expect(parsed.size).toBe(2);
    expect(parsed.get(100)).toEqual({
      pid: 100,
      userNs: 1_500_000_000,
      systemNs: 500_000_000,
      interruptWakeups: 12,
      packageIdleWakeups: 3,
      wakeups: 15,
      physicalFootprintBytes: 104_857_600,
      residentBytes: 204_857_600,
      pageins: 4,
      diskReadBytes: 8192,
      diskWriteBytes: 4096,
      logicalWrites: 2,
    });
    expect(parsed.get(200)?.wakeups).toBe(0);
  });
});
