import { getPhases, markPhase, subscribePhases } from "@sigo/relay/client";
import { describe, expect, it, vi } from "vitest";

describe("Relay phase timing", () => {
  it("keeps a stable snapshot of the latest mark per phase for each Environment", () => {
    const changed = vi.fn();
    const stop = subscribePhases("work-computer", changed);
    const empty = getPhases("work-computer");

    markPhase("other-computer", "carrier-connected");
    expect(getPhases("work-computer")).toBe(empty);
    expect(changed).not.toHaveBeenCalled();

    markPhase("work-computer", "carrier-connected");
    const first = getPhases("work-computer");
    markPhase("work-computer", "handshake-complete");
    markPhase("work-computer", "carrier-connected");
    expect(first).toEqual([{ phase: "carrier-connected", at: expect.any(Number) }]);
    expect(getPhases("work-computer")).toEqual([
      { phase: "handshake-complete", at: expect.any(Number) },
      { phase: "carrier-connected", at: expect.any(Number) },
    ]);
    stop();
    markPhase("work-computer", "resumed");
    expect(changed).toHaveBeenCalledTimes(3);
  });
});
