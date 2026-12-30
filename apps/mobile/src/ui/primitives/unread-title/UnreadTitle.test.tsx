import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { PlatformContext } from "../../../platform/theme/themeState.ts";
import { UnreadTitle, unreadLabel } from "./UnreadTitle.tsx";

vi.mock("react-native", () => ({ Text: "Text" }));

function titleClass(unread: boolean, os: "ios" | "android" = "ios"): string {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() =>
    renderer.render(
      <PlatformContext value={os}>
        <UnreadTitle unread={unread}>标题</UnreadTitle>
      </PlatformContext>,
    ),
  );
  const className = String(
    renderer.container.queryAll((element) => element.type === "Text")[0]?.props.className,
  );
  act(() => renderer.unmount());
  return className;
}

describe("UnreadTitle", () => {
  it("iOS 未读 700 + 前景色，已读 500 + muted", () => {
    expect(titleClass(true)).toContain("font-bold text-fg");
    expect(titleClass(false)).toContain("font-medium text-fg-muted");
  });

  it("Android 与画板一致：未读 700 + 前景色，已读 500 + muted", () => {
    expect(titleClass(true, "android")).toContain("font-bold text-fg");
    expect(titleClass(false, "android")).toContain("font-medium text-fg-muted");
  });

  it("读屏片段只在未读时给「未读」", () => {
    expect(unreadLabel(true)).toBe("Not read");
    expect(unreadLabel(false)).toBe("");
  });
});
