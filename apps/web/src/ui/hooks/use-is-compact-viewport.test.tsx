import { act, renderHook } from "@testing-library/react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { COMPACT_VIEWPORT_MAX_WIDTH, useIsCompactViewport } from "./use-is-compact-viewport.ts";

const COMPACT_MEDIA_QUERY = `(max-width: ${COMPACT_VIEWPORT_MAX_WIDTH}px)`;

function createMediaQueryList() {
  let matches = false;
  const eventTarget = new EventTarget();
  const mediaQueryList: MediaQueryList = {
    get matches() {
      return matches;
    },
    media: COMPACT_MEDIA_QUERY,
    onchange: null,
    addEventListener: eventTarget.addEventListener.bind(eventTarget),
    removeEventListener: eventTarget.removeEventListener.bind(eventTarget),
    dispatchEvent: eventTarget.dispatchEvent.bind(eventTarget),
    addListener: () => undefined,
    removeListener: () => undefined,
  };

  return {
    mediaQueryList,
    setMatches(nextMatches: boolean, notify = true) {
      matches = nextMatches;
      if (notify) eventTarget.dispatchEvent(new Event("change"));
    },
  };
}

const compactMediaQuery = createMediaQueryList();
let matchMediaSpy: ReturnType<typeof vi.spyOn>;

beforeAll(() => {
  matchMediaSpy = vi.spyOn(window, "matchMedia").mockReturnValue(compactMediaQuery.mediaQueryList);
});

beforeEach(() => {
  compactMediaQuery.setMatches(false, false);
  matchMediaSpy.mockClear();
});

afterAll(() => {
  matchMediaSpy.mockRestore();
});

describe("useIsCompactViewport", () => {
  it("视口宽于 1000px 时返回 false", () => {
    const { result } = renderHook(() => useIsCompactViewport());
    expect(result.current).toBe(false);
    expect(window.matchMedia).toHaveBeenCalledWith("(max-width: 1000px)");
  });

  it("视口 ≤1000px 时返回 true", () => {
    compactMediaQuery.setMatches(true, false);
    const { result } = renderHook(() => useIsCompactViewport());
    expect(result.current).toBe(true);
  });

  it("媒体查询 change 后更新返回值", () => {
    const { result } = renderHook(() => useIsCompactViewport());
    act(() => compactMediaQuery.setMatches(true));
    expect(result.current).toBe(true);
  });
});
