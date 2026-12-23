import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, onTestFinished, test, vi } from "vitest";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "./command.tsx";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "./context-menu.tsx";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import { Menubar, MenubarContent, MenubarItem, MenubarMenu, MenubarTrigger } from "./menubar.tsx";

/** Gives closing menus an exit animation, which keeps them mounted as they are in a browser. */
function animateMenuExit() {
  const computedStyle = window.getComputedStyle.bind(window);
  const spy = vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    const style = computedStyle(element, pseudo);
    if (element.getAttribute("role") !== "menu") return style;
    return new Proxy(style, {
      get: (target, key) =>
        key === "animationName"
          ? `menu-${element.getAttribute("data-state")}`
          : Reflect.get(target, key, target),
    });
  });
  onTestFinished(() => spy.mockRestore());
}

describe("DropdownMenu", () => {
  test.each([true, false])(
    "reopens when the trigger is pressed while the menu animates out (modal: %s)",
    async (modal) => {
      animateMenuExit();
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      render(
        <DropdownMenu modal={modal}>
          <DropdownMenuTrigger>Display</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Due date</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>,
      );
      const trigger = screen.getByText("Display");
      await user.click(trigger);
      await user.click(screen.getByRole("menuitem", { name: "Due date" }));
      expect(trigger).toHaveAttribute("data-state", "closed");
      expect(screen.getByRole("menu", { hidden: true })).toHaveAttribute("data-state", "closed");

      await user.click(trigger);
      expect(trigger).toHaveAttribute("data-state", "open");

      await user.click(trigger);
      expect(trigger).toHaveAttribute("data-state", "closed");
    },
  );

  test("触发器打开菜单，点条目执行后关闭", async () => {
    const user = userEvent.setup();
    const select = vi.fn();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={select}>Refresh terminals</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await user.click(screen.getByRole("button", { name: "Actions" }));
    expect(await screen.findByRole("menu")).toBeVisible();

    await user.click(screen.getByRole("menuitem", { name: "Refresh terminals" }));
    expect(select).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  test("键盘 ArrowDown + Enter 选择条目，Escape 关闭并还原焦点", async () => {
    const user = userEvent.setup();
    const select = vi.fn();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>Layout</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={select}>Split right</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const trigger = screen.getByRole("button", { name: "Layout" });
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    expect(await screen.findByRole("menuitem", { name: "Split right" })).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(select).toHaveBeenCalledTimes(1);

    await user.keyboard("{ArrowDown}");
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  test("checkbox 与 radio 条目保留可访问选中态", async () => {
    const user = userEvent.setup();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>View</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuCheckboxItem checked>Show finished</DropdownMenuCheckboxItem>
          <DropdownMenuRadioGroup value="left">
            <DropdownMenuRadioItem value="left">Sidebar left</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="right">Sidebar right</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await user.click(screen.getByRole("button", { name: "View" }));

    expect(await screen.findByRole("menuitemcheckbox", { name: "Show finished" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("menuitemradio", { name: "Sidebar left" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("menuitemradio", { name: "Sidebar right" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });
});

describe("ContextMenu", () => {
  test("右键打开并执行条目", async () => {
    const choose = vi.fn();
    render(
      <ContextMenu>
        <ContextMenuTrigger>terminal output</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={choose}>Copy address</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>,
    );
    fireEvent.contextMenu(screen.getByText("terminal output"), { button: 2 });

    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy address" }));
    expect(choose).toHaveBeenCalledTimes(1);
  });
});

describe("Menubar", () => {
  test("触发器打开菜单，键盘选择条目", async () => {
    const user = userEvent.setup();
    const choose = vi.fn();
    render(
      <Menubar>
        <MenubarMenu>
          <MenubarTrigger>Terminal</MenubarTrigger>
          <MenubarContent>
            <MenubarItem onSelect={choose}>Take control</MenubarItem>
          </MenubarContent>
        </MenubarMenu>
      </Menubar>,
    );
    await user.click(screen.getByRole("menuitem", { name: "Terminal" }));
    const item = await screen.findByRole("menuitem", { name: "Take control" });
    item.focus();
    await user.keyboard("{Enter}");
    expect(choose).toHaveBeenCalledTimes(1);
  });
});

describe("Command", () => {
  function renderCommand() {
    return render(
      <Command>
        <CommandInput placeholder="Search actions" />
        <CommandList>
          <CommandEmpty>No action found</CommandEmpty>
          <CommandGroup heading="Terminal">
            <CommandItem>Take control</CommandItem>
            <CommandItem>Split pane</CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>,
    );
  }

  test("输入过滤条目，点击执行", async () => {
    const user = userEvent.setup();
    const select = vi.fn();
    render(
      <Command>
        <CommandInput placeholder="Search actions" />
        <CommandList>
          <CommandEmpty>No action found</CommandEmpty>
          <CommandGroup heading="Terminal">
            <CommandItem onSelect={select}>Take control</CommandItem>
            <CommandItem>Split pane</CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>,
    );
    const input = screen.getByPlaceholderText("Search actions");
    await user.type(input, "split");

    expect(screen.getByRole("option", { name: "Split pane" })).toBeVisible();
    expect(screen.queryByRole("option", { name: "Take control" })).not.toBeInTheDocument();

    await user.clear(input);
    await user.type(input, "control");
    await user.click(screen.getByRole("option", { name: "Take control" }));
    expect(select).toHaveBeenCalledTimes(1);
  });

  test("无匹配时显示空态", async () => {
    const user = userEvent.setup();
    renderCommand();
    await user.type(screen.getByPlaceholderText("Search actions"), "missing");
    expect(await screen.findByText("No action found")).toBeVisible();
  });
});
