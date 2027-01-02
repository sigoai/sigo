import { act, createRef } from "react";
import type { FlatList } from "react-native";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { useBubbleAir, type BubbleAir } from "./BubbleFlight.tsx";

vi.mock("react-native", () => ({
  StyleSheet: { create: (styles: object) => styles, absoluteFill: {} },
  Text: "Text",
  View: "View",
}));
vi.mock("react-native-reanimated", async () =>
  (await import("../../../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("./useChatLook.ts", () => ({ useChatLook: () => ({ reading: "" }) }));

describe("useBubbleAir", () => {
  it("moves the place by what the list grew since it was measured, however often that is told", () => {
    let height = 714;
    const list = createRef<Pick<FlatList, "getNativeScrollRef">>();
    list.current = {
      getNativeScrollRef: () => ({ getBoundingClientRect: () => ({ height }) }),
    } as unknown as FlatList;
    let air: BubbleAir | undefined;
    function Probe() {
      air = useBubbleAir(list);
      return null;
    }
    const root = createRoot();
    act(() => root.render(<Probe />));
    const place = { x: 100, y: 600, width: 80, height: 40, filled: true };
    act(() => air?.land({ x: 0, y: 0, of: "middle" }, place));

    // The layout event of the 14 points that the place was measured with already.
    act(() => air?.follow());
    expect(air?.moved.value).toBe(0);

    height = 800;
    act(() => air?.follow());
    act(() => air?.follow());
    expect(air?.moved.value).toBe(86);
    act(() => root.unmount());
  });
});
