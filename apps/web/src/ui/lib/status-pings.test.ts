// @vitest-environment node
import { describe, expect, test } from "vitest";

import { createStatusPings } from "./status-pings.ts";

describe("status ping memory", () => {
  test("a terminal appearing In progress for the first time pings", () => {
    const pings = createStatusPings();
    expect(pings.shouldPing("t1")).toBe(true);
  });

  test("remounting with an unchanged In progress status does not ping again", () => {
    const pings = createStatusPings();
    expect(pings.shouldPing("t1")).toBe(true);
    pings.seen("t1", "active");
    expect(pings.shouldPing("t1")).toBe(false);
  });

  test("entering In progress from another status pings again", () => {
    const pings = createStatusPings();
    pings.seen("t1", "active");
    pings.seen("t1", "attention");
    expect(pings.shouldPing("t1")).toBe(true);
    pings.seen("t1", "active");
    expect(pings.shouldPing("t1")).toBe(false);
  });

  test("terminals are remembered independently", () => {
    const pings = createStatusPings();
    pings.seen("t1", "active");
    expect(pings.shouldPing("t2")).toBe(true);
  });

  test("the oldest terminals are forgotten beyond the limit", () => {
    const pings = createStatusPings(2);
    pings.seen("t1", "active");
    pings.seen("t2", "active");
    pings.seen("t3", "active");
    expect(pings.shouldPing("t1")).toBe(true);
    expect(pings.shouldPing("t2")).toBe(false);
    expect(pings.shouldPing("t3")).toBe(false);
  });
});
