import { act, type ReactElement } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { paletteFor } from "../../../platform/theme/palette.ts";
import { STATUS_LABEL, StatusDot, StatusLabel, statusColor, type Status } from "./StatusBadge.tsx";

vi.mock("react-native", () => ({ Text: "Text", View: "View" }));
vi.mock("react-native-reanimated", () => ({
  default: { View: "View" },
  Easing: { bezier: () => () => 0 },
  cancelAnimation: () => {},
  useAnimatedStyle: () => ({}),
  useReducedMotion: () => false,
  useSharedValue: (value: number) => ({ value }),
  withRepeat: (value: unknown) => value,
  withTiming: (value: unknown) => value,
}));

const STATUSES: Status[] = ["attention", "active", "done", "idle"];

function render(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

function byTestID(container: TestInstance, testID: string): TestInstance {
  const match = container.queryAll((element) => element.props.testID === testID)[0];
  if (match === undefined) throw new Error(`Missing ${testID}`);
  return match;
}

describe("StatusBadge", () => {
  it("四状态在 iOS / Android 两档都取到定稿色", () => {
    const expected = {
      ios: {
        dark: ["#FF453A", "#FF9F0A", "#30D158"],
        light: ["#D70015", "#C2410C", "#248A3D"],
      },
      android: {
        dark: ["#FFB4AB", "#FFB86B", "#7FDB9B"],
        light: ["#BA1A1A", "#A44E00", "#1B6D35"],
      },
    } as const;
    for (const os of ["ios", "android"] as const)
      for (const scheme of ["dark", "light"] as const) {
        const palette = paletteFor(scheme, os);
        expect(STATUSES.slice(0, 3).map((status) => palette[statusColor(status)])).toEqual(
          expected[os][scheme],
        );
        // Idle uses the tertiary foreground color.
        expect(palette[statusColor("idle")]).toBe(palette.fgSubtle);
      }
  });

  it("uses canonical English status labels with matching status-* classes", async () => {
    expect(STATUS_LABEL).toEqual({
      attention: "Needs you",
      active: "In progress",
      done: "Done",
      idle: "Idle",
    });
    for (const status of ["attention", "active", "done"] as const) {
      const renderer = render(
        <>
          <StatusDot status={status} />
          <StatusLabel status={status} />
        </>,
      );
      expect(byTestID(renderer.container, `status-dot-${status}`).props.className).toContain(
        `bg-status-${status}`,
      );
      const [label] = renderer.container.queryAll((element) => element.type === "Text");
      expect(label?.props.className).toContain(`text-status-${status}`);
      expect(label?.children.join("")).toBe(STATUS_LABEL[status]);
      await act(async () => renderer.unmount());
    }
    const idleRenderer = render(
      <>
        <StatusDot status="idle" />
        <StatusLabel status="idle" />
      </>,
    );
    expect(
      idleRenderer.container.queryAll((element) => element.props.testID === "status-dot-idle"),
    ).toHaveLength(0);
    const [idleLabel] = idleRenderer.container.queryAll((element) => element.type === "Text");
    expect(idleLabel?.props.className).toContain("text-status-idle");
    expect(idleLabel?.children.join("")).toBe(STATUS_LABEL.idle);
    await act(async () => idleRenderer.unmount());
  });
});
