import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";

import {
  Sidebar,
  SidebarContent,
  SidebarMenuButton,
  SidebarMenuLines,
  SidebarMenuSkeleton,
  SidebarProvider,
  SidebarTrigger,
} from "./sidebar.tsx";

function sidebarState() {
  return document.querySelector('[data-slot="sidebar"]')?.getAttribute("data-state");
}

describe("Sidebar", () => {
  test("触发器切换展开与收起", async () => {
    const user = userEvent.setup();
    render(
      <SidebarProvider>
        <Sidebar aria-label="Workspace navigation">
          <SidebarContent>Environment list</SidebarContent>
        </Sidebar>
        <SidebarTrigger />
      </SidebarProvider>,
    );

    expect(sidebarState()).toBe("expanded");
    await user.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    expect(sidebarState()).toBe("collapsed");
    await user.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    expect(sidebarState()).toBe("expanded");
  });
});

describe("SidebarMenuSkeleton", () => {
  test("占位宽度稳定，图标占位按需出现", () => {
    const { container, rerender } = render(<SidebarMenuSkeleton />);
    const skeleton = container.querySelector<HTMLElement>('[data-sidebar="menu-skeleton-text"]');
    expect(skeleton?.style.getPropertyValue("--skeleton-width")).toBe("70%");
    expect(container.querySelector('[data-sidebar="menu-skeleton-icon"]')).toBeNull();

    rerender(<SidebarMenuSkeleton showIcon />);
    expect(container.querySelector('[data-sidebar="menu-skeleton-icon"]')).not.toBeNull();
  });

  test("两行行：名字、时间、最后一句话和徽标都在按钮的可读名里；选中态带 data-active", () => {
    render(
      <SidebarProvider>
        <SidebarMenuButton size="two-line" isActive>
          <SidebarMenuLines title="Iris" description="#43 护栏等你批准" meta="刚刚" badge="2" />
        </SidebarMenuButton>
      </SidebarProvider>,
    );
    const row = screen.getByRole("button", { name: /Iris.*刚刚.*#43 护栏等你批准.*2/ });
    expect(row).toHaveAttribute("data-size", "two-line");
    expect(row).toHaveAttribute("data-active", "true");
  });

  test("不折叠的 floating 侧栏标上 data-variant，取浮起面板材质", () => {
    render(
      <SidebarProvider>
        <Sidebar collapsible="none" variant="floating" />
      </SidebarProvider>,
    );
    const panel = document.querySelector('[data-slot="sidebar"]');
    expect(panel).toHaveAttribute("data-variant", "floating");
    expect(panel?.className).toContain("rounded-panel");
  });
});
