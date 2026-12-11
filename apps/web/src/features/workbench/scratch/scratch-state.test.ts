import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  clampScratchHeight,
  clampScratchHeightForGrid,
  readStoredScratchHeight,
  resolveScratchConnectionState,
  SCRATCH_HEIGHT_STORAGE_KEY,
  SCRATCH_MAX_STORED_HEIGHT_PX,
  SCRATCH_MIN_HEIGHT_PX,
  writeStoredScratchHeight,
} from "./scratch-state.ts";

describe("scratch height persistence", () => {
  beforeEach(() => {
    localStorage.removeItem(SCRATCH_HEIGHT_STORAGE_KEY);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem(SCRATCH_HEIGHT_STORAGE_KEY);
  });

  test("returns undefined when no height has been persisted yet", () => {
    expect(SCRATCH_HEIGHT_STORAGE_KEY).toBe("sigo:scratch-height");
    expect(readStoredScratchHeight()).toBeUndefined();
  });

  test("round-trips a valid pixel height through localStorage", () => {
    writeStoredScratchHeight(412.6);
    expect(localStorage.getItem(SCRATCH_HEIGHT_STORAGE_KEY)).toBe("413");
    expect(readStoredScratchHeight()).toBe(413);
  });

  test("rejects corrupt, non-integer, and out-of-range stored values", () => {
    for (const invalid of [
      "",
      "not-a-number",
      "300.5",
      "0",
      "-50",
      "80",
      "9999",
      "NaN",
      "Infinity",
    ]) {
      localStorage.setItem(SCRATCH_HEIGHT_STORAGE_KEY, invalid);
      expect(readStoredScratchHeight(), `raw=${invalid}`).toBeUndefined();
    }
  });

  test("clamps written heights to the stored pixel bounds", () => {
    writeStoredScratchHeight(20);
    expect(readStoredScratchHeight()).toBe(SCRATCH_MIN_HEIGHT_PX);

    writeStoredScratchHeight(9999);
    expect(readStoredScratchHeight()).toBe(SCRATCH_MAX_STORED_HEIGHT_PX);

    expect(clampScratchHeight(Number.NaN)).toBe(SCRATCH_MIN_HEIGHT_PX);
    expect(clampScratchHeight(Number.POSITIVE_INFINITY)).toBe(SCRATCH_MIN_HEIGHT_PX);
  });

  test("clamps drag heights against the active pane grid bounds", () => {
    expect(clampScratchHeightForGrid(40, 850)).toBe(120);
    expect(clampScratchHeightForGrid(420.4, 850)).toBe(420);
    expect(clampScratchHeightForGrid(800, 850)).toBe(722);
    // Short viewport below SCRATCH_MIN_HEIGHT_PX fills available grid height without overflowing.
    expect(clampScratchHeightForGrid(90, 100)).toBe(100);
    expect(clampScratchHeightForGrid(200, 0)).toBe(0);
  });

  test("degrades gracefully when localStorage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });

    expect(readStoredScratchHeight()).toBeUndefined();
    expect(() => writeStoredScratchHeight(360)).not.toThrow();
  });
});

describe("resolveScratchConnectionState", () => {
  test("treats both local core-lost and remote core-lost with a loaded directory as coreLost (not offline)", () => {
    expect(
      resolveScratchConnectionState(
        { transportLost: false, localCoreLost: true, remoteCoreLost: false },
        true,
      ),
    ).toEqual({ coreLost: true, offline: false });

    expect(
      resolveScratchConnectionState(
        { transportLost: false, localCoreLost: false, remoteCoreLost: true },
        true,
      ),
    ).toEqual({ coreLost: true, offline: false });
  });

  test("treats transport loss or core loss without a loaded directory as offline", () => {
    expect(
      resolveScratchConnectionState(
        { transportLost: true, localCoreLost: false, remoteCoreLost: false },
        true,
      ),
    ).toEqual({ coreLost: false, offline: true });

    expect(
      resolveScratchConnectionState(
        { transportLost: false, localCoreLost: false, remoteCoreLost: true },
        false,
      ),
    ).toEqual({ coreLost: false, offline: true });

    expect(
      resolveScratchConnectionState(
        { transportLost: false, localCoreLost: false, remoteCoreLost: false },
        true,
      ),
    ).toEqual({ coreLost: false, offline: false });
  });
});
