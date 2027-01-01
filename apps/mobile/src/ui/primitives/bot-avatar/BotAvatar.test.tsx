import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  return {
    View: (props: Record<string, unknown>) => createElement("View", props),
    StyleSheet: { create: <T,>(styles: T) => styles },
  };
});
vi.mock("react-native-svg", async () => {
  const { createElement } = await import("react");
  return {
    default: (props: Record<string, unknown>) => createElement("Svg", props),
    Path: (props: Record<string, unknown>) => createElement("Path", props),
  };
});
const motion = { reduced: false };
vi.mock("react-native-reanimated", async () => ({
  ...(await import("../../../test/reanimated.ts")).createReanimatedMock(),
  useReducedMotion: () => motion.reduced,
}));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    fgBot1: "#B39DFF",
    fgBot2: "#4FD1C5",
    fgBot3: "#F472B6",
    fgBot4: "#B5C46A",
    fgBot5: "#AEB6C4",
    fgSubtle: "#777780",
  }),
}));

const { BotAvatar } = await import("./BotAvatar.tsx");

describe("BotAvatar (mobile)", () => {
  it("renders deterministic halftone dot path using semantic tone token and desaturates when muted", () => {
    const root = createRoot();
    act(() => root.render(<BotAvatar seed={1} tone={1} size="md" testID="avatar-active" />));
    const svg = root.container.queryAll((node) => node.type === "Svg")[0];
    const path = root.container.queryAll((node) => node.type === "Path")[0];
    expect(svg?.props.width).toBe(44);
    expect(path?.props.fill).toBe("#B39DFF");
    expect(typeof path?.props.d).toBe("string");
    expect((path?.props.d as string).length).toBeGreaterThan(20);

    act(() => root.render(<BotAvatar seed={1} tone={1} size="sm" muted testID="avatar-muted" />));
    const mutedSvg = root.container.queryAll((node) => node.type === "Svg")[0];
    const mutedPath = root.container.queryAll((node) => node.type === "Path")[0];
    expect(mutedSvg?.props.width).toBe(22);
    expect(mutedPath?.props.fill).toBe("#777780");
    act(() => root.unmount());
  });

  it("moves a strip of 24 pictures while the Bot works, and never when it is off or motion is reduced", () => {
    const root = createRoot();
    const show = (muted = false) => {
      act(() => root.render(<BotAvatar seed={1} tone={1} size="md" muted={muted} working />));
      const svg = root.container.queryAll((node) => node.type === "Svg")[0];
      const wave = root.container.queryAll((node) => node.props.testID === "bot-avatar-wave")[0];
      return { width: svg?.props.width as number, wave };
    };
    const { width, wave } = show();
    expect(width).toBe(24 * 44);
    expect(wave?.props.style).toMatchObject({
      animationDuration: 2000,
      animationTimingFunction: "steps(24)",
      animationName: { to: { transform: [{ translateX: -24 * 44 }] } },
    });
    expect(show(true)).toEqual({ width: 44, wave: undefined });
    motion.reduced = true;
    expect(show()).toEqual({ width: 44, wave: undefined });
    motion.reduced = false;
    act(() => root.unmount());
  });
});
