import { act, renderHook } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { useIsMobile } from "./use-mobile.ts";

const MOBILE_MEDIA_QUERY = "(max-width: 767px)";

function createMediaQueryList() {
  let matches = false;
  const eventTarget = new EventTarget();
  const mediaQueryList: MediaQueryList = {
    get matches() {
      return matches;
    },
    media: MOBILE_MEDIA_QUERY,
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

const mobileMediaQuery = createMediaQueryList();
let matchMediaSpy: ReturnType<typeof vi.spyOn>;

beforeAll(() => {
  matchMediaSpy = vi.spyOn(window, "matchMedia").mockReturnValue(mobileMediaQuery.mediaQueryList);
});

beforeEach(() => {
  mobileMediaQuery.setMatches(false, false);
  matchMediaSpy.mockClear();
});

afterAll(() => {
  matchMediaSpy.mockRestore();
});

describe("useIsMobile", () => {
  it("初始媒体查询不匹配时返回 desktop", () => {
    const { result } = renderHook(() => useIsMobile());
    expect(result.current).toBe(false);
    expect(window.matchMedia).toHaveBeenCalledWith(MOBILE_MEDIA_QUERY);
  });

  it("初始媒体查询匹配时返回 mobile", () => {
    mobileMediaQuery.setMatches(true, false);
    const { result } = renderHook(() => useIsMobile());
    expect(result.current).toBe(true);
  });

  it("媒体查询 change 后更新返回值", () => {
    const { result } = renderHook(() => useIsMobile());
    act(() => mobileMediaQuery.setMatches(true));
    expect(result.current).toBe(true);
  });

  it("server render 使用稳定的 desktop snapshot", () => {
    function MobileSnapshot() {
      return useIsMobile() ? "mobile" : "desktop";
    }
    expect(renderToString(<MobileSnapshot />)).toContain("desktop");
  });
});
