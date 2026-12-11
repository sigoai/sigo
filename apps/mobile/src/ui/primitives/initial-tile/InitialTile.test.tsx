import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { PlatformContext, type MobilePlatform } from "../../../platform/theme/themeState.ts";
import { InitialTile } from "./InitialTile.tsx";

vi.mock("react-native", () => ({ Text: "Text", View: "View" }));

function tileClass(os: MobilePlatform, tone: 1 | 2 | 3 | 4 = 2) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() =>
    renderer.render(
      <PlatformContext value={os}>
        <InitialTile letter="H" tone={tone} />
      </PlatformContext>,
    ),
  );
  const [tile] = renderer.container.queryAll((element) => element.type === "View");
  const [letter] = renderer.container.queryAll((element) => element.type === "Text");
  const result = {
    box: String(tile?.props.className),
    letter: String(letter?.props.className),
    text: letter?.children.join(""),
  };
  act(() => renderer.unmount());
  return result;
}

describe("InitialTile", () => {
  it("底色与字色取 tile-n 槽", () => {
    for (const tone of [1, 2, 3, 4] as const) {
      const { box, letter } = tileClass("ios", tone);
      expect(box).toContain(`bg-tile-${tone}`);
      expect(letter).toContain(`text-fg-on-tile-${tone}`);
    }
  });

  it("形状按平台：iOS 具名圆角方块，Android 圆形", () => {
    expect(tileClass("ios").box).toContain("rounded-lg");
    expect(tileClass("android").box).toContain("rounded-full");
    expect(tileClass("android").text).toBe("H");
  });
});
