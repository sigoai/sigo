import { fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { startShortcuts, useShortcut } from "./shortcuts.ts";
import {
  RightRailToggleButton,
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
    [
      "toggle-right-panel",
      <RightRailToggleButton key="files" profile="files" open={false} />,
      "Show files",
    ],
    [
      "toggle-right-panel",
      <RightRailToggleButton key="bot-home" profile="bot-home" open={false} />,
      "Show Bot home",
    ],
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

  test("RightRailToggleButton updates contextual label, active state, shortcut hint, and hides on none surfaces", () => {
    const macUa = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/135.0.0.0");
    const stopMac = startShortcuts(undefined);
    try {
      const files = renderIn(<RightRailToggleButton profile="files" open={true} />);
      const filesBtn = files.getByRole("button", { name: "Hide files" });
      expect(filesBtn).toHaveAttribute("data-right-rail-toggle", "");
      expect(filesBtn).toHaveAttribute("data-active", "true");
      expect(filesBtn).toHaveAttribute("aria-pressed", "true");
      expect(filesBtn).toHaveAttribute("title", "Files ⌥⌘B");
      files.unmount();

      const bot = renderIn(<RightRailToggleButton profile="bot-home" open={false} />);
      const botBtn = bot.getByRole("button", { name: "Show Bot home" });
      expect(botBtn).toHaveAttribute("data-right-rail-toggle", "");
      expect(botBtn).not.toHaveAttribute("data-active");
      expect(botBtn).toHaveAttribute("aria-pressed", "false");
      expect(botBtn).toHaveAttribute("aria-controls", "bot-home");
      expect(botBtn).toHaveAttribute("title", "Bot home ⌥⌘B");
      bot.unmount();

      const none = renderIn(<RightRailToggleButton profile="none" open={false} />);
      expect(none.container).toBeEmptyDOMElement();
      none.unmount();
    } finally {
      stopMac();
      macUa.mockRestore();
    }

    const linuxUa = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue("Mozilla/5.0 (X11; Linux x86_64) Chrome/135.0.0.0");
    const stopLinux = startShortcuts(undefined);
    try {
      const botLinux = renderIn(<RightRailToggleButton profile="bot-home" open={true} />);
      const botBtn = botLinux.getByRole("button", { name: "Hide Bot home" });
      expect(botBtn).toHaveAttribute("title", "Bot home Ctrl+Alt+B");
      expect(botBtn).toHaveAttribute("data-active", "true");
      botLinux.unmount();
    } finally {
      stopLinux();
      linuxUa.mockRestore();
    }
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
