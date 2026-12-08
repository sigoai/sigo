import { fireEvent, render } from "@testing-library/react";
import { beforeEach, describe, expect, test } from "vitest";

import { useSidebarCollapsed } from "./workbench-chrome.tsx";

// Sidebar collapsed state is stored per device in localStorage (sigo:sidebar-collapsed) and persists across reloads.

function SidebarState() {
  const { collapsed, toggle } = useSidebarCollapsed();
  return (
    <button type="button" onClick={toggle}>
      {collapsed ? "已收起" : "已展开"}
    </button>
  );
}

describe("侧栏收起状态", () => {
  beforeEach(() => localStorage.clear());

  test("默认展开；切换后写入 localStorage，重新挂载仍保持", () => {
    const first = render(<SidebarState />);
    fireEvent.click(first.getByRole("button", { name: "已展开" }));
    expect(localStorage.getItem("sigo:sidebar-collapsed")).toBe("true");
    first.unmount();

    const second = render(<SidebarState />);
    expect(second.getByRole("button", { name: "已收起" })).toBeVisible();
    fireEvent.click(second.getByRole("button", { name: "已收起" }));
    expect(localStorage.getItem("sigo:sidebar-collapsed")).toBe("false");
  });

  test("坏值按展开处理", () => {
    localStorage.setItem("sigo:sidebar-collapsed", "1");
    const { getByRole } = render(<SidebarState />);
    expect(getByRole("button", { name: "已展开" })).toBeVisible();
  });
});
