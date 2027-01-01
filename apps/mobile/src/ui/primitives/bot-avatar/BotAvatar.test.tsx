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

  it("moves a strip of pictures while the Bot works, and never when it is off or motion is reduced", () => {
    const root = createRoot();
    const show = (muted = false) => {
      act(() =>
        root.render(<BotAvatar seed={1} tone={1} size="md" row={2} muted={muted} working />),
      );
      const svg = root.container.queryAll((node) => node.type === "Svg")[0];
      const beat = root.container.queryAll((node) => node.props.testID === "bot-avatar-beat")[0];
      return { width: svg?.props.width as number, beat };
    };
    vi.spyOn(Date, "now").mockReturnValue(7000);
    const { width, beat } = show();
    expect(width).toBe(26 * 44);
    // At 7 s the third beat is 1 s old, and the third row starts 140 ms after the first.
    expect(beat?.props.style).toMatchObject({
      animationDuration: 3000,
      animationDelay: 140 - 1000 - 3000,
      animationName: { "28%": { transform: [{ translateX: -25 * 44 }] } },
    });
    expect(show(true)).toEqual({ width: 44, beat: undefined });
    motion.reduced = true;
    expect(show()).toEqual({ width: 44, beat: undefined });
    motion.reduced = false;
    vi.restoreAllMocks();
    act(() => root.unmount());
  });
});
