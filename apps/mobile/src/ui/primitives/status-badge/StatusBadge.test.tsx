import { act, type ReactElement } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { paletteFor } from "../../../platform/theme/palette.ts";
import { STATUS_LABEL, StatusDot, StatusLabel, statusColor, type Status } from "./StatusBadge.tsx";

const motion = vi.hoisted(() => ({
  appState: "active" as string,
  appStateListeners: new Set<(state: string) => void>(),
  reduceMotion: false,
  repeats: [] as number[],
  cancels: 0,
}));

vi.mock("react-native", () => ({
  Text: "Text",
  View: "View",
  AppState: {
    get currentState() {
      return motion.appState;
    },
    addEventListener: (_type: string, listener: (state: string) => void) => {
      motion.appStateListeners.add(listener);
      return { remove: () => motion.appStateListeners.delete(listener) };
    },
  },
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: "View" },
  Easing: { bezier: () => () => 0 },
  cancelAnimation: () => {
    motion.cancels += 1;
  },
  useAnimatedStyle: () => ({}),
  useReducedMotion: () => motion.reduceMotion,
  useSharedValue: (value: number) => ({ value }),
  withRepeat: (value: unknown, reps: number) => {
    motion.repeats.push(reps);
    return value;
  },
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

  describe("In progress ping ripple (ADR-0049)", () => {
    beforeEach(() => {
      motion.appState = "active";
      motion.appStateListeners.clear();
      motion.reduceMotion = false;
      motion.repeats = [];
      motion.cancels = 0;
    });

    it("pulses exactly 3 times on entering In progress and replays after re-entering", async () => {
      const renderer = render(<StatusDot status="active" />);
      expect(motion.repeats).toEqual([3]);

      act(() => renderer.render(<StatusDot status="active" />));
      expect(motion.repeats).toEqual([3]);

      act(() => renderer.render(<StatusDot status="done" />));
      act(() => renderer.render(<StatusDot status="active" />));
      expect(motion.repeats).toEqual([3, 3]);
      await act(async () => renderer.unmount());
    });

    it("does not replay when a keyed dot remounts with an unchanged In progress status", async () => {
      const pingKey = "remount-terminal";
      const first = render(<StatusDot status="active" pingKey={pingKey} />);
      expect(motion.repeats).toEqual([3]);
      await act(async () => first.unmount());

      // The row remounts (list recycling, screen revisit): same terminal, still In progress.
      const again = render(<StatusDot status="active" pingKey={pingKey} />);
      expect(motion.repeats).toEqual([3]);
      expect(byTestID(again.container, "status-dot-active").props.className).toContain(
        "bg-status-active",
      );
      await act(async () => again.unmount());
    });

    it("plays for a keyed dot whose terminal re-entered In progress while unmounted", async () => {
      const pingKey = "hidden-transition-terminal";
      const first = render(<StatusDot status="active" pingKey={pingKey} />);
      await act(async () => first.unmount());
      const other = render(<StatusDot status="attention" pingKey={pingKey} />);
      await act(async () => other.unmount());

      const again = render(<StatusDot status="active" pingKey={pingKey} />);
      expect(motion.repeats).toEqual([3, 3]);
      await act(async () => again.unmount());
    });

    it("skips the ripple under Reduce Motion", async () => {
      motion.reduceMotion = true;
      const renderer = render(<StatusDot status="active" />);
      expect(motion.repeats).toEqual([]);
      expect(byTestID(renderer.container, "status-dot-active").props.className).toContain(
        "bg-status-active",
      );
      await act(async () => renderer.unmount());
    });

    it("stops the ripple while the app is in the background and does not start it there", async () => {
      const renderer = render(<StatusDot status="active" />);
      const cancelsBefore = motion.cancels;
      act(() => {
        motion.appState = "background";
        for (const listener of motion.appStateListeners) listener("background");
      });
      expect(motion.cancels).toBeGreaterThan(cancelsBefore);
      await act(async () => renderer.unmount());

      motion.repeats = [];
      const background = render(<StatusDot status="active" />);
      expect(motion.repeats).toEqual([]);
      await act(async () => background.unmount());
    });
  });
});
