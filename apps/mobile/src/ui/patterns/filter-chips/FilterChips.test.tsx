import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { FilterChips, type FilterChipsProps } from "./FilterChips.tsx";

vi.mock("react-native", () => ({
  ScrollView: "ScrollView",
  StyleSheet: { create: <T,>(styles: T) => styles },
}));
vi.mock("../../primitives/chip/Chip.tsx", () => ({ Chip: "Chip" }));

const filter = (value: string): FilterChipsProps["filter"] => ({
  label: "Filter by computer",
  value,
  onSelect: vi.fn(),
  options: [
    { value: "all", label: "All computers", testID: "filter-all" },
    { value: "mac", label: "Mac (Offline)", testID: "filter-mac" },
  ],
});

describe("FilterChips (AndroidInbox content row under the native top app bar)", () => {
  it("renders one chip per option, checks only the current one, and reports the tapped value", () => {
    const props = { filter: filter("mac") };
    const renderer = createRoot();
    act(() => renderer.render(<FilterChips {...props} />));
    const row = renderer.container.queryAll((element) => element.type === "ScrollView")[0];
    expect(row?.props.accessibilityLabel).toBe("Filter by computer");
    const chips = renderer.container.queryAll((element) => element.type === "Chip");
    expect(chips.map((chip) => [chip.props.testID, chip.props.on, chip.props.leftIcon])).toEqual([
      ["filter-all", false, undefined],
      ["filter-mac", true, "checkmark"],
    ]);
    act(() => chips[0]?.props.onPress());
    expect(props.filter.onSelect).toHaveBeenCalledWith("all");
    act(() => renderer.unmount());
  });
});
