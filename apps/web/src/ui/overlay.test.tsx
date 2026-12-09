import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import {
  createWorkbenchStores,
  WorkbenchStoresProvider,
} from "../features/workbench/workbench-stores.tsx";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  confirm,
} from "./alert-dialog.tsx";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "./command.tsx";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./dialog.tsx";
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerTitle } from "./drawer.tsx";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "./hover-card.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.tsx";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "./sheet.tsx";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip.tsx";

describe("Dialog", () => {
  test("关闭的内层弹窗保留外层遮罩，打开和关闭内层时切换遮罩", async () => {
    const user = userEvent.setup();
    const overlay = () => document.querySelector('[data-slot="dialog-overlay"]');
    const { rerender } = render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>设置</DialogTitle>
          <DialogDescription>工作台设置</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    const outerOverlay = overlay();
    expect(outerOverlay).toBeInTheDocument();

    rerender(
      <Dialog open>
        <DialogContent>
          <DialogTitle>设置</DialogTitle>
          <DialogDescription>工作台设置</DialogDescription>
          <Dialog>
            <DialogTrigger>更改</DialogTrigger>
            <DialogContent>
              <DialogTitle>选择 core</DialogTitle>
              <DialogDescription>更改本机 core</DialogDescription>
            </DialogContent>
          </Dialog>
        </DialogContent>
      </Dialog>,
    );
    expect(overlay()).toBe(outerOverlay);

    await user.click(screen.getByRole("button", { name: "更改" }));
    expect(screen.getByRole("dialog", { name: "选择 core" })).toBeInTheDocument();
    expect(outerOverlay).not.toBeInTheDocument();
    expect(overlay()).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "设置" })).toBeInTheDocument();
      expect(screen.queryByRole("dialog", { name: "选择 core" })).not.toBeInTheDocument();
      expect(overlay()).toBeInTheDocument();
    });
  });

  test("触发器打开弹窗，Escape 关闭并把焦点还给触发器", async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <DialogTrigger>Open settings</DialogTrigger>
        <DialogContent>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Workspace settings</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    const trigger = screen.getByRole("button", { name: "Open settings" });

    await user.click(trigger);
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  test("点遮罩关闭", async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <DialogTrigger>Open</DialogTrigger>
        <DialogContent>
          <DialogTitle>Confirm</DialogTitle>
          <DialogDescription>Confirm the change</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    await user.click(screen.getByRole("button", { name: "Open" }));
    const overlay = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]');
    expect(overlay).not.toBeNull();
    fireEvent.pointerDown(overlay as HTMLElement);
    fireEvent.click(overlay as HTMLElement);

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  test("路由变化时自动关闭", async () => {
    const user = userEvent.setup();
    const root = createRootRoute({
      component: () => (
        <Dialog>
          <DialogTrigger>Open route</DialogTrigger>
          <DialogContent>
            <DialogTitle>Route dialog</DialogTitle>
            <DialogDescription>Closes on navigation</DialogDescription>
          </DialogContent>
        </Dialog>
      ),
    });
    const elsewhere = createRoute({ getParentRoute: () => root, path: "/elsewhere" });
    const router = createRouter({
      routeTree: root.addChildren([elsewhere]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);
    await user.click(await screen.findByRole("button", { name: "Open route" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    act(() => router.history.push("/elsewhere"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  test("clicking the built-in Close button dismisses the dialog", async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <DialogTrigger>Open modal</DialogTrigger>
        <DialogContent>
          <DialogTitle>Modal title</DialogTitle>
          <DialogDescription>Modal description</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    await user.click(screen.getByRole("button", { name: "Open modal" }));
    expect(await screen.findByRole("dialog", { name: "Modal title" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});

describe("CommandDialog", () => {
  test("renders Spotlight search input, trailing scope badge, groups, selectable options, and shortcut keycaps", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <CommandDialog open title="Command palette" description="Search commands">
        <CommandInput
          placeholder="Search terminals, Projects or commands"
          trailing={<span data-slot="palette-scope">All computers</span>}
        />
        <CommandList>
          <CommandEmpty>No results found</CommandEmpty>
          <CommandGroup heading="Commands">
            <CommandItem onSelect={onSelect}>
              New terminal
              <CommandShortcut>⌘T</CommandShortcut>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </CommandDialog>,
    );

    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole("combobox")).toHaveAttribute(
      "placeholder",
      "Search terminals, Projects or commands",
    );
    expect(screen.getByText("All computers")).toBeVisible();
    const option = screen.getByRole("option", { name: /New terminal/ });
    expect(option).toContainElement(screen.getByText("⌘T"));

    await user.click(option);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

describe("AlertDialog", () => {
  test("取消关闭、确认回调，聚焦回到触发器", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(
      <AlertDialog onOpenChange={onOpenChange}>
        <AlertDialogTrigger>Revoke</AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke access?</AlertDialogTitle>
            <AlertDialogDescription>This device must pair again.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep access</AlertDialogCancel>
            <AlertDialogAction>Revoke</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>,
    );
    const trigger = screen.getByRole("button", { name: "Revoke" });
    await user.click(trigger);
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Keep access" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(trigger).toHaveFocus();
  });

  test("命令式 confirm 返回确认结果", async () => {
    const user = userEvent.setup();
    let resolved: boolean | undefined;
    await act(async () => {
      void confirm({
        title: "Revoke access?",
        content: "The device must pair again.",
        confirmText: "Revoke",
        cancelText: "Keep",
      }).then((value) => {
        resolved = value;
      });
    });

    await user.click(await screen.findByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(resolved).toBe(true));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});

describe("Sheet", () => {
  test("打开、Escape 关闭并把焦点还给触发器", async () => {
    const user = userEvent.setup();
    render(
      <Sheet>
        <SheetTrigger>Open panel</SheetTrigger>
        <SheetContent>
          <SheetTitle>Terminal filters</SheetTitle>
          <SheetDescription>Filter visible terminals</SheetDescription>
        </SheetContent>
      </Sheet>,
    );
    const trigger = screen.getByRole("button", { name: "Open panel" });
    await user.click(trigger);
    expect(await screen.findByRole("dialog", { name: "Terminal filters" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });
});

describe("Drawer", () => {
  test("受控 open 显示内容，关闭后卸载", async () => {
    const { rerender } = render(
      <Drawer open>
        <DrawerContent>
          <DrawerTitle>Pane actions</DrawerTitle>
          <DrawerDescription>Actions for the current pane</DrawerDescription>
          <DrawerClose>Close drawer</DrawerClose>
        </DrawerContent>
      </Drawer>,
    );
    expect(await screen.findByRole("dialog", { name: "Pane actions" })).toBeInTheDocument();

    rerender(
      <Drawer open={false}>
        <DrawerContent>
          <DrawerTitle>Pane actions</DrawerTitle>
          <DrawerDescription>Actions for the current pane</DrawerDescription>
          <DrawerClose>Close drawer</DrawerClose>
        </DrawerContent>
      </Drawer>,
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});

describe("Popover", () => {
  test("触发器打开、Escape 关闭", async () => {
    const user = userEvent.setup();
    render(
      <Popover>
        <PopoverTrigger>Filters</PopoverTrigger>
        <PopoverContent>
          <p>Filter options</p>
        </PopoverContent>
      </Popover>,
    );
    await user.click(screen.getByRole("button", { name: "Filters" }));
    expect(await screen.findByText("Filter options")).toBeVisible();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("Filter options")).not.toBeInTheDocument());
  });
});

describe("Tooltip", () => {
  test("悬停显示说明，Escape 关闭", async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger>Take control</TooltipTrigger>
          <TooltipContent>Requests the terminal keyboard</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );
    await user.hover(screen.getByRole("button", { name: "Take control" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Requests the terminal keyboard");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());
  });
});

describe("HoverCard", () => {
  test("悬停打开信息卡", async () => {
    const user = userEvent.setup();
    render(
      <HoverCard openDelay={0} closeDelay={0}>
        <HoverCardTrigger>core-1</HoverCardTrigger>
        <HoverCardContent>
          <p>Three running terminals</p>
        </HoverCardContent>
      </HoverCard>,
    );
    await user.hover(screen.getByText("core-1"));
    expect(await screen.findByText("Three running terminals")).toBeVisible();
  });
});

test("Workbench dialog stacks stay separate when both portal to the document body", async () => {
  const first = createWorkbenchStores();
  const second = createWorkbenchStores();
  const { rerender } = render(
    <WorkbenchStoresProvider stores={first}>
      <Dialog open>
        <DialogContent data-testid="first-dialog">
          <DialogTitle>First workbench dialog</DialogTitle>
          <DialogDescription>First workbench controls</DialogDescription>
        </DialogContent>
      </Dialog>
    </WorkbenchStoresProvider>,
  );
  const firstDialog = screen.getByTestId("first-dialog");
  const firstOverlay = document.querySelector('[data-slot="dialog-overlay"]');
  expect(firstDialog.parentElement).toBe(document.body);
  expect(firstDialog.style.zIndex).toBe("var(--z-modal)");
  expect(firstOverlay).not.toBeNull();

  rerender(
    <>
      <WorkbenchStoresProvider stores={first}>
        <Dialog open>
          <DialogContent data-testid="first-dialog">
            <DialogTitle>First workbench dialog</DialogTitle>
            <DialogDescription>First workbench controls</DialogDescription>
          </DialogContent>
        </Dialog>
      </WorkbenchStoresProvider>
      <WorkbenchStoresProvider stores={second}>
        <Dialog open>
          <DialogContent data-testid="second-dialog">
            <DialogTitle>Second workbench dialog</DialogTitle>
            <DialogDescription>Second workbench controls</DialogDescription>
          </DialogContent>
        </Dialog>
      </WorkbenchStoresProvider>
    </>,
  );

  await waitFor(() =>
    expect(screen.getByTestId("second-dialog").style.zIndex).toBe("var(--z-modal)"),
  );
  expect(screen.getByTestId("first-dialog").style.zIndex).toBe("var(--z-modal)");
  expect(document.querySelectorAll('[data-slot="dialog-overlay"]')).toHaveLength(2);
});
