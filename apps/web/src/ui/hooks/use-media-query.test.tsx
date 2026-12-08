import { act, renderHook } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { useMediaQuery } from "./use-media-query.ts";

const QUERY = "(max-width: 1023px)";

function createMediaQueryList(media: string) {
  let matches = false;
  const eventTarget = new EventTarget();
  const mediaQueryList: MediaQueryList = {
    get matches() {
      return matches;
    },
    media,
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

const query = createMediaQueryList(QUERY);
let matchMediaSpy: ReturnType<typeof vi.spyOn>;

beforeAll(() => {
  matchMediaSpy = vi.spyOn(window, "matchMedia").mockReturnValue(query.mediaQueryList);
});

beforeEach(() => {
  query.setMatches(false, false);
  matchMediaSpy.mockClear();
});

afterAll(() => {
  matchMediaSpy.mockRestore();
});

describe("useMediaQuery", () => {
  it("媒体查询不匹配时返回 false", () => {
    const { result } = renderHook(() => useMediaQuery(QUERY));
    expect(result.current).toBe(false);
  });

  it("媒体查询匹配时返回 true", () => {
    query.setMatches(true, false);
    const { result } = renderHook(() => useMediaQuery(QUERY));
    expect(result.current).toBe(true);
  });

  it("媒体查询 change 后更新返回值", () => {
    const { result } = renderHook(() => useMediaQuery(QUERY));
    act(() => query.setMatches(true));
    expect(result.current).toBe(true);
  });

  it("卸载时清理媒体查询订阅", () => {
    const removeEventListenerSpy = vi.spyOn(query.mediaQueryList, "removeEventListener");
    const { unmount } = renderHook(() => useMediaQuery(QUERY));
    unmount();
    expect(removeEventListenerSpy).toHaveBeenCalledWith("change", expect.any(Function));
  });

  it("server render 使用稳定的 false snapshot", () => {
    function Snapshot() {
      return useMediaQuery(QUERY) ? "match" : "no-match";
    }
    expect(renderToString(<Snapshot />)).toContain("no-match");
  });
});
