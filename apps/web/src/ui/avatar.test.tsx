import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Avatar, AvatarBadge, AvatarFallback, AvatarGroup, AvatarGroupCount } from "./avatar.tsx";

describe("Avatar", () => {
  it("没有图片时显示 fallback 文本与尺寸标记", () => {
    const { container } = render(
      <Avatar size="lg">
        <AvatarFallback>HB</AvatarFallback>
      </Avatar>,
    );

    const root = container.querySelector("[data-slot=avatar]");
    expect(root?.getAttribute("data-size")).toBe("lg");
    expect(screen.getByText("HB")).toBeInTheDocument();
  });

  it("徽标与组合数量留在可访问树外", () => {
    render(
      <AvatarGroup>
        <Avatar>
          <AvatarFallback>A</AvatarFallback>
          <AvatarBadge data-testid="badge" />
        </Avatar>
        <AvatarGroupCount>+3</AvatarGroupCount>
      </AvatarGroup>,
    );

    expect(screen.getByTestId("badge").getAttribute("data-slot")).toBe("avatar-badge");
    expect(screen.getByText("+3")).toBeInTheDocument();
  });

  it("supports xs, md, and xl sizes for account surfaces", () => {
    for (const size of ["xs", "md", "xl"] as const) {
      const { container, unmount } = render(
        <Avatar size={size}>
          <AvatarFallback>A</AvatarFallback>
        </Avatar>,
      );
      expect(container.querySelector("[data-slot=avatar]")?.getAttribute("data-size")).toBe(size);
      unmount();
    }
  });
});
