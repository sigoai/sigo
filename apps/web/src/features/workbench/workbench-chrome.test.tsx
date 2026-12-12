import { fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { FilesRailToggleButton } from "../files/files-rail.tsx";
import { useShortcut } from "./shortcuts.ts";
import {
  SidebarAnchorControls,
  SidebarSearchButton,
  useSidebarCollapsed,
} from "./workbench-chrome.tsx";
import { WORKBENCH_COMMANDS } from "./workbench-commands.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";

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
    const first = render(<SidebarState />, {
      wrapper: ({ children }) => (
        <WorkbenchStoresProvider stores={createWorkbenchStores()}>
          {children}
        </WorkbenchStoresProvider>
      ),
    });
    fireEvent.click(first.getByRole("button", { name: "已展开" }));
    expect(localStorage.getItem("sigo:sidebar-collapsed")).toBe("true");
    first.unmount();

    const second = render(<SidebarState />, {
      wrapper: ({ children }) => (
        <WorkbenchStoresProvider stores={createWorkbenchStores()}>
          {children}
        </WorkbenchStoresProvider>
      ),
    });
    expect(second.getByRole("button", { name: "已收起" })).toBeVisible();
    fireEvent.click(second.getByRole("button", { name: "已收起" }));
    expect(localStorage.getItem("sigo:sidebar-collapsed")).toBe("false");
  });

  test("坏值按展开处理", () => {
    localStorage.setItem("sigo:sidebar-collapsed", "1");
    const { getByRole } = render(<SidebarState />, {
      wrapper: ({ children }) => (
        <WorkbenchStoresProvider stores={createWorkbenchStores()}>
          {children}
        </WorkbenchStoresProvider>
      ),
    });
    expect(getByRole("button", { name: "已展开" })).toBeVisible();
  });
});

// SIGO-737: buttons, keys, native menus, and the palette all run the same registered Command.
describe("chrome buttons run their Commands", () => {
  afterEach(() => vi.restoreAllMocks());

  function Handler({
    id,
    run,
    available = true,
  }: {
    id: Parameters<typeof useShortcut>[0];
    run: () => void;
    available?: boolean;
  }) {
    useShortcut(id, run, { available, unavailableReason: "Not now" });
    return null;
  }

  function renderIn(children: ReactNode) {
    const stores = createWorkbenchStores();
    return render(<WorkbenchStoresProvider stores={stores}>{children}</WorkbenchStoresProvider>);
  }

  test.each([
    [
      "toggle-sidebar",
      <SidebarAnchorControls key="sidebar" collapsed={false} showPalette={false} />,
      "Collapse sidebar",
    ],
    ["command-palette", <SidebarSearchButton key="search" />, "Jump to terminal or Space"],
    ["toggle-files", <FilesRailToggleButton key="files" open={false} />, "Show files"],
  ] as const)("%s button runs the registered Command", (id, button, name) => {
    const command = WORKBENCH_COMMANDS.get(id);
    if (!command) throw new Error(`${id} must be a registered Command`);
    const commandRun = vi.spyOn(command, "run");
    const run = vi.fn();
    const { getByRole } = renderIn(
      <>
        <Handler id={id} run={run} />
        {button}
      </>,
    );
    fireEvent.click(getByRole("button", { name }));
    expect(commandRun).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test("a button does nothing while its Command is unavailable", () => {
    const run = vi.fn();
    const { getByRole } = renderIn(
      <>
        <Handler id="toggle-sidebar" run={run} available={false} />
        <SidebarAnchorControls collapsed={false} showPalette={false} />
      </>,
    );
    fireEvent.click(getByRole("button", { name: "Collapse sidebar" }));
    expect(run).not.toHaveBeenCalled();
  });
});
